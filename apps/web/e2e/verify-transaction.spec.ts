import { readFileSync } from 'node:fs';
import { Asset, Keypair, xdr } from '@stellar/stellar-sdk';
import { expect, test } from '@playwright/test';
import {
  depositCall,
  lockCall,
  releaseCall,
  type LockTerms,
} from '../../../packages/chain-stellar/src/escrow-calls';
import type { ContractCall } from '../../../packages/chain-stellar/src/sponsored-call';
import type { OrderAction } from '../src/lib/api';
import { ESCROW_CONTRACT_ID, PILOT_CHAIN, USDC_CONTRACT_ID } from '../src/lib/escrow-contracts';
import { assertTransactionMatches, type SigningRequest } from '../src/lib/verify-transaction';
import {
  EVIDENCE,
  MERCHANT,
  callsOf,
  honestPayload,
  lockTerms,
  makeOrder,
  payloadOf,
} from './escrow-fixtures';

const OTHER_CONTRACT = 'CAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAABSC4';
const STRANGER = Keypair.random().publicKey();

const order = makeOrder();
const locked = makeOrder({ status: 'fiat_sent' });

function request(
  action: OrderAction,
  payload?: string,
  change: Partial<SigningRequest> = {},
): SigningRequest {
  const target = change.order ?? (action === 'lock' ? order : locked);
  return {
    order: target,
    action,
    ...(action === 'mark_paid' && { evidence: EVIDENCE }),
    account: `stellar:testnet:${MERCHANT}`,
    transaction: { chain: 'stellar:testnet', payload: payload ?? honestPayload(target, action) },
    ...change,
  };
}

/** A payload whose host function and authorization are both `call`, signed by the merchant. */
const signedByMerchant = (call: ContractCall, inside: ContractCall[] = []) =>
  payloadOf(call, [{ signer: MERCHANT, call, inside }]);

const deposit = (change: Partial<LockTerms> = {}) =>
  depositCall(ESCROW_CONTRACT_ID, lockTerms(order, change), USDC_CONTRACT_ID);

const lockWith = (change: Partial<LockTerms>) =>
  signedByMerchant(lockCall(ESCROW_CONTRACT_ID, lockTerms(order, change)), [deposit(change)]);

const release = releaseCall(ESCROW_CONTRACT_ID, 7n);
const lock = callsOf(order, 'lock').call;

/** An honest lock with a string where the contract takes the address of the arbiter. */
function lockWithArbiterText(): string {
  const [params] = lock.args;
  if (params?.type !== 'scvMap') throw new Error('a lock takes a map');
  const changed = params.map!.map((entry) =>
    String(entry.key.value) === 'arbiter'
      ? new xdr.ScMapEntry({ key: entry.key, val: xdr.ScVal.scvString('arbiter') })
      : entry,
  );
  return signedByMerchant({ ...lock, args: [xdr.ScVal.scvMap(changed)] }, [deposit()]);
}

function markPaidWithoutHash(): SigningRequest {
  const { evidence: _evidence, ...rest } = request('mark_paid');
  return rest;
}

const refusals: [string, RegExp, SigningRequest][] = [
  [
    'another chain than the order',
    /network/,
    request('release', undefined, {
      transaction: { chain: 'stellar:pubnet', payload: honestPayload(locked, 'release') },
    }),
  ],
  [
    'a network outside the pilot',
    /network/,
    request('release', honestPayload(locked, 'release'), {
      order: { ...locked, chain: 'stellar:pubnet' },
      transaction: { chain: 'stellar:pubnet', payload: honestPayload(locked, 'release') },
    }),
  ],
  ['an unreadable payload', /unreadable/, request('release', 'AAAA')],
  [
    'another contract',
    /escrow contract/,
    request('release', signedByMerchant(releaseCall(OTHER_CONTRACT, 7n))),
  ],
  ['another method', /method/, request('release', honestPayload(locked, 'cancel'))],
  [
    'another escrow',
    /arguments/,
    request('release', signedByMerchant(releaseCall(ESCROW_CONTRACT_ID, 8n))),
  ],
  [
    'an escrow of another deployment',
    /escrow of this order/,
    request('release', undefined, {
      order: { ...locked, escrowId: `${OTHER_CONTRACT}:7` },
    }),
  ],
  [
    'another receipt hash',
    /arguments/,
    request('mark_paid', honestPayload(locked, 'mark_paid'), { evidence: 'f'.repeat(64) }),
  ],
  ['another recipient', /arguments/, request('lock', lockWith({ recipient: STRANGER }))],
  ['another merchant', /arguments/, request('lock', lockWith({ merchant: STRANGER }))],
  ['another depositor', /arguments/, request('lock', lockWith({ depositor: STRANGER }))],
  ['another amount', /arguments/, request('lock', lockWith({ recipientAmount: 1n }))],
  ['another reward', /arguments/, request('lock', lockWith({ reward: 1n }))],
  ['another insurance', /arguments/, request('lock', lockWith({ insurance: 1n }))],
  ['another payment timeout', /arguments/, request('lock', lockWith({ paymentTimeoutSecs: 60 }))],
  [
    'another order reference',
    /arguments/,
    request('lock', lockWith({ externalRef: new Uint8Array(32) })),
  ],
  [
    'a lock of an off-ramp order',
    /lock/,
    request('lock', honestPayload(order, 'lock'), { order: { ...order, side: 'sell' } }),
  ],
  [
    'an account that is not the merchant of the order',
    /merchant account/,
    request('release', undefined, { account: STRANGER }),
  ],
  [
    'an authorization of another account',
    /merchant account/,
    request('release', payloadOf(release, [{ signer: STRANGER, call: release }])),
  ],
  [
    'an authorization of the source account',
    /merchant account/,
    request('release', payloadOf(release, [{ call: release }])),
  ],
  [
    'a second authorization',
    /exactly one authorization/,
    request(
      'release',
      payloadOf(release, [
        { signer: MERCHANT, call: release },
        { signer: MERCHANT, call: deposit() },
      ]),
    ),
  ],
  ['no authorization', /exactly one authorization/, request('release', payloadOf(release, []))],
  [
    'an authorization of another call',
    /authorizes another call/,
    request('release', payloadOf(release, [{ signer: MERCHANT, call: deposit() }])),
  ],
  [
    'a transfer inside another action',
    /other calls/,
    request('release', signedByMerchant(release, [deposit()])),
  ],
  ['a lock without its transfer', /other calls/, request('lock', signedByMerchant(lock))],
  [
    'a lock with two transfers',
    /other calls/,
    request('lock', signedByMerchant(lock, [deposit(), deposit()])),
  ],
  [
    'a transfer to another account',
    /other calls/,
    request(
      'lock',
      signedByMerchant(lock, [depositCall(OTHER_CONTRACT, lockTerms(order), USDC_CONTRACT_ID)]),
    ),
  ],
  [
    'a transfer of another amount',
    /other calls/,
    request('lock', signedByMerchant(lock, [deposit({ reward: units(50) })])),
  ],
  [
    'a transfer of another token',
    /other calls/,
    request(
      'lock',
      signedByMerchant(lock, [depositCall(ESCROW_CONTRACT_ID, lockTerms(order), OTHER_CONTRACT)]),
    ),
  ],
  [
    'another token function',
    /other calls/,
    request('lock', signedByMerchant(lock, [{ ...deposit(), method: 'approve' }])),
  ],
  [
    'a host function that is not a contract call',
    /escrow contract/,
    request(
      'release',
      new xdr.InvokeHostFunctionOp({
        hostFunction: xdr.HostFunction.hostFunctionTypeUploadContractWasm(Buffer.from('wasm')),
        auth: [],
      }).toXDR('base64'),
    ),
  ],
  [
    'a lock without an account to receive the USDC',
    /receive the USDC/,
    request('lock', honestPayload(order, 'lock'), {
      order: makeOrder({ endUserAccount: undefined }),
    }),
  ],
  ['a lock whose arbiter is not an address', /arguments/, request('lock', lockWithArbiterText())],
  ['a mark_paid without a receipt hash', /receipt hash/, markPaidWithoutHash()],
];

function units(amount: number) {
  return BigInt(amount * 1e7);
}

test.describe('transaction check before signing', () => {
  for (const action of ['lock', 'mark_paid', 'release', 'cancel', 'dispute'] as const) {
    test(`accepts an honest ${action}`, async () => {
      await expect(assertTransactionMatches(request(action))).resolves.toBeUndefined();
    });
  }

  for (const [name, reason, refused] of refusals) {
    test(`refuses ${name}`, async () => {
      await expect(assertTransactionMatches(refused)).rejects.toThrow(reason);
    });
  }

  test('the built-in contracts are the deployed ones', () => {
    const wrangler = readFileSync(new URL('../../api/wrangler.jsonc', import.meta.url), 'utf8');
    expect(wrangler).toContain(`"ESCROW_CONTRACT_ID": "${ESCROW_CONTRACT_ID}"`);
    const circle = new Asset('USDC', 'GBBD47IF6LWK7P7MDEVSCWR7DPUWV3NY3DTQEVFL4NAT4AQH3ZLLFLA5');
    expect(USDC_CONTRACT_ID).toBe(circle.contractId('Test SDF Network ; September 2015'));
    expect(PILOT_CHAIN).toBe('stellar:testnet');
  });
});
