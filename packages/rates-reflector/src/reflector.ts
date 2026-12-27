import {
  Account,
  BASE_FEE,
  Contract,
  Keypair,
  TransactionBuilder,
  rpc,
  scValToNative,
  xdr,
} from '@stellar/stellar-sdk';

/**
 * Reflector price oracles (https://reflector.network) publish SEP-40 feeds on Soroban. Kalea reads two
 * feeds quoted in USD: the foreign-exchange oracle (one unit of a fiat currency in USD) and the crypto oracle
 * (one USDC in USD). Their ratio is the local currency per 1 USDC, the unit Kalea prices corridors in.
 */

/** Both oracles publish prices with 14 decimals; `decimals()` never changes on a live oracle. */
export const REFLECTOR_DECIMALS = 14;

/**
 * Fiat currencies the Reflector FX oracle publishes. BRL and MXN are cross-checked today; ARS is published too,
 * ready for when a corridor prices it from a live source.
 */
export const REFLECTOR_CURRENCIES: ReadonlySet<string> = new Set(['BRL', 'MXN', 'ARS']);

/** Testnet oracles, from https://orchestrator-testnet.reflector.network/config. */
export const REFLECTOR_TESTNET = {
  rpcUrl: 'https://soroban-testnet.stellar.org',
  networkPassphrase: 'Test SDF Network ; September 2015',
  fxOracle: 'CCSSOHTBL3LEWUCBBEB5NJFC2OKFRC74OWEIJIZLRJBGAAU4VMU5NV4W',
  cryptoOracle: 'CCYOZJCOPG34LLQQ7N24YXBM7LL62R7ONMZ3G6WZAAYPB5OYKOMJRN63',
} as const;

/** One `PriceData` record: price with `REFLECTOR_DECIMALS` decimals, Unix time in seconds. */
export interface PricePoint {
  price: bigint;
  timestamp: number;
}

/** Reads `lastprice(Asset::Other(symbol))` from one oracle contract; null when the oracle has no price. */
export type LastPrice = (oracle: string, symbol: string) => Promise<PricePoint | null>;

export interface ReflectorRate {
  /** Local currency units per 1 USDC. */
  midRate: number;
  /** ISO 8601 time of the older of the two feeds. */
  asOf: string;
}

/** Chain-neutral view the API depends on; it never sees Soroban types. */
export interface ReflectorReader {
  get(currency: string): Promise<ReflectorRate | null>;
}

export interface ReflectorOptions {
  fxOracle: string;
  cryptoOracle: string;
  lastPrice: LastPrice;
  /**
   * How long a reading is reused, in milliseconds. Default 60 s (the oracles update every 5 minutes). A failed or
   * stale read is cached too, so a down RPC is retried at most once per TTL.
   */
  ttlMs?: number;
  /** A feed older than this is not used, in milliseconds. Default 15 minutes, three missed updates. */
  maxAgeMs?: number;
  /** Longest wait for one reading, in milliseconds. Default 3 s, like the CoinGecko adapter. */
  timeoutMs?: number;
  now?: () => number;
  onError?: (error: unknown) => void;
}

const DEFAULT_TTL_MS = 60_000;
const DEFAULT_MAX_AGE_MS = 15 * 60_000;
const DEFAULT_TIMEOUT_MS = 3_000;

/** Decodes the `Option<PriceData>` returned by `lastprice`; null for `None` or a non-positive price. */
export function decodePricePoint(value: xdr.ScVal | undefined): PricePoint | null {
  if (!value) return null;
  const native = scValToNative(value) as { price?: unknown; timestamp?: unknown } | null;
  if (!native || typeof native.price !== 'bigint' || typeof native.timestamp !== 'bigint')
    return null;
  if (native.price <= 0n) return null;
  return { price: native.price, timestamp: Number(native.timestamp) };
}

/**
 * `LastPrice` over Soroban RPC. Each read is a simulation of an unsigned transaction from a throwaway source
 * account, so reading needs no funded account, no signature and no fee.
 */
export function sorobanLastPrice(options: {
  rpcUrl: string;
  networkPassphrase: string;
  timeoutMs?: number;
}): LastPrice {
  const server = new rpc.Server(options.rpcUrl, {
    allowHttp: options.rpcUrl.startsWith('http://'),
    timeout: options.timeoutMs ?? DEFAULT_TIMEOUT_MS,
  });
  return async (oracle, symbol) => {
    // Made per read: Workers forbid generating random values while the module loads.
    const source = new Account(Keypair.random().publicKey(), '0');
    const asset = xdr.ScVal.scvVec([xdr.ScVal.scvSymbol('Other'), xdr.ScVal.scvSymbol(symbol)]);
    const tx = new TransactionBuilder(source, {
      fee: BASE_FEE,
      networkPassphrase: options.networkPassphrase,
    })
      .addOperation(new Contract(oracle).call('lastprice', asset))
      .setTimeout(30)
      .build();
    const result = await server.simulateTransaction(tx);
    if (rpc.Api.isSimulationError(result)) throw new Error(`Reflector ${symbol}: ${result.error}`);
    return decodePricePoint(result.result?.retval);
  };
}

/** USD price as a number; 14-decimal integers up to ~10^20 lose nothing that matters for a rate. */
const toNumber = (price: bigint) => Number(price) / 10 ** REFLECTOR_DECIMALS;

/** Rejects when `promise` takes longer than `ms`, so a hung read never holds a quote. */
function withTimeout<T>(promise: Promise<T>, ms: number): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error(`Reflector read timed out after ${ms} ms`)), ms);
  });
  return Promise.race([promise, timeout]).finally(() => clearTimeout(timer));
}

export function createReflectorReader(options: ReflectorOptions): ReflectorReader {
  const ttlMs = options.ttlMs ?? DEFAULT_TTL_MS;
  const maxAgeMs = options.maxAgeMs ?? DEFAULT_MAX_AGE_MS;
  const timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  const now = options.now ?? Date.now;
  const onError = options.onError ?? ((error) => console.warn('Reflector read failed:', error));
  const cache = new Map<string, { at: number; value: Promise<ReflectorRate | null> }>();

  const fresh = (point: PricePoint | null): point is PricePoint =>
    point !== null && now() - point.timestamp * 1000 <= maxAgeMs;

  async function read(currency: string): Promise<ReflectorRate | null> {
    try {
      const [fiat, usdc] = await withTimeout(
        Promise.all([
          options.lastPrice(options.fxOracle, currency),
          options.lastPrice(options.cryptoOracle, 'USDC'),
        ]),
        timeoutMs,
      );
      if (!fresh(fiat) || !fresh(usdc)) return null;
      const midRate = toNumber(usdc.price) / toNumber(fiat.price);
      if (!Number.isFinite(midRate) || midRate <= 0) return null;
      const asOf = new Date(Math.min(fiat.timestamp, usdc.timestamp) * 1000).toISOString();
      return { midRate, asOf };
    } catch (error) {
      onError(error);
      return null;
    }
  }

  return {
    get(currency) {
      if (!REFLECTOR_CURRENCIES.has(currency)) return Promise.resolve(null);
      const hit = cache.get(currency);
      if (hit && now() - hit.at < ttlMs) return hit.value;
      const value = read(currency);
      cache.set(currency, { at: now(), value });
      return value;
    },
  };
}
