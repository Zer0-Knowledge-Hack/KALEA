# ADR 0001: Multichain settlement through ports and chain adapters

- **Status:** Proposed
- **Date:** 2026-11-30
- **Scope:** `packages/shared`, `apps/api`, `apps/web`, `contracts/`, `programs/`
- **Supersedes:** issues #43, #44, #45 and #46 (Stellar-to-Solana migration plan)

## Context

Kalea is B2B fiat <-> USDC ramp infrastructure for Latin America (see [business-model.md](../business-model.md)). USDC is settled through a per-order escrow; local fiat moves between end users and merchants under their own accounts and never passes through Kalea.

The long-term goal is to support more than one settlement network, starting with Stellar and adding Solana in parallel. Issues #43 to #46 proposed replacing Stellar with Solana. Once accepted, this ADR supersedes that plan and becomes the reference for multichain work.

Two escrow implementations already exist with the same lifecycle, signer rules and release split:

- `contracts/escrow/`: Soroban `kalea-escrow` v1 (Stellar testnet).
- `programs/solana-escrow/`: Anchor port of `kalea-escrow` v1, deployed on Solana devnet (#48).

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
export interface SettlementPort {
  readonly chain: ChainId;
  lockEscrow(input: LockEscrowInput): Promise<EscrowRef>;
  markFiatSent(ref: EscrowRef, actor: AccountRef): Promise<TxRef>;
  release(ref: EscrowRef, actor: AccountRef): Promise<TxRef>;
  cancel(ref: EscrowRef, actor: AccountRef): Promise<TxRef>;
  expire(ref: EscrowRef): Promise<TxRef>;
  dispute(ref: EscrowRef, actor: AccountRef): Promise<TxRef>;
  resolveDispute(ref: EscrowRef, outcome: 'release' | 'refund'): Promise<TxRef>;
  watch(handler: (event: SettlementEvent) => Promise<void>): Unsubscribe;
}

export interface WalletAuthPort {
  readonly chain: ChainId;
  isValidAccount(account: string): boolean;
  createChallenge(account: AccountRef): Promise<Challenge>;
  verifyChallenge(signed: SignedChallenge): Promise<AccountRef>;
}
```

The exact signatures are refined while the Stellar adapter is extracted. The rule they follow does not change: method names come from [order-lifecycle.md](../order-lifecycle.md).

### 2. One adapter package per network

```text
packages/
  shared/          # domain (chain-agnostic) + ChainId, AccountRef, base-unit amounts
  settlement/      # ports and ChainRegistry only
  chain-stellar/   # Soroban client, SEP-10, Stellar event watcher
  chain-solana/    # @solana/kit client, signed-message auth, Solana event watcher
contracts/
  stellar/escrow/  # Soroban kalea-escrow v1 (moved from contracts/escrow)
  solana/escrow/   # Anchor port (moved from programs/solana-escrow)
apps/api/          # composition root: resolves adapters by order.chain
```

Grouping both contracts under `contracts/<network>/` keeps one place for on-chain code. The move is optional and can be deferred if it disrupts open work on either contract. The pull request that moves `programs/solana-escrow` also updates the links to its current path, including `programs/solana-escrow/deployments/devnet.md` and the explorer page at `apps/web/public/solana/index.html`.

Chain SDKs (`@stellar/stellar-sdk`, `@solana/kit`, wallet libraries) are imported only inside their adapter package and, for the web app, inside a per-chain wallet module.

### 3. Chain-agnostic identifiers (CAIP-2 / CAIP-10)

- Networks use CAIP-2 strings: `stellar:testnet`, `stellar:pubnet`, `solana:devnet`.
- Accounts use CAIP-10 strings: `<namespace>:<reference>:<address>`.
- Stored accounts, merchant links and JWT subjects use the CAIP-10 form, so the same raw address on two networks never collides.

### 4. An order settles on exactly one chain

- `Order.chain` is set at creation and never changes.
- Merchants declare the chains they operate on; `selectMerchant` filters by chain in addition to country, rail and capacity.
- Corridors expose the chains they support in `/v1/corridors`.
- Cross-chain movement is out of scope (see below).

### 5. Amounts on the settlement boundary are integers in base units

The off-chain domain keeps its current pricing math. Every value that crosses a port is an integer in the chain's base units (`bigint`), together with the asset's decimals. Converting to and from base units happens in one shared helper, never inside the adapters.

### 6. One escrow specification, one contract per chain

- `docs/escrow-spec.md` becomes the canonical specification: lifecycle, actors and their authorization, timeouts, the release split (recipient, merchant reward vault, insurance fund) and refund rules.
- Each contract implements that specification. A shared set of test vectors (scenarios and expected outcomes) runs against every implementation, starting from the invariants already covered by the Soroban host tests and the Solana LiteSVM tests (#49).
- Known divergences between the two contracts, to be resolved or documented as network-specific in the specification:
  - **Outside deposits:** the Solana program pays any tokens sent to an order vault from outside to the insurance fund on release, so a donation cannot block the vault from closing. The Soroban contract transfers fixed amounts only.
  - **Initialization:** on Solana only the program's upgrade authority can call `initialize`, so nobody can front-run the config after a deploy. On Soroban the config is set atomically by `__constructor` at deploy time.
  - **Reward vault and insurance fund:** on Solana both are plain token accounts. On Soroban, #42 turns the reward vault into a contract with 7-day vesting and arbiter slashing, and adds an insurance fund contract.

### 7. Chain events enter the domain through `canTransition()`

Each adapter observes its network and emits normalized `SettlementEvent`s. The API applies them through the existing lifecycle and `canTransition()` from `@kalea/shared`. Adapters never mutate order status directly.

### 8. Wallet authentication is behind the port

SEP-10 stays inside `chain-stellar`. A Solana adapter would use signed-message sign-in (for example, Sign-In With Solana / CAIP-122). The Privy embedded wallets explored for onboarding in #46 are expected to fit behind the same port: Privy would provide the wallet, and the wallet would sign the sign-in message and the escrow instructions. This is **not verified yet**: signing a sign-in message or a Kalea escrow instruction with a Privy wallet has not been tested on devnet, so Privy stays a candidate until that test passes. CAIP-122 is not adopted as the single cross-chain standard, because its current tooling covers Solana and EVM but not Stellar.

### 9. Configuration selects enabled chains

`KALEA_CHAINS=stellar:testnet` (comma-separated) decides which adapters the composition root registers. Each adapter reads its own namespaced environment variables (for example, `STELLAR_NETWORK`, `SOLANA_RPC_URL`).

## Rollout

1. **Ports and identifiers:** add `ChainId`, `AccountRef` and base-unit helpers to `packages/shared`; create `packages/settlement` with the ports.
2. **Extract Stellar:** move SEP-10 and network config from `apps/api` into `packages/chain-stellar`. Behavior and tests stay the same.
3. **Domain:** add `Order.chain` and merchant chain support; update `selectMerchant` and `/v1/corridors`.
4. **Specification:** write `docs/escrow-spec.md` from the two existing contracts and record any divergence between them.
5. **Real settlement:** replace the lifecycle simulation with `SettlementPort` calls through the Stellar adapter.
6. **Second chain:** add `chain-solana` on top of the existing Solana program. This step validates that the ports are not shaped like Stellar.

Each step is a separate pull request. Moving the contracts under `contracts/<network>/` can happen in any step once no open pull request touches them.

### Existing work after acceptance

| Item                                          | Outcome                                                                                                                                                                                                 |
| --------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Issues #43, #44, #45, #46                     | Closed as superseded. Completed results (Solana devnet deployment, recorded flows and signatures) are noted on #45 before closing. Open work is re-filed as issues for the rollout steps above.          |
| PR #49 (Solana LiteSVM tests)                 | Kept. Its scenarios seed the shared test vectors in step 4.                                                                                                                                              |
| PR #42 (reward vault and insurance fund)      | Kept and reviewed against step 4. The specification decides whether vesting and slashing apply to every network or stay Stellar-specific; the PR is rewritten if that decision changes its design.     |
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
