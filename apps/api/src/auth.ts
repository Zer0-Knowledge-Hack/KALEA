import { createHash, timingSafeEqual } from 'node:crypto';
import { Hono, type Context } from 'hono';
import { createMiddleware } from 'hono/factory';
import { SignJWT, jwtVerify } from 'jose';
import { z } from 'zod';
import type { ChainRegistry } from '@kalea/settlement';
import {
  formatAccountRef,
  isChainId,
  parseAccountRef,
  type AccountRef,
  type ChainId,
  type Integrator,
  type Merchant,
} from '@kalea/shared';
import { ApiError, parseBody } from './errors.js';
import type { MerchantAccount, Store } from './store.js';

export type Actor =
  | { kind: 'integrator'; integrator: Integrator }
  | { kind: 'merchant'; merchant: Merchant; account: string };

export type AppEnv = { Variables: { actor: Actor } };

export interface AuthConfig {
  chainRegistry: ChainRegistry;
  defaultChain: ChainId;
  homeDomain: string;
  jwtSecret: Uint8Array;
}

export const hashApiKey = (key: string): string =>
  createHash('sha256').update(key, 'utf8').digest('hex');

const bearer = (c: Context) => c.req.header('authorization')?.match(/^Bearer\s+(\S+)$/i)?.[1];

const MERCHANT_ROLE = 'merchant';

function tryParseAccountRef(value: string): { chain: ChainId; address: string } | null {
  try {
    return parseAccountRef(value);
  } catch {
    return null;
  }
}

function toAccountRef(account: string, chain: ChainId): AccountRef {
  const parsed = tryParseAccountRef(account);
  return parsed ? formatAccountRef(parsed.chain, parsed.address) : formatAccountRef(chain, account);
}

/**
 * Matches a JWT subject or verified account against `store.merchantAccounts`, accepting both
 * CAIP-10 (`<chain>:<address>`) and legacy raw address entries during migration.
 */
function findMerchantLink(
  accounts: readonly MerchantAccount[],
  subject: string,
  defaultChain: ChainId,
): MerchantAccount | undefined {
  const subParsed = tryParseAccountRef(subject);
  return accounts.find((m) => {
    if (m.account === subject) return true;
    const entryParsed = tryParseAccountRef(m.account);
    if (subParsed && !entryParsed) {
      return subParsed.address === m.account && subParsed.chain === defaultChain;
    }
    if (!subParsed && entryParsed) {
      return entryParsed.address === subject && entryParsed.chain === defaultChain;
    }
    return false;
  });
}

export function createAuth(store: Store, config: AuthConfig) {
  // Enforce one linked CAIP-10 account per (merchantId, chain) and unique account ownership.
  const seenMerchantChains = new Set<string>();
  const seenAccounts = new Set<AccountRef>();
  for (const entry of store.merchantAccounts) {
    const ref = toAccountRef(entry.account, config.defaultChain);
    const { chain } = parseAccountRef(ref);
    const merchantChainKey = `${entry.merchantId}:${chain}`;
    if (seenMerchantChains.has(merchantChainKey)) {
      throw new Error(`Duplicate merchant account for ${entry.merchantId} on ${chain}`);
    }
    if (seenAccounts.has(ref)) {
      throw new Error(`Duplicate merchant link for account ${ref}`);
    }
    seenMerchantChains.add(merchantChainKey);
    seenAccounts.add(ref);
  }

  function resolveChain(requested?: string): ChainId {
    const chain = requested?.trim() || config.defaultChain;
    if (!isChainId(chain)) throw new ApiError(400, 'unsupported_chain', `Unknown chain: ${chain}`);
    try {
      config.chainRegistry.get(chain);
      return chain;
    } catch {
      throw new ApiError(400, 'unsupported_chain', `Chain not enabled: ${chain}`);
    }
  }

  /**
   * Compares the key's SHA-256 digest against every stored hash with timingSafeEqual and no early
   * exit, so the response time does not depend on which (or whether a) stored key matched.
   */
  function integratorForKey(key: string): Integrator | undefined {
    const digest = Buffer.from(hashApiKey(key), 'hex');
    let matchId: string | undefined;
    for (const { integratorId, keyHash } of store.integratorKeys) {
      const stored = Buffer.from(keyHash, 'hex');
      if (stored.length === digest.length && timingSafeEqual(stored, digest))
        matchId = integratorId;
    }
    return matchId ? store.integrators.get(matchId) : undefined;
  }

  async function merchantForToken(token: string): Promise<Extract<Actor, { kind: 'merchant' }>> {
    try {
      const { payload } = await jwtVerify(token, config.jwtSecret, { issuer: config.homeDomain });
      if (payload.role === MERCHANT_ROLE && typeof payload.sub === 'string') {
        const link = findMerchantLink(store.merchantAccounts, payload.sub, config.defaultChain);
        const merchant = store.merchants.find((m) => m.id === link?.merchantId);
        if (link && merchant) return { kind: 'merchant', merchant, account: payload.sub };
      }
    } catch {
      // Fall through to the uniform 401 below.
    }
    throw new ApiError(401, 'invalid_token', 'Invalid or expired merchant token');
  }

  const requireIntegrator = createMiddleware<AppEnv>(async (c, next) => {
    const key = c.req.header('x-api-key') ?? bearer(c);
    if (!key)
      throw new ApiError(
        401,
        'missing_api_key',
        'Provide an API key via Authorization: Bearer <key> or X-API-Key',
      );
    const integrator = integratorForKey(key);
    if (!integrator) throw new ApiError(401, 'invalid_api_key', 'Invalid API key');
    c.set('actor', { kind: 'integrator', integrator });
    await next();
  });

  const requireMerchant = createMiddleware<AppEnv>(async (c, next) => {
    const token = bearer(c);
    if (!token)
      throw new ApiError(
        401,
        'missing_token',
        'Provide a merchant token via Authorization: Bearer <token>',
      );
    c.set('actor', await merchantForToken(token));
    await next();
  });

  /** Accepts either an integrator API key or a merchant JWT (used by lifecycle events). */
  const requireActor = createMiddleware<AppEnv>(async (c, next) => {
    const apiKey = c.req.header('x-api-key');
    const token = bearer(c);
    const integrator = apiKey
      ? integratorForKey(apiKey)
      : token
        ? integratorForKey(token)
        : undefined;
    if (integrator) c.set('actor', { kind: 'integrator', integrator });
    else if (apiKey) throw new ApiError(401, 'invalid_api_key', 'Invalid API key');
    else if (token) c.set('actor', await merchantForToken(token));
    else
      throw new ApiError(
        401,
        'missing_credentials',
        'Provide an integrator API key or a merchant token',
      );
    await next();
  });

  const merchantAuthRoutes = new Hono<AppEnv>()
    .get('/challenge', async (c) => {
      const account = c.req.query('account') ?? '';
      const parsed = tryParseAccountRef(account);
      const requestedChain = c.req.query('chain');
      if (parsed && requestedChain && parsed.chain !== requestedChain) {
        throw new ApiError(400, 'invalid_account', 'Account chain does not match chain parameter');
      }
      const chain = resolveChain(requestedChain ?? parsed?.chain);
      const { walletAuth } = config.chainRegistry.get(chain);
      if (!walletAuth.isValidAccount(account))
        throw new ApiError(400, 'invalid_account', 'Invalid account');
      const challenge = await walletAuth.createChallenge(toAccountRef(account, chain));
      return c.json({
        transaction: challenge.message,
        chain: challenge.chain,
        account: challenge.account,
        expiresAt: challenge.expiresAt,
      });
    })
    .post('/token', async (c) => {
      const {
        transaction,
        chain: requestedChain,
        account: requestedAccount,
      } = await parseBody(
        c,
        z.object({
          transaction: z.string().min(1),
          chain: z.string().optional(),
          account: z.string().optional(),
        }),
      );
      const chain = resolveChain(requestedChain);
      const { walletAuth } = config.chainRegistry.get(chain);
      let account: AccountRef;
      try {
        account = await walletAuth.verifyChallenge({
          chain,
          signedMessage: transaction,
          ...(requestedAccount ? { account: toAccountRef(requestedAccount, chain) } : {}),
        });
      } catch {
        throw new ApiError(401, 'invalid_signature', 'Invalid or unsigned challenge');
      }
      // Checked only after the signature proves account ownership, so registration is not probeable.
      const link = findMerchantLink(store.merchantAccounts, account, config.defaultChain);
      if (!link)
        throw new ApiError(403, 'unknown_merchant', 'This account is not a registered merchant');
      const token = await new SignJWT({ role: MERCHANT_ROLE })
        .setProtectedHeader({ alg: 'HS256' })
        .setSubject(account)
        .setIssuer(config.homeDomain)
        .setIssuedAt()
        .setExpirationTime('24h')
        .sign(config.jwtSecret);
      return c.json({ token, account, merchantId: link.merchantId });
    });

  return { requireIntegrator, requireMerchant, requireActor, merchantAuthRoutes, resolveChain };
}
