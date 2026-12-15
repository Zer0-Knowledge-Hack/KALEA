import { createStellarAdapter, type StellarChainId } from '@kalea/chain-stellar';
import { createChainRegistry, type ChainAdapter } from '@kalea/settlement';
import { isChainId, type ChainId } from '@kalea/shared';
import { hashApiKey } from './auth.js';
import type { IntegratorKey, MerchantAccount } from './store.js';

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
const homeDomain = process.env.HOME_DOMAIN ?? 'localhost';
const enabledChains = parseChains(process.env.KALEA_CHAINS, defaultStellarChain);
const chainRegistry = createChainRegistry(buildAdapters(enabledChains, homeDomain));

/** Live USDC reference rates from CoinGecko; null (demo rates only) when no key is set. */
function coingeckoConfig() {
  const apiKey = process.env.COINGECKO_API_KEY?.trim();
  if (!apiKey) return null;
  const plan = (process.env.COINGECKO_API_PLAN ?? '').trim().toLowerCase() || 'demo';
  if (plan !== 'demo' && plan !== 'pro')
    throw new Error('COINGECKO_API_PLAN: expected "demo" or "pro"');
  return { apiKey, plan } as const;
}

export const env = {
  port: Number(process.env.PORT ?? 8787),
  webOrigin: process.env.WEB_ORIGIN ?? 'http://localhost:3000',
  homeDomain,
  stellarNetwork: network,
  defaultChain: enabledChains[0],
  chainRegistry,
  // Dev fallback rotates on restart; set JWT_SECRET in .env for stable sessions.
  jwtSecret: new TextEncoder().encode(
    process.env.JWT_SECRET ?? crypto.randomUUID() + crypto.randomUUID(),
  ),
  /** Raw keys are hashed here and never kept in memory. Unset means no integrator can authenticate. */
  integratorKeys: pairs('INTEGRATOR_API_KEYS', (key) => key.length >= MIN_API_KEY_LENGTH).map(
    ([integratorId, key]): IntegratorKey => ({ integratorId, keyHash: hashApiKey(key) }),
  ),
  merchantAccounts: pairs('MERCHANT_ACCOUNTS', (account) =>
    chainRegistry
      .chains()
      .some((chain) => chainRegistry.get(chain).walletAuth.isValidAccount(account)),
  ).map(([merchantId, account]): MerchantAccount => ({ merchantId, account })),
  coingecko: coingeckoConfig(),
};
