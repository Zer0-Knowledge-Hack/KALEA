import { Hono } from 'hono';
import { describe, expect, it } from 'vitest';
import { rateLimit } from './rate-limit';

function limited(trustedProxies: number, clock = { now: 0 }) {
  const app = new Hono()
    .use(
      '*',
      rateLimit({ limit: 2, windowMs: 60_000 }, () => clock.now, trustedProxies),
    )
    .get('/', (c) => c.text('ok'));
  const hit = (xff?: string) =>
    app.request('/', { headers: xff ? { 'X-Forwarded-For': xff } : {} });
  return { hit, clock };
}

describe('rateLimit client address', () => {
  it('ignores X-Forwarded-For when no proxy is trusted, so rotating it does not reset the limit', async () => {
    const { hit } = limited(0);
    expect((await hit('198.51.100.1')).status).toBe(200);
    expect((await hit('198.51.100.2')).status).toBe(200);
    expect((await hit('198.51.100.3')).status).toBe(429);
  });

  it('with one trusted proxy keys on the rightmost entry, which a client cannot choose', async () => {
    const { hit } = limited(1);
    // The client prepends fake addresses; the proxy appends the real one (203.0.113.9).
    expect((await hit('1.1.1.1, 203.0.113.9')).status).toBe(200);
    expect((await hit('2.2.2.2, 203.0.113.9')).status).toBe(200);
    expect((await hit('3.3.3.3, 203.0.113.9')).status).toBe(429);
    expect((await hit('3.3.3.3, 203.0.113.10')).status).toBe(200);
  });

  it('falls back to the socket address when the header has fewer entries than trusted proxies', async () => {
    const { hit } = limited(2);
    expect((await hit('203.0.113.9')).status).toBe(200);
    expect((await hit('203.0.113.10')).status).toBe(200);
    expect((await hit('203.0.113.11')).status).toBe(429);
  });
});

describe('rateLimit window', () => {
  it('starts a fresh window once the old one has expired', async () => {
    const { hit, clock } = limited(0);
    await hit();
    await hit();
    expect((await hit()).status).toBe(429);
    clock.now += 60_000;
    expect((await hit()).status).toBe(200);
  });
});
