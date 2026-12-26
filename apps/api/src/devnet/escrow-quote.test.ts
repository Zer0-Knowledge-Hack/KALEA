import { DEMO_CORRIDOR_PRICING, DEMO_INTEGRATORS, computeQuote, type ChainId } from '@kalea/shared';
import { describe, expect, it } from 'vitest';
import type { RateSource } from '../rates/port.js';
import { escrowAmounts } from './amounts.js';
import { escrowBaseUnits } from '../escrow-terms.js';
import { escrowArgs, priceEscrowOrder } from './escrow-quote.js';

const STELLAR: ChainId = 'stellar:testnet';
const SOLANA: ChainId = 'solana:EtWTRABZaYq6iMfeYKouRu166VU2xqa1';

const rates = (over: Partial<Awaited<ReturnType<RateSource['get']>>> = {}): RateSource => ({
  get: async () => ({
    midRate: 5.74,
    source: 'coingecko',
    asOf: '2026-12-24T00:00:00.000Z',
    degraded: false,
    ...over,
  }),
});

const request = {
  chain: STELLAR as string,
  country: 'BR',
  side: 'buy',
  amount: '20',
  amountIn: 'fiat',
  rail: undefined as string | undefined,
};

const breakdown = (recipientUsdc: number) => ({
  recipientUsdc,
  merchantRewardUsdc: 0.0151234,
  insuranceUsdc: 0.0010082,
});

describe('escrowBaseUnits', () => {
  it('uses the decimals of the chain and rounds down', () => {
    expect(escrowBaseUnits(STELLAR, breakdown(3.4160005))).toEqual({
      recipientAmount: 34_160_005n,
      reward: 151_234n,
      insurance: 10_082n,
    });
    expect(escrowBaseUnits(SOLANA, breakdown(3.4160005))).toEqual({
      recipientAmount: 3_416_000n,
      reward: 15_123n,
      insurance: 1_008n,
    });
  });

  it('rejects less than 1 USDC to the recipient on both chains', () => {
    for (const chain of [STELLAR, SOLANA]) {
      expect(() => escrowBaseUnits(chain, breakdown(0.9999999))).toThrow('minimum is 1 USDC');
      expect(() => escrowBaseUnits(chain, breakdown(1))).not.toThrow();
    }
  });
});

describe('priceEscrowOrder', () => {
  it('prints 7-decimal amounts for a Stellar buy priced from the live rate', async () => {
    const order = await priceEscrowOrder(request, rates(), 0);
    // rate 5.8548; 20 / 5.8548 = 3.4160005 USDC, reward 1.5%, insurance 0.1%.
    expect(order.amounts).toEqual({
      recipientAmount: 34_160_005n,
      reward: 512_400n,
      insurance: 34_160n,
    });
    expect(order.chain).toBe(STELLAR);
    expect(order.midRate).toBe(5.74);
    expect(order.quote.rail).toBe('pix');
    expect(order.quote.expiresAt).toBe('1970-01-01T00:05:00.000Z');
  });

  it('gives the same Solana amounts as devnet:quote', async () => {
    const pricing = { ...DEMO_CORRIDOR_PRICING.find((p) => p.country === 'BR')!, midRate: 5.74 };
    for (const side of ['buy', 'sell'] as const) {
      for (const amountIn of ['fiat', 'usdc'] as const) {
        for (let amount = 20; amount < 400; amount += 1.37) {
          const order = await priceEscrowOrder(
            { ...request, chain: SOLANA, side, amountIn, amount: String(amount) },
            rates(),
            0,
          );
          // devnet:quote prices without a chain and converts with `escrowAmounts`.
          const devnet = computeQuote({
            pricing,
            integrator: DEMO_INTEGRATORS[0]!,
            side,
            rail: 'pix',
            amount,
            amountIn,
            now: 0,
          });
          expect(order.amounts).toEqual(escrowAmounts(devnet));
        }
      }
    }
  });

  it('rejects amounts under the escrow minimum', async () => {
    await expect(
      priceEscrowOrder({ ...request, amount: '0.5', amountIn: 'usdc' }, rates(), 0),
    ).rejects.toThrow(/1 USDC/);
  });

  it('refuses a demo or degraded rate', async () => {
    for (const over of [{ source: 'demo' as const }, { degraded: true }])
      await expect(priceEscrowOrder(request, rates(over), 0)).rejects.toThrow('live');
  });

  it('rejects unknown input', async () => {
    const bad: [Partial<typeof request>, string][] = [
      [{ chain: 'stellar:mainnet' }, 'Unknown chain'],
      [{ country: 'XX' }, 'Unknown country'],
      [{ side: 'swap' }, 'Side must be'],
      [{ amountIn: 'eur' }, 'fiat or usdc'],
      [{ rail: 'nope' }, 'Unknown rail'],
    ];
    for (const [over, message] of bad)
      await expect(priceEscrowOrder({ ...request, ...over }, rates(), 0)).rejects.toThrow(message);
  });

  it('rejects a non-numeric, zero or negative amount', async () => {
    for (const amount of ['abc', '', '0', '-5'])
      await expect(priceEscrowOrder({ ...request, amount }, rates(), 0)).rejects.toThrow(/amount/i);
  });

  it('names the chain in the arguments of a Stellar quote only', async () => {
    const stellar = await priceEscrowOrder(request, rates(), 0);
    expect(escrowArgs(stellar)).toMatch(/^--chain stellar:testnet --amounts \d+,\d+,\d+ /);
    const solana = await priceEscrowOrder({ ...request, chain: SOLANA }, rates(), 0);
    expect(escrowArgs(solana)).toMatch(/^--amounts \d+,\d+,\d+ --quote-expires /);
  });
});
