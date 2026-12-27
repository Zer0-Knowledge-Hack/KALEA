import { describe, expect, it } from 'vitest';
import {
  STELLAR_DEMO_CONFIG,
  assertNoSecretLeak,
  assertOrderSettled,
  computeBuySplit,
  computeReflectorRate,
  formatSdexLiquidityError,
  formatStroops,
} from './buy';

describe('computeBuySplit', () => {
  it('computes the default 3-way split for 1 USDC', () => {
    const split = computeBuySplit(10_000_000n);
    expect(split).toEqual({
      recipientAmount: 10_000_000n,
      reward: 150_000n,
      insurance: 10_000n,
      totalLocked: 10_160_000n,
    });
  });

  it('matches the verified testnet buy order split for 3 USDC', () => {
    const split = computeBuySplit(30_000_000n);
    expect(split).toEqual({
      recipientAmount: 30_000_000n,
      reward: 450_000n,
      insurance: 30_000n,
      totalLocked: 30_480_000n,
    });
  });

  it('rejects amounts below the 1 USDC contract minimum', () => {
    expect(() => computeBuySplit(9_999_999n)).toThrow(RangeError);
  });

  it('rejects reward or insurance bps above the contract caps', () => {
    expect(() => computeBuySplit(10_000_000n, 301n, 10n)).toThrow(RangeError);
    expect(() => computeBuySplit(10_000_000n, 150n, 51n)).toThrow(RangeError);
  });
});

describe('computeReflectorRate', () => {
  it('converts USD-quoted Reflector prices into local currency per 1 USDC', () => {
    const brlUsd = 17_699_115_044_247n; // ~0.177 USD per BRL (14 decimals)
    const usdcUsd = 100_000_000_000_000n; // 1.00 USD per USDC (14 decimals)
    expect(computeReflectorRate(brlUsd, usdcUsd)).toBeCloseTo(5.65, 2);
  });

  it('rejects zero or negative oracle prices', () => {
    expect(() => computeReflectorRate(0n, 100n)).toThrow(RangeError);
    expect(() => computeReflectorRate(100n, -1n)).toThrow(RangeError);
  });
});

describe('formatStroops', () => {
  it('formats 7-decimal USDC stroops cleanly', () => {
    expect(formatStroops(10_160_000n)).toBe('1.0160000');
    expect(formatStroops(0n)).toBe('0.0000000');
    expect(formatStroops(1n)).toBe('0.0000001');
  });
});

describe('assertNoSecretLeak', () => {
  it('allows public keys and normal output', () => {
    const msg = `merchant: ${STELLAR_DEMO_CONFIG.usdcIssuer}`;
    expect(assertNoSecretLeak(msg)).toBe(msg);
  });

  it('rejects text containing a Stellar secret seed', () => {
    const fakeSecret = 'S' + 'A'.repeat(55);
    expect(() => assertNoSecretLeak(`leaked ${fakeSecret}`)).toThrow(/secret seed/i);
  });
});

describe('assertOrderSettled', () => {
  it('passes when status is Released and balances match exactly', () => {
    expect(() =>
      assertOrderSettled(
        { status: 'Released', recipientAmount: 10_000_000n },
        10_000_000n,
        10_000_000n,
      ),
    ).not.toThrow();
  });

  it('fails if order status is not Released', () => {
    expect(() =>
      assertOrderSettled(
        { status: 'FiatSent', recipientAmount: 10_000_000n },
        10_000_000n,
        10_000_000n,
      ),
    ).toThrow(/Released/);
  });

  it('fails if user USDC balance does not match expected recipient amount', () => {
    expect(() =>
      assertOrderSettled(
        { status: 'Released', recipientAmount: 10_000_000n },
        9_999_999n,
        10_000_000n,
      ),
    ).toThrow(/balance/i);
  });
});

describe('formatSdexLiquidityError', () => {
  it('names Circle testnet USDC issuer and refuses fallback', () => {
    const err = formatSdexLiquidityError(10_160_000n, 'op_underfunded');
    expect(err.message).toContain(STELLAR_DEMO_CONFIG.usdcIssuer);
    expect(err.message).toContain('1.0160000');
    expect(err.message).toContain('op_underfunded');
    expect(err.message.toLowerCase()).toContain('will not ask for keys');
  });
});
