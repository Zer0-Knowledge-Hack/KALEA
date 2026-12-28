import { Keypair } from '@stellar/stellar-sdk';
import { describe, expect, it } from 'vitest';
import { parseCommand, quoteBuy } from './buy';
import { usdc, withoutSeeds } from './testnet';

describe('demo:stellar arguments', () => {
  it('buys 3 USDC on the deployed escrow by default', () => {
    expect(parseCommand([])).toEqual({
      amount: 3,
      escrow: 'CCR73MFQ7LAKWAGYZZAD3L72XZSODDOTI7AB6YV7BMTOCMVAQO5434OH',
    });
  });

  it('takes an amount and another escrow', () => {
    expect(parseCommand(['5', '--escrow', 'CABC'])).toEqual({ amount: 5, escrow: 'CABC' });
  });

  it.each([[['0.5']], [['21']], [['abc']], [['3', '4']], [['3', '--other']]])(
    'rejects %j',
    (argv) => {
      expect(() => parseCommand(argv)).toThrow();
    },
  );
});

describe('demo:stellar price', () => {
  it('matches the recorded testnet buy at the same mid rate', () => {
    const quote = quoteBuy(3, 5.65, 0);
    expect(quote).toMatchObject({ rate: 5.763, fiatAmount: 17.29, usdcAmount: 3 });
    expect(quote.breakdown).toMatchObject({
      recipientUsdc: 3,
      merchantRewardUsdc: 0.045,
      insuranceUsdc: 0.003,
    });
  });

  it.each([
    [30_480_000n, '3.048'],
    [100_000_000n, '10'],
    [1n, '0.0000001'],
    [0n, '0'],
  ])('prints %d base units as %s USDC', (units, text) => {
    expect(usdc(units)).toBe(text);
  });

  it('never prints a secret seed', () => {
    const key = Keypair.random();
    expect(withoutSeeds(`key ${key.secret()} of ${key.publicKey()}`)).toBe(
      `key [secret removed] of ${key.publicKey()}`,
    );
  });
});
