// Renders the share image of each language to public/og/<locale>.png (1200x630), with the brand fonts.
// Run after changing the copy: pnpm --filter @kalea/web og:images
import { readFile } from 'node:fs/promises';
import { chromium } from '@playwright/test';

const COPY = {
  en: {
    lines: ['USDC ramps for', 'LATAM businesses'],
    sub: 'On-ramp, off-ramp and QR payments. One API.',
  },
  es: {
    lines: ['Rampas USDC para', 'empresas en LATAM'],
    sub: 'Entrada, salida y pagos QR. Una sola API.',
  },
  'pt-br': {
    lines: ['Rampas USDC para', 'empresas na LATAM'],
    sub: 'Entrada, saída e pagamentos QR. Uma única API.',
  },
};
const RAILS = ['Pix', 'SPEI', 'Yape', 'QR Simple'];

const file = (path) => readFile(new URL(path, import.meta.url));
const font = async (family, weight) => {
  const name = family.toLowerCase().replace(' ', '-');
  const data = await file(
    `../node_modules/@fontsource/${name}/files/${name}-latin-${weight}-normal.woff2`,
  );
  return `@font-face{font-family:'${family}';font-weight:${weight};src:url(data:font/woff2;base64,${data.toString('base64')})}`;
};
const fonts = (await Promise.all([font('Funnel Display', 700), font('Golos Text', 500)])).join('');
const lockup = await file('../public/brand/kalea-lockup-on-dark.svg');

// The street keeps the brand's perspective, moved right so the copy has a clear side.
const VX = 985;
const rays = Array.from({ length: 21 }, (_, i) => VX + (i - 10) * 135)
  .map((x) => `<line x1="${VX}" y1="90" x2="${x}" y2="630"/>`)
  .join('');

const html = ({ lines, sub }) => `<!doctype html><meta charset="utf-8"><style>${fonts}
*{margin:0;box-sizing:border-box}
body{width:1200px;height:630px;background:#102941;color:#fff;position:relative;overflow:hidden;font-family:'Golos Text'}
.street{position:absolute;inset:0}
.shade{position:absolute;inset:0;background:linear-gradient(90deg,#102941 58%,rgba(16,41,65,0) 80%)}
main{position:absolute;inset:64px 72px;display:flex;flex-direction:column}
.logo svg{height:64px;display:block}
h1{font:700 80px/1.04 'Funnel Display';letter-spacing:-.02em;margin-top:78px;white-space:nowrap}
p{font-size:32px;font-weight:500;color:#c9d4df;margin-top:28px}
.rails{margin-top:auto;font-size:28px;font-weight:500;color:#ee9e4f}
.rails i{font-style:normal;color:#6f8499;margin:0 14px}
</style><svg class="street" viewBox="0 0 1200 630"><g stroke="rgba(255,255,255,.16)" stroke-width="1.5">${rays}</g></svg>
<div class="shade"></div><svg class="street" viewBox="0 0 1200 630"><polygon points="${VX},90 1062,630 908,630" fill="#EE9E4F"/></svg>
<main><div class="logo">${lockup}</div><h1>${lines.join('<br>')}</h1><p>${sub}</p><div class="rails">${RAILS.join('<i>·</i>')}</div></main>`;

const browser = await chromium.launch();
const page = await browser.newPage({ viewport: { width: 1200, height: 630 } });
for (const [locale, copy] of Object.entries(COPY)) {
  await page.setContent(html(copy));
  await page.evaluate(() => document.fonts.ready);
  await page.screenshot({ path: `public/og/${locale}.png` });
}
await browser.close();
