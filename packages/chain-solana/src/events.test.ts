import {
  KALEA_ESCROW_PROGRAM_ADDRESS,
  Status,
  getConfigChangedEventEncoder,
  getOrderLockedEventEncoder,
  getOrderRefundedEventEncoder,
} from '@kalea/escrow-solana-client';
import { getBase64Decoder, type ReadonlyUint8Array } from '@solana/kit';
import { beforeAll, describe, expect, it } from 'vitest';
import { TOKEN_PROGRAM_ADDRESS } from './accounts.ts';
import { decodeOrderEvent, programDataFromLogs } from './events.ts';
import { EXTERNAL_REF, fixture, type Fixture } from './testing.ts';

let f: Fixture;
beforeAll(async () => {
  f = await fixture();
});

const P = KALEA_ESCROW_PROGRAM_ADDRESS;
const b64 = (bytes: ReadonlyUint8Array) => getBase64Decoder().decode(bytes);
const data = (bytes: ReadonlyUint8Array) => `Program data: ${b64(bytes)}`;

describe('programDataFromLogs', () => {
  it('keeps only data logged while the escrow program is the innermost program', () => {
    const own = new Uint8Array([1, 2, 3]);
    const logs = [
      'Program Caller1111111111111111111111111111111 invoke [1]',
      data(new Uint8Array([9])), // logged by the caller
      `Program ${P} invoke [2]`,
      'Program log: Instruction: Release',
      `Program ${TOKEN_PROGRAM_ADDRESS} invoke [3]`,
      data(new Uint8Array([8])), // logged by the token program
      `Program ${TOKEN_PROGRAM_ADDRESS} success`,
      data(own),
      `Program ${P} consumed 20000 of 200000 compute units`,
      `Program ${P} success`,
      data(new Uint8Array([7])), // the caller again
      'Program Caller1111111111111111111111111111111 success',
    ];
    expect(programDataFromLogs(logs, P)).toEqual({ payloads: [own], truncated: false });
  });

  it('pops a failed inner program', () => {
    const own = new Uint8Array([4]);
    const logs = [
      `Program ${P} invoke [1]`,
      `Program ${TOKEN_PROGRAM_ADDRESS} invoke [2]`,
      `Program ${TOKEN_PROGRAM_ADDRESS} failed: custom program error: 0x1`,
      data(own),
      `Program ${P} success`,
    ];
    expect(programDataFromLogs(logs, P)).toEqual({ payloads: [own], truncated: false });
  });

  it('ignores multi-slice data lines, which emit! never writes', () => {
    const logs = [`Program ${P} invoke [1]`, `Program data: AQ== Ag==`, `Program ${P} success`];
    expect(programDataFromLogs(logs, P)).toEqual({ payloads: [], truncated: false });
  });
});

describe('programDataFromLogs truncation', () => {
  it('reports logs the runtime cut short, keeping what came before', () => {
    const own = new Uint8Array([5]);
    const logs = [`Program ${P} invoke [1]`, data(own), 'Log truncated'];
    expect(programDataFromLogs(logs, P)).toEqual({ payloads: [own], truncated: true });
  });
});

describe('decodeOrderEvent', () => {
  it('reads the external reference from OrderLocked', () => {
    const bytes = getOrderLockedEventEncoder().encode({
      order: f.order,
      depositor: f.depositor.address,
      recipient: f.recipient.address,
      merchant: f.depositor.address,
      total: 1_016_000n,
      paymentDeadline: 1_000n,
      externalRef: Uint8Array.from(Buffer.from(EXTERNAL_REF, 'hex')),
    });
    expect(decodeOrderEvent(new Uint8Array(bytes))).toEqual({
      order: f.order,
      status: 'escrow_locked',
      externalRef: EXTERNAL_REF,
    });
  });

  it.each([
    [Status.Cancelled, 'cancelled'],
    [Status.Expired, 'expired'],
  ] as const)('maps a refund with status %s to %s', (status, expected) => {
    const bytes = getOrderRefundedEventEncoder().encode({ order: f.order, status, amount: 1n });
    expect(decodeOrderEvent(new Uint8Array(bytes))).toEqual({ order: f.order, status: expected });
  });

  it('ignores configuration events and unknown data', () => {
    const config = getConfigChangedEventEncoder().encode({
      admin: f.arbiter.address,
      arbiter: f.arbiter.address,
      operator: f.operator.address,
      rewardVault: f.rewardVault,
      insuranceFund: f.insuranceFund,
      paused: true,
    });
    expect(decodeOrderEvent(new Uint8Array(config))).toBeNull();
    expect(decodeOrderEvent(new Uint8Array([1, 2, 3, 4, 5, 6, 7, 8, 9]))).toBeNull();
  });
});
