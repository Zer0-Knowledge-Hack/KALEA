import { useEffect, useMemo, useState } from 'preact/hooks';
import { QuoteError, type Country, type Rail, type Side } from '@kalea/shared';
import type { ComponentChildren } from 'preact';
import type { Dictionary } from '../../i18n/en';
import { fill } from '../../i18n/format';
import { ApiRequestError, api, type DemoQuote, type QuoteRequest } from '../../lib/api';
import { LogoMark } from '../logo';
import {
  fallbackCorridors,
  formatFiat,
  formatNumber,
  localDemoQuote,
  type Corridor,
} from '../../lib/catalog';

interface Props {
  /** Localized widget strings, passed from the page (src/i18n). */
  t: Dictionary['quoteWidget'];
  /** Intl tag for number and currency formatting (en-US, es-419, pt-BR). */
  intl: string;
  /** Display names per locale; the API values (country codes, rail ids) never change. */
  countries: Record<Country, string>;
  rails: Record<Rail, string>;
}

/** Where the shown quote came from: the API's public demo endpoint, or local demo pricing. */
type Source = 'live' | 'demo';

/** Remounts on every value change so the CSS roll-in animation replays. */
function Rolling({ value }: { value: string }) {
  return (
    <span class="relative inline-flex overflow-hidden">
      <span key={value} data-testid="quote-usdc-amount" class="roll">
        {value}
      </span>
    </span>
  );
}

/** Live quote from the public demo endpoint; falls back to local demo pricing when the API is unreachable or rate limited. */
async function fetchQuote(
  input: QuoteRequest,
): Promise<{ quote: DemoQuote; source: Source; reason: 'rate' | 'timeout' | 'offline' | null }> {
  try {
    const { quote } = await api.demo.quote(input);
    return { quote, source: 'live', reason: null };
  } catch (e) {
    if (e instanceof ApiRequestError && e.status === 400) throw e;
    const reason =
      e instanceof ApiRequestError && e.status === 429
        ? 'rate'
        : e instanceof DOMException && e.name === 'TimeoutError'
          ? 'timeout'
          : typeof navigator !== 'undefined' && !navigator.onLine
            ? 'offline'
            : null;
    return { quote: localDemoQuote(input), source: 'demo', reason };
  }
}

/** The credit each live source asks for next to its rates. */
const RATE_CREDITS = {
  reflector: {
    text: 'rateRefReflector',
    link: 'reflector.network',
    href: 'https://reflector.network',
  },
  coingecko: {
    text: 'rateRefLive',
    link: 'Powered by CoinGecko',
    href: 'https://www.coingecko.com/en/api',
  },
  yadio: { text: 'rateRefYadio', link: 'yadio.io', href: 'https://yadio.io' },
} as const;

/** Local time of the reference rate, or null when the API sent no valid time (never guess freshness). */
function rateTime(asOf: string | undefined, intl: string): string | null {
  const at = asOf ? new Date(asOf) : null;
  if (!at || Number.isNaN(at.getTime())) return null;
  return at.toLocaleTimeString(intl, { hour: '2-digit', minute: '2-digit', timeZoneName: 'short' });
}

/**
 * Shows `children` in the space of the longest of `reserve`. The other strings are laid out invisibly in the
 * same grid cell, so the box keeps its height whichever text is shown (no layout shift while a quote loads).
 */
const Stack = ({
  reserve,
  shownProps,
  class: cls = 'grid',
  children,
}: {
  reserve: string[];
  class?: string;
  shownProps?: Record<string, unknown>;
  children?: ComponentChildren;
}) => (
  <span class={cls}>
    <span class="col-start-1 row-start-1" {...shownProps}>
      {children}
    </span>
    {reserve.map((text) => (
      <span aria-hidden="true" class="invisible col-start-1 row-start-1">
        {text}
      </span>
    ))}
  </span>
);

/** Placeholder with the final size of a value, so the card does not shift while a quote loads. */
const Skeleton = ({ class: c }: { class: string }) => (
  <span
    aria-hidden="true"
    class={`inline-block animate-pulse rounded bg-white/25 align-middle ${c}`}
  />
);

const label = 'font-mono text-[11px] uppercase tracking-[0.16em] text-muted';
/** Large touch-friendly field: soft rounded surface, Ocean outline while focused. */
const field =
  'block rounded-2xl border border-line bg-surface px-4 py-3 transition-colors focus-within:border-ocean focus-within:bg-white';
/** Segmented control option (buy/sell): the selected one is a raised white tile. */
const segment = (on: boolean) =>
  `rounded-xl py-3 text-[15px] font-semibold transition ${on ? 'bg-white text-ink shadow-sm' : 'text-ink/70 hover:text-ink'}`;
/** Rail chip: 44px tall tap target, Ocean when selected. */
const chip = (on: boolean) =>
  `min-h-11 whitespace-nowrap rounded-full border px-4 text-sm font-semibold transition ${on ? 'border-ocean bg-ocean text-white' : 'border-line bg-white text-ink/80 hover:border-ocean'}`;

/** Corridor quote demo: one all-in price for the end user, from the API's public demo endpoint. */
export default function QuoteWidget({ t, intl, countries, rails }: Props) {
  const [corridors, setCorridors] = useState<Corridor[]>(fallbackCorridors);
  const [country, setCountry] = useState<Country>(corridors[0]?.country ?? 'BO');
  const [side, setSide] = useState<Side>('buy');
  const [rail, setRail] = useState<Rail | null>(null);
  const [amount, setAmount] = useState('1000');
  const [quote, setQuote] = useState<DemoQuote | null>(null);
  const [source, setSource] = useState<Source>('demo');
  const [notice, setNotice] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    api.demo
      .corridors()
      .then((r) => {
        if (r.corridors.length) setCorridors(r.corridors);
      })
      .catch(() => {});
  }, []);

  const corridor = useMemo(
    () => corridors.find((c) => c.country === country) ?? corridors[0],
    [corridors, country],
  );
  const activeRail = rail && corridor?.rails.includes(rail) ? rail : corridor?.rails[0];
  const fiatAmount = Number(amount);
  const valid = Number.isFinite(fiatAmount) && fiatAmount > 0;

  useEffect(() => {
    if (!valid || !corridor || !activeRail) {
      setQuote(null);
      return;
    }
    let cancelled = false;
    setLoading(true);
    const timer = setTimeout(() => {
      fetchQuote({
        country: corridor.country,
        side,
        rail: activeRail,
        amount: fiatAmount,
        amountIn: 'fiat',
      })
        .then((r) => {
          if (!cancelled) {
            setQuote(r.quote);
            setSource(r.source);
            setNotice(
              r.reason === 'rate'
                ? t.rateLimited
                : r.reason === 'timeout'
                  ? t.timeout
                  : r.reason === 'offline'
                    ? t.offline
                    : null,
            );
            setError(null);
          }
        })
        .catch((e) => {
          if (!cancelled) {
            setQuote(null);
            // Only positive amounts are sent, so here `invalid_amount` means below the order minimum.
            const code = e instanceof ApiRequestError || e instanceof QuoteError ? e.code : null;
            setError(
              code === 'invalid_amount'
                ? t.tooSmall
                : e instanceof Error
                  ? e.message
                  : t.unavailable,
            );
          }
        })
        .finally(() => {
          if (!cancelled) setLoading(false);
        });
    }, 250);
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [corridor, side, activeRail, fiatAmount, valid, t]);

  const currency = corridor?.currency ?? 'USD';
  const decimals = corridor?.fiatDecimals ?? 2;
  const shown = quote && quote.country === corridor?.country ? quote : null;
  const asOfTime = shown ? rateTime(shown.rateAsOf, intl) : null;
  const rateSource = shown?.rateSource ?? 'demo';
  const credit = rateSource === 'demo' ? undefined : RATE_CREDITS[rateSource];
  const checkedByYadio = shown?.rateCheckedBy === 'yadio';

  // White-label look: neutral surfaces, soft rounded fields and an Ocean result card, so integrators can re-theme it.
  // Kalea's only mark inside the widget is the "Powered by Kalea" footer in the muted text color.
  return (
    <div class="cut-tr-sm overflow-hidden rounded-3xl bg-white text-ink shadow-[0_24px_48px_-24px_rgba(0,0,0,0.65)] [--cut:22px] sm:rounded-none">
      <div class="p-4 sm:p-8">
        <div
          role="group"
          aria-label={t.direction}
          class="grid grid-cols-2 gap-1 rounded-2xl bg-surface p-1"
        >
          {(['buy', 'sell'] as Side[]).map((s) => (
            <button
              key={s}
              type="button"
              onClick={() => setSide(s)}
              aria-pressed={side === s}
              class={segment(side === s)}
            >
              {s === 'buy' ? t.buy : t.sell}
            </button>
          ))}
        </div>

        <div class="mt-3 grid gap-3">
          <label class={field}>
            <span class={label}>{t.country}</span>
            <span class="relative mt-1 block">
              <select
                value={corridor?.country}
                onChange={(e) => setCountry(e.currentTarget.value as Country)}
                class="h-9 w-full min-w-0 cursor-pointer appearance-none bg-transparent pr-7 text-base font-semibold outline-none"
              >
                {corridors.map((c) => (
                  <option key={c.country} value={c.country}>
                    {countries[c.country]} · {c.currency}
                  </option>
                ))}
              </select>
              <svg
                aria-hidden="true"
                viewBox="0 0 24 24"
                class="pointer-events-none absolute right-0 top-1/2 size-5 -translate-y-1/2 text-muted"
                fill="none"
                stroke="currentColor"
                stroke-width="2"
                stroke-linecap="round"
                stroke-linejoin="round"
              >
                <path d="m6 9 6 6 6-6" />
              </svg>
            </span>
          </label>

          <label class={field}>
            <span class={label}>{side === 'buy' ? t.pays : t.receives}</span>
            <span class="mt-1 flex items-baseline gap-3">
              <input
                data-testid="quote-amount-input"
                inputMode="decimal"
                value={amount}
                onInput={(e) =>
                  setAmount(e.currentTarget.value.replace(',', '.').replace(/[^\d.]/g, ''))
                }
                class="h-11 w-full min-w-0 bg-transparent font-display text-3xl font-bold tabular-nums outline-none sm:text-4xl"
                aria-label={fill(t.amountIn, { currency })}
              />
              <span class="rounded-full bg-white px-2.5 py-1 font-mono text-xs text-muted ring-1 ring-line">
                {currency}
              </span>
            </span>
          </label>
        </div>

        <div role="group" aria-label={t.rail} class="mt-4">
          <span class={label}>{t.rail}</span>
          <div class="mt-2 flex flex-wrap gap-2">
            {corridor?.rails.map((r) => (
              <button
                key={r}
                type="button"
                onClick={() => setRail(r)}
                aria-pressed={activeRail === r}
                class={chip(activeRail === r)}
              >
                {rails[r]}
              </button>
            ))}
          </div>
        </div>

        {/* Result card: the amount the end user ends up with. */}
        <div
          aria-busy={loading}
          class={`mt-5 rounded-2xl bg-ocean p-5 text-white transition-opacity ${loading && shown ? 'opacity-70' : ''}`}
        >
          <span class="font-mono text-[11px] uppercase tracking-[0.16em] text-white/75">
            {side === 'buy' ? t.receives : t.sends}
          </span>
          <div class="mt-1 flex min-h-10 items-baseline justify-between gap-3 font-display text-4xl font-bold tabular-nums">
            {loading && !shown ? (
              <Skeleton class="h-8 w-40" />
            ) : (
              <Rolling value={shown ? formatNumber(shown.usdcAmount, 2, intl) : '—'} />
            )}
            <span class="font-mono text-sm font-normal text-white/75">USDC</span>
          </div>
          <dl class="mt-4 space-y-2 border-t border-white/20 pt-4 text-sm">
            <div class="flex flex-wrap justify-between gap-x-3 gap-y-2">
              <dt class="text-white/75">{t.rate}</dt>
              <dd class="whitespace-nowrap text-right font-mono tabular-nums">
                <Stack
                  class="grid justify-items-end"
                  reserve={[
                    `1 USDC = ${formatFiat(shown?.rate ?? 9.99, currency, Math.max(decimals, 2), intl)}`,
                  ]}
                >
                  {loading && !shown ? (
                    <Skeleton class="h-3.5 w-28" />
                  ) : shown ? (
                    `1 USDC = ${formatFiat(shown.rate, currency, Math.max(decimals, 2), intl)}`
                  ) : (
                    '—'
                  )}
                </Stack>
              </dd>
              {/* Where the reference rate behind the all-in price came from (a live source or demo values).
                  The line always takes its space, so the card does not grow when the quote loads. */}
              <dd class="basis-full text-sm text-white/75">
                <Stack
                  reserve={[
                    ...Object.values(RATE_CREDITS).map(
                      ({ text, link }) =>
                        `${t[text]}${fill(t.rateUpdated, { time: '12:00 PM GMT-4' })} · ${link}`,
                    ),
                    `${t.rateRefReflector}${fill(t.rateUpdated, { time: '12:00 PM GMT-4' })} · reflector.network · ${t.rateCheckedBy} yadio.io`,
                    t.rateRefDemo,
                  ]}
                  shownProps={
                    shown?.rateSource ? { 'data-testid': 'quote-rate-source' } : undefined
                  }
                >
                  {shown?.rateSource &&
                    (credit ? (
                      <>
                        {t[credit.text]}
                        {asOfTime ? fill(t.rateUpdated, { time: asOfTime }) : ''} ·{' '}
                        <a
                          href={credit.href}
                          target="_blank"
                          rel="noopener noreferrer"
                          class="underline underline-offset-2 hover:text-white"
                        >
                          {credit.link}
                        </a>
                        {checkedByYadio && (
                          <>
                            {' · '}
                            {t.rateCheckedBy}{' '}
                            <a
                              href={RATE_CREDITS.yadio.href}
                              target="_blank"
                              rel="noopener noreferrer"
                              class="underline underline-offset-2 hover:text-white"
                            >
                              {RATE_CREDITS.yadio.link}
                            </a>
                          </>
                        )}
                      </>
                    ) : (
                      t.rateRefDemo
                    ))}
                </Stack>
              </dd>
            </div>
            <div class="flex justify-between gap-3">
              <dt class="text-white/75">{side === 'buy' ? t.fiatPaid : t.fiatReceived}</dt>
              <dd class="whitespace-nowrap text-right font-mono tabular-nums">
                {loading && !shown ? (
                  <Skeleton class="h-3.5 w-24" />
                ) : shown ? (
                  formatFiat(shown.fiatAmount, currency, decimals, intl)
                ) : (
                  '—'
                )}
              </dd>
            </div>
            <div class="flex justify-between gap-3">
              <dt class="text-white/75">{t.fee}</dt>
              <dd class="font-mono text-apricot-100">{t.none}</dd>
            </div>
          </dl>
        </div>

        {!valid && <p class="mt-3 text-sm text-error">{t.invalid}</p>}
        {valid && error && (
          <p role="alert" class="mt-3 border-l-2 border-error pl-3 text-sm text-error">
            {error}
          </p>
        )}
        {valid && !error && notice && (
          <p class="mt-3 border-l-2 border-line pl-3 text-sm text-ink/70">{notice}</p>
        )}

        <p role="status" class={`${label} pt-4 text-[10px]`}>
          <Stack reserve={[t.loading, t.sourceLive, t.sourceDemo]}>
            {loading ? t.loading : source === 'live' ? t.sourceLive : t.sourceDemo}
          </Stack>
        </p>
      </div>

      <p class="flex items-center gap-1.5 border-t border-line px-5 py-3.5 text-xs text-muted sm:px-8">
        {t.poweredBy} <LogoMark size={14} tone="mono" /> <span class="font-semibold">Kalea</span>
      </p>
    </div>
  );
}
