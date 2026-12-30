/**
 * English merchant dashboard copy: the source of truth. `DashboardDictionary` is derived from this
 * object, so every other locale must provide the exact same keys or `astro check` fails.
 */
export const dashboardEn = {
  meta: {
    title: 'Merchant dashboard · Kalea',
    description:
      'Kalea merchant (liquidity provider) dashboard: assigned orders, escrow signing and the reward vault.',
  },
  homeLabel: 'Kalea home',
  pilotBanner: {
    badge: 'Testnet pilot',
    message:
      'This is a testnet pilot. Do not send real fiat. Orders use test USDC only, and those marked as simulated have no on-chain escrow.',
  },
  signIn: {
    title: 'Merchant sign-in',
    body: 'Sign a SEP-10 challenge with Freighter using your registered merchant account. No transaction is submitted.',
    solanaPrompt: 'Or sign a message with a Solana wallet:',
    solanaButton: 'Sign in with Solana',
    connectIdle: 'Sign in',
    connectFreighterSuffix: 'with Freighter',
    connecting: 'Connecting…',
    signing: 'Sign in Freighter…',
    error: 'Try again',
    signOut: 'Sign out',
  },
  header: {
    merchant: 'Merchant',
    title: 'Liquidity dashboard',
  },
  rewards: {
    lockedLabel: 'Locked rewards',
    unlockedLabel: 'Unlocked rewards',
    vaultTitle: 'Reward vault',
    vaultBody: 'Each released order credits a reward that unlocks after a 7-day cycle.',
    empty: 'No rewards yet.',
    earned: 'Earned',
    unlocks: 'Unlocks',
    unlocked: 'Unlocked',
  },
  orders: {
    title: 'Assigned orders',
    loading: 'Loading…',
    empty: 'No orders assigned yet.',
    loadError: 'Could not load your data',
    earned: 'Earned',
    escrow: 'Escrow',
    fiat: 'Fiat',
    usdc: 'USDC',
    sideBuy: 'On-ramp',
    sideSell: 'Off-ramp',
    qrTag: 'QR',
    simulatedNote: 'Simulated order (no on-chain escrow).',
    actions: {
      lock: 'Lock escrow',
      mark_paid: 'Mark fiat sent',
      release: 'Release USDC',
      cancel: 'Cancel order',
      dispute: 'Open dispute',
    },
    confirmTitle: 'Review before signing',
    confirmNote:
      'Confirm the exact amounts below before signing in Freighter. No real fiat must be sent on testnet.',
    evidenceLabel: 'Payment receipt reference (hashed with SHA-256)',
    evidencePlaceholder: 'Bank receipt ID or 64-char SHA-256 hex',
    evidenceRequired: 'Enter a payment receipt reference before signing.',
    confirmButton: 'Sign in Freighter',
    cancelButton: 'Back',
    building: 'Preparing transaction…',
    signing: 'Waiting for Freighter signature…',
    submitting: 'Submitting transaction…',
    submitted: 'Transaction submitted. The order updates once confirmed on-chain.',
    submittedPending: 'Transaction sent and awaiting confirmation on-chain.',
    submittedUnknown:
      'The network did not confirm this transaction and the order has not changed. You can try again: if it did go through, the network refuses the second one.',
    txHashLabel: 'Tx hash',
    mismatch: 'The transaction from the server does not match this order, so nothing was signed.',
    rejected: 'Signature was rejected or failed. The order was not changed.',
  },
  footer:
    'Integrator dashboard (balance, fee statements and API keys) is coming soon. Integrators use the /v1 API with their key today.',
};

export type DashboardDictionary = typeof dashboardEn;
