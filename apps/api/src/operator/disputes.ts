import {
  SponsorRejectedError,
  TransactionFailedError,
  TransactionUnknownError,
  type FeeSponsorPort,
  type SettlementPort,
  type SignedTx,
  type UnsignedTx,
} from '@kalea/settlement';
import type { Order } from '@kalea/shared';
import { z } from 'zod';
import { SIMULATED_ESCROW } from '../lifecycle.js';
import type { OrderTransaction, Persistence, Repositories } from '../persistence/port.js';
import { RESOLUTION_REASONS, type ResolutionOutcome } from '../resolution.js';

/** Each signer works on their own machine, so a resolution lasts longer than the other actions (ADR 0002, section 3). */
export const RESOLUTION_WINDOW_MS = 60 * 60_000;
/** The arbiter is a multisig of at least 2 of 3 keys (docs/escrow-spec.md, section 2.2). */
export const ARBITER_SIGNATURES = 2;
const SUBMIT_ATTEMPTS = 3;

/** How a dispute is settled on the network of its order. */
export interface DisputeNetwork {
  settlement: Pick<SettlementPort, 'chain' | 'buildResolve' | 'submit'>;
  feeSponsor: Pick<FeeSponsorPort, 'sponsor'>;
  combine(built: UnsignedTx, signed: readonly SignedTx[], minimum: number): SignedTx;
  /** The hash of a sponsored transaction, before it is sent. */
  hashOf(sponsored: SignedTx): string;
}

const resolutionSchema = z.strictObject({
  outcome: z.enum(['release', 'refund']),
  reason: z.string(),
});

/** The file that `dispute:build` writes and each signer reads. */
export const builtFileSchema = z.object({
  id: z.string(),
  orderId: z.string(),
  escrowId: z.string(),
  outcome: z.enum(['release', 'refund']),
  reason: z.string(),
  chain: z.string().transform((chain) => chain as UnsignedTx['chain']),
  payload: z.string(),
  expiresAt: z.string(),
});
export type BuiltFile = z.infer<typeof builtFileSchema>;

/** The file that `dispute:sign` writes. */
export const signedFileSchema = z.object({
  id: z.string(),
  orderId: z.string(),
  chain: z.string().transform((chain) => chain as SignedTx['chain']),
  signedPayload: z.string(),
});
export type SignedFile = z.infer<typeof signedFileSchema>;

async function orderById(repos: Pick<Repositories, 'orders'>, orderId: string): Promise<Order> {
  const order = await repos.orders.get(orderId);
  if (!order) throw new Error(`Order ${orderId} not found`);
  return order;
}

function assertDisputed(order: Order, chain: string) {
  if (order.status !== 'disputed')
    throw new Error(`Order ${order.id} is ${order.status}, not disputed`);
  if (order.chain !== chain || !order.escrowId || order.escrowId.startsWith(SIMULATED_ESCROW))
    throw new Error(`Order ${order.id} has no escrow on ${chain}`);
  return order.escrowId;
}

const EXTENSIONS = { 'image/jpeg': 'jpg', 'image/png': 'png', 'application/pdf': 'pdf' } as const;

/** Everything the arbiter needs to decide: the order, its history and the evidence of both parties, with the files. */
export async function showDispute(persistence: Persistence, orderId: string) {
  return persistence.snapshot(async (repos) => {
    const order = await orderById(repos, orderId);
    const evidence = [];
    const files: { name: string; content: Uint8Array }[] = [];
    for (const record of await repos.evidence.byOrder(orderId)) {
      const content = await repos.evidence.file(record.id);
      const file = `${record.id}-${record.actor}.${EXTENSIONS[record.contentType]}`;
      if (content) files.push({ name: file, content });
      evidence.push({ ...record, file: content ? file : null });
    }
    const { id, side, kind, status, chain, escrowId, integratorId, merchantId } = order;
    return {
      dispute: {
        order: {
          id,
          side,
          kind: kind ?? 'transfer',
          status,
          chain,
          escrowId,
          integratorId,
          merchantId,
          country: order.country,
          rail: order.rail,
          fiatAmount: order.fiatAmount,
          usdcAmount: order.usdcAmount,
          paymentDeadline: order.paymentDeadline,
        },
        evidence,
        history: await repos.history.ofOrder(orderId),
      },
      files,
    };
  });
}

/** Builds the resolution and stores it with its reason. It changes nothing until it is signed and submitted. */
export async function buildResolution(
  persistence: Persistence,
  { settlement }: Pick<DisputeNetwork, 'settlement'>,
  input: { orderId: string; outcome: string; reason: string },
  now: () => number = Date.now,
): Promise<BuiltFile> {
  const { outcome, reason: given } = resolutionSchema.parse({
    outcome: input.outcome,
    reason: input.reason,
  });
  const reasons = RESOLUTION_REASONS[outcome as ResolutionOutcome];
  const reason = reasons.find((code) => code === given);
  if (!reason) throw new Error(`The reason of a ${outcome} is one of: ${reasons.join(', ')}`);
  const order = await orderById(persistence, input.orderId);
  const { chain } = settlement;
  const escrowId = assertDisputed(order, chain);

  const at = now();
  const built = await settlement.buildResolve({ chain, escrowId }, outcome);
  const transaction: OrderTransaction = {
    id: `tx_${crypto.randomUUID()}`,
    orderId: order.id,
    action: 'resolve',
    actor: 'arbiter',
    built,
    expiresAt: new Date(at + RESOLUTION_WINDOW_MS).toISOString(),
    submittedAt: null,
    txHash: null,
    confirmed: false,
    resolution: { outcome, reason },
  };
  await persistence.transaction((repos) => repos.transactions.save(transaction));
  const { id, orderId, expiresAt } = transaction;
  return { id, orderId, escrowId, outcome, reason, chain, payload: built.payload, expiresAt };
}

/**
 * Joins the signatures, pays the fee and submits the resolution once. The order changes when the event of its escrow
 * arrives, which finds the reason by the hash: that is why the hash is stored before anything is sent.
 */
export async function submitResolution(
  persistence: Persistence,
  { settlement, feeSponsor, combine, hashOf }: DisputeNetwork,
  files: readonly SignedFile[],
  now: () => number = Date.now,
): Promise<{ orderId: string; txHash: string; confirmed: boolean }> {
  const [first] = files;
  if (!first || files.some(({ id }) => id !== first.id))
    throw new Error('The signed files are not of the same resolution');

  const find = async (repos: Repositories) => {
    const found = await repos.transactions.get(first.id);
    if (found?.action !== 'resolve') throw new Error(`Resolution ${first.id} not found`);
    return found;
  };
  const assertPending = async (repos: Repositories, transaction: OrderTransaction) => {
    if (transaction.submittedAt !== null)
      throw new Error('This resolution was already sent; read the order to see its result');
    if (now() >= Date.parse(transaction.expiresAt))
      throw new Error('This resolution expired; build and sign a new one');
    assertDisputed(await orderById(repos, transaction.orderId), settlement.chain);
  };
  const known = await find(persistence);
  const { orderId, built } = known;
  if (known.txHash !== null) return { orderId, txHash: known.txHash, confirmed: known.confirmed };
  const signed = combine(built, files, ARBITER_SIGNATURES);
  await assertPending(persistence, known);

  /** The claim and the hash are stored together, so a resolution that was not sent never looks sent. */
  const claim = (txHash: string) =>
    persistence.transaction(async (repos) => {
      const transaction = await find(repos);
      await assertPending(repos, transaction);
      const claimed = { ...transaction, submittedAt: new Date(now()).toISOString(), txHash };
      await repos.transactions.save(claimed);
      return claimed;
    });
  const save = (transaction: OrderTransaction) =>
    persistence.transaction((repos) => repos.transactions.save(transaction));

  for (let attempt = 1; ; attempt++) {
    const sponsored = await feeSponsor.sponsor(signed, built).catch((error: unknown) => {
      if (!(error instanceof SponsorRejectedError)) throw error;
      throw new Error(`The network does not accept this resolution: ${error.message}`, {
        cause: error,
      });
    });
    const txHash = hashOf(sponsored);
    const claimed = await claim(txHash);
    try {
      await settlement.submit(sponsored);
    } catch (error) {
      if (error instanceof TransactionUnknownError) return { orderId, txHash, confirmed: false };
      // It may have been sent, so it is not sent again.
      if (!(error instanceof TransactionFailedError)) throw error;
      await save({ ...claimed, submittedAt: null, txHash: null });
      if (error.canSponsorAgain && attempt < SUBMIT_ATTEMPTS) continue;
      const next = error.canSponsorAgain ? 'submit it again' : 'build and sign a new one';
      throw new Error(`The network rejected ${txHash} and nothing changed; ${next}`, {
        cause: error,
      });
    }
    await save({ ...claimed, confirmed: true });
    return { orderId, txHash, confirmed: true };
  }
}
