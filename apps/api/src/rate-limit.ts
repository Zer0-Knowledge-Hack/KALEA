import { getConnInfo } from '@hono/node-server/conninfo';
import type { Context, Env, MiddlewareHandler } from 'hono';

export interface RateLimitConfig {
  limit: number;
  windowMs: number;
}

/**
 * Client address for rate limiting. `X-Forwarded-For` is a client-controlled header, so it is ignored unless
 * `trustedProxies` says how many reverse proxies sit in front of the API. Each proxy appends the address it
 * received the request from, so the client is the Nth entry from the right; entries to its left can be spoofed.
 * With 0 (the default) the Node socket address is used.
 */
export function clientIp(c: Context, trustedProxies = 0): string {
  if (trustedProxies > 0) {
    const hops = (c.req.header('x-forwarded-for') ?? '')
      .split(',')
      .map((hop) => hop.trim())
      .filter(Boolean);
    const forwarded =
      hops.length >= trustedProxies ? hops[hops.length - trustedProxies] : undefined;
    if (forwarded) return forwarded;
  }
  try {
    return getConnInfo(c).remote.address ?? 'unknown';
  } catch {
    // Not running on the Node adapter (e.g. `app.request` in tests).
    return 'unknown';
  }
}

/** `rateLimitBy` keyed by client IP. */
export const rateLimit = (
  config: RateLimitConfig,
  now: () => number,
  trustedProxies = 0,
): MiddlewareHandler => rateLimitBy(config, now, (c) => clientIp(c, trustedProxies));

/**
 * Fixed-window, in-memory limiter: each key has its own counter, shared by every route that uses the same
 * middleware. State is per app instance and not shared across processes; good enough for the pilot, not for abuse
 * protection at scale.
 */
export function rateLimitBy<E extends Env>(
  { limit, windowMs }: RateLimitConfig,
  now: () => number,
  keyOf: (c: Context<E>) => string,
): MiddlewareHandler<E> {
  const windows = new Map<string, { start: number; count: number }>();
  let sweptAt = now();
  return async (c, next) => {
    const t = now();
    // Drop expired windows so the map cannot grow without bound. Once per window: sweeping on every request
    // would make each request cost O(entries), which a client sending many distinct addresses could exploit.
    if (t - sweptAt >= windowMs) {
      for (const [key, w] of windows) if (t - w.start >= windowMs) windows.delete(key);
      sweptAt = t;
    }

    const key = keyOf(c);
    // An entry that outlived its window is replaced, so stale counters never throttle a new window.
    const current = windows.get(key);
    const w = current && t - current.start < windowMs ? current : { start: t, count: 0 };
    windows.set(key, w);
    if (w.count >= limit) {
      c.header('Retry-After', String(Math.max(1, Math.ceil((w.start + windowMs - t) / 1000))));
      return c.json(
        { error: { code: 'rate_limited', message: 'Too many requests, try again later' } },
        429,
      );
    }
    w.count += 1;
    await next();
  };
}
