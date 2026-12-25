/**
 * `POST /api/waitlist`: stores an email to write to when Kalea launches (Cloudflare Pages Function, D1).
 * `GET /api/waitlist`: tells the deployment whether the table is reachable.
 * It is bundled outside the workspace, so it may import types only.
 */
import type { Country } from '@kalea/shared';

const COUNTRIES = {
  BO: true,
  AR: true,
  BR: true,
  CO: true,
  PE: true,
  MX: true,
  CL: true,
  EC: true,
  OTHER: true,
} satisfies Record<Country | 'OTHER', true>;
const LOCALES = ['en', 'es', 'pt-br'];
const EMAIL = /^[^\s@\p{Cc}]+@[^\s@.\p{Cc}]+(\.[^\s@.\p{Cc}]+)+$/u;
const MAX_EMAIL = 254;
const MAX_BODY = 1000;

interface Env {
  DB: {
    prepare(sql: string): { bind(...values: string[]): { run(): Promise<unknown> } };
  };
}

const reply = (status: number, code?: string) =>
  Response.json(code ? { error: { code } } : { ok: true }, {
    status,
    headers: { 'Cache-Control': 'no-store' },
  });

const unavailable = (error: unknown) => {
  console.error('Waitlist database error:', error instanceof Error ? error.message : error);
  return reply(503, 'unavailable');
};

export async function onRequestGet({ env }: { env: Env }) {
  try {
    await env.DB.prepare('SELECT 1 FROM waitlist LIMIT 1').bind().run();
    return reply(200);
  } catch (error) {
    return unavailable(error);
  }
}

export async function onRequestPost({ request, env }: { request: Request; env: Env }) {
  // Browsers send Origin on every POST: only this site's own form may use the endpoint.
  if (request.headers.get('origin') !== new URL(request.url).origin) return reply(403, 'forbidden');
  if (Number(request.headers.get('content-length')) > MAX_BODY)
    return reply(400, 'invalid_request');

  let body: Record<string, unknown>;
  try {
    const text = await request.text();
    if (text.length > MAX_BODY) return reply(400, 'invalid_request');
    body = Object(JSON.parse(text));
  } catch {
    return reply(400, 'invalid_request');
  }

  // Hidden field that people never see. Bots that fill it get the same answer and nothing is stored.
  if (body.website) return reply(200);

  const { country, locale } = body;
  const email = typeof body.email === 'string' ? body.email.trim().toLowerCase() : '';
  if (
    email.length > MAX_EMAIL ||
    !EMAIL.test(email) ||
    typeof country !== 'string' ||
    !Object.hasOwn(COUNTRIES, country) ||
    typeof locale !== 'string' ||
    !LOCALES.includes(locale)
  )
    return reply(400, 'invalid_request');

  try {
    // A repeated email gets the same answer, so nobody can find out who is on the list.
    await env.DB.prepare(
      'INSERT INTO waitlist (email, country, locale) VALUES (?, ?, ?) ON CONFLICT (email) DO NOTHING',
    )
      .bind(email, country, locale)
      .run();
  } catch (error) {
    return unavailable(error);
  }
  return reply(200);
}
