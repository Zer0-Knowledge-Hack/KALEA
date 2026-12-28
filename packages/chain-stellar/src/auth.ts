import { Keypair, Networks, StrKey, TransactionBuilder, WebAuth } from '@stellar/stellar-sdk';
import type { ChainAdapter, Challenge, SignedChallenge, WalletAuthPort } from '@kalea/settlement';
import { formatAccountRef, parseAccountRef, type AccountRef } from '@kalea/shared';

export type StellarChainId = 'stellar:testnet' | 'stellar:pubnet';

export const STELLAR_NETWORK_PASSPHRASE: Readonly<Record<StellarChainId, string>> = {
  'stellar:testnet': Networks.TESTNET,
  'stellar:pubnet': Networks.PUBLIC,
};

export interface StellarWalletAuthConfig {
  chain: StellarChainId;
  /** Stellar secret seed (S...). Defaults to a random ephemeral keypair for local dev/tests. */
  serverSecret?: string;
  homeDomain: string;
  challengeTtlSecs?: number;
}

const DEFAULT_CHALLENGE_TTL_SECS = 300;

function extractStellarAddress(account: string, expectedChain: StellarChainId): string | null {
  if (StrKey.isValidEd25519PublicKey(account)) return account;
  try {
    const parsed = parseAccountRef(account);
    if (parsed.chain === expectedChain && StrKey.isValidEd25519PublicKey(parsed.address)) {
      return parsed.address;
    }
  } catch {
    return null;
  }
  return null;
}

/**
 * SEP-10 implementation of {@link WalletAuthPort} for Stellar networks.
 * Accepts both raw `G...` addresses and `stellar:<net>:<G...>` CAIP-10 account refs.
 */
export function createStellarWalletAuth(config: StellarWalletAuthConfig): WalletAuthPort {
  const serverKeypair = config.serverSecret
    ? Keypair.fromSecret(config.serverSecret)
    : Keypair.random();
  const serverAccount = serverKeypair.publicKey();
  const networkPassphrase = STELLAR_NETWORK_PASSPHRASE[config.chain];
  const ttlSecs = config.challengeTtlSecs ?? DEFAULT_CHALLENGE_TTL_SECS;

  return {
    chain: config.chain,

    isValidAccount(account: string): boolean {
      return extractStellarAddress(account, config.chain) !== null;
    },

    async createChallenge(account: AccountRef): Promise<Challenge> {
      const address = extractStellarAddress(account, config.chain);
      if (!address) throw new TypeError(`Invalid Stellar account for ${config.chain}: ${account}`);
      const canonical = formatAccountRef(config.chain, address);
      const transaction = WebAuth.buildChallengeTx(
        serverKeypair,
        address,
        config.homeDomain,
        ttlSecs,
        networkPassphrase,
        config.homeDomain,
      );
      return {
        chain: config.chain,
        account: canonical,
        message: transaction,
        expiresAt: new Date(Date.now() + ttlSecs * 1000).toISOString(),
      };
    },

    async verifyChallenge(signed: SignedChallenge): Promise<AccountRef> {
      if (signed.chain !== config.chain) {
        throw new Error(`Expected chain ${config.chain}, got ${signed.chain}`);
      }
      const { clientAccountID } = WebAuth.readChallengeTx(
        signed.signedMessage,
        serverAccount,
        networkPassphrase,
        config.homeDomain,
        config.homeDomain,
      );
      if (signed.account !== undefined) {
        const expectedAddress = extractStellarAddress(signed.account, config.chain);
        if (!expectedAddress || clientAccountID !== expectedAddress) {
          throw new Error('Challenge account does not match signed account');
        }
      }
      WebAuth.verifyChallengeTxSigners(
        signed.signedMessage,
        serverAccount,
        networkPassphrase,
        [clientAccountID],
        config.homeDomain,
        config.homeDomain,
      );
      return formatAccountRef(config.chain, clientAccountID);
    },
  };
}

/** Creates a {@link ChainAdapter} for a Stellar network with SEP-10 wallet auth. */
export function createStellarAdapter(config: StellarWalletAuthConfig): ChainAdapter {
  return {
    chain: config.chain,
    walletAuth: createStellarWalletAuth(config),
  };
}

/** Generates a random Stellar keypair (for tests and local tooling). */
export function createStellarKeypair(): { publicKey: string; secret: string } {
  const kp = Keypair.random();
  return { publicKey: kp.publicKey(), secret: kp.secret() };
}

/** The account of a secret seed (S...). */
export const stellarAccountOf = (chain: StellarChainId, secret: string): AccountRef =>
  formatAccountRef(chain, Keypair.fromSecret(secret).publicKey());

/** Signs a SEP-10 challenge XDR with a Stellar secret seed (for tests and local tooling). */
export function signStellarChallenge(
  challengeXdr: string,
  chain: StellarChainId,
  secret: string,
): string {
  const tx = TransactionBuilder.fromXDR(challengeXdr, STELLAR_NETWORK_PASSPHRASE[chain]);
  tx.sign(Keypair.fromSecret(secret));
  return tx.toXDR();
}
