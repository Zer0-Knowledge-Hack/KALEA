/** Transactions with the shape `packages/chain-stellar` builds, from its own call builders. */
import { Address, Keypair, hash, nativeToScVal, xdr } from '@stellar/stellar-sdk';
import {
  cancelCall,
  depositCall,
  disputeCall,
  lockCall,
  markPaidCall,
  releaseCall,
  type LockTerms,
} from '../../../packages/chain-stellar/src/escrow-calls';
import type { ContractCall } from '../../../packages/chain-stellar/src/sponsored-call';
import type { MerchantOrder, OrderAction } from '../src/lib/api';
import { ESCROW_CONTRACT_ID, USDC_CONTRACT_ID } from '../src/lib/escrow-contracts';

export const MERCHANT_KEYPAIR = Keypair.random();
export const MERCHANT = MERCHANT_KEYPAIR.publicKey();
export const END_USER = Keypair.random().publicKey();
export const EVIDENCE = 'e'.repeat(64);

export function makeOrder(overrides: Partial<MerchantOrder> = {}): MerchantOrder {
  return {
    id: 'ord_default',
    chain: 'stellar:testnet',
    kind: 'transfer',
    side: 'buy',
    country: 'BO',
    fiatCurrency: 'BOB',
    rail: 'qr_simple',
    rate: 10,
    fiatAmount: 1000,
    usdcAmount: 100,
    escrowUsdc: 101.6,
    merchantRewardUsdc: 1.5,
    settlesOnChain: true,
    paymentTimeoutSecs: 1800,
    confirmationTimeoutSecs: 3600,
    paymentDeadline: null,
    status: 'created',
    escrowId: `${ESCROW_CONTRACT_ID}:7`,
    merchantId: 'mrc_test_pilot',
    merchantAccount: `stellar:testnet:${MERCHANT}`,
    endUserAccount: `stellar:testnet:${END_USER}`,
    createdAt: '2026-12-28T00:00:00.000Z',
    updatedAt: '2026-12-28T00:00:00.000Z',
    ...overrides,
  };
}

const units = (amount: number) => BigInt(Math.round(amount * 1e7));

export function lockTerms(order: MerchantOrder, change: Partial<LockTerms> = {}): LockTerms {
  const recipientAmount = units(order.usdcAmount);
  const reward = units(order.merchantRewardUsdc);
  return {
    depositor: MERCHANT,
    recipient: END_USER,
    merchant: MERCHANT,
    recipientAmount,
    reward,
    insurance: units(order.escrowUsdc) - recipientAmount - reward,
    paymentTimeoutSecs: order.paymentTimeoutSecs,
    confirmationTimeoutSecs: order.confirmationTimeoutSecs,
    externalRef: hash(Buffer.from(order.id)),
    arbiter: Keypair.random().publicKey(),
    rewardVault: Keypair.random().publicKey(),
    insuranceFund: Keypair.random().publicKey(),
    ...change,
  };
}

export function callsOf(
  order: MerchantOrder,
  action: OrderAction,
): { call: ContractCall; inside: ContractCall[] } {
  if (action === 'lock') {
    const terms = lockTerms(order);
    return {
      call: lockCall(ESCROW_CONTRACT_ID, terms),
      inside: [depositCall(ESCROW_CONTRACT_ID, terms, USDC_CONTRACT_ID)],
    };
  }
  const call = {
    mark_paid: () => markPaidCall(ESCROW_CONTRACT_ID, 7n, Buffer.from(EVIDENCE, 'hex')),
    release: () => releaseCall(ESCROW_CONTRACT_ID, 7n),
    cancel: () => cancelCall(ESCROW_CONTRACT_ID, 7n, MERCHANT),
    dispute: () => disputeCall(ESCROW_CONTRACT_ID, 7n, MERCHANT),
  }[action]();
  return { call, inside: [] };
}

const argsOf = ({ contractId, method, args }: ContractCall) =>
  new xdr.InvokeContractArgs({
    contractAddress: new Address(contractId).toScAddress(),
    functionName: method,
    args,
  });

const invocationOf = (
  call: ContractCall,
  inside: ContractCall[] = [],
): xdr.SorobanAuthorizedInvocation =>
  new xdr.SorobanAuthorizedInvocation({
    function: xdr.SorobanAuthorizedFunction.sorobanAuthorizedFunctionTypeContractFn(argsOf(call)),
    subInvocations: inside.map((inner) => invocationOf(inner)),
  });

export interface Entry {
  /** Undefined for the source account. */
  signer?: string | undefined;
  call: ContractCall;
  inside?: ContractCall[];
}

export function payloadOf(call: ContractCall, entries: Entry[]): string {
  const auth = entries.map(
    ({ signer, call: authorized, inside }) =>
      new xdr.SorobanAuthorizationEntry({
        credentials:
          signer === undefined
            ? xdr.SorobanCredentials.sorobanCredentialsSourceAccount()
            : xdr.SorobanCredentials.sorobanCredentialsAddress(
                new xdr.SorobanAddressCredentials({
                  address: new Address(signer).toScAddress(),
                  nonce: nativeToScVal(1n, { type: 'i64' }).value as xdr.Int64,
                  signatureExpirationLedger: 500_000,
                  signature: xdr.ScVal.scvVoid(),
                }),
              ),
        rootInvocation: invocationOf(authorized, inside),
      }),
  );
  return new xdr.InvokeHostFunctionOp({
    hostFunction: xdr.HostFunction.hostFunctionTypeInvokeContract(argsOf(call)),
    auth,
  }).toXDR('base64');
}

/** What the API returns for an honest build of the action. */
export function honestPayload(order: MerchantOrder, action: OrderAction): string {
  const { call, inside } = callsOf(order, action);
  return payloadOf(call, [{ signer: MERCHANT, call, inside }]);
}
