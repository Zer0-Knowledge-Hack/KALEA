import { createHash } from 'node:crypto';
import type { Order } from '@kalea/shared';
import { describe, expect, it } from 'vitest';
import { seedPersistence } from './app.js';
import { hashApiKey } from './auth.js';
import { MAX_FILE_BYTES } from './evidence.js';
import { createMemoryPersistence } from './persistence/memory.js';
import { KEYS, SEEDED, T0, buyBo, setup, type TestKeypair } from './test-helpers.js';

const PNG = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];
const JPEG = [0xff, 0xd8, 0xff, 0xe0];
const PDF = [...Buffer.from('%PDF-1.7')];
const file = (head: number[], size = 64, fill = 1) => {
  const bytes = new Uint8Array(size).fill(fill);
  bytes.set(head);
  return bytes;
};
const sha256 = (bytes: Uint8Array) => createHash('sha256').update(bytes).digest('hex');

/** An order in the simulation, with both of its parties signed in. */
async function placed(status: 'fiat_sent' | 'disputed' = 'disputed') {
  const persistence = createMemoryPersistence();
  let merchantKp!: TestKeypair;
  const integratorKeys = (['wallet', 'payments'] as const).map((name) => ({
    integratorId: `int_${name}`,
    keyHash: hashApiKey(KEYS[name]),
  }));
  const app = setup({ persistence, integratorKeys });
  merchantKp = app.merchantKp;
  await seedPersistence(persistence, {
    integratorKeys,
    merchantAccounts: [{ merchantId: 'mer_andes', account: merchantKp.publicKey }],
    demoData: true,
    defaultChain: 'stellar:testnet',
  });
  const { token } = await (await app.merchantLogin()).json();
  const { id } = (await (await app.placeOrder(buyBo)).json()).order as Order;
  const auth = {
    integrator: { 'X-API-Key': KEYS.wallet },
    merchant: { Authorization: `Bearer ${token}` },
    other: { 'X-API-Key': KEYS.payments },
    nobody: {},
  } as Record<string, Record<string, string>>;
  const event = async (type: string, who: string) => {
    const res = await app.app.request(`/v1/orders/${id}/events`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', ...auth[who] },
      body: JSON.stringify({ type }),
    });
    expect(res.status).toBe(200);
  };
  await event('escrow_locked', 'merchant');
  await event('fiat_sent', 'integrator');
  if (status === 'disputed') await event('disputed', 'merchant');
  const answer = async (res: Response) => ({ status: res.status, ...(await res.json()) });
  return {
    ...app,
    id,
    persistence,
    upload: async (
      who: string,
      body: Uint8Array | ReadableStream,
      { category = 'payment_receipt' } = {},
    ) =>
      answer(
        await app.app.request(`/v1/orders/${id}/evidence?category=${category}`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/octet-stream', ...auth[who] },
          body: body as BodyInit,
          ...(body instanceof ReadableStream ? { duplex: 'half' } : {}),
        } as RequestInit),
      ),
    list: async (who: string) =>
      answer(await app.app.request(`/v1/orders/${id}/evidence`, { headers: auth[who] })),
  };
}

describe('evidence of a disputed order', () => {
  it.each([
    ['integrator', 'image/png', PNG],
    ['integrator', 'image/jpeg', JPEG],
    ['merchant', 'application/pdf', PDF],
  ])('stores the file of the %s as %s, with its own hash', async (who, contentType, head) => {
    const { upload, list, persistence, id } = await placed();
    const bytes = file(head);
    const { status, evidence } = await upload(who, bytes, { category: 'account_statement' });

    expect(status).toBe(201);
    expect(evidence).toEqual({
      id: expect.stringMatching(/^evd_/),
      orderId: id,
      actor: who,
      category: 'account_statement',
      contentType,
      size: 64,
      hash: sha256(bytes),
      at: new Date(T0).toISOString(),
    });
    expect(await list(who)).toEqual({ status: 200, evidence: [evidence] });
    expect(await persistence.evidence.file(evidence.id)).toEqual(bytes);
  });

  it('records it in the history without moving the order', async () => {
    const { upload, persistence, id } = await placed();
    const before = await persistence.orders.get(id);
    const { evidence } = await upload('merchant', file(PDF));

    expect((await persistence.history.ofOrder(id)).at(-1)).toEqual({
      orderId: id,
      outcome: 'applied',
      from: 'disputed',
      to: 'disputed',
      actor: 'merchant',
      reason: 'evidence_added',
      at: new Date(T0).toISOString(),
      txHash: null,
      evidenceHash: evidence.hash,
    });
    expect(await persistence.orders.get(id)).toEqual(before);
  });

  it('shows each party only what it uploaded', async () => {
    const { upload, list } = await placed();
    const mine = await upload('integrator', file(PNG));
    const theirs = await upload('merchant', file(PDF));
    expect((await list('integrator')).evidence).toEqual([mine.evidence]);
    expect((await list('merchant')).evidence).toEqual([theirs.evidence]);
  });

  it('leaves the evidence of the other party out of every page of the history', async () => {
    const { upload, call, id } = await placed();
    const theirs = [await upload('merchant', file(PDF)), await upload('merchant', file(JPEG))];
    const mine = await upload('integrator', file(PNG));
    const read = async (query: string) =>
      (await call(`/v1/orders/${id}/history${query}`, { key: KEYS.wallet })).json();

    const { history } = await read('');
    expect(history.map((e: { to: string; reason: string }) => [e.to, e.reason])).toEqual([
      ['created', 'order_created'],
      ['escrow_locked', 'requested'],
      ['fiat_sent', 'requested'],
      ['disputed', 'requested'],
      ['disputed', 'evidence_added'],
    ]);
    expect(history.at(-1).evidenceHash).toBe(mine.evidence.hash);
    for (const { evidence } of theirs) expect(JSON.stringify(history)).not.toContain(evidence.hash);

    const paged = [];
    for (let cursor: string | null = ''; cursor !== null;) {
      const page: any = await read(`?limit=2${cursor && `&cursor=${cursor}`}`);
      paged.push(...page.history);
      cursor = page.nextCursor;
    }
    expect(paged).toEqual(history);
  });

  it('hides the order from anyone else', async () => {
    const { upload, list } = await placed();
    expect(await upload('other', file(PNG))).toMatchObject({
      status: 404,
      error: { code: 'order_not_found' },
    });
    expect((await list('other')).status).toBe(404);
    expect((await upload('nobody', file(PNG))).status).toBe(401);
    expect((await list('nobody')).status).toBe(401);
  });

  it('stores a repeated file of the same party once', async () => {
    const { upload, list, persistence, id } = await placed();
    const first = await upload('integrator', file(PNG));
    const entries = (await persistence.history.ofOrder(id)).length;
    expect(await upload('integrator', file(PNG), { category: 'other' })).toEqual({
      ...first,
      status: 200,
    });
    expect((await list('integrator')).evidence).toHaveLength(1);
    expect(await persistence.history.ofOrder(id)).toHaveLength(entries);
    // The other party can hold the same receipt.
    expect((await upload('merchant', file(PNG))).status).toBe(201);
  });

  it('still answers a repeated file once the dispute is over, and takes no new one', async () => {
    const { upload, persistence, id } = await placed();
    const first = await upload('integrator', file(PNG));
    await persistence.orders.save(
      { ...(await persistence.orders.get(id))!, status: 'released' },
      SEEDED,
    );
    expect(await upload('integrator', file(PNG))).toEqual({ ...first, status: 200 });
    expect((await upload('integrator', file(PDF))).status).toBe(409);
  });

  it('takes five files from each party', async () => {
    const { upload } = await placed();
    for (let i = 1; i <= 5; i++)
      expect((await upload('integrator', file(PNG, 64, i))).status).toBe(201);
    expect(await upload('integrator', file(PNG, 64, 6))).toMatchObject({
      status: 409,
      error: { code: 'evidence_limit_reached' },
    });
    expect((await upload('integrator', file(PNG, 64, 5))).status).toBe(200);
    expect((await upload('merchant', file(PNG))).status).toBe(201);
  });

  it('takes no evidence for an order that is not disputed', async () => {
    const { upload, list } = await placed('fiat_sent');
    expect(await upload('integrator', file(PNG))).toMatchObject({
      status: 409,
      error: { code: 'order_not_disputed' },
    });
    expect(await list('integrator')).toEqual({ status: 200, evidence: [] });
  });

  it('refuses other kinds of file, whatever their content type says', async () => {
    const { upload, list } = await placed();
    for (const bytes of [new Uint8Array(), Buffer.from('<svg onload="alert(1)">'), file([0x4d])])
      expect(await upload('integrator', bytes)).toMatchObject({
        status: 415,
        error: { code: 'unsupported_file_type' },
      });
    expect((await list('integrator')).evidence).toEqual([]);
  });

  it.each(['', 'invoice'])('refuses the category "%s"', async (category) => {
    const { upload } = await placed();
    expect(await upload('integrator', file(PNG), { category })).toMatchObject({
      status: 400,
      error: { code: 'invalid_request' },
    });
  });

  it('takes a file of exactly the maximum size and no larger, streamed or not', async () => {
    const { upload } = await placed();
    const streamed = (bytes: Uint8Array) => new Blob([bytes as BlobPart]).stream();
    expect((await upload('integrator', file(PNG, MAX_FILE_BYTES))).status).toBe(201);
    for (const body of [file(PNG, MAX_FILE_BYTES + 1), streamed(file(PNG, MAX_FILE_BYTES + 1))])
      expect(await upload('integrator', body)).toMatchObject({
        status: 413,
        error: { code: 'file_too_large' },
      });
  });

  it('limits the uploads of a party without using up its transactions', async () => {
    const persistence = createMemoryPersistence();
    const integratorKeys = [{ integratorId: 'int_wallet', keyHash: hashApiKey(KEYS.wallet) }];
    await seedPersistence(persistence, {
      integratorKeys,
      merchantAccounts: [],
      demoData: true,
      defaultChain: 'stellar:testnet',
    });
    const { call } = setup({
      persistence,
      integratorKeys,
      transactionRateLimit: { limit: 1, windowMs: 60_000 },
    });
    const post = async (path: string) =>
      (await call(`/v1/orders/ord_x${path}`, { key: KEYS.wallet, body: {} })).status;
    expect(await post('/evidence?category=other')).not.toBe(429);
    expect(await post('/evidence?category=other')).toBe(429);
    expect(await post('/transactions')).not.toBe(429);
  });
});
