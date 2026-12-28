import { describe, expect, it } from 'vitest';
import { createStellarKeypair, stellarAccountOf } from './auth';

describe('stellarAccountOf', () => {
  it('gives the account of a secret seed', () => {
    const { publicKey, secret } = createStellarKeypair();
    expect(stellarAccountOf('stellar:testnet', secret)).toBe(`stellar:testnet:${publicKey}`);
  });
});
