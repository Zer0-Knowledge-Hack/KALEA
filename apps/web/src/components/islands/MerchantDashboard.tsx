import { useCallback, useEffect, useState } from 'preact/hooks';
import { Logo } from '../logo';
import { ConnectButton } from './ConnectButton';
import { dashboardEn, type DashboardDictionary } from '../../i18n/dashboard-en';
import {
  ApiRequestError,
  api,
  type MerchantOrder,
  type MerchantRewards,
  type OrderAction,
} from '../../lib/api';
import { COUNTRY_NAMES, RAIL_NAMES, formatDate, formatFiat, formatNumber } from '../../lib/catalog';
import { allowedMerchantActions, toEvidenceHash } from '../../lib/escrow-actions';
import { assertTransactionMatches, TransactionMismatchError } from '../../lib/verify-transaction';
import { useWallet } from '../../lib/wallet';

const card = 'rounded-3xl border border-deep-line bg-deep-2 p-6';
const label = 'font-mono text-[11px] uppercase tracking-[0.14em] text-deep-muted';

type ActionPhase = 'idle' | 'building' | 'signing' | 'submitting' | 'submitted' | 'error';

interface OrderActionState {
  phase: ActionPhase;
  txHash?: string;
  confirmed?: boolean;
  error?: string;
  /** The order status when the transaction was sent: no action is offered until it changes. */
  sentStatus?: MerchantOrder['status'];
  /** The result stayed unknown for `RETRY_AFTER_MS`, so the actions are offered again. */
  canRetry?: boolean;
}

/** How often the orders are read while a sent transaction has not moved its order. */
const POLL_MS = 10_000;
/**
 * By then a transaction with an unknown result has landed or expired, and its event had time to arrive. Signing again
 * is safe in any case: the network refuses an action that already ran.
 */
const RETRY_AFTER_MS = 120_000;

interface PendingAction {
  orderId: string;
  action: OrderAction;
  evidence: string;
}

export interface MerchantDashboardProps {
  t?: DashboardDictionary;
  intl?: string;
  homeHref?: string;
}

/** Merchant (liquidity provider) dashboard island: Freighter SEP-10 sign-in, escrow signing and reward vault. */
export default function MerchantDashboard({
  t = dashboardEn,
  intl = 'en-US',
  homeHref = '/',
}: MerchantDashboardProps) {
  const wallet = useWallet();
  const { account, merchantId, token, error, disconnect, signTransaction } = wallet;
  const [orders, setOrders] = useState<MerchantOrder[] | null>(null);
  const [rewards, setRewards] = useState<MerchantRewards | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [pending, setPending] = useState<PendingAction | null>(null);
  const [actionStates, setActionStates] = useState<Record<string, OrderActionState>>({});

  const sideLabel = {
    buy: t.orders.sideBuy,
    sell: t.orders.sideSell,
  } as const;

  const refreshData = useCallback(async () => {
    if (!token) {
      setOrders(null);
      setRewards(null);
      return;
    }
    setLoadError(null);
    try {
      const [o, r] = await Promise.all([api.merchant.orders(token), api.merchant.rewards(token)]);
      setOrders(o.orders);
      setRewards(r);
    } catch (e) {
      // An expired or rotated session token: sign out so the merchant can sign in again.
      if (e instanceof ApiRequestError && e.status === 401) return disconnect();
      setLoadError(e instanceof Error ? e.message : t.orders.loadError);
    }
  }, [token, disconnect, t.orders.loadError]);

  useEffect(() => {
    void refreshData();
  }, [refreshData]);

  const isWaiting = orders?.some((o) => actionStates[o.id]?.sentStatus === o.status) ?? false;
  useEffect(() => {
    if (!isWaiting) return;
    const timer = setInterval(() => void refreshData(), POLL_MS);
    return () => clearInterval(timer);
  }, [isWaiting, refreshData]);

  const setOrderState = (orderId: string, state: OrderActionState) => {
    setActionStates((prev) => ({ ...prev, [orderId]: state }));
  };

  const openConfirmation = (orderId: string, action: OrderAction) => {
    setPending({ orderId, action, evidence: '' });
    setOrderState(orderId, { phase: 'idle' });
  };

  const executeAction = async (order: MerchantOrder, action: OrderAction, rawEvidence: string) => {
    if (!token) return;
    if (action === 'mark_paid' && !rawEvidence.trim()) {
      setOrderState(order.id, { phase: 'error', error: t.orders.evidenceRequired });
      return;
    }

    try {
      setOrderState(order.id, { phase: 'building' });
      const body =
        action === 'mark_paid'
          ? { action: 'mark_paid' as const, evidence: await toEvidenceHash(rawEvidence) }
          : { action };
      const { transaction } = await api.merchant.buildTransaction(token, order.id, body);

      const unsigned = { chain: transaction.chain, payload: transaction.payload };
      await assertTransactionMatches({
        order,
        action,
        ...(body.action === 'mark_paid' && { evidence: body.evidence }),
        account: account!,
        transaction: unsigned,
      });

      setOrderState(order.id, { phase: 'signing' });
      const signed = await signTransaction(unsigned);

      setOrderState(order.id, { phase: 'submitting' });
      const result = await api.merchant.submitTransaction(
        token,
        order.id,
        transaction.id,
        signed.signedPayload,
      );

      setPending(null);
      setOrderState(order.id, {
        phase: 'submitted',
        sentStatus: order.status,
        txHash: result.txHash,
        confirmed: result.confirmed,
      });
      if (!result.confirmed)
        setTimeout(() => {
          setActionStates((prev) => {
            const state = prev[order.id];
            return state?.txHash === result.txHash
              ? { ...prev, [order.id]: { ...state, canRetry: true } }
              : prev;
          });
        }, RETRY_AFTER_MS);
      void refreshData();
    } catch (e) {
      if (e instanceof ApiRequestError && e.status === 401) {
        disconnect();
        return;
      }
      const message = e instanceof Error && e.message ? e.message : t.orders.rejected;
      const detail =
        e instanceof TransactionMismatchError ? `${t.orders.mismatch} (${message})` : message;
      setOrderState(order.id, { phase: 'error', error: detail });
    }
  };

  const now = Date.now();

  return (
    <div class="min-h-svh">
      <header class="border-b border-deep-line">
        <div class="mx-auto flex h-16 max-w-5xl items-center justify-between px-4">
          <a href={homeHref} aria-label={t.homeLabel}>
            <Logo />
          </a>
          <ConnectButton wallet={wallet} t={t.signIn} />
        </div>
      </header>
      <main class="mx-auto max-w-5xl space-y-8 px-4 py-16">
        <aside
          data-testid="testnet-pilot-banner"
          role="note"
          class="flex flex-col gap-2 rounded-2xl border border-apricot/50 bg-apricot/10 p-4 text-sm text-surface sm:flex-row sm:items-center"
        >
          <span class="w-fit rounded-full bg-apricot px-2.5 py-0.5 font-mono text-[11px] font-semibold uppercase tracking-wider text-ink">
            {t.pilotBanner.badge}
          </span>
          <p>{t.pilotBanner.message}</p>
        </aside>

        {!account ? (
          <div class="mx-auto max-w-md rounded-3xl border border-deep-line bg-deep-2 p-8 text-center">
            <h1 class="text-2xl font-bold">{t.signIn.title}</h1>
            <p class="mt-2 text-deep-soft">{t.signIn.body}</p>
            <ConnectButton wallet={wallet} t={t.signIn} class="mt-6" />
            <p class="mt-4 text-sm text-deep-soft">{t.signIn.solanaPrompt}</p>
            <button
              onClick={wallet.connectSolana}
              disabled={wallet.status === 'connecting' || wallet.status === 'signing'}
              class="mt-2 rounded-full border border-deep-line px-4 py-2 font-mono text-xs font-semibold uppercase tracking-wider text-surface transition hover:border-violet disabled:opacity-60"
            >
              {t.signIn.solanaButton}
            </button>
            {error && <p class="mt-4 text-sm text-error-on-dark">{error}</p>}
          </div>
        ) : (
          <>
            <div>
              <p class={label}>
                {t.header.merchant} · {merchantId}
              </p>
              <h1 class="mt-2 text-3xl font-bold">{t.header.title}</h1>
            </div>
            {loadError && (
              <p class="rounded-xl border border-dashed border-error-on-dark/50 p-3 text-sm text-error-on-dark">
                {loadError}
              </p>
            )}

            <section class="grid gap-4 sm:grid-cols-2">
              <div class={card}>
                <p class={label}>{t.rewards.lockedLabel}</p>
                <p class="mt-2 text-3xl font-bold tabular-nums">
                  {rewards ? formatNumber(rewards.lockedUsdc, 2, intl) : '—'}{' '}
                  <span class="text-base text-deep-soft">USDC</span>
                </p>
              </div>
              <div class={card}>
                <p class={label}>{t.rewards.unlockedLabel}</p>
                <p class="mt-2 text-3xl font-bold tabular-nums text-apricot">
                  {rewards ? formatNumber(rewards.unlockedUsdc, 2, intl) : '—'}{' '}
                  <span class="text-base text-deep-soft">USDC</span>
                </p>
              </div>
            </section>

            <section>
              <h2 class="text-xl font-semibold">{t.rewards.vaultTitle}</h2>
              <p class="mt-1 text-sm text-deep-soft">{t.rewards.vaultBody}</p>
              <div class="mt-4 rounded-3xl border border-deep-line">
                {rewards?.rewards.length === 0 && (
                  <p class="p-6 text-deep-soft">{t.rewards.empty}</p>
                )}
                {rewards?.rewards.map((r) => {
                  const locked = Date.parse(r.unlockAt) > now;
                  return (
                    <div
                      key={r.orderId}
                      class="grid grid-cols-3 gap-2 border-b border-deep-line p-4 text-sm last:border-0"
                    >
                      <span class="font-mono">{r.orderId.slice(0, 12)}</span>
                      <span>
                        {t.rewards.earned} {formatNumber(r.amountUsdc, 2, intl)} USDC
                      </span>
                      <span class={`font-mono ${locked ? 'text-deep-soft' : 'text-apricot'}`}>
                        {locked
                          ? `${t.rewards.unlocks} ${formatDate(r.unlockAt)}`
                          : t.rewards.unlocked}
                      </span>
                    </div>
                  );
                })}
              </div>
            </section>

            <section>
              <h2 class="text-xl font-semibold">{t.orders.title}</h2>
              <div class="mt-4 rounded-3xl border border-deep-line">
                {orders === null && !loadError && (
                  <p class="p-6 text-deep-soft">{t.orders.loading}</p>
                )}
                {orders?.length === 0 && <p class="p-6 text-deep-soft">{t.orders.empty}</p>}
                {orders?.map((o) => {
                  const state = actionStates[o.id];
                  const isSent = state?.sentStatus === o.status;
                  const actions = isSent && !state?.canRetry ? [] : allowedMerchantActions(o);
                  const isBusy =
                    state?.phase === 'building' ||
                    state?.phase === 'signing' ||
                    state?.phase === 'submitting';
                  const isConfirming = pending?.orderId === o.id;

                  return (
                    <div
                      key={o.id}
                      data-testid={`order-row-${o.id}`}
                      class="space-y-3 border-b border-deep-line p-4 text-sm last:border-0"
                    >
                      <div class="grid gap-2 sm:grid-cols-5">
                        <span class="font-mono">{o.id.slice(0, 12)}</span>
                        <span>
                          {sideLabel[o.side]}
                          {o.kind === 'qr_payment' ? ` · ${t.orders.qrTag}` : ''} ·{' '}
                          {COUNTRY_NAMES[o.country]} · {RAIL_NAMES[o.rail]}
                        </span>
                        <span class="tabular-nums">
                          {formatFiat(o.fiatAmount, o.fiatCurrency, 2, intl)} ↔{' '}
                          {formatNumber(o.usdcAmount, 2, intl)} USDC
                        </span>
                        <span class="tabular-nums text-deep-soft">
                          {t.orders.earned} {formatNumber(o.merchantRewardUsdc, 2, intl)} USDC
                        </span>
                        <span data-testid={`order-status-${o.id}`} class="font-mono text-apricot">
                          {o.status}
                        </span>
                      </div>

                      {!o.settlesOnChain && (
                        <p class="text-xs text-deep-muted">{t.orders.simulatedNote}</p>
                      )}

                      {actions.length > 0 && !isConfirming && (
                        <div class="flex flex-wrap gap-2">
                          {actions.map((action) => (
                            <button
                              key={action}
                              type="button"
                              disabled={isBusy}
                              data-testid={`order-action-${o.id}-${action}`}
                              onClick={() => openConfirmation(o.id, action)}
                              class={`rounded-full px-3.5 py-1.5 font-mono text-xs font-semibold uppercase tracking-wider transition disabled:opacity-50 ${
                                action === 'lock' || action === 'release' || action === 'mark_paid'
                                  ? 'bg-apricot text-ink hover:brightness-110'
                                  : 'border border-deep-line text-surface hover:border-violet'
                              }`}
                            >
                              {t.orders.actions[action]}
                            </button>
                          ))}
                        </div>
                      )}

                      {isConfirming && pending && (
                        <div
                          data-testid={`order-confirm-${o.id}`}
                          class="space-y-3 rounded-2xl border border-deep-line bg-deep p-4"
                        >
                          <div class="flex flex-wrap items-center justify-between gap-2">
                            <p class="font-semibold">
                              {t.orders.confirmTitle}: {t.orders.actions[pending.action]}
                            </p>
                            <span class="font-mono text-xs text-deep-muted">{o.chain}</span>
                          </div>
                          <p class="text-xs text-deep-soft">{t.orders.confirmNote}</p>
                          <dl class="grid gap-2 text-xs sm:grid-cols-4">
                            <div>
                              <dt class="text-deep-muted">{t.orders.fiat}</dt>
                              <dd class="font-mono tabular-nums">
                                {formatFiat(o.fiatAmount, o.fiatCurrency, 2, intl)}
                              </dd>
                            </div>
                            <div>
                              <dt class="text-deep-muted">{t.orders.usdc}</dt>
                              <dd class="font-mono tabular-nums">
                                {formatNumber(o.usdcAmount, 2, intl)} USDC
                              </dd>
                            </div>
                            <div>
                              <dt class="text-deep-muted">{t.orders.escrow}</dt>
                              <dd class="font-mono tabular-nums">
                                {formatNumber(o.escrowUsdc, 2, intl)} USDC
                              </dd>
                            </div>
                            <div>
                              <dt class="text-deep-muted">{t.orders.earned}</dt>
                              <dd class="font-mono tabular-nums">
                                {formatNumber(o.merchantRewardUsdc, 2, intl)} USDC
                              </dd>
                            </div>
                          </dl>

                          {pending.action === 'mark_paid' && (
                            <label class="block space-y-1 text-xs">
                              <span class="text-deep-soft">{t.orders.evidenceLabel}</span>
                              <input
                                type="text"
                                data-testid={`order-evidence-${o.id}`}
                                value={pending.evidence}
                                onInput={(e) =>
                                  setPending({
                                    ...pending,
                                    evidence: (e.target as HTMLInputElement).value,
                                  })
                                }
                                placeholder={t.orders.evidencePlaceholder}
                                class="w-full rounded-lg border border-deep-line bg-deep-2 px-3 py-2 font-mono text-xs text-surface placeholder:text-deep-muted"
                              />
                            </label>
                          )}

                          <div class="flex flex-wrap items-center gap-2">
                            <button
                              type="button"
                              disabled={isBusy}
                              data-testid={`order-confirm-sign-${o.id}`}
                              onClick={() =>
                                void executeAction(o, pending.action, pending.evidence)
                              }
                              class="rounded-full bg-apricot px-4 py-1.5 font-mono text-xs font-semibold uppercase tracking-wider text-ink transition hover:brightness-110 disabled:opacity-50"
                            >
                              {state?.phase === 'building'
                                ? t.orders.building
                                : state?.phase === 'signing'
                                  ? t.orders.signing
                                  : state?.phase === 'submitting'
                                    ? t.orders.submitting
                                    : t.orders.confirmButton}
                            </button>
                            <button
                              type="button"
                              disabled={isBusy}
                              onClick={() => {
                                setPending(null);
                                setOrderState(o.id, { phase: 'idle' });
                              }}
                              class="rounded-full border border-deep-line px-4 py-1.5 font-mono text-xs uppercase tracking-wider text-surface transition hover:border-violet disabled:opacity-50"
                            >
                              {t.orders.cancelButton}
                            </button>
                          </div>
                        </div>
                      )}

                      {state?.phase === 'error' && state.error && (
                        <p
                          role="alert"
                          data-testid={`order-error-${o.id}`}
                          class="rounded-xl border border-dashed border-error-on-dark/50 px-3 py-2 text-xs text-error-on-dark"
                        >
                          {state.error}
                        </p>
                      )}

                      {isSent && state?.txHash && (
                        <p
                          role="status"
                          data-testid={`order-submitted-${o.id}`}
                          class="rounded-xl border border-apricot/40 bg-apricot/10 px-3 py-2 text-xs text-surface"
                        >
                          {state.confirmed
                            ? t.orders.submitted
                            : state.canRetry
                              ? t.orders.submittedUnknown
                              : t.orders.submittedPending}{' '}
                          <span class="font-mono">
                            {t.orders.txHashLabel}: {state.txHash}
                          </span>
                        </p>
                      )}
                    </div>
                  );
                })}
              </div>
            </section>

            <p class="rounded-xl border border-deep-line p-4 text-sm text-deep-soft">{t.footer}</p>
          </>
        )}
      </main>
    </div>
  );
}
