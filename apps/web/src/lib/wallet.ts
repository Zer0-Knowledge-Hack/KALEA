import { useCallback, useEffect, useState } from 'preact/hooks';
import type { SignedTx, UnsignedTx } from '@kalea/settlement';
import { parseAccountRef } from '@kalea/shared';
import { api, type MerchantSession } from './api';
import { createStellarWallet, isStellarChain } from './wallet-stellar';

export type WalletStatus = 'idle' | 'connecting' | 'signing' | 'ready' | 'error';

/** Merchant (liquidity provider) session obtained through SEP-10 with Freighter. */
export interface WalletState {
  account: string | null;
  merchantId: string | null;
  token: string | null;
  status: WalletStatus;
  error: string | null;
  connect: () => Promise<void>;
  /** Sign in with a Solana wallet (Phantom, Solflare) by signing a message. No transaction is sent. */
  connectSolana: () => Promise<void>;
  /** Sign an unsigned order transaction using the Stellar wallet adapter. */
  signTransaction: (tx: UnsignedTx) => Promise<SignedTx>;
  disconnect: () => void;
}

const STORAGE_KEY = 'kalea.merchant-session';

type PublicKeyLike = { toString: () => string };

/**
 * Injected wallet API. Phantom's `connect()` resolves `{ publicKey }` and `signMessage` resolves `{ signature }`;
 * Solflare exposes `publicKey` on the provider and may resolve a bare signature, so both shapes are accepted.
 */
interface SolanaProvider {
  publicKey?: PublicKeyLike | null;
  connect: () => Promise<{ publicKey?: PublicKeyLike } | boolean | void>;
  signMessage: (
    message: Uint8Array,
    display?: 'utf8',
  ) => Promise<{ signature: Uint8Array } | Uint8Array>;
}

/** The injected Solana wallet provider (Phantom exposes `window.phantom.solana`, Solflare `window.solflare`). */
function solanaProvider(): SolanaProvider | undefined {
  const w = window as unknown as {
    phantom?: { solana?: SolanaProvider };
    solflare?: SolanaProvider;
  };
  return w.phantom?.solana ?? w.solflare;
}

const bytesToBase64 = (bytes: Uint8Array) => btoa(String.fromCharCode(...bytes));

function loadSession(): MerchantSession | null {
  try {
    const saved = JSON.parse(localStorage.getItem(STORAGE_KEY) ?? 'null') as MerchantSession | null;
    return saved?.account && saved?.token && saved?.merchantId ? saved : null;
  } catch {
    return null;
  }
}

/** SEP-10 sign-in with Freighter. The session is kept in localStorage so a reload stays signed in. */
export function useWallet(): WalletState {
  const [session, setSession] = useState<MerchantSession | null>(null);
  const [status, setStatus] = useState<WalletStatus>('idle');
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    const saved = loadSession();
    if (saved) {
      setSession(saved);
      setStatus('ready');
    }
  }, []);

  const connect = useCallback(async () => {
    setError(null);
    try {
      setStatus('connecting');
      const chain = 'stellar:testnet' as const;
      const stellar = createStellarWallet(chain);
      const accountRef = await stellar.account();
      const { address } = parseAccountRef(accountRef);

      setStatus('signing');
      const { transaction } = await api.merchant.challenge(address);
      const signed = await stellar.signMessage({
        chain,
        account: accountRef,
        message: transaction,
        expiresAt: '',
      });

      const next = await api.merchant.token(signed.signedMessage);
      setSession(next);
      setStatus('ready');
      try {
        localStorage.setItem(STORAGE_KEY, JSON.stringify(next));
      } catch {}
    } catch (e) {
      setStatus('error');
      setError(e instanceof Error ? e.message : 'Could not sign in');
    }
  }, []);

  const signTransaction = useCallback(
    async (tx: UnsignedTx): Promise<SignedTx> => {
      if (!isStellarChain(tx.chain)) {
        throw new Error(`Unsupported signing chain: ${tx.chain}`);
      }
      const stellar = createStellarWallet(tx.chain, session?.account ?? undefined);
      return stellar.signTransaction(tx);
    },
    [session?.account],
  );

  const connectSolana = useCallback(async () => {
    setError(null);
    try {
      setStatus('connecting');
      const provider = solanaProvider();
      if (!provider) throw new Error('Install a Solana wallet (Phantom or Solflare) to continue');
      const connected = await provider.connect();
      const publicKey =
        (typeof connected === 'object' && connected?.publicKey) || provider.publicKey;
      if (!publicKey) throw new Error('The wallet did not share a public key');
      const account = publicKey.toString();

      setStatus('signing');
      const { message, challenge } = await api.merchant.solanaChallenge(account);
      const signed = await provider.signMessage(new TextEncoder().encode(message), 'utf8');
      const signature = signed instanceof Uint8Array ? signed : signed.signature;
      const next = await api.merchant.solanaToken(challenge, bytesToBase64(signature));
      setSession(next);
      setStatus('ready');
      try {
        localStorage.setItem(STORAGE_KEY, JSON.stringify(next));
      } catch {}
    } catch (e) {
      setStatus('error');
      setError(e instanceof Error ? e.message : 'Could not sign in');
    }
  }, []);

  const disconnect = useCallback(() => {
    setSession(null);
    setStatus('idle');
    try {
      localStorage.removeItem(STORAGE_KEY);
    } catch {}
  }, []);

  return {
    account: session?.account ?? null,
    merchantId: session?.merchantId ?? null,
    token: session?.token ?? null,
    status,
    error,
    connect,
    connectSolana,
    signTransaction,
    disconnect,
  };
}

export const shortAddress = (a: string) => `${a.slice(0, 4)}…${a.slice(-4)}`;
