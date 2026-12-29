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
const sponsor = createSolanaFeeSponsor({ signer: feePayerSigner, rpc }); // a KMS or other managed signer
const settlement = createSolanaSettlement({ rpc, feePayer: feePayerSigner.address, cursor });

const unsigned = await settlement.buildLock(input); // the depositor's wallet signs `unsigned.payload`
const sponsored = await sponsor.sponsor(signedByWallet);
await settlement.submit(sponsored);
```

`escrowId` is the order account address. `findEscrowRef(depositor, externalRef)` derives it before the lock lands.

## Transactions

- Every transaction is a version 0 message with the fee sponsor as fee payer, returned unsigned as base64 wire bytes. Version 0 because wallets that do not support version 1 reject it.
- `buildRelease`, `buildCancel`, `buildExpire` and `buildResolve` first create the payout token account (the recipient's or the depositor's associated token account) if it does not exist, paid by the fee sponsor. Otherwise a closed or missing account would block the settlement.
- `buildExpire` uses the fee sponsor as caller, because `expire` is permissionless. For the dispute Kalea submits after the confirmation timeout (ADR decision 1a), call `buildDispute` with the fee sponsor's account. `buildResolve` reads the arbiter from the escrow config.
- Builders reject early what the program would reject: timeouts outside 60 s to 7 days, `mark_paid` by anyone but the recipient or after the escrow left `escrow_locked`, `cancel` by anyone but the recipient or the operator, and `dispute` before the fiat is sent.
- A built transaction is valid for about 60 to 90 seconds (its recent blockhash). The wallet has to sign and the API has to submit within that window, or rebuild.

## What the sponsor signs

The fee sponsor's signature can spend its SOL, so `assertSponsorable` refuses anything other than:

- one settlement instruction of the escrow program (`lock`, `mark_paid`, `dispute`, `release`, `resolve_release`, `cancel`, `expire`, `resolve_refund`); never an administrative instruction;
- the sponsor appearing only as fee payer, or as caller of `expire` or `dispute` (both permissionless after a timeout); never as depositor, recipient or any other party;
- at most one associated token account creation, before a settlement instruction and only for the token account that settlement pays into;
- no accounts beyond the escrow instruction's own (Anchor would ignore them), and no signers other than the sponsor and the instruction's first account (its only declared signer), so nobody can multiply the fee with extra signatures;
- every other required signature already present; no address lookup tables.

It then simulates the transaction and refuses it if the simulation fails, so it does not pay for a transaction that would fail on chain. Simulation cannot stop someone from collecting several sponsored copies of the same action (with different blockhashes) and broadcasting all of them: one lands and the others fail at the sponsor's expense. So the API should submit sponsored transactions itself rather than return them, allow one in flight per order, and rate-limit sponsorship per authenticated account.

## Events

`watch` polls `getSignaturesForAddress` at `finalized` commitment, oldest first, and decodes the program's `emit!` logs. A `Program data:` line counts only while the escrow program is the innermost running program. It reads version 0 and version 1 transactions, skips failed transactions, and moves the persisted cursor past a transaction only after the handler accepted all its events, so delivery is at least once (the API deduplicates by `(chain, txHash, eventIndex)`). On the first run it starts at the newest transaction.

Events can be missing in two cases: the runtime truncated a transaction's logs (anyone can pad their own transaction to cause that), or a transaction stayed unavailable for 30 polls (about five minutes at the default interval). The watcher then calls `onIncompleteTransaction` (or `onWatchError` if it is not set) with an `IncompleteTransactionError` and moves on. If the cursor is not found in the last 20,000 program transactions, every poll fails until an operator resets it, rather than replaying the whole history. The API must answer it, and run periodically, with the reconciliation of open orders through `getEscrow` in ADR decision 7, which does not exist yet. Events are a fast path; the order accounts are the source of truth.

## Differences from Stellar that the ports leave open

- **Rent.** On Solana, `lock` creates the order and vault accounts, and the depositor pays their rent: about 0.0024 SOL for the order account, which is never closed, and about 0.002 SOL for the vault, returned when it closes. Fee sponsorship covers fees, not that rent, so a depositor still needs SOL. Removing that requirement means changing the program so that another account pays the rent, which changes the deployed binary.
- **Lifetime.** The blockhash window above is much shorter than a Stellar transaction's time bounds. Long signing flows would need durable nonces.
- **Events and external references.** Only `OrderLocked` carries the external reference; for other events the adapter reads it from the order account, which stays open after settlement.

## Checks

```sh
pnpm --filter @kalea/chain-solana test
pnpm --filter @kalea/chain-solana typecheck
```

Unit tests use an in-memory RPC. They check the accounts and data of every built instruction against the generated parser, the sponsor policy (including SOL transfers, foreign token accounts, administrative instructions and missing signatures), log parsing with nested and failed invocations, and the watcher's ordering, paging and cursor handling.
