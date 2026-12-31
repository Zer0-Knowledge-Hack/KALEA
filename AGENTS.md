# Agent instructions: Kalea

This guide is for AI coding agents (and humans working with them). It defines repository conventions, architecture, testing tiers, and non-negotiable rules.

---

## 1. What Kalea is (and is not)

Kalea is **B2B fiat <-> USDC ramp infrastructure for Latin America**.

- **Customers:** Businesses and integrators (wallets, SaaS, checkout providers) that embed ramps via our API.
- **Liquidity:** Independent merchants (liquidity providers) move local fiat peer-to-peer under their own bank/fintech accounts.
- **Settlement:** Kalea settles only USDC, through a per-order escrow on the order's network: Stellar first (Soroban `kalea-escrow`), Solana added through the same ports and adapters ([ADR 0001](docs/adr/0001-multichain-settlement.md)).
- **One product on every network:** the network changes the implementation, never the business rules in [docs/business-model.md](docs/business-model.md).
- **Custody:** Kalea **never** holds local fiat. Never claim "no custody" or that anyone is "not responsible"; legal wording must remain accurate.
- **Framing:** **Never** frame Kalea as a consumer exchange, a wallet, or a P2P marketplace. See [docs/business-model.md](docs/business-model.md).

---

## 2. Architecture and boundaries

- **Off-chain (`apps/api`, `packages/shared`):**
  - Order matching and corridor routing (`selectMerchant`).
  - Reputation scoring and completion rates.
  - Pricing engine (all-in prices with spreads over mid-market reference).
  - Integrator fee accounting (debited off-chain from prefunded USDC balance).
- **On-chain (`contracts/stellar/escrow` on Stellar, `contracts/solana/escrow` on Solana):**
  - `kalea-escrow` v1: Minimal Soroban escrow enforcing canonical lifecycle (`created -> escrow_locked -> fiat_sent -> released`).
  - Exits: `cancel` (before fiat sent), `expire` (refund after payment timeout), `dispute` (freeze on timeout or conflict).
  - Atomic 3-way split on release: recipient USDC, merchant reward vault (1.5%), insurance fund (~0.1%).
- **Fee sponsorship:**
  - On Stellar, the sponsor is the transaction source and the owner signs only the Soroban authorization entry (planned, [ADR 0002](docs/adr/0002-stellar-testnet-pilot.md)).

---

## 3. Repository layout

| Directory | Role | Stack | Testing |
| --- | --- | --- | --- |
| `packages/shared/` | Domain types, corridor catalogs, order lifecycle state machine | Pure TypeScript | Vitest (Unit) |
| `packages/settlement/` | Chain-agnostic settlement ports and `ChainRegistry` (ADR 0001) | Pure TypeScript | Vitest (Unit) |
| `packages/chain-stellar/` | Stellar adapter: SEP-10, settlement, fee sponsor and event watcher | TypeScript, `@stellar/stellar-sdk` | Vitest (Unit) |
| `packages/chain-solana/` | Solana adapter: settlement, fee sponsor and event watcher | TypeScript, `@solana/kit` | Vitest (Unit) |
| `packages/rates-reflector/` | Reflector SEP-40 oracle reader for the reference-rate cross-check (read-only simulation) | TypeScript, `@stellar/stellar-sdk` | Vitest (Unit) |
| `apps/api/` | Integrator `/v1` API, merchant SEP-10 challenge/login, demo endpoints | Hono, Node.js, Zod | Vitest (Unit & Integration) |
| `apps/web/` | B2B integrator landing (en, es, pt-br), interactive quote demo, brand guidelines | Astro 7 (`^7.4.7`), Preact islands, Tailwind 4 | Playwright (E2E) |
| `contracts/stellar/` | Soroban smart contracts (`kalea-escrow` v1) | Rust (`#![no_std]`), Soroban SDK 30 | `cargo test` (Host unit tests) |
| `contracts/solana/` | Solana escrow program (Anchor) and its LiteSVM tests | Rust, Anchor 1.2 | LiteSVM crate (`tests-litesvm`) |
| `docs/` | Architectural rationale, business model, order lifecycle specs | Markdown | Review |

---

## 4. Testing tiers & development workflow

The repository enforces a structured three-tier testing strategy:

### 4.1 Unit tests

- **Tools:** **Vitest** (TypeScript packages) & **Cargo test** (Rust contracts).
- **Scope:** Pure functions, calculations (spreads, amounts, fee tiers), Zod schema validations, and contract invariants.
- **Commands:**

  ```bash
  pnpm test:unit           # Runs unit tests in packages/shared and apps/api (excludes lifecycle)
  cargo test               # Runs Soroban smart contract host unit tests (in contracts/stellar/)
  ```

### 4.2 Integration tests

- **Tool:** **Vitest** with in-memory state and simulated cryptographic signers.
- **Scope:** Multi-step API flows and complete order lifecycle simulation:
  - Integrator requests `/v1/quotes` -> creates `/v1/orders`.
  - Escrow locking -> simulated fiat payment -> authorization & release.
  - Balance debits, timeout handling, dispute resolution, and error cases.
- **Command:**

  ```bash
  pnpm test:integration    # Runs full lifecycle simulation in apps/api/src/lifecycle.test.ts
  ```

### 4.3 End-to-end (E2E) tests

- **Tool:** **Playwright** (`@playwright/test`).
- **Scope:** Full browser testing of the web app (`apps/web`):
  - Page rendering, responsive layouts, navigation.
  - Interactive Preact islands (QuoteWidget country/rail selection, amount calculation, error boundaries).
- **Prerequisite (one-time on a fresh clone):**

  ```bash
  pnpm --filter @kalea/web exec playwright install chromium
  ```

- **Command:**

  ```bash
  pnpm test:e2e            # Runs Playwright E2E suite locally against dev server
  ```

  *(Runs in CI via [`.github/workflows/e2e-web.yml`](.github/workflows/e2e-web.yml) on pull requests and pushes to `main` touching `apps/web/**`, `packages/shared/**`, `package.json`, `pnpm-lock.yaml`, or the workflow itself. Fails on flaky tests and uploads the Playwright report and traces as an artifact on failure.)*

### 4.4 All checks combined

Before opening any PR, run all checks locally:

```bash
pnpm format:check
pnpm typecheck
pnpm test
pnpm --filter @kalea/web build
cargo test                 # (if modifying contracts; run in contracts/stellar/)
```

For non-code tasks (documentation, security policies, brand assets, CI configuration), automated tests are not required; indicate `N/A: non-code change` in the PR verification evidence checklist.

---

## 5. Non-negotiable agent rules

1. **Language:** English **only** for all artifacts: code, comments, identifiers, UI copy, docs, commit messages, and PR descriptions.
2. **Git provenance & conventional commits:**
   - Use Conventional Commits (`feat(scope): ...`, `fix(scope): ...`, `docs: ...`, `chore: ...`).
   - **Never add "Co-Authored-By" or AI attribution trailers** (Claude, Cursor, Antigravity, ChatGPT, Copilot, etc.) to commit messages or PR descriptions. Commit messages are checked by CI; PR descriptions must follow the same rule.
3. **Branch protection & PR policy:**
   - Direct pushes to `main` are disabled (`allow_force_pushes: false`, `enforce_admins: true`).
   - Every change must enter `main` through a pull request.
   - PR descriptions must use `.github/pull_request_template.md` with the verification evidence section completed (test outputs or marked N/A).
   - **At least 1 review approval from someone other than the author** is required before merge.
   - Merges go through the merge queue (squash). It tests each PR on top of `main`, so do not update a branch only to catch up.
   - All required CI checks (`gate`, `check`, `contracts`, `scan`) must be green.
4. **Secret hygiene:**
   - **Never commit secrets:** Stellar secret seeds (`S...`), private keys, passwords, or `.env` files.
   - Gitleaks (`.gitleaks.toml`, `.github/workflows/secrets.yml`) verifies every PR and push.
5. **State machine integrity:**
   - Order status transitions must strictly invoke `canTransition()` from `@kalea/shared`. Never hardcode state mutations in API endpoints or web components.
