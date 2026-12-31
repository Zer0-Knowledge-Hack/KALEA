/** Sends one webhook request. Each runtime has its own sender; both check the address on every call. */
import { request } from 'node:https';
import { isIP } from 'node:net';
import { parseWebhookUrl, publicAddresses, type ResolveHost } from './webhook-address.js';

export interface WebhookRequest {
  url: string;
  headers: Record<string, string>;
  body: string;
}

/** Returns the status of the answer. Redirects are not followed, and the rest of the answer is not read. */
export type SendWebhook = (request: WebhookRequest) => Promise<number>;

const TIMEOUT_MS = 10_000;

/** For Node. It connects to the address it checked, so a second DNS answer cannot change the destination. */
export const nodeSender =
  (resolve?: ResolveHost): SendWebhook =>
  async ({ url: raw, headers, body }) => {
    const url = parseWebhookUrl(raw);
    const all = (await publicAddresses(url, resolve)).map((address) => ({
      address,
      family: isIP(address),
    }));
    return new Promise((done, fail) => {
      const outgoing = request(
        url,
        {
          method: 'POST',
          headers: { ...headers, 'Content-Length': Buffer.byteLength(body) },
          agent: false,
          signal: AbortSignal.timeout(TIMEOUT_MS),
          lookup: (_host, options, callback) =>
            options.all ? callback(null, all) : callback(null, all[0]!.address, all[0]!.family),
        },
        (answer) => {
          done(answer.statusCode ?? 0);
          answer.destroy();
        },
      );
      outgoing.on('error', fail);
      // An answer like 101 closes the request without an answer or an error. After either, this does nothing.
      outgoing.on('close', () => fail(new Error('The endpoint closed the connection')));
      outgoing.end(body);
    });
  };

/** For Cloudflare Workers, where `fetch` cannot be tied to an address but runs outside any private network. */
export const fetchSender =
  (resolve?: ResolveHost): SendWebhook =>
  async ({ url: raw, headers, body }) => {
    const url = parseWebhookUrl(raw);
    await publicAddresses(url, resolve);
    const answer = await fetch(url, {
      method: 'POST',
      headers,
      body,
      redirect: 'manual',
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
    await answer.body?.cancel();
    return answer.status;
  };
