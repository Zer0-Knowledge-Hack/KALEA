/** Client code samples (curl, JavaScript, Python) generated from an endpoint description. Examples, not an SDK. */
import type { Endpoint } from './endpoints';
import type { Tab } from './types';

const BASE = 'http://localhost:8787';
const KEY = '<your_api_key>';
/** The API reads the type of a file from its content. */
export const FILE_TYPE = 'application/octet-stream';

/** Header name and value an example for this endpoint sends, or null for public routes. */
const authHeader = (e: Endpoint): [string, string] | null =>
  e.auth === 'apiKey' || e.auth === 'actor'
    ? ['X-API-Key', KEY]
    : e.auth === 'merchant'
      ? ['Authorization', 'Bearer <merchant_token>']
      : null;

export function clientSamples(e: Endpoint): Tab[] {
  const key = authHeader(e);
  const url = `${BASE}${e.path}${e.query ? `?${e.query.map((q) => `${q.name}=<${q.name}>`).join('&')}` : ''}`;
  const hasBody = e.request !== undefined;
  const json = hasBody ? JSON.stringify(e.request) : '';

  const curl = [
    `curl${e.method === 'GET' ? '' : ` -X ${e.method}`} ${url}`,
    ...(key ? [`  -H '${key[0]}: ${key[1]}'`] : []),
    ...(hasBody ? [`  -H 'Content-Type: application/json'`, `  -d '${json}'`] : []),
    ...(e.file ? [`  -H 'Content-Type: ${FILE_TYPE}'`, `  --data-binary @${e.file}`] : []),
  ].join(' \\\n');

  const headers = [
    ...(key ? [`'${key[0]}': '${key[1]}'`] : []),
    ...(hasBody ? [`'Content-Type': 'application/json'`] : []),
    ...(e.file ? [`'Content-Type': '${FILE_TYPE}'`] : []),
  ];
  const js = [
    ...(e.file ? [`import { readFile } from 'node:fs/promises';`, ``] : []),
    `const res = await fetch('${url}', {`,
    `  method: '${e.method}',`,
    ...(headers.length ? [`  headers: { ${headers.join(', ')} },`] : []),
    ...(hasBody
      ? [`  body: JSON.stringify(${JSON.stringify(e.request, null, 2).replace(/\n/g, '\n  ')}),`]
      : []),
    ...(e.file ? [`  body: await readFile('${e.file}'),`] : []),
    `});`,
    `const data = await res.json();`,
  ].join('\n');

  const pyHeaders = [
    ...(key ? [`"${key[0]}": "${key[1]}"`] : []),
    ...(e.file ? [`"Content-Type": "${FILE_TYPE}"`] : []),
  ];
  const py = [
    `import requests`,
    ``,
    `res = requests.${e.method.toLowerCase()}(`,
    `    "${url}",`,
    ...(pyHeaders.length ? [`    headers={${pyHeaders.join(', ')}},`] : []),
    ...(hasBody ? [`    json=${json},`] : []),
    ...(e.file ? [`    data=open("${e.file}", "rb"),`] : []),
    `)`,
    `data = res.json()`,
  ].join('\n');

  return [
    { id: 'curl', label: 'curl', code: curl, lang: 'shell' },
    { id: 'js', label: 'JavaScript', code: js, lang: 'js' },
    { id: 'py', label: 'Python', code: py, lang: 'py' },
  ];
}

/** The webhook of a buy order whose escrow was locked. */
export const WEBHOOK_EXAMPLE = {
  type: 'order.status_changed',
  timestamp: '2026-12-30T15:00:00.000Z',
  data: {
    orderId: 'ord_7f3c1d52-6a0e-4d0b-9f0a-2b8f5f1f7c11',
    status: 'escrow_locked',
    side: 'buy',
    actionRequiredBy: 'end_user',
    paymentDeadline: '2026-12-30T15:05:00.000Z',
    previousStatus: 'created',
  },
};

/** How a server checks the signature of a webhook. `body` is the raw text of the request. */
export const webhookSamples: Tab[] = [
  {
    id: 'js',
    label: 'JavaScript',
    lang: 'js',
    code: `import { createHmac, timingSafeEqual } from 'node:crypto';

export function verifyWebhook(headers, body, secret) {
  const id = headers['webhook-id'];
  const timestamp = headers['webhook-timestamp'];
  // Reject old requests: 5 minutes at most.
  if (!(Math.abs(Date.now() / 1000 - Number(timestamp)) < 300)) return false;

  const key = Buffer.from(secret.replace('whsec_', ''), 'base64');
  const expected = createHmac('sha256', key).update(\`\${id}.\${timestamp}.\${body}\`).digest();
  const received = Buffer.from(String(headers['webhook-signature']).replace('v1,', ''), 'base64');
  return received.length === expected.length && timingSafeEqual(received, expected);
}`,
  },
  {
    id: 'py',
    label: 'Python',
    lang: 'py',
    code: `import base64, hashlib, hmac, time

def verify_webhook(headers, body: bytes, secret: str) -> bool:
    msg_id = headers["webhook-id"]
    timestamp = headers["webhook-timestamp"]
    # Reject old requests: 5 minutes at most.
    if abs(time.time() - int(timestamp)) > 300:
        return False

    key = base64.b64decode(secret.removeprefix("whsec_"))
    signed = f"{msg_id}.{timestamp}.".encode() + body
    expected = base64.b64encode(hmac.new(key, signed, hashlib.sha256).digest()).decode()
    return hmac.compare_digest("v1," + expected, headers["webhook-signature"])`,
  },
];
