// Runs the Pages Function against the real migration in an in-memory SQLite, the engine behind D1.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { test } from 'node:test';
import { onRequestGet, onRequestPost } from '../functions/api/waitlist.ts';

const SITE = 'https://getkalea.pages.dev';
const valid = { email: 'ana@example.com', country: 'BO', locale: 'es' };

function setup() {
  const db = new DatabaseSync(':memory:');
  db.exec(readFileSync(new URL('../migrations/0001_waitlist.sql', import.meta.url), 'utf8'));
  const DB = {
    prepare: (sql) => ({ bind: (...v) => ({ run: async () => db.prepare(sql).run(...v) }) }),
  };
  const post = (body, { origin = SITE, env = { DB } } = {}) =>
    onRequestPost({
      env,
      request: new Request(`${SITE}/api/waitlist`, {
        method: 'POST',
        headers: origin ? { origin } : {},
        body: typeof body === 'string' ? body : JSON.stringify(body),
      }),
    });
  const rows = () =>
    db
      .prepare('SELECT * FROM waitlist')
      .all()
      .map((r) => ({ ...r }));
  return { DB, post, rows };
}

test('stores a normalized email with its country, language and time', async () => {
  const { post, rows } = setup();
  const res = await post({ ...valid, email: '  Ana@Example.com ' });
  assert.equal(res.status, 200);
  assert.deepEqual(await res.json(), { ok: true });
  const [{ created_at, ...row }] = rows();
  assert.deepEqual(row, valid);
  assert.match(created_at, /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\dZ$/);
});

test('answers a repeated email the same way and keeps one row', async () => {
  const { post, rows } = setup();
  await post(valid);
  const res = await post({ ...valid, email: 'ANA@example.com', country: 'PE' });
  assert.equal(res.status, 200);
  assert.deepEqual(await res.json(), { ok: true });
  assert.equal(rows().length, 1);
  assert.equal(rows()[0].country, 'BO');
});

test('rejects invalid input without storing it', async () => {
  const { post, rows } = setup();
  const bad = [
    { ...valid, email: 'ana' },
    { ...valid, email: 'ana@example' },
    { ...valid, email: 'a b@example.com' },
    { ...valid, email: `${'a'.repeat(250)}@example.com` },
    { ...valid, email: { toString: 1, valueOf: 1 } },
    { ...valid, email: ['ana@example.com'] },
    { ...valid, email: 'ana\u0000@example.com' },
    { ...valid, country: ['BO'] },
    { ...valid, country: 'XX' },
    { ...valid, country: 'toString' },
    { ...valid, locale: 'fr' },
    {},
    null,
    'not json',
    { ...valid, note: 'x'.repeat(1000) },
  ];
  for (const body of bad) assert.equal((await post(body)).status, 400, JSON.stringify(body));
  assert.equal(rows().length, 0);
});

test('pretends to accept a bot that fills the hidden field', async () => {
  const { post, rows } = setup();
  assert.equal((await post({ ...valid, website: 'spam' })).status, 200);
  assert.equal(rows().length, 0);
});

test('refuses other sites', async () => {
  const { post, rows } = setup();
  for (const origin of ['https://evil.example', null])
    assert.equal((await post(valid, { origin })).status, 403);
  assert.equal(rows().length, 0);
});

test('reports a database failure instead of losing the email silently', async (t) => {
  t.mock.method(console, 'error', () => {});
  const { post } = setup();
  const DB = {
    prepare: () => {
      throw new Error('down');
    },
  };
  assert.equal((await post(valid, { env: { DB } })).status, 503);
});

test('rejects a body that declares more than the limit without reading it', async () => {
  const { DB } = setup();
  const request = new Request(`${SITE}/api/waitlist`, {
    method: 'POST',
    headers: { origin: SITE, 'content-length': '5000000' },
    body: '{}',
  });
  assert.equal((await onRequestPost({ env: { DB }, request })).status, 400);
  assert.equal(request.bodyUsed, false);
});

test('tells the deployment whether the table is reachable, and nothing else', async (t) => {
  t.mock.method(console, 'error', () => {});
  const { DB, post } = setup();
  await post(valid);
  const ok = await onRequestGet({ env: { DB } });
  assert.equal(ok.status, 200);
  assert.deepEqual(await ok.json(), { ok: true });
  const empty = new DatabaseSync(':memory:');
  const missing = {
    prepare: (sql) => ({ bind: (...v) => ({ run: async () => empty.prepare(sql).run(...v) }) }),
  };
  assert.equal((await onRequestGet({ env: { DB: missing } })).status, 503);
});
