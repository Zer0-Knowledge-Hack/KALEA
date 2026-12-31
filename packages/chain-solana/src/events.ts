import type { OrderStatus } from '@kalea/shared';
import {
  KaleaEscrowEvent,
  identifyKaleaEscrowEvent,
  parseFiatMarkedSentEvent,
  parseOrderDisputedEvent,
  parseOrderLockedEvent,
  parseOrderRefundedEvent,
  parseOrderReleasedEvent,
} from '@kalea/escrow-solana-client';
import { getBase64Encoder, type Address } from '@solana/kit';
import { STATUS_MAP, bytesToHex } from './accounts.ts';

/**
 * Returns the `emit!` payloads logged by `program` itself, in order. A `Program data:` line counts
 * only while `program` is the innermost running program, so data logged by a program it calls, or
 * by a program that calls it, is ignored. `truncated` is set when the runtime cut the logs short.
 */
export function programDataFromLogs(
  logs: readonly string[],
  program: Address,
): { payloads: Uint8Array[]; truncated: boolean } {
  const stack: string[] = [];
  const out: Uint8Array[] = [];
  for (const line of logs) {
    // The runtime stops logging past its limit, so later events of this transaction are lost.
    if (line === 'Log truncated') return { payloads: out, truncated: true };
    const invoke = /^Program (\S+) invoke \[\d+\]$/.exec(line);
    if (invoke) {
      stack.push(invoke[1]!);
      continue;
    }
    if (/^Program \S+ (success|failed\b.*)$/.test(line)) {
      stack.pop();
      continue;
    }
    if (stack.at(-1) !== program || !line.startsWith('Program data: ')) continue;
    const parts = line.slice('Program data: '.length).split(' ');
    // `emit!` logs one slice: discriminator and payload.
    if (parts.length === 1) out.push(new Uint8Array(getBase64Encoder().encode(parts[0]!)));
  }
  return { payloads: out, truncated: false };
}

/** An order event of the escrow program, before its external reference is looked up. */
export interface OrderEvent {
  order: Address;
  status: Exclude<OrderStatus, 'created'>;
  /** Set only by `OrderLocked`, the one event that carries it. */
  externalRef?: string;
}

/** Decodes an escrow event; `null` for configuration events and anything unrecognized. */
export function decodeOrderEvent(data: Uint8Array): OrderEvent | null {
  let kind: KaleaEscrowEvent;
  try {
    kind = identifyKaleaEscrowEvent(data);
  } catch {
    return null;
  }
  switch (kind) {
    case KaleaEscrowEvent.OrderLocked: {
      const e = parseOrderLockedEvent(data);
      return { order: e.order, status: 'escrow_locked', externalRef: bytesToHex(e.externalRef) };
    }
    case KaleaEscrowEvent.FiatMarkedSent:
      return { order: parseFiatMarkedSentEvent(data).order, status: 'fiat_sent' };
    case KaleaEscrowEvent.OrderDisputed:
      return { order: parseOrderDisputedEvent(data).order, status: 'disputed' };
    case KaleaEscrowEvent.OrderReleased:
      return { order: parseOrderReleasedEvent(data).order, status: 'released' };
    case KaleaEscrowEvent.OrderRefunded: {
      const e = parseOrderRefundedEvent(data);
      return { order: e.order, status: STATUS_MAP[e.status] };
    }
    default:
      return null;
  }
}
