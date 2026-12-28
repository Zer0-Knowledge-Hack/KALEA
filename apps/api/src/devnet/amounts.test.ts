import { DEMO_CORRIDOR_PRICING, computeQuote } from '@kalea/shared';
import { describe, expect, it } from 'vitest';
import { escrowAmounts, toSolanaUsdcBaseUnits } from './amounts.js';

describe('toSolanaUsdcBaseUnits', () => {
  it('converts 7-decimal amounts to 6-decimal base units, rounding down', () => {
    expect(toSolanaUsdcBaseUnits(1)).toBe(1_000_000n);
    expect(toSolanaUsdcBaseUnits(0.015)).toBe(15_000n);
    expect(toSolanaUsdcBaseUnits(3.4159229)).toBe(3_415_922n);
    expect(toSolanaUsdcBaseUnits(0.0000009)).toBe(0n);
    expect(toSolanaUsdcBaseUnits(0)).toBe(0n);
  });

  it('ignores float noise from 7-decimal rounding', () => {
    expect(toSolanaUsdcBaseUnits(0.1 + 0.2)).toBe(300_000n);
    expect(toSolanaUsdcBaseUnits(1.0000001)).toBe(1_000_000n);
  });

  it('rejects negative, non-finite and out-of-range amounts', () => {
    expect(() => toSolanaUsdcBaseUnits(-1)).toThrow('Invalid USDC amount');
    expect(() => toSolanaUsdcBaseUnits(Number.NaN)).toThrow('Invalid USDC amount');
    expect(() => toSolanaUsdcBaseUnits(Number.POSITIVE_INFINITY)).toThrow('Invalid USDC amount');
    expect(() => toSolanaUsdcBaseUnits(2e9)).toThrow('out of range');
  });
});

describe('escrowAmounts', () => {
  const pricing = { ...DEMO_CORRIDOR_PRICING.find((p) => p.country === 'BR')!, midRate: 5.74 };
  const quote = (side: 'buy' | 'sell') =>
    computeQuote({
      pricing,
      integrator: { feeBps: 30 },
      side,
      rail: 'pix',
      amount: 20,
      amountIn: 'fiat',
      now: 0,
    });

  it('never locks more than the quote and never pays anyone more than the quote', () => {
    for (const side of ['buy', 'sell'] as const) {
      const q = quote(side);
      const a = escrowAmounts(q);
      const toUnits = (x: number) => x * 1_000_000;
      expect(Number(a.recipientAmount)).toBeLessThanOrEqual(toUnits(q.breakdown.recipientUsdc));
      expect(Number(a.reward)).toBeLessThanOrEqual(toUnits(q.breakdown.merchantRewardUsdc));
      expect(Number(a.insurance)).toBeLessThanOrEqual(toUnits(q.breakdown.insuranceUsdc));
      const locked = a.recipientAmount + a.reward + a.insurance;
      expect(Number(locked)).toBeLessThanOrEqual(toUnits(q.breakdown.escrowUsdc));
      expect(toUnits(q.breakdown.escrowUsdc) - Number(locked)).toBeLessThan(3);
    }
  });

  it('matches a BR buy of 20 BRL at a 5.74 mid rate', () => {
    // rate 5.8548; 20 / 5.8548 = 3.4160005 USDC (floored to 7 decimals by computeQuote), reward 1.5% = 0.05124,
    // insurance 0.1% = 0.003416. Base units drop the 7th decimal.
    const a = escrowAmounts(quote('buy'));
    expect(a).toEqual({ recipientAmount: 3_416_000n, reward: 51_240n, insurance: 3_416n });
  });
});
