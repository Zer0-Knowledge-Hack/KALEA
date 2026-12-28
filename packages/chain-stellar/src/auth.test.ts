import { describe, expect, it } from 'vitest';
import { createChainRegistry } from '@kalea/settlement';
import { formatAccountRef } from '@kalea/shared';
import {
  createStellarAdapter,
  createStellarKeypair,
  createStellarWalletAuth,
  signStellarChallenge,
} from './auth';

describe('createStellarWalletAuth', () => {
  it('validates both raw G... keys and CAIP-10 refs for the configured chain', () => {
    const auth = createStellarWalletAuth({
      chain: 'stellar:testnet',
      homeDomain: 'localhost',
    });
    const kp = createStellarKeypair();
    expect(auth.isValidAccount(kp.publicKey)).toBe(true);
    expect(auth.isValidAccount(`stellar:testnet:${kp.publicKey}`)).toBe(true);
    expect(auth.isValidAccount(`stellar:pubnet:${kp.publicKey}`)).toBe(false);
    expect(auth.isValidAccount('not-an-account')).toBe(false);
  });

  it('issues and verifies a SEP-10 challenge returning a CAIP-10 AccountRef', async () => {
    const auth = createStellarWalletAuth({
      chain: 'stellar:testnet',
      homeDomain: 'localhost',
    });
    const kp = createStellarKeypair();
    const account = formatAccountRef('stellar:testnet', kp.publicKey);
    const challenge = await auth.createChallenge(account);
    expect(challenge.chain).toBe('stellar:testnet');
    expect(challenge.account).toBe(account);

    const signedMessage = signStellarChallenge(challenge.message, 'stellar:testnet', kp.secret);
    const verified = await auth.verifyChallenge({
      chain: 'stellar:testnet',
      account,
      signedMessage,
    });
    expect(verified).toBe(account);
  });

  it('rejects a challenge signed by a different keypair', async () => {
    const auth = createStellarWalletAuth({
      chain: 'stellar:testnet',
      homeDomain: 'localhost',
    });
    const kp = createStellarKeypair();
    const other = createStellarKeypair();
    const account = formatAccountRef('stellar:testnet', kp.publicKey);
    const challenge = await auth.createChallenge(account);
    const wrongSigned = signStellarChallenge(challenge.message, 'stellar:testnet', other.secret);

    await expect(
      auth.verifyChallenge({
        chain: 'stellar:testnet',
        account,
        signedMessage: wrongSigned,
      }),
    ).rejects.toThrow();
  });

  it('registers cleanly in ChainRegistry', () => {
    const registry = createChainRegistry([
      createStellarAdapter({ chain: 'stellar:testnet', homeDomain: 'localhost' }),
    ]);
    expect(registry.chains()).toEqual(['stellar:testnet']);
    expect(registry.get('stellar:testnet').walletAuth.chain).toBe('stellar:testnet');
  });
});
