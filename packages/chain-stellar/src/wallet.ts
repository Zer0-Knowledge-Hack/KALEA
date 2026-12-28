import { Keypair } from '@stellar/stellar-sdk';
import type { WalletPort } from '@kalea/settlement';
import { signStellarChallenge, stellarAccountOf, type StellarChainId } from './auth';
import { signStellarTransaction } from './transactions';

/**
 * `WalletPort` over a secret key, for whoever owns the account: an integrator that signs for its own account, scripts
 * and tests. Never give it the key of another party. A browser wallet signs with a callback instead: see
 * `signStellarTransaction`.
 */
export function createStellarKeyWallet(chain: StellarChainId, secret: string): WalletPort {
  const keypair = Keypair.fromSecret(secret);
  const account = stellarAccountOf(chain, secret);
  const assertChain = (other: string) => {
    if (other !== chain) throw new TypeError(`This wallet signs for ${chain}, not ${other}`);
  };
  return {
    chain,
    account: async () => account,
    async signTransaction(built) {
      assertChain(built.chain);
      return signStellarTransaction(built, keypair);
    },
    async signMessage(challenge) {
      assertChain(challenge.chain);
      if (challenge.account !== account)
        throw new TypeError('The challenge is for another account');
      return {
        chain,
        account,
        signedMessage: signStellarChallenge(challenge.message, chain, secret),
      };
    },
  };
}
