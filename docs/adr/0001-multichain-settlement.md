# ADR 0001: Multichain settlement through ports and chain adapters

- **Status:** Accepted (2026-12-10, #50). Fee sponsorship on Stellar amended by [ADR 0002](0002-stellar-testnet-pilot.md)
- **Date:** 2026-11-30
- **Scope:** `packages/shared`, `apps/api`, `apps/web`, `contracts/`
- **Supersedes:** issues #43, #44, #45 and #46 (Stellar-to-Solana migration plan)

## Context

Kalea is B2B fiat <-> USDC ramp infrastructure for Latin America (see [business-model.md](../business-model.md)). USDC is settled through a per-order escrow; local fiat moves between end users and merchants under their own accounts and never passes through Kalea.

The long-term goal is to support more than one settlement network, starting with Stellar and adding Solana in parallel. Issues #43 to #46 proposed replacing Stellar with Solana. This ADR supersedes that plan and is the reference for multichain work.

Two escrow implementations already exist with the same lifecycle, signer rules and release split:

- `contracts/stellar/escrow/`: Soroban `kalea-escrow` v1 (Stellar testnet).
- `contracts/solana/escrow/`: Anchor port of `kalea-escrow` v1, deployed on Solana devnet (#48).

Neither is wired into the API. Off-chain coupling is small and Stellar-only:

| Location                     | Coupling                                                           |
| ---------------------------- | ------------------------------------------------------------------ |
| `apps/api/src/env.ts`        | `STELLAR_NETWORK`, network passphrase, server keypair              |
| `apps/api/src/auth.ts`       | SEP-10 merchant challenge and token exchange (`WebAuth`, `StrKey`) |
| `apps/web/src/lib/wallet.ts` | Freighter wallet and SEP-10 signing                                |

The order lifecycle in `apps/api/src/lifecycle.ts` is still an off-chain simulation (synthetic `sim_escrow_*` ids). No API code calls either escrow yet, so this is the cheapest moment to introduce a boundary.

Blockchains are not interchangeable like databases. Each network needs its own escrow program (Soroban Rust vs. a Solana program), and the semantics differ: receiving USDC needs a trustline on Stellar and a token account on Solana, Stellar assets use 7 decimals while Solana USDC uses 6, and wallet authentication differs (SEP-10 challenge transactions vs. signed messages).

## Decision

### 1. Ports are shaped by Kalea's domain, not by chain SDKs

The API depends only on ports expressed in order-lifecycle terms. No port exposes generic primitives such as `sendTransaction`.

```ts
// packages/settlement (ports only, no chain SDK imports)

// Server side: builds transactions, never signs them for a depositor or recipient.
export interface SettlementPort {
  readonly chain: ChainId;
  buildLock(input: LockEscrowInput): Promise<UnsignedTx>;
  buildMarkFiatSent(ref: EscrowRef, signer: AccountRef, evidence: string): Promise<UnsignedTx>;
  buildRelease(ref: EscrowRef, signer: AccountRef): Promise<UnsignedTx>;
  buildCancel(ref: EscrowRef, signer: AccountRef): Promise<UnsignedTx>;
  buildExpire(ref: EscrowRef): Promise<UnsignedTx>;
  buildDispute(ref: EscrowRef, signer: AccountRef): Promise<UnsignedTx>;
  buildResolve(ref: EscrowRef, outcome: 'release' | 'refund'): Promise<UnsignedTx>;
  submit(signed: SignedTx): Promise<TxRef>;
  canReceive(account: AccountRef, amount: BaseAmount): Promise<boolean>;
  getEscrow(ref: EscrowRef): Promise<EscrowState | null>;
  findEscrow(depositor: AccountRef, externalRef: string): Promise<EscrowState | null>;
  poll(
    handler: (event: SettlementEvent) => Promise<void>,
    options?: { signal?: AbortSignal | undefined; onMissedEvents?: () => Promise<void> },
  ): Promise<void>;
  watch(handler: (event: SettlementEvent) => Promise<void>): Unsubscribe;
}

// Server side: pays network fees for an action its owner already signed.
export interface FeeSponsorPort {
  readonly chain: ChainId;
  sponsor(signed: SignedTx, built: UnsignedTx): Promise<SignedTx>;
}

// Server side: proves who controls an account. Authentication only, never funds.
export interface WalletAuthPort {
  readonly chain: ChainId;
  isValidAccount(account: string): boolean;
  createChallenge(account: AccountRef): Promise<Challenge>;
  verifyChallenge(signed: SignedChallenge): Promise<AccountRef>;
}

// Client side (web app, integrator app or wallet provider): the only place a user key signs.
export interface WalletPort {
  readonly chain: ChainId;
  account(): Promise<AccountRef>;
  signTransaction(tx: UnsignedTx): Promise<SignedTx>;
  signMessage(challenge: Challenge): Promise<SignedChallenge>;
}
```

The exact signatures are refined while the Stellar adapter is extracted. The rules they follow do not change: method names come from [order-lifecycle.md](../order-lifecycle.md), and no server-side port receives a key that belongs to a depositor or recipient.

`WalletPort` is the `WalletProvider` port from [architecture.md](../architecture.md): Freighter on Stellar, a Solana wallet adapter, or an embedded wallet provider such as Privy (#46). `FeeSponsorPort` is the relayer. On Stellar the sponsor is the source account of the transaction and the owner signs only the Soroban authorization entry ([ADR 0002](0002-stellar-testnet-pilot.md) section 6, which replaces the CAP-0015 fee-bump first chosen here). On Solana it is a sponsored fee payer, which adds its own signature. In both, the sponsor pays the fee and authorizes no token movement.

Port contracts in `packages/settlement/src/errors.ts` and [ADR 0002](0002-stellar-testnet-pilot.md) section 3:

- **`SettlementPort.submit`:** rejects with `TransactionFailedError(hash, canSponsorAgain)` when the transaction changed nothing (`canSponsorAgain` indicates whether the same signed payload may be sponsored again or the owner must re-sign), and with `TransactionUnknownError(hash, cause)` when the transaction may have run and its hash must be checked before retrying.
- **`SettlementPort` reads and polling:** `buildMarkFiatSent` takes the 32-byte receipt `evidence` hash (hex). `canReceive(account, amount)` checks whether the account can hold USDC and has room for `amount` more (throwing on network read failures so an outage is never treated as a no). `getEscrow` and `findEscrow` read on-chain escrow state for reconciliation and lookup. `poll` reads finalized events since the persisted cursor once (with optional `signal` and `onMissedEvents`) for schedulers that cannot keep a `watch` loop running.
- **`FeeSponsorPort.sponsor`:** accepts the caller-retained `built: UnsignedTx` returned by `SettlementPort` (never taken from the signer) and rejects with `SponsorRejectedError` when `signed` differs from `built` in more than the signatures. For the pilot, every authorization has a 60 s validity window ([ADR 0002](0002-stellar-testnet-pilot.md) section 3); the API rejects authorizations expiring later, and resubmission with the same authorization is only allowed while it remains valid.

### 1a. Who signs each transition

Kalea is non-custodial for USDC: it holds no key that can sign for a depositor or recipient, and no key that can send order funds anywhere other than the destinations fixed in the escrow at lock time. The API builds each transaction, the wallet of the role below signs it, and the fee sponsor pays the fee.

| Transition          | Signer (both contracts)                    | Kalea's part                     |
| ------------------- | ------------------------------------------ | -------------------------------- |
| `lock`              | Depositor's wallet                         | Builds the transaction           |
| `mark_paid`         | Recipient's wallet                         | Builds the transaction           |
| `release`           | Depositor's wallet                         | Builds the transaction           |
| `dispute`           | Depositor's or recipient's wallet; any account after the confirmation timeout | Builds the transaction; submits it after the timeout |
| `expire`            | Any account (permissionless after timeout) | Builds and submits it            |
| `cancel`            | Recipient's wallet, or the `operator` role | See the open decision below      |
| `resolve`           | `arbiter` role                             | See the open decision below      |
| Config and upgrades | `admin` role (multisig)                    | Never moves order funds          |

> **Update, 26 December 2026:** [docs/escrow-spec.md](../escrow-spec.md) settled the `operator` decision: the role is removed and only the recipient can cancel (section 2.1).

Open decisions, to be closed in `docs/escrow-spec.md` (rollout step 4) before real settlement (step 5):

- **`operator`:** both contracts currently define it as "Kalea's API key, acting for integrators", allowed to cancel before fiat is sent; a cancel can only refund the depositor. The specification decides whether the integrator holds this key instead, or whether the role is removed.
- **`arbiter`:** who resolves disputes is still open ([order-lifecycle.md](../order-lifecycle.md), Disputes). Its key custody is decided together with that role.

The SEP-10 server key (`SERVER_SIGNING_SECRET`) signs authentication challenges only; it is not an account on the escrow and moves no funds.

### 2. One adapter package per network

```text
packages/
  shared/          # domain (chain-agnostic) + ChainId, AccountRef, base-unit amounts
  settlement/      # ports and ChainRegistry only
  chain-stellar/   # Soroban tx builder, SEP-10, fee sponsor, Stellar event watcher
  chain-solana/    # @solana/kit tx builder, signed-message auth, fee payer, Solana event watcher
contracts/
  stellar/escrow/  # Soroban kalea-escrow v1 (was contracts/escrow)
  solana/escrow/   # Anchor port (was programs/solana-escrow)
apps/api/          # composition root: resolves adapters by order.chain
```

All on-chain code lives in `contracts/<network>/`, and `scripts/check-layout.sh` fails CI when a tracked file sits anywhere else, including `programs/` and the root of `contracts/`. The layout is the same for every contributor: new Soroban contracts go in `contracts/stellar/<name>/` and new Solana programs in `contracts/solana/<name>/`. The move from `contracts/escrow` and `programs/solana-escrow` is done in #105. Open pull requests rebase onto it; git follows the renames, so edits to moved files do not conflict, and a file added at an old path is caught by the layout check.

Chain SDKs (`@stellar/stellar-sdk`, `@solana/kit`, wallet libraries) are imported only inside their adapter package and, for the web app, inside a per-chain wallet module.

### 3. Chain-agnostic identifiers (CAIP-2 / CAIP-10)

- Networks use CAIP-2 strings: `stellar:testnet`, `stellar:pubnet`, `solana:EtWTRABZaYq6iMfeYKouRu166VU2xqa1` (Solana devnet). The Solana reference is the first 32 characters of the genesis hash. Wallet Standard names such as `solana:devnet` are not CAIP-2: the Solana adapter maps between the two, and they are never stored.
- Accounts use CAIP-10 strings: `<namespace>:<reference>:<address>`.
- Stored accounts, merchant links and JWT subjects use the CAIP-10 form, so the same raw address on two networks never collides.

### 4. An order settles on exactly one chain

- `Order.chain` is set at creation and never changes.
- Merchants declare the chains they operate on; `selectMerchant` filters by chain in addition to country, rail and capacity.
- Corridors expose the chains they support in `/v1/corridors`.
- A merchant is one Kalea identity (`merchantId`) linked to one CAIP-10 account per chain. The link is created by proving control of the account through `WalletAuthPort`, never by matching addresses. Reputation, completion rate and capacity stay attached to `merchantId`, so they are shared across chains.
- Cross-chain movement is out of scope (see below).

### 5. Amounts on the settlement boundary are integers in base units

The off-chain domain keeps its current pricing math. Every value that crosses a port is an integer in the chain's base units (`bigint`), together with the asset's decimals. Converting to and from base units happens in one shared helper, never inside the adapters.

Rounding follows the rules already in `packages/shared/src/domain.ts`, applied in the base units of the order's chain (7 decimals on Stellar, 6 for Solana USDC):

- Breakdown components (merchant reward, insurance fund, integrator fee) round down.
- The variable side of the conversion rounds against the end user by at most one base unit.
- The price is computed once, when the quote is requested, in the decimals of the quote's chain. The order is created from that quote and copies its amounts and its chain into `Order.chain` (amended in #86: the price was computed at order creation). The amounts locked in the escrow are exactly the quoted amounts, so one order never has two payouts.
- Sub-unit dust never crosses a port: an amount that cannot be expressed in the chain's base units is rounded by the rules above before it reaches the adapter.

### 6. One escrow specification, one contract per chain

- `docs/escrow-spec.md` becomes the canonical specification: lifecycle, actors and their authorization, timeouts, the release split (recipient, merchant reward vault, insurance fund) and refund rules.
- Each contract implements that specification. A shared set of test vectors (scenarios and expected outcomes) runs against every implementation, starting from the invariants already covered by the Soroban host tests and the Solana LiteSVM tests (#54).
- Known divergences between the two contracts, to be resolved or documented as network-specific in the specification:
  - **Outside deposits:** the Solana program pays any tokens sent to an order vault from outside to the insurance fund on release, so a donation cannot block the vault from closing. The Soroban contract transfers fixed amounts only.
  - **Initialization:** on Solana only the program's upgrade authority can call `initialize`, so nobody can front-run the config after a deploy. On Soroban the config is set atomically by `__constructor` at deploy time.
  - **Reward vault and insurance fund:** on Solana both are plain token accounts. On Soroban, #42 turns the reward vault into a contract with 7-day vesting and arbiter slashing, and adds an insurance fund contract. The 7-day lock and covering dispute losses from unvested rewards are product rules ([business-model.md](../business-model.md)), so every network must meet them; only the mechanism may differ.
  - **Fund isolation:** the Soroban contract holds the USDC of every order in one contract balance and tracks each order in storage. The Solana program holds each order's USDC in its own vault PDA (`["vault", order]`). A bug in Soroban accounting can affect every open order; on Solana it is limited to one vault.
  - **Upgrades:** Soroban upgrades are time-locked (`UPGRADE_DELAY_SECS`, 3 days) and apply only when no order is open; new locks are refused while a proposal is pending, and a proposal goes stale 15 days after it becomes ready; an order that never settles holds upgrades back, and such a change ships as a new deployment. On Solana the upgrade authority can replace the program immediately, and the same key gates `initialize`. On devnet one key holds the upgrade authority, admin, arbiter and operator roles. Soroban orders also store the arbiter, reward vault and insurance fund named at lock time, covered by the depositor's signature, so a config change only affects new orders. This is Soroban-only for now: the Solana program reads them from its config when an order settles. Solana is expected to follow, because without it the admin can redirect a locked order's payouts or choose who decides its dispute; the specification records whether this divergence is resolved or accepted as network-specific.
  - The specification states, for each divergence, whether it is resolved (both contracts changed) or accepted as network-specific. A divergence that breaks a business rule cannot be accepted. Before any non-devnet deployment, the Solana upgrade authority moves to a multisig and is either time-locked or made immutable, and the roles are held by separate keys.

### 7. Chain events enter the domain through `canTransition()`

Each adapter observes its network and emits normalized `SettlementEvent`s. The API applies them through the existing lifecycle and `canTransition()` from `@kalea/shared`. Adapters never mutate order status directly.

An event is never trusted on its own:

- **Finality:** adapters emit only finalized events (Solana commitment `finalized`; on Stellar, a ledger closed by consensus, which is final).
- **Idempotency:** each event carries `(chain, txHash, eventIndex)`. The API records applied keys and ignores a key it has already applied, so a replayed event changes nothing.
- **Reconciliation:** before applying a transition, the API reads the escrow's on-chain state for that order through the adapter and applies the event only if the chain agrees. An event that does not match on-chain state is logged and not applied.
- **Restarts:** each adapter persists a cursor (Stellar ledger sequence or event paging token, Solana last processed signature) after the events up to it are applied. On restart `watch` resumes from the cursor, and a periodic reconciliation of open orders recovers any event that was missed.

### 8. Wallet authentication is behind the port

SEP-10 stays inside `chain-stellar`. A Solana adapter would use signed-message sign-in (for example, Sign-In With Solana / CAIP-122). The Privy embedded wallets explored for onboarding in #46 are expected to fit behind the same port: Privy would provide the wallet, and the wallet would sign the sign-in message and the escrow instructions. This is **not verified yet**: signing a sign-in message or a Kalea escrow instruction with a Privy wallet has not been tested on devnet, so Privy stays a candidate until that test passes. CAIP-122 is not adopted as the single cross-chain standard, because its current tooling covers Solana and EVM but not Stellar.

Every `WalletAuthPort` implementation keeps the protections SEP-10 gives on Stellar:

- A single-use, server-generated nonce, consumed on the first verification.
- The challenge is bound to Kalea's home domain and to the CAIP-2 chain id, so a signature for another site or another network is rejected.
- A short expiry: at most 5 minutes, the same as the SEP-10 challenge in `apps/api/src/auth.ts` (300 seconds).

Stellar JWT subjects use CAIP-10 (`stellar:testnet:G...`) instead of raw `G...` addresses. The API issues only CAIP-10 subjects for Stellar logins and rejects a raw `G...` subject.

### 9. Configuration selects enabled chains

`KALEA_CHAINS=stellar:testnet` (comma-separated) decides which adapters the composition root registers. Each adapter reads its own namespaced environment variables (for example, `STELLAR_NETWORK`, `SOLANA_RPC_URL`).

## Rollout

1. **Ports and identifiers:** add `ChainId`, `AccountRef` and base-unit helpers to `packages/shared`; create `packages/settlement` with the ports.
2. **Extract Stellar:** move SEP-10 and network config from `apps/api` into `packages/chain-stellar`. Behavior and tests stay the same.
3. **Domain:** add `Order.chain` and merchant chain support; update `selectMerchant` and `/v1/corridors`.
4. **Specification:** write `docs/escrow-spec.md` from the two existing contracts and record any divergence between them.
5. **Real settlement:** replace the lifecycle simulation with transactions built by `SettlementPort`, signed through `WalletPort` and sponsored through `FeeSponsorPort` on Stellar.
6. **Second chain:** add `chain-solana` on top of the existing Solana program. This step validates that the ports are not shaped like Stellar.

Each step is a separate pull request. The layout of section 2 is not a step of its own: it lands in #105 before step 4, so every later step and every open pull request builds on it.

### Existing work after acceptance

| Item                                          | Outcome                                                                                                                                                                                                 |
| --------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Issues #43, #44, #45, #46                     | Closed as superseded. Completed results (Solana devnet deployment, recorded flows and signatures) are noted on #45 before closing. Open work is re-filed as issues for the rollout steps above.          |
| PR #49 (Solana LiteSVM tests)                 | Superseded by #54 (merged), which covers its scenarios in a separate crate. Those tests seed the shared test vectors in step 4.                                                                          |
| PR #42 (reward vault and insurance fund)      | Kept and reviewed against step 4. Vesting and slashing apply on every network; the specification defines how each contract meets them, and the PR is rewritten if that changes its design.     |
| PR #47 (Solana tooling research)              | Kept as reference for the Solana adapter in step 6; recommendations that conflict with this ADR are updated or dropped.                                                                                 |
| Privy (#46): allowed origins, Google, wallets | Re-filed with step 6. Configuring allowed origins is required before any non-devnet environment, and the signing test above gates adopting Privy.                                                       |

## Consequences

**Positive**

- Adding a network means adding an adapter and a contract; the domain, pricing, matching and integrator API stay unchanged.
- Stellar-specific code becomes testable in isolation, and the API can be tested with an in-memory settlement adapter.
- Integrators see one API; the chain is a field, not a different product.

**Negative**

- Every network needs its own audited escrow contract and its own operational setup (RPC, deployments, fee sponsorship).
- Ports add indirection before there is a second implementation. Mitigation: keep them minimal and revisit them when the Solana adapter lands.
- Merchant liquidity is split per chain, which can reduce matching depth.

## Alternatives considered

- **Replace Stellar with Solana (issues #43 to #46):** rejected as the long-term direction; it trades one lock-in for another.
- **Generic chain abstraction (`sendTransaction`, `getBalance`):** rejected; it leaks chain semantics into the domain and does not capture escrow rules.
- **Third-party multichain wallet or payments platform as the core:** not adopted at this stage. A provider can still sit behind `WalletAuthPort` or a future custody port.

## Out of scope

- Cross-chain USDC movement (for example, Circle CCTP, which is live on Stellar and connects to Solana). It may be evaluated later as a separate adapter for integrator balance rebalancing.
- EVM networks.
- Changes to the business model, pricing or fiat boundaries.

## References

- [Order lifecycle](../order-lifecycle.md), [Architecture](../architecture.md), [Business model](../business-model.md)
- CAIP-2 / CAIP-10: <https://github.com/ChainAgnostic/CAIPs/blob/master/CAIPs/caip-10.md>
- Stellar CAIP identifiers (WalletConnect): <https://docs.walletconnect.com/wallets/chains/stellar>
- CAIP-122 Sign in With X: <https://github.com/ChainAgnostic/CAIPs/pull/122>
- Circle CCTP supported chains: <https://developers.circle.com/cctp/concepts/supported-chains-and-domains>
- CCTP on Stellar: <https://stellar.org/blog/foundation-news/circle-cctp-is-live-on-stellar>
