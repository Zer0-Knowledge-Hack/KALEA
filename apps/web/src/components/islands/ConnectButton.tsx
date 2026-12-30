import { dashboardEn, type DashboardDictionary } from '../../i18n/dashboard-en';
import { shortAddress, type WalletState } from '../../lib/wallet';

/** Freighter sign-in / sign-out button; the wallet state is owned by the dashboard island. */
export function ConnectButton({
  wallet,
  t = dashboardEn.signIn,
  class: className = '',
}: {
  wallet: WalletState;
  t?: DashboardDictionary['signIn'];
  class?: string;
}) {
  const { account, status, connect, disconnect } = wallet;
  if (account) {
    return (
      <button
        onClick={disconnect}
        title={t.signOut}
        class={`group flex items-center gap-2 rounded-full border border-deep-line bg-deep-2 px-4 py-2 font-mono text-xs uppercase tracking-wider text-surface transition hover:border-violet ${className}`}
      >
        <span class="size-2 rounded-full bg-apricot group-hover:bg-violet" />
        <span class="group-hover:hidden">{shortAddress(account)}</span>
        <span class="hidden group-hover:inline">{t.signOut}</span>
      </button>
    );
  }
  const busy = status === 'connecting' || status === 'signing';
  const statusLabel = {
    connecting: t.connecting,
    signing: t.signing,
    error: t.error,
  } as const;
  return (
    <button
      onClick={connect}
      disabled={busy}
      class={`rounded-full bg-apricot px-4 py-2 font-mono text-xs font-semibold uppercase tracking-wider text-ink transition hover:brightness-110 disabled:opacity-60 ${className}`}
    >
      {status === 'idle' || status === 'ready' ? (
        <>
          {t.connectIdle}
          <span class="hidden sm:inline"> {t.connectFreighterSuffix}</span>
        </>
      ) : (
        statusLabel[status]
      )}
    </button>
  );
}
