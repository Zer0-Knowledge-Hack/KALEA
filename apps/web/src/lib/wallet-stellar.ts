import type {
  Challenge,
  SignedChallenge,
  SignedTx,
  UnsignedTx,
  WalletPort,
} from '@kalea/settlement';
import { formatAccountRef, parseAccountRef, type AccountRef } from '@kalea/shared';

export type StellarChainId = 'stellar:testnet' | 'stellar:pubnet';

export const STELLAR_NETWORK_PASSPHRASE: Readonly<Record<StellarChainId, string>> = {
  'stellar:testnet': 'Test SDF Network ; September 2015',
  'stellar:pubnet': 'Public Global Stellar Network ; September 2015',
};

type FreighterApi = typeof import('@stellar/freighter-api');

function formatFreighterError(error: unknown, fallback = 'Freighter request failed'): string {
  if (typeof error === 'string') return error;
  if (error && typeof error === 'object' && 'message' in error) {
    return String((error as { message: unknown }).message);
  }
  return fallback;
}

function base64ToBytes(base64: string): Uint8Array {
  const binary = atob(base64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) {
    bytes[i] = binary.charCodeAt(i);
  }
  return bytes;
}

/** Lazy-loads the Freighter SDK so it stays out of the initial island bundle and static build. */
async function loadFreighter(): Promise<FreighterApi> {
  const freighter = await import('@stellar/freighter-api');
  const connected = await freighter.isConnected();
  if (!connected.isConnected) {
    throw new Error('Install the Freighter wallet to continue');
  }
  return freighter;
}

function rawAddressOf(accountRef: AccountRef, chain: StellarChainId): string {
  try {
    const parsed = parseAccountRef(accountRef);
    if (parsed.chain !== chain) {
      throw new TypeError(`Expected account on ${chain}, got ${parsed.chain}`);
    }
    return parsed.address;
  } catch (err) {
    if (err instanceof TypeError && err.message.startsWith('Expected account')) throw err;
    return accountRef;
  }
}

/**
 * Freighter-backed {@link WalletPort} for Stellar networks.
 *
 * - `account()` requests access from Freighter and returns a CAIP-10 `AccountRef`.
 * - `signMessage()` signs a SEP-10 challenge transaction XDR via `freighter.signTransaction`.
 * - `signTransaction()` signs an `InvokeHostFunctionOp` (base64 XDR) by authorizing every
 *   Soroban authorization entry that carries an expiry ledger via `freighter.signAuthEntry`.
 */
export function createStellarWallet(
  chain: StellarChainId = 'stellar:testnet',
  initialAddress?: string,
): WalletPort {
  const networkPassphrase = STELLAR_NETWORK_PASSPHRASE[chain];
  // A session account is CAIP-10; Freighter takes the raw address.
  let cachedAddress = initialAddress && rawAddressOf(initialAddress as AccountRef, chain);

  async function ensureAddress(freighter: FreighterApi): Promise<string> {
    if (cachedAddress) return cachedAddress;
    const access = await freighter.requestAccess();
    if (access.error) {
      throw new Error(formatFreighterError(access.error, 'Freighter access was denied'));
    }
    if (!access.address) {
      throw new Error('Freighter did not return an account address');
    }
    cachedAddress = access.address;
    return access.address;
  }

  return {
    chain,

    async account(): Promise<AccountRef> {
      const freighter = await loadFreighter();
      const access = await freighter.requestAccess();
      if (access.error) {
        throw new Error(formatFreighterError(access.error, 'Freighter access was denied'));
      }
      if (!access.address) {
        throw new Error('Freighter did not return an account address');
      }
      cachedAddress = access.address;
      return formatAccountRef(chain, access.address);
    },

    async signMessage(challenge: Challenge): Promise<SignedChallenge> {
      if (challenge.chain !== chain) {
        throw new TypeError(`Expected challenge for ${chain}, got ${challenge.chain}`);
      }
      const freighter = await loadFreighter();
      const address = rawAddressOf(challenge.account, chain);
      const signed = await freighter.signTransaction(challenge.message, {
        networkPassphrase,
        address,
      });
      if (signed.error) {
        throw new Error(formatFreighterError(signed.error, 'Signature rejected by Freighter'));
      }
      if (!signed.signedTxXdr) {
        throw new Error('Freighter did not return a signed challenge transaction');
      }
      const signer = signed.signerAddress || address;
      cachedAddress = signer;
      return {
        chain,
        account: formatAccountRef(chain, signer),
        signedMessage: signed.signedTxXdr,
      };
    },

    async signTransaction(tx: UnsignedTx): Promise<SignedTx> {
      if (tx.chain !== chain) {
        throw new TypeError(`Expected transaction for ${chain}, got ${tx.chain}`);
      }
      const freighter = await loadFreighter();
      const address = await ensureAddress(freighter);
      // Lazy-loaded: keeps stellar-sdk out of the initial dashboard bundle and static HTML build.
      const { authorizeEntry, inspectAuthEntry, xdr } = await import('@stellar/stellar-sdk');

      const { hostFunction, auth } = xdr.InvokeHostFunctionOp.fromXDR(tx.payload, 'base64');
      const signedAuth = await Promise.all(
        auth.map(async (entry) => {
          const { signatureExpirationLedger } = inspectAuthEntry(entry);
          if (signatureExpirationLedger === null) return entry;
          return authorizeEntry(
            entry,
            async (preimage) => {
              const res = await freighter.signAuthEntry(preimage.toXDR('base64'), {
                networkPassphrase,
                address,
              });
              if (res.error) {
                throw new Error(
                  formatFreighterError(res.error, 'Authorization signature rejected by Freighter'),
                );
              }
              if (!res.signedAuthEntry) {
                throw new Error('Freighter did not return a signed authorization entry');
              }
              return base64ToBytes(res.signedAuthEntry) as unknown as Buffer;
            },
            signatureExpirationLedger,
            networkPassphrase,
          );
        }),
      );

      const action = new xdr.InvokeHostFunctionOp({ hostFunction, auth: signedAuth });
      return { chain, signedPayload: action.toXDR('base64') };
    },
  };
}

export function isStellarChain(chain: string): chain is StellarChainId {
  return chain === 'stellar:testnet' || chain === 'stellar:pubnet';
}
