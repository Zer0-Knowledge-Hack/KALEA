import {
  createHash,
  createHmac,
  createPublicKey,
  randomBytes,
  timingSafeEqual,
  verify,
} from 'node:crypto';
import { Hono, type Context } from 'hono';
import { createMiddleware } from 'hono/factory';
import { SignJWT, jwtVerify, type CryptoKey, type KeyObject } from 'jose';
import { z } from 'zod';
import { STELLAR_NETWORK_PASSPHRASE } from '@kalea/chain-stellar';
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
import type { MerchantAccount, Persistence } from './persistence/port.js';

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
  chainRegistry: ChainRegistry;
  /** The configured account links, checked for conflicts at startup. */
  merchantAccounts: readonly MerchantAccount[];
  defaultChain: ChainId;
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
// <account>.<issuedAt ms>.<nonce hex>.<HMAC hex>: everything the server needs travels inside the challenge.
const SOLANA_CHALLENGE_PATTERN =
  /^([1-9A-HJ-NP-Za-km-z]{32,44})\.(\d{10,15})\.([0-9a-f]{32})\.([0-9a-f]{64})$/;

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

const PRIVY_DID_PREFIX = 'did:privy:';
/** Raw Solana wallets (#51) are matched by exact address and live outside the Stellar default chain. */
const RAW_SOLANA_CHAIN = 'solana:raw';

/** The chain an entry of the merchant account links belongs to; undefined for Privy ids, which have none. */
function chainOfEntry(account: string, defaultChain: ChainId): string | undefined {
  if (account.startsWith(PRIVY_DID_PREFIX)) return undefined;
  const parsed = tryParseAccountRef(account);
  if (parsed) return parsed.chain;
  if (isSolanaAccount(account)) return RAW_SOLANA_CHAIN;
  return defaultChain;
}

/** Normalizes legacy raw Stellar entries to their CAIP-10 form; every other kind is compared verbatim. */
function accountOwnershipKey(account: string, defaultChain: ChainId): string {
  return chainOfEntry(account, defaultChain) === defaultChain
    ? toAccountRef(account, defaultChain)
    : account;
}

/**
 * Matches a JWT subject or verified account against the merchant account links. Stellar subjects are
 * CAIP-10 (`<chain>:<address>`), though the configured entry may be a raw address. Privy DIDs and raw
 * Solana wallets are their own subject form.
 */
function findMerchantLink(
  accounts: readonly MerchantAccount[],
  subject: string,
  defaultChain: ChainId,
): MerchantAccount | undefined {
  const subParsed = tryParseAccountRef(subject);
  if (!subParsed && !subject.startsWith(PRIVY_DID_PREFIX) && !isSolanaAccount(subject))
    return undefined;
  return accounts.find((m) => {
    if (m.account === subject) return true;
    if (!subParsed || tryParseAccountRef(m.account)) return false;
    return subParsed.address === m.account && subParsed.chain === defaultChain;
  });
}

/** The account linked to a merchant on `chain`. Privy ids and raw Solana wallets name no network, so they never match. */
export function merchantAccountOn(
  accounts: readonly MerchantAccount[],
  merchantId: string,
  chain: ChainId,
  defaultChain: ChainId,
): AccountRef | undefined {
  const link = accounts.find(
    (a) => a.merchantId === merchantId && chainOfEntry(a.account, defaultChain) === chain,
  );
  return link && toAccountRef(link.account, chain);
}

/**
 * One linked account per (merchantId, chain) and unique account ownership. The kind of entry is detected first:
 * Privy DIDs are not on any chain and raw Solana wallets are not on the default chain, so neither may be turned
 * into a default-chain ref.
 */
export function assertMerchantLinks(accounts: readonly MerchantAccount[], defaultChain: ChainId) {
  const seenMerchantChains = new Set<string>();
  const seenAccounts = new Set<string>();
  for (const entry of accounts) {
    const key = accountOwnershipKey(entry.account, defaultChain);
    if (seenAccounts.has(key)) {
      throw new Error(`Duplicate merchant link for account ${entry.account}`);
    }
    seenAccounts.add(key);
    const chain = chainOfEntry(entry.account, defaultChain);
    if (!chain) continue; // Privy ids sit outside the one-account-per-chain rule.
    const merchantChainKey = `${entry.merchantId}:${chain}`;
    if (seenMerchantChains.has(merchantChainKey)) {
      throw new Error(`Duplicate merchant account for ${entry.merchantId} on ${chain}`);
    }
    seenMerchantChains.add(merchantChainKey);
  }
}

export function createAuth(persistence: Persistence, config: AuthConfig) {
  assertMerchantLinks(config.merchantAccounts, config.defaultChain);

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
  async function integratorForKey(key: string): Promise<Integrator | undefined> {
    const digest = Buffer.from(hashApiKey(key), 'hex');
    let matchId: string | undefined;
    for (const { integratorId, keyHash } of await persistence.integrators.keys()) {
      const stored = Buffer.from(keyHash, 'hex');
      if (stored.length === digest.length && timingSafeEqual(stored, digest))
        matchId = integratorId;
    }
    return matchId ? persistence.integrators.get(matchId) : undefined;
  }

  async function merchantForToken(token: string): Promise<Extract<Actor, { kind: 'merchant' }>> {
    let subject: string | undefined;
    try {
      const { payload } = await jwtVerify(token, config.jwtSecret, { issuer: config.homeDomain });
      if (payload.role === MERCHANT_ROLE) subject = payload.sub;
    } catch {
      // Fall through to the uniform 401 below.
    }
    // Outside the try: a storage failure is a server error, not a bad token.
    if (subject !== undefined) {
      const accounts = await persistence.merchants.accounts();
      const link = findMerchantLink(accounts, subject, config.defaultChain);
      const merchant = (await persistence.merchants.list()).find((m) => m.id === link?.merchantId);
      if (link && merchant) return { kind: 'merchant', merchant, account: subject };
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
    const integrator = await integratorForKey(key);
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
      ? await integratorForKey(apiKey)
      : token
        ? await integratorForKey(token)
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

  // Sign-in with Solana (SIWS-style): bound to one account, domain and chain, short expiry, single use.
  // Challenges are stateless (HMAC-signed), so unanswered challenges cost the server nothing and a flood of
  // them cannot lock anyone out. Only a nonce that actually produced a session is remembered until it expires.
  const nowMs = () => config.now?.() ?? Date.now();
  const challengeKey = createHmac('sha256', config.jwtSecret)
    .update('kalea:solana-challenge:v1')
    .digest();
  const usedSolanaNonces = new Map<string, number>();

  const challengeMac = (account: string, issuedAt: string, nonce: string) =>
    createHmac('sha256', challengeKey).update(`${account}.${issuedAt}.${nonce}`).digest('hex');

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
      // Freighter signs on whatever network the wallet is set to unless it is told the API's passphrase.
      const networkPassphrase =
        chain in STELLAR_NETWORK_PASSPHRASE
          ? STELLAR_NETWORK_PASSPHRASE[chain as keyof typeof STELLAR_NETWORK_PASSPHRASE]
          : undefined;
      return c.json({
        transaction: challenge.message,
        ...(networkPassphrase ? { networkPassphrase } : {}),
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
      const link = findMerchantLink(
        await persistence.merchants.accounts(),
        account,
        config.defaultChain,
      );
      if (!link)
        throw new ApiError(403, 'unknown_merchant', 'This account is not a registered merchant');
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
      const link = (await persistence.merchants.accounts()).find((m) => m.account === did);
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
      const issuedAt = nowMs();
      const nonce = randomBytes(16).toString('hex');
      const challenge = `${account}.${issuedAt}.${nonce}.${challengeMac(account, String(issuedAt), nonce)}`;
      return c.json({ message: solanaMessage(account, nonce, issuedAt), challenge });
    })
    .post('/solana/token', async (c) => {
      const { challenge, signature } = await parseBody(
        c,
        z.object({
          challenge: z.string().max(200).regex(SOLANA_CHALLENGE_PATTERN),
          signature: z.string().min(1).max(200),
        }),
      );
      const [, account = '', issuedAtText = '', nonce = '', mac = ''] =
        SOLANA_CHALLENGE_PATTERN.exec(challenge) ?? [];
      const issuedAt = Number(issuedAtText);
      // Loaded before the nonce check: nothing may await between that check and recording the nonce.
      const accounts = await persistence.merchants.accounts();
      const now = nowMs();
      const expected = Buffer.from(challengeMac(account, issuedAtText, nonce), 'hex');
      const given = Buffer.from(mac, 'hex');
      // The signed text is rebuilt from the MAC-protected fields, never taken from the client.
      if (
        given.length !== expected.length ||
        !timingSafeEqual(given, expected) ||
        issuedAt > now ||
        issuedAt + SOLANA_CHALLENGE_TTL_MS <= now ||
        usedSolanaNonces.has(nonce) ||
        !verifyEd25519(
          account,
          solanaMessage(account, nonce, issuedAt),
          Buffer.from(signature, 'base64'),
        )
      )
        throw new ApiError(401, 'invalid_signature', 'Invalid, expired or unsigned challenge');
      const link = accounts.find((m) => m.account === account);
      if (!link)
        throw new ApiError(
          403,
          'unknown_merchant',
          'This Solana account is not a registered merchant',
        );
      // Remember the nonce only now, and synchronously with the check above, so two concurrent requests with
      // the same challenge cannot both succeed and an attacker's unregistered keys never grow this map.
      for (const [used, expiresAt] of usedSolanaNonces)
        if (expiresAt <= now) usedSolanaNonces.delete(used);
      usedSolanaNonces.set(nonce, issuedAt + SOLANA_CHALLENGE_TTL_MS);
      const token = await issueMerchantToken(account);
      return c.json({ token, account, merchantId: link.merchantId });
    });

  return { requireIntegrator, requireMerchant, requireActor, merchantAuthRoutes, resolveChain };
}
