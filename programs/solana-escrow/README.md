# Kalea escrow (Solana)

Per-order USDC escrow for Solana, written with Anchor 1.2. It is a port of the Soroban `kalea-escrow` v1 in [`contracts/escrow`](../../contracts/escrow) with the same lifecycle, signer rules and release split. The Soroban contracts stay as they are.

Deployed on devnet: [`EENC3ZjZmVkcCFAXPAaiByTsW5bTeeq1MtTji6E85Zvu`](https://explorer.solana.com/address/EENC3ZjZmVkcCFAXPAaiByTsW5bTeeq1MtTji6E85Zvu?cluster=devnet). Addresses and the on-chain runs of every flow: [deployments/devnet.md](deployments/devnet.md).

## Design

- **Config PDA** `["config"]`: admin (two-step transfer), arbiter, operator, USDC mint, reward vault and insurance fund token accounts, pause flag. Only the program's upgrade authority can call `initialize`, so nobody can front-run the config after a deploy.
- **Order PDA** `["order", depositor, external_ref]`: fixed amounts, deadlines, status and the fiat receipt hash. `external_ref` is the off-chain order id (32 bytes), so a depositor cannot reuse a reference.
- **Vault PDA** `["vault", order]`: a token account owned by the order PDA. It holds exactly the locked total and is closed on settlement, with the rent going back to the depositor.
- **Token programs:** `token_interface` accounts, so the mint can be SPL Token or Token-2022. Devnet uses Circle's devnet USDC (SPL Token).

## Lifecycle

| Instruction | Transition | Signer |
| --- | --- | --- |
| `lock` | `created -> escrow_locked` | Depositor (the USDC provider: the merchant on a buy, the end user on a sell) |
| `mark_paid` | `escrow_locked -> fiat_sent` | Recipient (the fiat payer), before the payment deadline |
| `release` | `fiat_sent` or `disputed -> released` | Depositor (the fiat recipient confirms) |
| `cancel` | `escrow_locked -> cancelled` | Recipient or operator |
| `expire` | `escrow_locked -> expired` | Anyone, after the payment deadline |
| `dispute` | `fiat_sent -> disputed` | Either party; anyone after the confirmation timeout |
| `resolve_release` / `resolve_refund` | `disputed -> released` / `cancelled` | Arbiter |

Release pays the recipient amount, the merchant reward (at most 3% of the recipient amount) and the insurance contribution (at most 0.5%) in one instruction. The minimum recipient amount is 1 USDC and both timeouts must be between 60 seconds and 7 days. After `fiat_sent` the escrow is never refunded automatically. Tokens sent to a vault from outside go to the insurance fund on release, so they cannot block the vault from closing.

Admin instructions never move order funds: `set_paused`, `set_roles`, `set_vaults`, `propose_admin`, `accept_admin`.

## Build and deploy

Requirements: Rust and the Solana CLI (Agave 4.x), on Linux, macOS or WSL2. The Anchor CLI is not needed to build.

```sh
cd programs/solana-escrow
solana config set --url devnet
solana-keygen new -o ~/.config/solana/deployer.json             # fund it with devnet SOL
solana config set --keypair ~/.config/solana/deployer.json
solana-keygen new --no-bip39-passphrase -o ~/.config/solana/kalea-program.json
# Put the new program ID in declare_id! (src/lib.rs) before building.
sed -i "s/declare_id!(\".*\");/declare_id!(\"$(solana-keygen pubkey ~/.config/solana/kalea-program.json)\");/" src/lib.rs
cargo build-sbf
solana program deploy target/deploy/kalea_escrow.so --program-id ~/.config/solana/kalea-program.json
```

Keypair files stay outside the repo. `.gitignore` here excludes `target/` and every JSON file except `scripts/package.json`.

## Devnet scripts

`scripts/` uses `@solana/kit`. Each script simulates its transaction before sending it, and signs with `~/.config/solana/deployer.json`. The addresses at the top of each script are the devnet ones above.

```sh
cd programs/solana-escrow/scripts
npm install
node initialize.mjs            # simulate only; add --send to submit
node set-vaults.mjs <reward_vault> <insurance_fund>
node flows.mjs <end-user-keypair.json> buy sell cancel dispute-release dispute-refund expire
```

The end-user key needs a little SOL (it pays the order rent on a sell) and a USDC token account. Test USDC comes from <https://faucet.circle.com> (Solana Devnet).

## Tests

The integration tests load the built SBF artifact into LiteSVM and exercise the same lifecycle as
the Soroban host tests: buy and sell releases, cancel, expiry, both dispute outcomes, signer and
state checks, paused exits, duplicate references and amount caps.

```sh
cd programs/solana-escrow
cargo build-sbf
cargo test
```

`cargo build-sbf` must run before the tests because they load `target/deploy/kalea_escrow.so`.
The CI job in #44 is expected to run both commands.

## Pending

- A CI job, an Anchor workspace and IDL-based clients, which the Solana toolchain issue covers.
- Reward vault and insurance fund programs; today both are plain token accounts, as on Soroban testnet.
