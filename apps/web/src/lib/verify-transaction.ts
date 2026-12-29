import type { UnsignedTx } from '@kalea/settlement';
import { CHAIN_USDC_DECIMALS, parseAccountRef, toBaseUnits, type ChainId } from '@kalea/shared';
import type { MerchantOrder, OrderAction } from './api';
import { ESCROW_CONTRACT_ID, PILOT_CHAIN, USDC_CONTRACT_ID } from './escrow-contracts';

export interface SigningRequest {
  /** The order as the merchant sees it. */
  order: MerchantOrder;
  action: OrderAction;
  /** SHA-256 hex of the receipt; only for `mark_paid`. */
  evidence?: string;
  /** The account of the signed-in merchant, raw or CAIP-10. */
  account: string;
  transaction: UnsignedTx;
}

/** The transaction of the server is not the action on screen, so it must not reach the wallet. */
export class TransactionMismatchError extends Error {
  constructor(reason: string) {
    super(reason);
    this.name = 'TransactionMismatchError';
  }
}

function refuseUnless(condition: unknown, reason: string): asserts condition {
  if (!condition) throw new TransactionMismatchError(reason);
}

/** The raw address of an account given raw or as CAIP-10 on `chain`; undefined when it is on another network. */
function addressOn(chain: ChainId, account: string | undefined): string | undefined {
  if (!account?.includes(':')) return account;
  const parsed = parseAccountRef(account);
  return parsed.chain === chain ? parsed.address : undefined;
}

/**
 * Rejects with {@link TransactionMismatchError} unless the payload is exactly the chosen action on the order on screen:
 * the expected call of the built-in escrow, authorized only by the signed-in merchant, with only the USDC deposit
 * inside a `lock` and nothing inside any other action (docs/adr/0002-stellar-testnet-pilot.md, section 3).
 *
 * The arbiter, reward vault and insurance fund of a `lock` are not compared: the contract rejects other values.
 */
export async function assertTransactionMatches({
  order,
  action,
  evidence,
  account,
  transaction,
}: SigningRequest): Promise<void> {
  refuseUnless(
    transaction.chain === order.chain && transaction.chain === PILOT_CHAIN,
    `wrong network: ${transaction.chain}`,
  );
  const merchant = addressOn(PILOT_CHAIN, order.merchantAccount);
  refuseUnless(
    merchant && merchant === addressOn(PILOT_CHAIN, account),
    'the signed-in account is not the merchant account of this order',
  );

  // Lazy-loaded: keeps stellar-sdk out of the initial dashboard bundle and static HTML build.
  const { Address, nativeToScVal, xdr } = await import('@stellar/stellar-sdk');
  const address = (value: string) => nativeToScVal(value, { type: 'address' });
  const u64 = (value: bigint | number) => nativeToScVal(value, { type: 'u64' });
  const i128 = (value: bigint) => nativeToScVal(value, { type: 'i128' });
  const hex = (value: string) =>
    nativeToScVal(Uint8Array.from(value.match(/../g) ?? [], (byte) => parseInt(byte, 16)));

  let operation;
  try {
    operation = xdr.InvokeHostFunctionOp.fromXDR(transaction.payload, 'base64');
  } catch {
    throw new TransactionMismatchError('unreadable transaction');
  }
  const { hostFunction, auth } = operation;
  refuseUnless(
    hostFunction.type === 'hostFunctionTypeInvokeContract',
    'not a call to the escrow contract',
  );
  const call = hostFunction.invokeContract;
  refuseUnless(
    Address.fromScAddress(call.contractAddress).toString() === ESCROW_CONTRACT_ID,
    'not a call to the escrow contract',
  );
  refuseUnless(String(call.functionName) === action, `the method is not ${action}`);

  const decimals = CHAIN_USDC_DECIMALS[PILOT_CHAIN];
  const units = (amount: number) => toBaseUnits(amount, decimals, 'floor');

  async function lockArgs() {
    refuseUnless(order.side === 'buy', 'the merchant does not lock the escrow of this order');
    const recipient = addressOn(PILOT_CHAIN, order.endUserAccount);
    refuseUnless(recipient, 'the order has no account to receive the USDC');
    const recipientAmount = units(order.usdcAmount);
    const reward = units(order.merchantRewardUsdc);
    const externalRef = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(order.id));
    const fields: Record<string, ReturnType<typeof address>> = {
      depositor: address(merchant!),
      recipient: address(recipient),
      merchant: address(merchant!),
      recipient_amount: i128(recipientAmount),
      reward: i128(reward),
      insurance: i128(units(order.escrowUsdc) - recipientAmount - reward),
      payment_timeout: u64(order.paymentTimeoutSecs),
      confirmation_timeout: u64(order.confirmationTimeoutSecs),
      external_ref: nativeToScVal(new Uint8Array(externalRef)),
    };
    // Taken from the payload, and required to be addresses.
    const [params] = call.args;
    refuseUnless(params?.type === 'scvMap', 'the arguments do not match the order');
    for (const name of ['arbiter', 'reward_vault', 'insurance_fund']) {
      const found = params.map?.find((entry) => String(entry.key.value) === name)?.val;
      refuseUnless(found?.type === 'scvAddress', 'the arguments do not match the order');
      fields[name] = found;
    }
    // A contract struct is a map with its keys in order.
    return [
      xdr.ScVal.scvMap(
        Object.keys(fields)
          .sort()
          .map((key) => new xdr.ScMapEntry({ key: xdr.ScVal.scvSymbol(key), val: fields[key]! })),
      ),
    ];
  }

  function escrowArgs() {
    const [contract, id, ...rest] = order.escrowId?.split(':') ?? [];
    refuseUnless(
      contract === ESCROW_CONTRACT_ID && /^\d+$/.test(id ?? '') && rest.length === 0,
      'the escrow of this order is not in the escrow contract',
    );
    const escrow = u64(BigInt(id!));
    if (action === 'release') return [escrow];
    if (action !== 'mark_paid') return [escrow, address(merchant!)];
    refuseUnless(evidence, 'there is no receipt hash');
    return [escrow, hex(evidence)];
  }

  const expected = new xdr.InvokeContractArgs({
    contractAddress: call.contractAddress,
    functionName: action,
    args: action === 'lock' ? await lockArgs() : escrowArgs(),
  });
  const same = (a: typeof expected, b: typeof expected) => a.toXDR('base64') === b.toXDR('base64');
  refuseUnless(same(call, expected), 'the arguments do not match the order');

  const [entry, ...others] = auth;
  refuseUnless(entry && others.length === 0, 'expected exactly one authorization');
  const { credentials, rootInvocation } = entry;
  refuseUnless(
    (credentials.type === 'sorobanCredentialsAddress' ||
      credentials.type === 'sorobanCredentialsAddressV2') &&
      Address.fromScAddress(credentials.value.address).toString() === merchant,
    'the authorization is not for the merchant account',
  );
  const { function: authorized, subInvocations } = rootInvocation;
  refuseUnless(
    authorized.type === 'sorobanAuthorizedFunctionTypeContractFn' &&
      same(authorized.contractFn, expected),
    'it authorizes another call',
  );

  const deposit =
    action === 'lock'
      ? new xdr.InvokeContractArgs({
          contractAddress: new Address(USDC_CONTRACT_ID).toScAddress(),
          functionName: 'transfer',
          args: [address(merchant), address(ESCROW_CONTRACT_ID), i128(units(order.escrowUsdc))],
        })
      : undefined;
  const [inner, ...more] = subInvocations;
  refuseUnless(
    deposit
      ? inner &&
          more.length === 0 &&
          inner.subInvocations.length === 0 &&
          inner.function.type === 'sorobanAuthorizedFunctionTypeContractFn' &&
          same(inner.function.contractFn, deposit)
      : !inner,
    'it authorizes other calls than the expected ones',
  );
}
