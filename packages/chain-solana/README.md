# @kalea/chain-solana

Solana adapter for the settlement ports in `@kalea/settlement` ([ADR 0001](../../docs/adr/0001-multichain-settlement.md), rollout step 6), over the Kalea escrow program deployed on devnet (`contracts/solana/escrow`), as `solana:EtWTRABZaYq6iMfeYKouRu166VU2xqa1`. It uses the Codama-generated client `@kalea/escrow-solana-client` and `@solana/kit`. No other package imports a Solana SDK.

| Port             | Implementation           | Status                                                    |
| ---------------- | ------------------------ | --------------------------------------------------------- |
| `SettlementPort` | `createSolanaSettlement` | Done                                                      |
| `FeeSponsorPort` | `createSolanaFeeSponsor` | Done                                                      |
| `WalletAuthPort` | Not yet                  | The Solana sign-in of the API moves behind it next        |

## Usage

```ts
import { createSolanaRpc } from '@solana/kit';
import { createSolanaFeeSponsor, createSolanaSettlement } from '@kalea/chain-solana';

const rpc = createSolanaRpc(process.env.SOLANA_RPC_URL!);
const sponsor = createSolanaFeeSponsor({ signer: feePayerSigner, rpc }); // a KMS or other managed signer
const settlement = createSolanaSettlement({ rpc, feePayer: feePayerSigner.address, cursor });

const unsigned = await settlement.buildLock(input); // the depositor's wallet signs `unsigned.payload`
// `unsigned` is the one the API kept, never one the signer sends back.
const sponsored = await sponsor.sponsor(signedByWallet, unsigned);
await settlement.submit(sponsored);
```

`escrowId` is the order account address. `findEscrowRef(depositor, externalRef)` derives it before the lock lands.

## Transactions

- Every transaction is a version 0 message with the fee sponsor as fee payer, returned unsigned as base64 wire bytes. Version 0 because wallets that do not support version 1 reject it.
- `buildRelease`, `buildCancel`, `buildExpire` and `buildResolve` first create the payout token account (the recipient's or the depositor's associated token account) if it does not exist, paid by the fee sponsor. Otherwise a closed or missing account would block the settlement.
- `buildExpire` uses the fee sponsor as caller, because `expire` is permissionless. For the dispute Kalea submits after the confirmation timeout (ADR decision 1a), call `buildDispute` with the fee sponsor's account. `buildResolve` reads the arbiter from the escrow config.
- Every build is simulated, so it rejects whatever the program would refuse: role, status, deadlines, pause and balances. The common cases fail earlier with a readable message.
- A built transaction is valid for about 60 to 90 seconds (its recent blockhash). The wallet has to sign and the API has to submit within that window, or rebuild.

## What the sponsor signs

The fee sponsor's signature can spend its SOL, so `assertSponsorable` refuses anything other than:

- one settlement instruction of the escrow program (`lock`, `mark_paid`, `dispute`, `release`, `resolve_release`, `cancel`, `expire`, `resolve_refund`); never an administrative instruction;
- the sponsor appearing only as fee payer, or as caller of `expire` or `dispute` (both permissionless after a timeout); never as depositor, recipient or any other party;
- at most one associated token account creation, before a settlement instruction and only for the token account that settlement pays into;
- no accounts beyond the escrow instruction's own (Anchor would ignore them), and no signers other than the sponsor and the instruction's first account (its only declared signer), so nobody can multiply the fee with extra signatures;
- every other required signature already present; no address lookup tables;
- the same message the API built, and a payload no larger than a transaction can be.

It then simulates the transaction and refuses it if the simulation fails, so it does not pay for a transaction that would fail on chain. While a sponsored action can still land, it refuses a second, different one for the same order and action, so copies with other blockhashes are not paid twice. That guard lives in one process: an API with several instances also needs one in flight per order, and rate limits per authenticated account.

The program declares the caller of `expire` and `dispute` without `mut`, so it cannot debit the sponsor. The message still marks the sponsor writable, because it pays the fee.

## Submitting

`submit` sends only what the sponsor signed and would sponsor, so it is not an open relay. It waits for the result: `TransactionFailedError` means nothing changed (`canSponsorAgain` only when it never landed and its blockhash is still valid), and `TransactionUnknownError` means it may have run.

## Events

`poll` reads once and `watch` repeats it. Both use `getSignaturesForAddress` at `finalized` commitment, oldest first, and decodes the program's `emit!` logs. A `Program data:` line counts only while the escrow program is the innermost running program. It reads version 0 and version 1 transactions, skips failed transactions, and moves the persisted cursor past a transaction only after the handler accepted all its events, so delivery is at least once (the API deduplicates by `(chain, txHash, eventIndex)`). On the first run it starts at the newest transaction.

Events can be missing in three cases: the runtime truncated a transaction's logs (anyone can pad their own transaction to cause that), a transaction stayed unavailable for 30 polls, or the RPC no longer keeps the history after the cursor (or it is more than 20,000 transactions behind). `poll` then awaits `onMissedEvents` before it moves, and `watch` calls `onIncompleteTransaction` (or `onWatchError`, which logs a warning by default). The API must answer it, and run periodically, with the reconciliation of open orders through `getEscrow` and `findEscrow` (ADR decision 7). Events are a fast path; the order accounts are the source of truth.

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
