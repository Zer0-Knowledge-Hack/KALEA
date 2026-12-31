/**
 * Webhooks of the order status changes, and the reminder of the payment deadline (docs/order-lifecycle.md).
 *
 * A change is stored for delivery in the unit of work that stores the order. Another process sends it later, so an
 * endpoint that fails never delays or changes an order. The signature follows https://www.standardwebhooks.com.
 */
import { createHmac, randomBytes } from 'node:crypto';
import type { Order, OrderStatus } from '@kalea/shared';
import type { Persistence, Repositories, WebhookDelivery } from './persistence/port.js';
import type { SendWebhook } from './webhook-send.js';

export type Party = 'end_user' | 'merchant';

/** How long before the payment deadline the reminder is sent. */
export const REMINDER_LEAD_MS = 90_000;

/** Wait after each failed attempt. The first one is longer than an attempt can take, so none runs twice at once. */
export const RETRY_DELAYS_MS = [30, 2 * 60, 10 * 60, 60 * 60, 6 * 60 * 60, 24 * 60 * 60].map(
  (secs) => secs * 1000,
);

const SECRET_PREFIX = 'whsec_';
export const newWebhookSecret = () => SECRET_PREFIX + randomBytes(32).toString('base64');

/** Who has to act for the order to go on. Null when it is closed or in dispute. */
export function actionRequiredBy({ side, status }: Pick<Order, 'side' | 'status'>): Party | null {
  const fiatPayer: Party = side === 'buy' ? 'end_user' : 'merchant';
  const usdcPayer: Party = side === 'buy' ? 'merchant' : 'end_user';
  if (status === 'escrow_locked') return fiatPayer;
  return status === 'created' || status === 'fiat_sent' ? usdcPayer : null;
}

/** It names no person, account or reference of the integrator: only the order id and its state. */
const dataOf = (order: Order) => ({
  orderId: order.id,
  status: order.status,
  side: order.side,
  actionRequiredBy: actionRequiredBy(order),
  paymentDeadline: order.paymentDeadline,
});

/** Must run inside the unit of work that saves `order`. Does nothing for an integrator without an endpoint. */
export async function recordStatusChange(
  repos: Repositories,
  order: Order,
  previousStatus: OrderStatus,
): Promise<void> {
  if (!(await repos.webhooks.endpoint(order.integratorId))) return;
  const add = (type: WebhookDelivery['type'], at: string, data: object) =>
    repos.webhooks.add({
      id: `evt_${crypto.randomUUID()}`,
      integratorId: order.integratorId,
      orderId: order.id,
      type,
      body: JSON.stringify({ type, timestamp: at, data }),
      attempts: 0,
      nextAttemptAt: at,
    });
  await add('order.status_changed', order.updatedAt, { ...dataOf(order), previousStatus });
  if (order.status === 'escrow_locked' && order.paymentDeadline)
    await add(
      'order.payment_reminder',
      new Date(Date.parse(order.paymentDeadline) - REMINDER_LEAD_MS).toISOString(),
      dataOf(order),
    );
}

/** The headers that let the integrator verify `body`. */
export function signedHeaders(
  id: string,
  body: string,
  secret: string,
  now: number,
): Record<string, string> {
  const timestamp = String(Math.floor(now / 1000));
  const signature = createHmac('sha256', Buffer.from(secret.slice(SECRET_PREFIX.length), 'base64'))
    .update(`${id}.${timestamp}.${body}`)
    .digest('base64');
  return {
    'Content-Type': 'application/json',
    'webhook-id': id,
    'webhook-timestamp': timestamp,
    'webhook-signature': `v1,${signature}`,
  };
}

/** Whether the payer still has to mark the payment. Throws after the deadline, when it is too late to remind them. */
async function isReminderDue(repos: Repositories, orderId: string, now: number): Promise<boolean> {
  const order = await repos.orders.get(orderId);
  if (order?.status !== 'escrow_locked' || !order.paymentDeadline) return false;
  const transactions = await repos.transactions.byOrder(orderId);
  if (transactions.some((t) => t.action === 'mark_paid' && t.confirmed)) return false;
  if (now >= Date.parse(order.paymentDeadline)) throw new ReminderTooLate();
  return true;
}

class ReminderTooLate extends Error {
  override message = 'The payment deadline passed before the reminder was delivered';
}

export interface DeliverWebhooksOptions {
  persistence: Persistence;
  send: SendWebhook;
  /** Most deliveries attempted in this pass. */
  limit: number;
  now?: () => number;
  report?: (problem: { id: string; integratorId: string; last: boolean; error: unknown }) => void;
}

/** One pass over the deliveries that are due. Returns how many it took. Passes can overlap. */
export async function deliverWebhooks({
  persistence,
  send,
  limit,
  now = Date.now,
  report = (problem) => console.warn('Webhook not delivered:', problem),
}: DeliverWebhooksOptions): Promise<number> {
  const at = now();
  // Taking one also sets its next attempt, so a process that stops in the middle does not lose it.
  const taken = await persistence.webhooks.takeDue(
    new Date(at).toISOString(),
    RETRY_DELAYS_MS.map((ms) => new Date(at + ms).toISOString()),
    limit,
  );
  await Promise.all(
    taken.map(async ({ id, integratorId, orderId, type, body, nextAttemptAt }) => {
      try {
        const endpoint = await persistence.webhooks.endpoint(integratorId);
        const wanted =
          endpoint &&
          (type !== 'order.payment_reminder' || (await isReminderDue(persistence, orderId, now())));
        if (wanted) {
          const headers = signedHeaders(id, body, endpoint.secret, now());
          const status = await send({ url: endpoint.url, headers, body });
          if (status < 200 || status > 299) throw new Error(`The endpoint answered ${status}`);
        }
        await persistence.webhooks.remove(id);
      } catch (error) {
        const late = error instanceof ReminderTooLate;
        report({ id, integratorId, last: late || nextAttemptAt === null, error });
        if (late) await persistence.webhooks.remove(id);
      }
    }),
  );
  return taken.length;
}

/**
 * Delivers what is due now and what becomes due in the next `windowMs`, at its time, up to `max` attempts. For a
 * scheduler that runs once per window.
 */
export async function deliverWebhooksDuring({
  windowMs,
  max,
  sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
  ...options
}: DeliverWebhooksOptions & {
  windowMs: number;
  max: number;
  sleep?: (ms: number) => Promise<unknown>;
}): Promise<void> {
  const now = options.now ?? Date.now;
  const end = now() + windowMs;
  let left = max;
  while (left > 0) {
    const taken = await deliverWebhooks({ ...options, limit: Math.min(options.limit, left) });
    left -= taken;
    if (taken > 0) continue;
    const next = await options.persistence.webhooks.nextAttemptAt();
    if (next === undefined || Date.parse(next) >= end) return;
    await sleep(Math.max(Date.parse(next) - now(), 100));
  }
}

/** For servers that keep running: a pass every five seconds, never two at once. */
export function runWebhookLoop(options: DeliverWebhooksOptions): void {
  const loop = async () => {
    await deliverWebhooks(options).catch((error: unknown) => console.warn('Webhooks:', error));
    setTimeout(loop, 5_000);
  };
  void loop();
}
