import { nativeToScVal, xdr } from '@stellar/stellar-sdk';
import type { ContractCall } from './sponsored-call';

/** The `LockParams` of `kalea-escrow`. Accounts are raw Stellar addresses, amounts are base units. */
export interface LockTerms {
  depositor: string;
  recipient: string;
  merchant: string;
  recipientAmount: bigint;
  reward: bigint;
  insurance: bigint;
  paymentTimeoutSecs: number;
  confirmationTimeoutSecs: number;
  /** 32 bytes, used once per depositor. */
  externalRef: Uint8Array;
  /** The lock fails unless these three match the contract configuration. */
  arbiter: string;
  rewardVault: string;
  insuranceFund: string;
}

const address = (value: string) => nativeToScVal(value, { type: 'address' });
const i128 = (value: bigint) => nativeToScVal(value, { type: 'i128' });
const u64 = (value: bigint | number) => nativeToScVal(value, { type: 'u64' });

/** A contract struct is a map with its keys in order. */
const struct = (fields: Record<string, xdr.ScVal>) =>
  xdr.ScVal.scvMap(
    Object.keys(fields)
      .sort()
      .map((key) => new xdr.ScMapEntry({ key: xdr.ScVal.scvSymbol(key), val: fields[key]! })),
  );

export function lockCall(contractId: string, terms: LockTerms): ContractCall {
  const params = struct({
    depositor: address(terms.depositor),
    recipient: address(terms.recipient),
    merchant: address(terms.merchant),
    recipient_amount: i128(terms.recipientAmount),
    reward: i128(terms.reward),
    insurance: i128(terms.insurance),
    payment_timeout: u64(terms.paymentTimeoutSecs),
    confirmation_timeout: u64(terms.confirmationTimeoutSecs),
    external_ref: nativeToScVal(terms.externalRef),
    arbiter: address(terms.arbiter),
    reward_vault: address(terms.rewardVault),
    insurance_fund: address(terms.insuranceFund),
  });
  return { contractId, method: 'lock', args: [params] };
}

/** The deposit that `lock` makes from inside: all the USDC of the order, to the escrow. */
export const depositCall = (contractId: string, terms: LockTerms, token: string): ContractCall => ({
  contractId: token,
  method: 'transfer',
  args: [
    address(terms.depositor),
    address(contractId),
    i128(terms.recipientAmount + terms.reward + terms.insurance),
  ],
});

/** `evidence` is the 32-byte hash of the payment receipt. */
export const markPaidCall = (
  contractId: string,
  id: bigint,
  evidence: Uint8Array,
): ContractCall => ({
  contractId,
  method: 'mark_paid',
  args: [u64(id), nativeToScVal(evidence)],
});

export const releaseCall = (contractId: string, id: bigint): ContractCall => ({
  contractId,
  method: 'release',
  args: [u64(id)],
});

export const cancelCall = (contractId: string, id: bigint, caller: string): ContractCall => ({
  contractId,
  method: 'cancel',
  args: [u64(id), address(caller)],
});

export const expireCall = (contractId: string, id: bigint): ContractCall => ({
  contractId,
  method: 'expire',
  args: [u64(id)],
});

export const disputeCall = (contractId: string, id: bigint, caller: string): ContractCall => ({
  contractId,
  method: 'dispute',
  args: [u64(id), address(caller)],
});

/** `fiatWasPaid` releases the escrow to the recipient; otherwise it goes back to the depositor. */
export const resolveCall = (
  contractId: string,
  id: bigint,
  fiatWasPaid: boolean,
): ContractCall => ({
  contractId,
  method: 'resolve',
  args: [u64(id), nativeToScVal(fiatWasPaid)],
});
