/**
 * The evidence of a disputed order (docs/order-lifecycle.md). Each party adds files, and the arbiter reads them all.
 * Adding one never changes the order.
 */
import { createHash } from 'node:crypto';
import type { Order } from '@kalea/shared';
import { z } from 'zod';
import type { Actor } from './auth.js';
import { ApiError } from './errors.js';
import type { OrderEvidence, Persistence, Repositories } from './persistence/port.js';

export const evidenceQuerySchema = z.object({
  category: z.enum(['payment_receipt', 'account_statement', 'conversation', 'other']),
});

export const MAX_FILE_BYTES = 2_000_000;
/** Files of each party in one order. */
const MAX_FILES = 5;

/** How each accepted file starts. The declared content type is not trusted. */
const SIGNATURES: readonly [OrderEvidence['contentType'], readonly number[]][] = [
  ['image/png', [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]],
  ['image/jpeg', [0xff, 0xd8, 0xff]],
  ['application/pdf', [0x25, 0x50, 0x44, 0x46, 0x2d]],
];

function contentTypeOf(file: Uint8Array): OrderEvidence['contentType'] {
  const found = SIGNATURES.find(([, head]) => head.every((byte, i) => file[i] === byte));
  if (!found)
    throw new ApiError(415, 'unsupported_file_type', 'The file must be a JPEG, a PNG or a PDF');
  return found[0];
}

export const fileTooLarge = () =>
  new ApiError(413, 'file_too_large', `The file must not exceed ${MAX_FILE_BYTES} bytes`);

export interface EvidenceConfig {
  persistence: Persistence;
  now: () => number;
  /** Rejects when the order is not of the actor. */
  findOrder: (repos: Repositories, id: string, actor: Actor) => Promise<Order>;
}

export function createEvidence({ persistence, now, findOrder }: EvidenceConfig) {
  const ofActor = async (repos: Repositories, orderId: string, actor: Actor) =>
    (await repos.evidence.byOrder(orderId)).filter((e) => e.actor === actor.kind);

  return {
    /** Only what the actor uploaded. */
    async list(orderId: string, actor: Actor): Promise<OrderEvidence[]> {
      const { id } = await findOrder(persistence, orderId, actor);
      return ofActor(persistence, id, actor);
    },

    /** A file the actor already added is returned as it was stored. */
    async add(
      orderId: string,
      actor: Actor,
      category: OrderEvidence['category'],
      file: Uint8Array,
    ) {
      const contentType = contentTypeOf(file);
      const hash = createHash('sha256').update(file).digest('hex');
      return persistence.transaction(async (repos) => {
        const order = await findOrder(repos, orderId, actor);
        const added = await ofActor(repos, order.id, actor);
        const same = added.find((e) => e.hash === hash);
        if (same) return { evidence: same, isNew: false };
        if (order.status !== 'disputed')
          throw new ApiError(
            409,
            'order_not_disputed',
            `Only a disputed order takes evidence, and this one is ${order.status}`,
          );
        if (added.length >= MAX_FILES)
          throw new ApiError(
            409,
            'evidence_limit_reached',
            `Each party can add up to ${MAX_FILES} files to an order`,
          );
        const evidence: OrderEvidence = {
          id: `evd_${crypto.randomUUID()}`,
          orderId: order.id,
          actor: actor.kind,
          category,
          contentType,
          size: file.byteLength,
          hash,
          at: new Date(now()).toISOString(),
        };
        await repos.evidence.add(evidence, file);
        return { evidence, isNew: true };
      });
    },
  };
}
