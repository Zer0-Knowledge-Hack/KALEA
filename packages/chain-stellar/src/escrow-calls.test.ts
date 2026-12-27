import { Keypair, scValToNative } from '@stellar/stellar-sdk';
import { expect, it } from 'vitest';
import { lockCall, type LockTerms } from './escrow-calls';

it('encodes the lock terms as the contract struct, with its keys in order', () => {
  const account = () => Keypair.random().publicKey();
  const terms: LockTerms = {
    depositor: account(),
    recipient: account(),
    merchant: account(),
    recipientAmount: 30_000_000n,
    reward: 450_000n,
    insurance: 30_000n,
    paymentTimeoutSecs: 900,
    confirmationTimeoutSecs: 3600,
    externalRef: new Uint8Array(32).fill(7),
    arbiter: account(),
    rewardVault: account(),
    insuranceFund: account(),
  };
  const [params] = lockCall('CCR73MFQ7LAKWAGYZZAD3L72XZSODDOTI7AB6YV7BMTOCMVAQO5434OH', terms).args;
  const native = scValToNative(params!);
  expect({ ...native, external_ref: [...native.external_ref] }).toEqual({
    arbiter: terms.arbiter,
    confirmation_timeout: 3600n,
    depositor: terms.depositor,
    external_ref: Array(32).fill(7),
    insurance: 30_000n,
    insurance_fund: terms.insuranceFund,
    merchant: terms.merchant,
    payment_timeout: 900n,
    recipient: terms.recipient,
    recipient_amount: 30_000_000n,
    reward: 450_000n,
    reward_vault: terms.rewardVault,
  });
  // The contract rejects a struct whose keys are not sorted.
  expect(Object.keys(native)).toEqual(Object.keys(native).sort());
});
