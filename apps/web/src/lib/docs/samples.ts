/** Client code samples (curl, JavaScript, Python) generated from an endpoint description. Examples, not an SDK. */
import type { Endpoint } from './endpoints';
import type { Tab } from './types';

const BASE = 'http://localhost:8787';
const KEY = '<your_api_key>';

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
  const extra = e.headers ?? [];

  const curl = [
    `curl${e.method === 'GET' ? '' : ` -X ${e.method}`} ${url}`,
    ...(key ? [`  -H '${key[0]}: ${key[1]}'`] : []),
    ...extra.map((h) => `  -H '${h.name}: ${h.example}'`),
    ...(hasBody ? [`  -H 'Content-Type: application/json'`, `  -d '${json}'`] : []),
  ].join(' \\\n');

  const headers = [
    ...(key ? [`'${key[0]}': '${key[1]}'`] : []),
    ...extra.map((h) => `'${h.name}': '${h.example}'`),
    ...(hasBody ? [`'Content-Type': 'application/json'`] : []),
  ];
  const js = [
    `const res = await fetch('${url}', {`,
    `  method: '${e.method}',`,
    ...(headers.length ? [`  headers: { ${headers.join(', ')} },`] : []),
    ...(hasBody
      ? [`  body: JSON.stringify(${JSON.stringify(e.request, null, 2).replace(/\n/g, '\n  ')}),`]
      : []),
    `});`,
    `const data = await res.json();`,
  ].join('\n');

  const pyHeaders = [
    ...(key ? [`"${key[0]}": "${key[1]}"`] : []),
    ...extra.map((h) => `"${h.name}": "${h.example}"`),
  ];
  const py = [
    `import requests`,
    ``,
    `res = requests.${e.method.toLowerCase()}(`,
    `    "${url}",`,
    ...(pyHeaders.length ? [`    headers={${pyHeaders.join(', ')}},`] : []),
    ...(hasBody ? [`    json=${json},`] : []),
    `)`,
    `data = res.json()`,
  ].join('\n');

  return [
    { id: 'curl', label: 'curl', code: curl, lang: 'shell' },
    { id: 'js', label: 'JavaScript', code: js, lang: 'js' },
    { id: 'py', label: 'Python', code: py, lang: 'py' },
  ];
}
