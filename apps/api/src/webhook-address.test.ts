import { EventEmitter } from 'node:events';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { isPublicAddress, parseWebhookUrl, publicAddresses } from './webhook-address.js';
import { fetchSender, nodeSender } from './webhook-send.js';

/** The options of the last request made with node:https. */
const https = vi.hoisted(() => ({ options: undefined as any, body: '', status: 204 }));
vi.mock('node:https', () => ({
  request: (_url: URL, options: unknown, answer: (a: unknown) => void) => {
    https.options = options;
    return Object.assign(new EventEmitter(), {
      end: (body: string) => {
        https.body = body;
        answer({ statusCode: https.status, destroy: () => {} });
      },
    });
  },
}));

const request = {
  url: 'https://hooks.example.com/kalea',
  headers: { 'webhook-id': 'a' },
  body: 'é',
};
afterEach(() => {
  https.options = undefined;
  vi.unstubAllGlobals();
});

describe('webhook addresses', () => {
  it.each(['8.8.8.8', '172.32.0.1', '100.128.0.1', '2606:4700::1111'])(
    '%s is public',
    (address) => {
      expect(isPublicAddress(address)).toBe(true);
    },
  );

  it.each([
    '0.0.0.0',
    '10.1.2.3',
    '100.64.0.1',
    '127.0.0.1',
    '169.254.169.254',
    '172.16.0.1',
    '172.31.255.255',
    '192.168.1.1',
    '198.18.0.1',
    '224.0.0.1',
    '255.255.255.255',
    '::',
    '::1',
    '::ffff:127.0.0.1',
    '::ffff:8.8.8.8',
    '64:ff9b::a00:1',
    'fc00::1',
    'fe80::1',
    'ff02::1',
    '2001:db8::1',
    '2002:7f00:1::',
    'not-an-address',
  ])('%s is not public', (address) => {
    expect(isPublicAddress(address)).toBe(false);
  });

  it.each([
    'http://hooks.example.com',
    'ftp://hooks.example.com',
    'hooks.example.com',
    'https://user:pass@hooks.example.com',
    'https://8.8.8.8/hook',
    'https://127.1/hook',
    'https://2130706433/hook',
    'https://[::1]/hook',
  ])('refuses the URL %s', (url) => {
    expect(() => parseWebhookUrl(url)).toThrow('The webhook URL must');
  });

  it('refuses a host with any private address, or with none', async () => {
    const url = new URL(request.url);
    await expect(publicAddresses(url, async () => ['8.8.8.8', '10.0.0.1'])).rejects.toThrow(
      'not a public address',
    );
    await expect(publicAddresses(url, async () => [])).rejects.toThrow('not a public address');
  });
});

describe.each([
  ['Node', nodeSender],
  ['Workers', fetchSender],
])('%s sender', (_name, sender) => {
  it('checks the address on every call and sends nothing to a private one', async () => {
    const fetched = vi.fn(async (..._args: unknown[]) => new Response('ok', { status: 200 }));
    vi.stubGlobal('fetch', fetched);
    const answers = [['8.8.8.8'], ['127.0.0.1']];
    const send = sender(async () => answers.shift()!);

    expect(await send(request)).toBeGreaterThanOrEqual(200);
    https.options = undefined;
    fetched.mockClear();
    await expect(send(request)).rejects.toThrow('not a public address');
    expect(https.options).toBeUndefined();
    expect(fetched).not.toHaveBeenCalled();
  });

  it('checks the URL again too', async () => {
    const send = sender(async () => ['8.8.8.8']);
    await expect(send({ ...request, url: 'http://hooks.example.com' })).rejects.toThrow('https://');
  });
});

it('the Node sender connects to the address it checked', async () => {
  await nodeSender(async () => ['8.8.4.4'])(request);
  const connect = vi.fn();
  https.options.lookup('hooks.example.com', {}, connect);
  expect(connect).toHaveBeenCalledWith(null, '8.8.4.4', 4);
  https.options.lookup('hooks.example.com', { all: true }, connect);
  expect(connect).toHaveBeenLastCalledWith(null, [{ address: '8.8.4.4', family: 4 }]);
  expect(https.body).toBe('é');
  expect(https.options.headers).toMatchObject({ 'webhook-id': 'a', 'Content-Length': 2 });
});

it('the Workers sender does not follow redirects', async () => {
  const fetched = vi.fn(async (..._args: any[]) => new Response(null, { status: 302 }));
  vi.stubGlobal('fetch', fetched);
  expect(await fetchSender(async () => ['8.8.8.8'])(request)).toBe(302);
  expect(fetched.mock.calls[0]![1]).toMatchObject({
    redirect: 'manual',
    method: 'POST',
    body: 'é',
  });
});
