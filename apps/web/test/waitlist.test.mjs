// Runs the Pages Function against the real migration in an in-memory SQLite, the engine behind D1.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { test } from 'node:test';
import { onRequestPost } from '../functions/api/waitlist.ts';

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
  return { post, rows };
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
