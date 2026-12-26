import { importSPKI } from 'jose';
import { createStellarAdapter, type StellarChainId } from '@kalea/chain-stellar';
import { createChainRegistry, type ChainAdapter } from '@kalea/settlement';
import { isChainId, type ChainId } from '@kalea/shared';
import { hashApiKey, isSolanaAccount } from './auth.js';
import type { IntegratorKey, MerchantAccount } from './persistence/port.js';

const network = process.env.STELLAR_NETWORK === 'public' ? 'public' : 'testnet';
const defaultStellarChain: StellarChainId =
  network === 'public' ? 'stellar:pubnet' : 'stellar:testnet';

/** Parses comma-separated `id:value` pairs, failing fast on malformed entries. */
function pairs(name: string, check: (value: string) => boolean): [string, string][] {
  return (process.env[name] ?? '')
    .split(',')
    .map((entry) => entry.trim())
    .filter(Boolean)
    .map((entry) => {
      const sep = entry.indexOf(':');
      const id = sep > 0 ? entry.slice(0, sep) : '';
      // Never echo the value: it may be a secret.
      if (!id || !check(entry.slice(sep + 1)))
        throw new Error(`${name}: malformed entry "${id || '?'}"`);
      return [id, entry.slice(sep + 1)];
    });
}

function parseChains(raw: string | undefined, fallback: ChainId): ChainId[] {
  if (!raw?.trim()) return [fallback];
  return raw
    .split(',')
    .map((entry) => entry.trim())
    .filter(Boolean)
    .map((entry) => {
      if (!isChainId(entry)) throw new Error(`KALEA_CHAINS: unknown chain "${entry}"`);
      return entry;
    });
}

function buildAdapters(chains: ChainId[], homeDomain: string): ChainAdapter[] {
  return chains.map((chain) => {
    if (chain === 'stellar:testnet' || chain === 'stellar:pubnet') {
      return createStellarAdapter({
        chain,
        serverSecret: process.env.SERVER_SIGNING_SECRET,
        homeDomain,
      });
    }
    throw new Error(`KALEA_CHAINS: no adapter registered for "${chain}"`);
  });
}

const MIN_API_KEY_LENGTH = 24;
export const isPrivyDid = (value: string) => /^did:privy:[A-Za-z0-9]+$/.test(value);
const databaseUrl = process.env.DATABASE_URL?.trim() || undefined;

/** Demo data is on for the in-memory default and off with a database, unless SEED_DEMO_DATA says otherwise. */
function demoData(): boolean {
  const raw = process.env.SEED_DEMO_DATA?.trim();
  if (!raw) return !databaseUrl;
  if (raw !== 'true' && raw !== 'false') throw new Error('SEED_DEMO_DATA must be true or false');
  return raw === 'true';
}
const homeDomain = process.env.HOME_DOMAIN ?? 'localhost';
const enabledChains = parseChains(process.env.KALEA_CHAINS, defaultStellarChain);
const chainRegistry = createChainRegistry(buildAdapters(enabledChains, homeDomain));

const privyAppId = process.env.PRIVY_APP_ID?.trim();
// PEM (SPKI) public key; literal "\n" escapes are allowed so it fits on one .env line. Both values are required together.
const privyKeyPem = process.env.PRIVY_VERIFICATION_KEY?.replaceAll('\\n', '\n').trim();
if (Boolean(privyAppId) !== Boolean(privyKeyPem))
  throw new Error('PRIVY_APP_ID and PRIVY_VERIFICATION_KEY must be set together');
const privy =
  privyAppId && privyKeyPem
    ? { appId: privyAppId, verificationKey: await importSPKI(privyKeyPem, 'ES256') }
    : undefined;

/** Live USDC reference rates from CoinGecko; null (demo rates only) when no key is set. */
function coingeckoConfig() {
  const apiKey = process.env.COINGECKO_API_KEY?.trim();
  if (!apiKey) return null;
  const plan = (process.env.COINGECKO_API_PLAN ?? '').trim().toLowerCase() || 'demo';
  if (plan !== 'demo' && plan !== 'pro')
    throw new Error('COINGECKO_API_PLAN: expected "demo" or "pro"');
  return { apiKey, plan } as const;
}

/** Reflector cross-check of live reference rates; null (no cross-check) unless REFLECTOR_NETWORK is set. */
function reflectorConfig() {
  const network = (process.env.REFLECTOR_NETWORK ?? '').trim().toLowerCase();
  if (!network) return null;
  if (network !== 'testnet') throw new Error('REFLECTOR_NETWORK: expected "testnet"');
  const rpcUrl = process.env.REFLECTOR_RPC_URL?.trim() || 'https://soroban-testnet.stellar.org';
  const raw = process.env.REFLECTOR_MAX_DIVERGENCE?.trim();
  const maxDivergence = raw ? Number(raw) : 0.02;
  if (!(maxDivergence > 0 && maxDivergence < 1))
    throw new Error(
      'REFLECTOR_MAX_DIVERGENCE: expected a number between 0 and 1, for example 0.02',
    );
  return { rpcUrl, maxDivergence };
}

/** Number of reverse proxies in front of the API (TRUST_PROXY). 0 means X-Forwarded-For is ignored. */
function trustedProxies(): number {
  const raw = process.env.TRUST_PROXY?.trim();
  if (!raw) return 0;
  const n = Number(raw);
  if (!Number.isInteger(n) || n < 0 || n > 10)
    throw new Error(
      'TRUST_PROXY: expected the number of reverse proxies in front of the API (0-10)',
    );
  return n;
}

export const DEFAULT_LOCK_TIMEOUT_SECONDS = 300;
export const DEFAULT_PAYMENT_TIMEOUT_SECONDS = 300;
export const DEFAULT_CONFIRMATION_TIMEOUT_SECONDS = 900;

/** Parses a positive integer env var (in seconds), failing fast on malformed values. */
export function positiveIntEnv(name: string, raw: string | undefined, fallback: number): number {
  const trimmed = raw?.trim();
  if (!trimmed) return fallback;
  const n = Number(trimmed);
  if (!/^\d+$/.test(trimmed) || !Number.isSafeInteger(n) || n <= 0)
    throw new Error(`${name}: expected a positive integer (seconds)`);
  return n;
}

const MIN_JWT_SECRET_LENGTH = 32;

/**
 * Signs merchant sessions and derives the Solana challenge MAC key, so a short secret lets anyone holding one
 * token guess it offline and forge sessions. A set value must be long; an unset (or blank) one is only allowed
 * outside production, where it is random per process and sessions end on restart.
 */
function jwtSecret(): string {
  const secret = process.env.JWT_SECRET?.trim();
  if (!secret) {
    if (process.env.NODE_ENV === 'production')
      throw new Error(
        `JWT_SECRET is required in production (at least ${MIN_JWT_SECRET_LENGTH} characters)`,
      );
    return crypto.randomUUID() + crypto.randomUUID();
  }
  if (secret.length < MIN_JWT_SECRET_LENGTH)
    throw new Error(`JWT_SECRET must be at least ${MIN_JWT_SECRET_LENGTH} characters`);
  return secret;
}

export const env = {
  privy,
  trustedProxies: trustedProxies(),
  port: Number(process.env.PORT ?? 8787),
  webOrigin: process.env.WEB_ORIGIN ?? 'http://localhost:3000',
  homeDomain,
  stellarNetwork: network,
  defaultChain: enabledChains[0],
  chainRegistry,
  // Dev fallback rotates on restart; set JWT_SECRET in .env for stable sessions.
  jwtSecret: new TextEncoder().encode(jwtSecret()),
  /** Raw keys are hashed here and never kept in memory. Unset means no integrator can authenticate. */
  integratorKeys: pairs('INTEGRATOR_API_KEYS', (key) => key.length >= MIN_API_KEY_LENGTH).map(
    ([integratorId, key]): IntegratorKey => ({ integratorId, keyHash: hashApiKey(key) }),
  ),
  merchantAccounts: pairs('MERCHANT_ACCOUNTS', (account) =>
    chainRegistry
      .chains()
      .some((chain) => chainRegistry.get(chain).walletAuth.isValidAccount(account)),
  )
    .map(([merchantId, account]): MerchantAccount => ({ merchantId, account }))
    // Privy users are linked by their DID (did:privy:...), the stable id inside the verified access token.
    .concat(
      pairs('MERCHANT_PRIVY_USERS', isPrivyDid).map(([merchantId, account]): MerchantAccount => ({
        merchantId,
        account,
      })),
    )
    // Solana wallets (base58 ed25519 public keys) signing in with a message, no third party involved.
    .concat(
      pairs('MERCHANT_SOLANA_ACCOUNTS', isSolanaAccount).map(
        ([merchantId, account]): MerchantAccount => ({ merchantId, account }),
      ),
    ),
  /** PostgreSQL connection string. Unset keeps state in memory, which a restart loses. */
  databaseUrl,
  demoData: demoData(),
  coingecko: coingeckoConfig(),
  reflector: reflectorConfig(),
  /** Global order timeout thresholds (seconds). Defaults are for testnet pilot. */
  timeouts: {
    lockTimeoutSeconds: positiveIntEnv(
      'LOCK_TIMEOUT_SECONDS',
      process.env.LOCK_TIMEOUT_SECONDS,
      DEFAULT_LOCK_TIMEOUT_SECONDS,
    ),
    paymentTimeoutSeconds: positiveIntEnv(
      'PAYMENT_TIMEOUT_SECONDS',
      process.env.PAYMENT_TIMEOUT_SECONDS,
      DEFAULT_PAYMENT_TIMEOUT_SECONDS,
    ),
    confirmationTimeoutSeconds: positiveIntEnv(
      'CONFIRMATION_TIMEOUT_SECONDS',
      process.env.CONFIRMATION_TIMEOUT_SECONDS,
      DEFAULT_CONFIRMATION_TIMEOUT_SECONDS,
    ),
  },
};
