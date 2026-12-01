import { createHash, createPublicKey, randomBytes, timingSafeEqual, verify } from 'node:crypto';
import { Hono, type Context } from 'hono';
import { createMiddleware } from 'hono/factory';
import { StrKey, WebAuth, type Keypair } from '@stellar/stellar-sdk';
import { SignJWT, jwtVerify, type CryptoKey, type KeyObject } from 'jose';
import { z } from 'zod';
import type { Integrator, Merchant } from '@kalea/shared';
import { ApiError, parseBody } from './errors.js';
import type { Store } from './store.js';

export type Actor =
  | { kind: 'integrator'; integrator: Integrator }
  | { kind: 'merchant'; merchant: Merchant; account: string };

export type AppEnv = { Variables: { actor: Actor } };

/** Privy access-token verification. Absent means the Privy login route is disabled. */
export interface PrivyConfig {
  appId: string;
  /** The app's ES256 verification (public) key from the Privy dashboard. Never the app secret. */
  verificationKey: CryptoKey | KeyObject;
}

export const PRIVY_ISSUER = 'privy.io';

export interface AuthConfig {
  /** Epoch milliseconds; injectable so tests control challenge expiry. */
  now?: () => number;
  privy?: PrivyConfig;
  serverKeypair: Keypair;
  networkPassphrase: string;
  homeDomain: string;
  jwtSecret: Uint8Array;
}

export const hashApiKey = (key: string): string =>
  createHash('sha256').update(key, 'utf8').digest('hex');

const bearer = (c: Context) => c.req.header('authorization')?.match(/^Bearer\s+(\S+)$/i)?.[1];

const MERCHANT_ROLE = 'merchant';

const B58 = '123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz';

/** Decodes a base58 string, or returns undefined when it has characters outside the alphabet. */
export function base58Decode(input: string): Uint8Array | undefined {
  let n = 0n;
  for (const ch of input) {
    const v = B58.indexOf(ch);
    if (v < 0) return undefined;
    n = n * 58n + BigInt(v);
  }
  const hex =
    n === 0n ? '' : n.toString(16).padStart(Math.ceil(n.toString(16).length / 2) * 2, '0');
  const zeros = input.length - input.replace(/^1+/, '').length;
  return Uint8Array.from([...new Array<number>(zeros).fill(0), ...Buffer.from(hex, 'hex')]);
}

/** A Solana account is a base58 string that decodes to a 32-byte ed25519 public key. */
export const isSolanaAccount = (account: string): boolean =>
  account.length >= 32 && account.length <= 44 && base58Decode(account)?.length === 32;

// DER prefix of an ed25519 SubjectPublicKeyInfo; the 32 raw key bytes follow.
const ED25519_SPKI_PREFIX = Buffer.from('302a300506032b6570032100', 'hex');

function verifyEd25519(account: string, message: string, signature: Buffer): boolean {
  try {
    const raw = base58Decode(account);
    if (raw?.length !== 32 || signature.length !== 64) return false;
    const key = createPublicKey({
      key: Buffer.concat([ED25519_SPKI_PREFIX, raw]),
      format: 'der',
      type: 'spki',
    });
    return verify(null, Buffer.from(message, 'utf8'), key, signature);
  } catch {
    return false;
  }
}

const SOLANA_CHALLENGE_TTL_MS = 5 * 60_000;
const MAX_PENDING_CHALLENGES = 10_000;

export function createAuth(store: Store, config: AuthConfig) {
  const serverAccount = config.serverKeypair.publicKey();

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
      const link = store.merchantAccounts.find((m) => m.account === payload.sub);
      const merchant = store.merchants.find((m) => m.id === link?.merchantId);
      if (payload.role === MERCHANT_ROLE && link && merchant)
        return { kind: 'merchant', merchant, account: link.account };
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

  /**
   * Verifies a Privy access token (ES256 only, issuer and audience pinned, expiry enforced) and returns the
   * Privy user DID. No network call and no app secret: the DID is the stable identity of the wallet owner.
   */
  async function privyUserOf(accessToken: string): Promise<string> {
    const privy = config.privy;
    if (!privy) throw new ApiError(404, 'privy_disabled', 'Privy login is not enabled');
    try {
      const { payload } = await jwtVerify(accessToken, privy.verificationKey, {
        algorithms: ['ES256'],
        issuer: PRIVY_ISSUER,
        audience: privy.appId,
        clockTolerance: 5,
      });
      if (typeof payload.sub === 'string' && payload.sub.startsWith('did:privy:'))
        return payload.sub;
    } catch {
      // Fall through to the uniform 401 below.
    }
    throw new ApiError(401, 'invalid_privy_token', 'Invalid or expired Privy access token');
  }

  async function issueMerchantToken(subject: string) {
    return new SignJWT({ role: MERCHANT_ROLE })
      .setProtectedHeader({ alg: 'HS256' })
      .setSubject(subject)
      .setIssuer(config.homeDomain)
      .setIssuedAt()
      .setExpirationTime('24h')
      .sign(config.jwtSecret);
  }

  // Sign-in with Solana (SIWS-style): single-use nonce, bound to one account, domain and chain, short expiry.
  const nowMs = () => config.now?.() ?? Date.now();
  const pendingSolana = new Map<string, { account: string; message: string; expiresAt: number }>();

  function solanaMessage(account: string, nonce: string, issuedAt: number): string {
    return [
      `${config.homeDomain} wants you to sign in with your Solana account:`,
      account,
      '',
      'Sign in to Kalea as a merchant. This does not authorize any transaction.',
      '',
      `Chain ID: solana:devnet`,
      `Nonce: ${nonce}`,
      `Issued At: ${new Date(issuedAt).toISOString()}`,
      `Expiration Time: ${new Date(issuedAt + SOLANA_CHALLENGE_TTL_MS).toISOString()}`,
    ].join('\n');
  }

  // SEP-10 style: the server issues a challenge tx, the merchant's wallet signs it, the server returns a JWT.
  const merchantAuthRoutes = new Hono<AppEnv>()
    .get('/challenge', (c) => {
      const account = c.req.query('account') ?? '';
      if (!StrKey.isValidEd25519PublicKey(account))
        throw new ApiError(400, 'invalid_account', 'Invalid Stellar account');
      const transaction = WebAuth.buildChallengeTx(
        config.serverKeypair,
        account,
        config.homeDomain,
        300,
        config.networkPassphrase,
        config.homeDomain,
      );
      return c.json({ transaction, networkPassphrase: config.networkPassphrase });
    })
    .post('/token', async (c) => {
      const { transaction } = await parseBody(c, z.object({ transaction: z.string().min(1) }));
      let account: string;
      try {
        account = WebAuth.readChallengeTx(
          transaction,
          serverAccount,
          config.networkPassphrase,
          config.homeDomain,
          config.homeDomain,
        ).clientAccountID;
        WebAuth.verifyChallengeTxSigners(
          transaction,
          serverAccount,
          config.networkPassphrase,
          [account],
          config.homeDomain,
          config.homeDomain,
        );
      } catch {
        throw new ApiError(401, 'invalid_signature', 'Invalid or unsigned challenge');
      }
      // Checked only after the signature proves account ownership, so registration is not probeable.
      const link = store.merchantAccounts.find((m) => m.account === account);
      if (!link)
        throw new ApiError(
          403,
          'unknown_merchant',
          'This Stellar account is not a registered merchant',
        );
      const token = await issueMerchantToken(account);
      return c.json({ token, account, merchantId: link.merchantId });
    })
    // Privy social login: exchanges a verified Privy access token for the same merchant JWT as SEP-10.
    .post('/privy', async (c) => {
      const { accessToken } = await parseBody(
        c,
        z.object({ accessToken: z.string().min(1).max(4096) }),
      );
      const did = await privyUserOf(accessToken);
      // Checked only after the token is verified, so registration is not probeable.
      const link = store.merchantAccounts.find((m) => m.account === did);
      if (!link)
        throw new ApiError(403, 'unknown_merchant', 'This Privy user is not a registered merchant');
      const token = await issueMerchantToken(did);
      return c.json({ token, account: did, merchantId: link.merchantId });
    });

  merchantAuthRoutes
    .get('/solana/challenge', (c) => {
      const account = c.req.query('account') ?? '';
      if (!isSolanaAccount(account))
        throw new ApiError(400, 'invalid_account', 'Invalid Solana account');
      const now = nowMs();
      for (const [nonce, p] of pendingSolana) if (p.expiresAt <= now) pendingSolana.delete(nonce);
      if (pendingSolana.size >= MAX_PENDING_CHALLENGES)
        throw new ApiError(503, 'busy', 'Too many pending sign-ins, try again shortly');
      const nonce = randomBytes(16).toString('hex');
      const message = solanaMessage(account, nonce, now);
      pendingSolana.set(nonce, { account, message, expiresAt: now + SOLANA_CHALLENGE_TTL_MS });
      return c.json({ message, nonce });
    })
    .post('/solana/token', async (c) => {
      const { nonce, signature } = await parseBody(
        c,
        z.object({
          nonce: z.string().regex(/^[0-9a-f]{32}$/),
          signature: z.string().min(1).max(200),
        }),
      );
      // Single use: consumed whether or not the signature is valid, so a challenge cannot be brute-forced.
      const pending = pendingSolana.get(nonce);
      pendingSolana.delete(nonce);
      // The signed text is the one the server stored, never text supplied by the client.
      if (
        !pending ||
        pending.expiresAt <= nowMs() ||
        !verifyEd25519(pending.account, pending.message, Buffer.from(signature, 'base64'))
      )
        throw new ApiError(401, 'invalid_signature', 'Invalid, expired or unsigned challenge');
      const link = store.merchantAccounts.find((m) => m.account === pending.account);
      if (!link)
        throw new ApiError(
          403,
          'unknown_merchant',
          'This Solana account is not a registered merchant',
        );
      const token = await issueMerchantToken(pending.account);
      return c.json({ token, account: pending.account, merchantId: link.merchantId });
    });

  return { requireIntegrator, requireMerchant, requireActor, merchantAuthRoutes };
}
