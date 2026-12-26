# On-chain code

All on-chain code lives in `contracts/<network>/`, one directory per network ([ADR 0001](../docs/adr/0001-multichain-settlement.md), section 2). `scripts/check-layout.sh` fails CI when a tracked file sits anywhere else.

| Directory | Network | Stack | Tests |
| --- | --- | --- | --- |
| [`stellar/`](stellar/) | Stellar (Soroban) | Rust, Soroban SDK | `cargo test` in `contracts/stellar` |
| [`solana/`](solana/) | Solana | Rust, Anchor | LiteSVM crate in `contracts/solana/escrow/tests-litesvm` |

New contracts go in `contracts/stellar/<name>/` or `contracts/solana/<name>/`. The network changes the implementation, never the business rules in [docs/business-model.md](../docs/business-model.md).

Every contract implements [docs/escrow-spec.md](../docs/escrow-spec.md) and runs the shared vectors in [docs/escrow-test-vectors.json](../docs/escrow-test-vectors.json).
