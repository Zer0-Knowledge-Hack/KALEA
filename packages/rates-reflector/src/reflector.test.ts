import { nativeToScVal } from '@stellar/stellar-sdk';
import { describe, expect, it, vi } from 'vitest';
import { createReflectorReader, decodePricePoint, type LastPrice } from './reflector.js';

// Recorded from the testnet oracles on 2026-12-19 (14 decimals, quoted in USD).
const BRL = { price: 17_631_858_864_727n, timestamp: 1_797_727_500 };
const MXN = { price: 5_002_827_598_158n, timestamp: 1_797_727_500 };
const USDC = { price: 99_990_492_407_601n, timestamp: 1_797_727_500 };
const NOW = (BRL.timestamp + 120) * 1000;

const options = { fxOracle: 'FX', cryptoOracle: 'CRYPTO' };
const feeds =
  (fx: Record<string, typeof BRL | null>, usdc: typeof USDC | null = USDC): LastPrice =>
  async (oracle, symbol) =>
    oracle === 'CRYPTO' ? (symbol === 'USDC' ? usdc : null) : (fx[symbol] ?? null);

describe('createReflectorReader', () => {
  it('derives local currency per 1 USDC from the FX and USDC feeds', async () => {
    const reader = createReflectorReader({
      ...options,
      lastPrice: feeds({ BRL, MXN }),
      now: () => NOW,
    });
    const brl = await reader.get('BRL');
    expect(brl?.midRate).toBeCloseTo(5.67101, 5);
    expect(brl?.asOf).toBe(new Date(BRL.timestamp * 1000).toISOString());
    expect((await reader.get('MXN'))?.midRate).toBeCloseTo(19.9868, 5);
  });

  it('returns null for a currency Reflector does not publish, without a call', async () => {
    const lastPrice = vi.fn(feeds({ BRL }));
    const reader = createReflectorReader({ ...options, lastPrice, now: () => NOW });
    expect(await reader.get('BOB')).toBeNull();
    expect(lastPrice).not.toHaveBeenCalled();
  });

  it('returns null when either feed is missing or older than the age limit', async () => {
    const stale = { ...BRL, timestamp: BRL.timestamp - 16 * 60 };
    expect(
      await createReflectorReader({
        ...options,
        lastPrice: feeds({ BRL: null }),
        now: () => NOW,
      }).get('BRL'),
    ).toBeNull();
    expect(
      await createReflectorReader({
        ...options,
        lastPrice: feeds({ BRL }, null),
        now: () => NOW,
      }).get('BRL'),
    ).toBeNull();
    expect(
      await createReflectorReader({
        ...options,
        lastPrice: feeds({ BRL: stale }),
        now: () => NOW,
      }).get('BRL'),
    ).toBeNull();
  });

  it('returns null instead of throwing when the RPC call fails', async () => {
    const reader = createReflectorReader({
      ...options,
      lastPrice: async () => {
        throw new Error('rpc down');
      },
      now: () => NOW,
      onError: () => {},
    });
    expect(await reader.get('BRL')).toBeNull();
  });

  it('gives up on a read that takes longer than the timeout', async () => {
    const reader = createReflectorReader({
      ...options,
      lastPrice: () => new Promise(() => {}),
      now: () => NOW,
      timeoutMs: 20,
      onError: () => {},
    });
    expect(await reader.get('BRL')).toBeNull();
  });

  it('caches a reading for the TTL and shares one call between concurrent requests', async () => {
    let now = NOW;
    const lastPrice = vi.fn(feeds({ BRL }));
    const reader = createReflectorReader({ ...options, lastPrice, now: () => now, ttlMs: 60_000 });
    await Promise.all([reader.get('BRL'), reader.get('BRL')]);
    await reader.get('BRL');
    expect(lastPrice).toHaveBeenCalledTimes(2); // one BRL and one USDC read
    now += 61_000;
    await reader.get('BRL');
    expect(lastPrice).toHaveBeenCalledTimes(4);
  });
});

describe('decodePricePoint', () => {
  it('decodes the PriceData struct returned by lastprice', () => {
    const value = nativeToScVal(
      { price: BRL.price, timestamp: BigInt(BRL.timestamp) },
      { type: { price: ['symbol', 'i128'], timestamp: ['symbol', 'u64'] } },
    );
    expect(decodePricePoint(value)).toEqual(BRL);
  });

  it('treats a missing price (Option::None) or a non-positive one as no price', () => {
    expect(decodePricePoint(undefined)).toBeNull();
    expect(decodePricePoint(nativeToScVal(null))).toBeNull();
    const zero = nativeToScVal(
      { price: 0n, timestamp: 1n },
      { type: { price: ['symbol', 'i128'], timestamp: ['symbol', 'u64'] } },
    );
    expect(decodePricePoint(zero)).toBeNull();
  });
});
