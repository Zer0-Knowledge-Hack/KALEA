# Kalea escrow (Solana)

Per-order USDC escrow for Solana, written with Anchor 1.2. It is a port of the Soroban `kalea-escrow` v1 in [`contracts/stellar/escrow`](../../stellar/escrow) with the same lifecycle, signer rules and release split. The Soroban contracts stay as they are.

Deployed on devnet: [`EENC3ZjZmVkcCFAXPAaiByTsW5bTeeq1MtTji6E85Zvu`](https://explorer.solana.com/address/EENC3ZjZmVkcCFAXPAaiByTsW5bTeeq1MtTji6E85Zvu?cluster=devnet). Addresses and the on-chain runs of every flow: [deployments/devnet.md](deployments/devnet.md).

## Design

- **Config PDA** `["config"]`: admin (two-step transfer), arbiter, USDC mint, reward vault and insurance fund token accounts, pause flag. Only the program's upgrade authority can call `initialize`, so nobody can front-run the config after a deploy.
- **Order PDA** `["order", depositor, external_ref]`: fixed amounts, deadlines, status, the fiat receipt hash, the reward vault and insurance fund copied from the config at lock, and what a release still owes to each. `external_ref` is the off-chain order id (32 bytes), so a depositor cannot reuse a reference.
- **Vault PDA** `["vault", order]`: a token account owned by the order PDA. It holds exactly the locked total and is closed on settlement, with the rent going back to the depositor. If a release defers a payout, the vault stays open until the last one is paid.
- **Token programs:** `token_interface` accounts. Only classic SPL Token USDC is supported and tested (devnet uses Circle's devnet USDC). Token-2022 mints are untested and unsupported; known risks include transfer fees and transfer hooks (settlement would not add up or would miss accounts), a permanent delegate (it could move vault funds) and frozen accounts. USDC itself has a freeze authority: if it freezes an order's vault, that order cannot settle or refund until it is thawed. A frozen recipient blocks only the release, and a frozen depositor only the refund. A frozen or closed reward vault or insurance fund blocks neither (see `retry_payout`).

## Lifecycle

| Instruction | Transition | Signer |
| --- | --- | --- |
| `lock` | `created -> escrow_locked` | Depositor (the USDC provider: the merchant on a buy, the end user on a sell) |
| `mark_paid` | `escrow_locked -> fiat_sent` | Recipient (the fiat payer), before the payment deadline |
| `release` | `fiat_sent` or `disputed -> released` | Depositor (the fiat recipient confirms) |
| `cancel` | `escrow_locked -> cancelled` | Recipient |
| `expire` | `escrow_locked -> expired` | Anyone, after the payment deadline |
| `dispute` | `fiat_sent -> disputed` | Either party; anyone after the confirmation timeout |
| `resolve_release` / `resolve_refund` | `disputed -> released` / `cancelled` | Arbiter |
| `retry_payout` | None: pays a deferred reward or insurance of a released order | Nobody in particular; anyone can send it |

Release pays the recipient amount, the merchant reward (at most 3% of the recipient amount) and the insurance contribution (at most 0.5%) in one instruction. The minimum recipient amount is 1 USDC and both timeouts must be between 60 seconds and 7 days. After `fiat_sent` the escrow is never refunded automatically. Tokens sent to a vault from outside go to the insurance fund on release, so they cannot block the vault from closing.

A failed transfer aborts the whole transaction on Solana, so the release first checks that the reward vault and the insurance fund are token accounts of the mint and are not frozen. The part of one that fails the check stays in the order's vault, is recorded in `reward_owed` or `insurance_owed`, and emits `PayoutDeferred`. `retry_payout` pays it to the account fixed at lock and emits `PayoutRetried`. The last retry pays everything left in the vault, including tokens sent to it since the release, and closes it. The check does not cover Token-2022 extensions, which are unsupported.

Admin instructions (`set_paused`, `set_roles`, `set_vaults`, `propose_admin`, `accept_admin`) never transfer tokens. Each order keeps the reward vault and insurance fund of its lock, so `set_vaults` applies only to later orders. The arbiter is still read from the config, so `set_roles` also applies to open orders. The arbiter and the admin are trusted roles until they are held by a multisig.

## Build and deploy

Requirements: Rust and the Solana CLI (Agave 4.x), on Linux, macOS or WSL2. The Anchor CLI is not needed to build.

```sh
cd contracts/solana/escrow
solana config set --url devnet
solana-keygen new -o ~/.config/solana/deployer.json             # fund it with devnet SOL
solana config set --keypair ~/.config/solana/deployer.json
solana-keygen new --no-bip39-passphrase -o ~/.config/solana/kalea-program.json
# Put the new program ID in declare_id! (src/lib.rs) before building.
sed -i "s/declare_id!(\".*\");/declare_id!(\"$(solana-keygen pubkey ~/.config/solana/kalea-program.json)\");/" src/lib.rs
cargo build-sbf
solana program deploy target/deploy/kalea_escrow.so --program-id ~/.config/solana/kalea-program.json
```

Keypair files stay outside the repo. The root `.gitignore` ignores common keypair paths repo-wide (`id.json`, `*keypair*.json`, `keypairs/`, `**/.config/solana/`), and Gitleaks detects keypair JSON arrays anywhere with the `solana-keypair-json` rule in `.gitleaks.toml`. This folder only ignores `target/` and `node_modules/`.

## IDL and client

`idl/kalea_escrow.json` is the Anchor IDL of the deployed program, and `client/` is a typed [`@solana/kit`](https://github.com/anza-xyz/kit) client generated from it with [Codama](https://github.com/codama-idl/codama): instruction builders that derive the config, order and vault PDAs, account fetchers and decoders, `findOrderPda` / `findVaultPda` / `findConfigPda`, event parsers and the program's error codes. Both are generated, so never edit them by hand. `Anchor.toml` exists only so `anchor idl build` can run; the program is still built with `cargo build-sbf`, and the IDL build does not change its hash.

```sh
pnpm install         # at the repo root: the IDL is formatted with the repo's Prettier config
cd contracts/solana/escrow
npm ci
npm run regen        # `npm run idl` (needs anchor-cli 1.2.2) then `npm run generate`
npm run typecheck
```

`anchor-cli` 1.2.2 installs with `cargo install anchor-cli --version 1.2.2 --locked`. After a program change, run `npm run regen` and commit the result. On an unchanged program it produces no diff. The client is TypeScript that runs under Node's type stripping (Node 24), so the scripts import it without a build step:

```js
import { getLockInstructionAsync, fetchOrder } from '@kalea/escrow-solana-client';
```

A TypeScript consumer needs `allowImportingTsExtensions` (plus `rewriteRelativeImportExtensions` if it emits JavaScript), because the generated files import each other with `.ts` extensions. Builders that take a `tokenProgram` default to classic SPL Token; pass the Token-2022 program for a Token-2022 mint.

## Tests

`tests-litesvm/` runs the built program in [LiteSVM](https://github.com/LiteSVM/litesvm). It covers:

- every transition, with exact balances, deadlines, emitted events and vault rent returned to the depositor;
- a rejection for each check in the program: wrong signer, the right key without its signature, wrong state (including every transition on settled orders), deadlines to the second, amount caps, timeouts and overflow, including a release that stops when the vault holds less than the locked total;
- a frozen or closed reward vault or insurance fund on both release paths, and `retry_payout`: who can send it, the only account it pays, paying once, and tokens donated in between;
- account substitution on lock, release, every refund path and `set_vaults`, plus a vault of another mint and another program's `program_data` in `initialize`: another mint, token accounts of another owner or mint, another order's vault, an order account not owned by the program or owned by it at an address that is not the order PDA, wrong reward vault, insurance fund or rent destination;
- admin instructions, the two-step admin transfer, role changes, pausing (it blocks new locks; `mark_paid`, `dispute` and every exit keep working), tokens donated to a vault on both the release and refund paths, and fund conservation across mixed orders.

Each rejection asserts the exact error code, so a test cannot pass because a transaction failed for another reason.

It is a separate crate with its own `Cargo.lock`, so its dependencies never change the crates the program resolves to, and `cargo build-sbf` keeps reproducing the same binary (sha256 `ecd637ae3fb200a01b2e4e35b731dccaa403584951d0f2265b8e3933dd4d6f41` with Agave 4.4.2 and platform-tools v1.57). The devnet program of 2026-11-29 was built from the previous lockfile (sha256 `ca0eca7669094e16e3294c93a98ad3cf7fef5e35facea3bf0af95ad1b6623bc1`, the same as `solana program dump`); the lockfile has since moved to patched versions of `sha2`, `pin-project-lite` and `serde`, so a redeploy is needed for the devnet binary to match this hash. It pins Rust 1.98.1 (`rust-toolchain.toml`), which the LiteSVM dependencies need.

```sh
cd contracts/solana/escrow
cargo build-sbf                  # the tests refuse to run against a missing or stale .so
cd tests-litesvm && cargo test
```

## Devnet scripts

`scripts/` uses the generated client and `@solana/kit`. Each script that writes simulates its transaction before sending it, and signs with `~/.config/solana/deployer.json`. The addresses at the top of each script are the devnet ones above.

```sh
cd contracts/solana/escrow
npm ci                         # one install for client/ and scripts/
cd scripts
node read.mjs [order...]       # read-only: decodes the config and the given orders
node initialize.mjs            # simulate only; add --send to submit
node set-vaults.mjs <reward_vault> <insurance_fund>
node flows.mjs <end-user-keypair.json> buy sell cancel dispute-release dispute-refund expire --send
```

`flows.mjs` sends nothing unless given `--send`. Without it, the script prints the cluster, program, addresses, flows and amounts, simulates the first order's lock and stops.

To lock an order priced from a live CoinGecko rate (issue #72), get its amounts from the API and pass them to `flows.mjs`. The escrow takes at least 1 USDC to the recipient, and the script caps it at 1000 USDC. `--quote-expires` takes the quote's `expiresAt` (five minutes after quoting) and is required with `--send --amounts`; the script refuses to start, or to lock another order, once it has passed. `-` in place of the end-user keypair uses a throwaway recipient, so it works only without `--send` and with a flow where the merchant locks (`buy`, `cancel`, `expire`, `dispute-*`); a `sell` simulation fails because the throwaway user has no USDC token account:

```sh
pnpm --filter @kalea/api devnet:quote BR buy 20 fiat   # needs COINGECKO_API_KEY in apps/api/.env
node flows.mjs - buy --amounts <recipient>,<reward>,<insurance> --quote-expires <expiresAt>
node flows.mjs <end-user-keypair.json> buy --amounts <recipient>,<reward>,<insurance> --quote-expires <expiresAt> --send
```

The end-user key needs a little SOL (it pays the order rent on a sell) and a USDC token account. Test USDC comes from <https://faucet.circle.com> (Solana Devnet).

## Pending

- A redeploy to devnet. The program there does not have `retry_payout` or the longer `Order` account, and this version cannot read the orders it created: settle or refund every open order first.
- A CI job that builds the program, checks the hash above and runs `tests-litesvm`.
- Moving the upgrade authority and the admin and arbiter roles to a multisig before any non-devnet deployment.
- Reward vault and insurance fund programs; today both are plain token accounts, as on Soroban testnet.
