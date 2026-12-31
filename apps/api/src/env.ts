import { importSPKI } from 'jose';
import { createStellarAdapter, stellarAccountOf, type StellarChainId } from '@kalea/chain-stellar';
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

function flag(name: string): boolean | undefined {
  const raw = process.env[name]?.trim();
  if (!raw) return undefined;
  if (raw !== 'true' && raw !== 'false') throw new Error(`${name} must be true or false`);
  return raw === 'true';
}

/** Demo data is on for the in-memory default and off with a database, unless SEED_DEMO_DATA says otherwise. */
const demoData = (): boolean => flag('SEED_DEMO_DATA') ?? !databaseUrl;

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
  const rpcUrl = process.env.REFLECTOR_RPC_URL?.trim() || PUBLIC_TESTNET_RPC;
  const raw = process.env.REFLECTOR_MAX_DIVERGENCE?.trim();
  const maxDivergence = raw ? Number(raw) : 0.02;
  if (!(maxDivergence > 0 && maxDivergence < 1))
    throw new Error(
      'REFLECTOR_MAX_DIVERGENCE: expected a number between 0 and 1, for example 0.02',
    );
  return { rpcUrl, maxDivergence };
}

const PUBLIC_TESTNET_RPC = 'https://soroban-testnet.stellar.org';

/** The Stellar escrow whose events move the orders; null (no watcher) unless ESCROW_CONTRACT_ID is set. */
function escrowConfig() {
  const contractId = process.env.ESCROW_CONTRACT_ID?.trim();
  if (!contractId) return null;
  if (!/^C[A-Z2-7]{55}$/.test(contractId))
    throw new Error('ESCROW_CONTRACT_ID: expected a Stellar contract address (C...)');
  const [chain, ...others] = enabledChains.filter(
    (id): id is StellarChainId => id === 'stellar:testnet' || id === 'stellar:pubnet',
  );
  if (!chain || others.length > 0)
    throw new Error('ESCROW_CONTRACT_ID needs exactly one Stellar network in KALEA_CHAINS');
  const rpcUrl =
    process.env.STELLAR_RPC_URL?.trim() ||
    (chain === 'stellar:testnet' ? PUBLIC_TESTNET_RPC : undefined);
  if (!rpcUrl) throw new Error('STELLAR_RPC_URL is required on stellar:pubnet');
  return { chain, contractId, rpcUrl };
}

/**
 * The account that pays the network fees of every order action; null (nothing is submitted) unless
 * FEE_SPONSOR_SECRET is set. The value is never part of an error message.
 */
function feeSponsorSecret(): string | null {
  const secret = process.env.FEE_SPONSOR_SECRET?.trim();
  if (!secret) return null;
  try {
    // It checks the checksum too; the network does not matter here.
    stellarAccountOf('stellar:testnet', secret);
  } catch {
    throw new Error('FEE_SPONSOR_SECRET: expected a Stellar secret key (S...)');
  }
  if (!process.env.ESCROW_CONTRACT_ID?.trim())
    throw new Error('FEE_SPONSOR_SECRET needs ESCROW_CONTRACT_ID');
  return secret;
}

/** Minimum native XLM balance expected on the fee sponsor account before warning (default 20). */
function feeSponsorMinXlm(): number {
  const raw = process.env.FEE_SPONSOR_MIN_XLM?.trim();
  if (!raw) return 20;
  const n = Number(raw);
  if (!Number.isFinite(n) || n <= 0)
    throw new Error('FEE_SPONSOR_MIN_XLM: expected a positive number');
  return n;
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

/** A timeout in seconds, from 60 seconds to 7 days: the bounds both escrow contracts accept. */
function timeoutSecs(name: string, fallback: number): number {
  const raw = process.env[name]?.trim();
  if (!raw) return fallback;
  const n = Number(raw);
  if (!Number.isInteger(n) || n < 60 || n > 604_800)
    throw new Error(`${name}: expected a whole number of seconds from 60 to 604800`);
  return n;
}

/** How long an order waits for its escrow. Where the API sends the lock, its owner gets a minute to sign it. */
function lockTimeoutSecs(settles: boolean): number {
  const secs = timeoutSecs('LOCK_TIMEOUT_SECS', 5 * 60);
  if (settles && secs < 120)
    throw new Error('LOCK_TIMEOUT_SECS: expected at least 120 with FEE_SPONSOR_SECRET');
  return secs;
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

const sponsorSecret = feeSponsorSecret();

export const env = {
  privy,
  trustedProxies: trustedProxies(),
  port: Number(process.env.PORT ?? 8787),
  webOrigin: process.env.WEB_ORIGIN ?? 'http://localhost:3000',
  homeDomain,
  stellarNetwork: network,
  defaultChain: enabledChains[0],
  chainRegistry,
  lockTimeoutSecs: lockTimeoutSecs(sponsorSecret !== null),
  paymentTimeoutSecs: timeoutSecs('PAYMENT_TIMEOUT_SECS', 5 * 60),
  confirmationTimeoutSecs: timeoutSecs('CONFIRMATION_TIMEOUT_SECS', 15 * 60),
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
  /** Live free-market rates from Yadio, which needs no key. Off unless YADIO_RATES is true. */
  yadio: flag('YADIO_RATES') ?? false,
  reflector: reflectorConfig(),
  escrow: escrowConfig(),
  feeSponsorSecret: sponsorSecret,
  feeSponsorMinXlm: feeSponsorMinXlm(),
};
