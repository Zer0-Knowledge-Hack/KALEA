import { createServer, type AddressInfo } from 'node:net';
import { afterEach, expect, it, vi } from 'vitest';
import { nodeSender } from './webhook-send.js';

// A local server without TLS stands for the endpoint.
vi.mock('node:https', async () => ({ request: (await import('node:http')).request }));
vi.mock('./webhook-address.js', () => ({
  parseWebhookUrl: (url: string) => new URL(url),
  publicAddresses: async () => ['127.0.0.1'],
}));

const cleanups: (() => void)[] = [];
afterEach(() => cleanups.splice(0).forEach((cleanup) => cleanup()));

/** The result of a delivery to an endpoint that writes `answer` and keeps the connection open. */
async function sendTo(answer: string): Promise<string> {
  const server = createServer((socket) => {
    socket.on('error', () => {});
    socket.once('data', () => socket.write(answer));
  });
  await new Promise<void>((ready) => server.listen(0, '127.0.0.1', ready));
  cleanups.push(() => server.close());
  const { port } = server.address() as AddressInfo;
  return Promise.race([
    nodeSender()({ url: `http://hook.example:${port}/`, headers: {}, body: '{}' }).then(
      String,
      () => 'failed',
    ),
    new Promise<string>((done) => setTimeout(() => done('never settled'), 3_000)),
  ]);
}

it('returns the status without waiting for the rest of the answer', async () => {
  expect(await sendTo('HTTP/1.1 200 OK\r\nContent-Length: 1000\r\n\r\nstart')).toBe('200');
});

it('a switch to another protocol is a failure, not a wait without end', async () => {
  expect(
    await sendTo('HTTP/1.1 101 Switching Protocols\r\nUpgrade: x\r\nConnection: Upgrade\r\n\r\n'),
  ).toBe('failed');
});
