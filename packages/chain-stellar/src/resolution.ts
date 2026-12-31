import {
  Address,
  Keypair,
  StrKey,
  Transaction,
  TransactionBuilder,
  buildAuthorizationEntryPreimage,
  hash,
  scValToNative,
  xdr,
} from '@stellar/stellar-sdk';
import type { SignedTx, UnsignedTx } from '@kalea/settlement';
import { STELLAR_NETWORK_PASSPHRASE, type StellarChainId } from './auth';
import { decode, encode, signStellarTransaction, unsigned, withCredentials } from './transactions';

/** What the arbiter approves by signing a `resolve`, read from the payload itself. */
export interface StellarResolution {
  escrowId: string;
  outcome: 'release' | 'refund';
  /** The account whose signers have to sign. */
  arbiter: string;
  /** The last ledger in which it can be used. */
  validUntilLedger: number;
}

function passphraseOf(chain: string): string {
  const passphrase = STELLAR_NETWORK_PASSPHRASE[chain as StellarChainId];
  if (!passphrase) throw new TypeError(`Not a Stellar network: ${chain}`);
  return passphrase;
}

/** Throws unless the payload is one `resolve` and an authorization for that call alone. */
function resolutionIn(payload: string) {
  const refuse = () => new TypeError('The payload is not the resolution of a dispute');
  let action: ReturnType<typeof decode>;
  try {
    action = decode(payload);
  } catch {
    throw refuse();
  }
  const { hostFunction, auth } = action;
  const [entry, ...others] = auth;
  if (hostFunction.type !== 'hostFunctionTypeInvokeContract' || !entry || others.length > 0)
    throw refuse();
  const call = hostFunction.invokeContract;
  const { function: authorized, subInvocations } = entry.rootInvocation;
  const { credentials } = entry;
  if (
    String(call.functionName) !== 'resolve' ||
    call.args.length !== 2 ||
    authorized.type !== 'sorobanAuthorizedFunctionTypeContractFn' ||
    authorized.contractFn.toXDR('base64') !== call.toXDR('base64') ||
    subInvocations.length > 0 ||
    (credentials.type !== 'sorobanCredentialsAddress' &&
      credentials.type !== 'sorobanCredentialsAddressV2')
  )
    throw refuse();
  const [id, fiatWasPaid] = call.args.map((arg) => scValToNative(arg));
  if (typeof id !== 'bigint' || typeof fiatWasPaid !== 'boolean') throw refuse();
  const { address, signatureExpirationLedger, signature } = credentials.value;
  const resolution: StellarResolution = {
    escrowId: `${Address.fromScAddress(call.contractAddress)}:${id}`,
    outcome: fiatWasPaid ? 'release' : 'refund',
    arbiter: Address.fromScAddress(address).toString(),
    validUntilLedger: signatureExpirationLedger,
  };
  return { action, entry, signature, resolution };
}

/** Reads a `resolve` before signing it, so that the signer trusts the payload and not what came with it. */
export const readStellarResolution = ({ chain, payload }: UnsignedTx): StellarResolution => {
  passphraseOf(chain);
  return resolutionIn(payload).resolution;
};

/**
 * Signs a `resolve` with the key of one signer of the arbiter, who says which escrow and outcome they decided. Nothing
 * else in the file is trusted: a payload for another escrow or outcome is refused.
 */
export async function signStellarResolution(
  built: UnsignedTx,
  decided: { escrowId: string; outcome: string },
  secret: string,
): Promise<{ signed: SignedTx; signer: string; resolution: StellarResolution }> {
  const resolution = readStellarResolution(built);
  if (resolution.escrowId !== decided.escrowId || resolution.outcome !== decided.outcome)
    throw new Error(
      `It would ${resolution.outcome} escrow ${resolution.escrowId}, which is not what you decided`,
    );
  const signer = Keypair.fromSecret(secret);
  const signed = await signStellarTransaction(built, signer);
  return { signed, signer: signer.publicKey(), resolution };
}

/**
 * Joins what each signer of the arbiter returned for the same `resolve`. The network checks that they are signers of
 * the account and that their weight is enough. Here each signature has to be valid, and `minimum` signers different.
 */
export function combineStellarResolution(
  built: UnsignedTx,
  signed: readonly SignedTx[],
  minimum: number,
): SignedTx {
  const networkPassphrase = passphraseOf(built.chain);
  const { action, entry, resolution } = resolutionIn(built.payload);
  const digest = hash(
    buildAuthorizationEntryPreimage(entry, resolution.validUntilLedger, networkPassphrase).toXDR(),
  );
  const signatures = new Map<string, xdr.ScVal>();
  for (const { chain, signedPayload } of signed) {
    const answer = resolutionIn(signedPayload);
    if (chain !== built.chain || unsigned(answer.action) !== unsigned(action))
      throw new Error('A signed file is not for this resolution');
    if (answer.signature.type !== 'scvVec') throw new Error('A signed file has no signature');
    for (const item of answer.signature.value ?? []) {
      const { public_key: key, signature } = scValToNative(item) ?? {};
      if (!(key instanceof Uint8Array) || !(signature instanceof Uint8Array))
        throw new Error('A signature has another format');
      const signer = StrKey.encodeEd25519PublicKey(key);
      if (!Keypair.fromPublicKey(signer).verify(digest, signature))
        throw new Error(`The signature of ${signer} is not valid`);
      signatures.set(Buffer.from(key).toString('hex'), item);
    }
  }
  if (signatures.size < minimum)
    throw new Error(`It needs the signatures of ${minimum} signers and has ${signatures.size}`);
  // The network only accepts them ordered by public key.
  const ordered = [...signatures].sort(([a], [b]) => (a < b ? -1 : 1)).map(([, item]) => item);
  const auth = [withCredentials(entry, { signature: xdr.ScVal.scvVec(ordered) })];
  const { hostFunction } = action;
  return {
    chain: built.chain,
    signedPayload: encode(new xdr.InvokeHostFunctionOp({ hostFunction, auth })),
  };
}

/** The hash that a sponsored transaction will have on the network, known before it is submitted. */
export function stellarTransactionHash({ chain, signedPayload }: SignedTx): string {
  const tx = TransactionBuilder.fromXDR(signedPayload, passphraseOf(chain)) as Transaction;
  return Buffer.from(tx.hash()).toString('hex');
}
