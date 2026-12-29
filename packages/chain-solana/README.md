# @kalea/chain-solana

Solana adapter for the settlement ports in `@kalea/settlement` ([ADR 0001](../../docs/adr/0001-multichain-settlement.md), rollout step 6), over the Kalea escrow program deployed on devnet (`programs/solana-escrow`). It uses the Codama-generated client `@kalea/escrow-solana-client` and `@solana/kit`. No other package imports a Solana SDK.

| Port             | Implementation           | Status                                                    |
| ---------------- | ------------------------ | --------------------------------------------------------- |
| `SettlementPort` | `createSolanaSettlement` | Done                                                      |
| `FeeSponsorPort` | `createSolanaFeeSponsor` | Done                                                      |
| `WalletAuthPort` | Not yet                  | Follows the Solana sign-in work in #51, so it is not duplicated |

## Usage

```ts
import { createSolanaRpc } from '@solana/kit';
import { createSolanaFeeSponsor, createSolanaSettlement } from '@kalea/chain-solana';

const rpc = createSolanaRpc(process.env.SOLANA_RPC_URL!);
const sponsor = createSolanaFeeSponsor({ signer: feePayerSigner }); // a KMS or other managed signer
const settlement = createSolanaSettlement({ rpc, feePayer: feePayerSigner.address, cursor });

const unsigned = await settlement.buildLock(input); // the depositor's wallet signs `unsigned.payload`
const sponsored = await sponsor.sponsor(signedByWallet);
await settlement.submit(sponsored);
```

`escrowId` is the order account address. `findEscrowRef(depositor, externalRef)` derives it before the lock lands.

## Transactions

- Every transaction is a version 0 message with the fee sponsor as fee payer, returned unsigned as base64 wire bytes. Version 0 because wallets that do not support version 1 reject it.
- `buildRelease`, `buildCancel`, `buildExpire` and `buildResolve` first create the payout token account (the recipient's or the depositor's associated token account) if it does not exist, paid by the fee sponsor. Otherwise a closed or missing account would block the settlement.
- `buildExpire` uses the fee sponsor as caller, because `expire` is permissionless. `buildResolve` reads the arbiter from the escrow config.
- A built transaction is valid for about 60 to 90 seconds (its recent blockhash). The wallet has to sign and the API has to submit within that window, or rebuild.

## What the sponsor signs

The fee sponsor's signature can spend its SOL, so `assertSponsorable` refuses anything other than:

- one settlement instruction of the escrow program (`lock`, `mark_paid`, `dispute`, `release`, `resolve_release`, `cancel`, `expire`, `resolve_refund`); never an administrative instruction;
- the sponsor appearing only as fee payer, or as caller of `expire` or `dispute` (both permissionless after a timeout); never as depositor, recipient or any other party;
- at most one associated token account creation, before a settlement instruction and only for the token account that settlement pays into;
- every other required signature already present; no address lookup tables.

## Events

`watch` polls `getSignaturesForAddress` at `finalized` commitment, oldest first, and decodes the program's `emit!` logs. A `Program data:` line counts only while the escrow program is the innermost running program. It skips failed transactions, and moves the persisted cursor past a transaction only after the handler accepted all its events, so delivery is at least once (the API deduplicates by `(chain, txHash, eventIndex)`). On the first run it starts at the newest transaction; earlier orders are recovered by the periodic reconciliation in ADR decision 7.

## Differences from Stellar that the ports leave open

- **Rent.** On Solana, `lock` creates the order and vault accounts, and the depositor pays their rent (about 0.004 SOL, returned when the vault closes). Fee sponsorship covers fees, not that rent, so a depositor still needs SOL. Removing that requirement means changing the program so that another account pays the rent, which changes the deployed binary.
- **Lifetime.** The blockhash window above is much shorter than a Stellar transaction's time bounds. Long signing flows would need durable nonces.
- **Events and external references.** Only `OrderLocked` carries the external reference; for other events the adapter reads it from the order account, which stays open after settlement.

## Checks

```sh
pnpm --filter @kalea/chain-solana test
pnpm --filter @kalea/chain-solana typecheck
```

Unit tests use an in-memory RPC. They check the accounts and data of every built instruction against the generated parser, the sponsor policy (including SOL transfers, foreign token accounts, administrative instructions and missing signatures), log parsing with nested and failed invocations, and the watcher's ordering, paging and cursor handling.
