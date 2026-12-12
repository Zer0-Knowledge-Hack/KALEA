import { describe, expect, it } from 'vitest';
import {
  CHAIN_IDS,
  CHAIN_USDC_DECIMALS,
  formatAccountRef,
  fromBaseUnits,
  isChainId,
  parseAccountRef,
  toBaseUnits,
} from './chain';

describe('chain identifiers', () => {
  it('lists the supported CAIP-2 networks', () => {
    expect(CHAIN_IDS).toEqual([
      'stellar:testnet',
      'stellar:pubnet',
      'solana:EtWTRABZaYq6iMfeYKouRu166VU2xqa1',
    ]);
    expect(isChainId('stellar:testnet')).toBe(true);
    expect(isChainId('solana:mainnet')).toBe(false);
    expect(isChainId('solana:devnet')).toBe(false);
  });

  it('uses 7 USDC decimals on Stellar and 6 on Solana', () => {
    expect(CHAIN_USDC_DECIMALS).toEqual({
      'stellar:testnet': 7,
      'stellar:pubnet': 7,
      'solana:EtWTRABZaYq6iMfeYKouRu166VU2xqa1': 6,
    });
  });
});

describe('account references', () => {
  it('round-trips a CAIP-10 account', () => {
    const ref = formatAccountRef('stellar:testnet', 'GABC');
    expect(ref).toBe('stellar:testnet:GABC');
    expect(parseAccountRef(ref)).toEqual({ chain: 'stellar:testnet', address: 'GABC' });
  });

  it.each([
    'GABC',
    'stellar:testnet',
    'stellar:testnet:',
    'eip155:1:0xabc',
    'solana:EtWTRABZaYq6iMfeYKouRu166VU2xqa1:a:b',
  ])('rejects %s', (value) => {
    expect(() => parseAccountRef(value)).toThrow(TypeError);
  });

  it('rejects an invalid address when formatting', () => {
    expect(() => formatAccountRef('solana:EtWTRABZaYq6iMfeYKouRu166VU2xqa1', 'has space')).toThrow(
      TypeError,
    );
    expect(() => formatAccountRef('solana:EtWTRABZaYq6iMfeYKouRu166VU2xqa1', '')).toThrow(
      TypeError,
    );
    expect(() =>
      formatAccountRef('solana:mainnet' as 'solana:EtWTRABZaYq6iMfeYKouRu166VU2xqa1', 'a'),
    ).toThrow(TypeError);
  });
});

describe('base units', () => {
  it('converts to the chain decimals with the requested rounding', () => {
    expect(toBaseUnits(1.2345678, 7, 'floor')).toBe(12_345_678n);
    expect(toBaseUnits(1.2345678, 6, 'floor')).toBe(1_234_567n);
    expect(toBaseUnits(1.2345678, 6, 'ceil')).toBe(1_234_568n);
  });

  it('ignores binary floating point noise', () => {
    expect(toBaseUnits(0.1 + 0.2, 7, 'ceil')).toBe(3_000_000n);
    expect(toBaseUnits(4.35, 2, 'floor')).toBe(435n);
  });

  it('never inverts the rounding direction', () => {
    expect(toBaseUnits(10_000_000.12345679, 7, 'floor')).toBe(100_000_001_234_567n);
    expect(toBaseUnits(10_000_000.12345671, 7, 'ceil')).toBe(100_000_001_234_568n);
    expect(toBaseUnits(1.999999999999999, 7, 'floor')).toBe(19_999_999n);
    expect(toBaseUnits(1.000000000000001, 7, 'ceil')).toBe(10_000_001n);
  });

  it.each([Number.NaN, -1, 1.5, 16])('rejects %s decimals', (decimals) => {
    expect(() => toBaseUnits(1, decimals, 'floor')).toThrow(RangeError);
    expect(() => fromBaseUnits(1n, decimals)).toThrow(RangeError);
  });

  it('converts back to a decimal amount', () => {
    expect(fromBaseUnits(12_345_678n, 7)).toBe(1.2345678);
    expect(fromBaseUnits(0n, 6)).toBe(0);
  });

  it('rejects negative, non-finite and imprecise amounts', () => {
    expect(() => toBaseUnits(-1, 7, 'floor')).toThrow(RangeError);
    expect(() => toBaseUnits(Number.NaN, 7, 'floor')).toThrow(RangeError);
    expect(() => toBaseUnits(1e9, 7, 'floor')).toThrow(RangeError);
    expect(() => fromBaseUnits(-1n, 6)).toThrow(RangeError);
    expect(() => fromBaseUnits(10n ** 15n + 1n, 6)).toThrow(RangeError);
  });
});
