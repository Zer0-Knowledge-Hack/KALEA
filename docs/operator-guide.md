# Operator guide: pilot integrators, merchants and disputes

These commands add integrators and merchants to a running environment, and resolve its disputes, without editing
environment variables or restarting the API. They use the database, so they need `DATABASE_URL`. Only `dispute:sign`
does not.

```bash
pnpm --filter @kalea/api operator <command> [options]
```

The script loads `apps/api/.env`. Use the same `KALEA_CHAINS` as the API, because chains and accounts are validated
against it.

## Add an integrator

```bash
pnpm --filter @kalea/api operator integrator:create --id int_acme --name "Acme Wallet" --fee-bps 30
pnpm --filter @kalea/api operator integrator:credit --id int_acme --amount 500
```

`integrator:create` prints the API key once. Only its hash is stored, so copy it before closing the terminal.

`integrator:credit` adds test USDC to the prefunded balance and records the credit in the `balance_credits` ledger.
It is not a real deposit.

## Add a merchant

```bash
pnpm --filter @kalea/api operator merchant:create --id mer_acme --alias "Acme Liquidity" \
  --countries BO --rails qr_simple --chains stellar:testnet --capacity 200
pnpm --filter @kalea/api operator merchant:link --id mer_acme --account <account>
pnpm --filter @kalea/api operator merchant:capacity --id mer_acme --capacity 300
```

`merchant:link` accepts an account on an enabled chain, a Privy DID or a Solana wallet. A merchant has at most one
account per chain.

## Resolve a dispute

The arbiter is a multisig of at least 2 of 3 keys ([escrow-spec.md](escrow-spec.md), section 2.2). One operator builds
the resolution, two signers sign it on their own machines, and an operator submits it. All of it has to happen within
one hour. These commands work for orders on Stellar.

1. Read the case. `--out` names a new folder for the evidence files of both parties, which are private: keep it outside
   the repository and delete it when the case is closed.

   ```bash
   pnpm --filter @kalea/api operator dispute:show --order <order id> --out ../case
   ```

2. Build the resolution. This and the last step also need `ESCROW_CONTRACT_ID` and `FEE_SPONSOR_SECRET`.

   ```bash
   pnpm --filter @kalea/api operator dispute:build --order <order id> --outcome release \
     --reason payment_verified --out ../resolution.json
   ```

3. Send `resolution.json` to both signers. Each one writes the escrow id and the outcome that they decided after
   reading the case, not the ones in the file: a file that does anything else is not signed. The key is read from the
   environment, never from an option, and does not leave the machine.

   ```bash
   read -rs ARBITER_SECRET && export ARBITER_SECRET   # paste the key: it is not shown or kept in the history
   pnpm --filter @kalea/api operator dispute:sign --in ../resolution.json \
     --escrow <escrow id> --outcome release --out ../signed-1.json
   unset ARBITER_SECRET
   ```

4. Submit it with both signatures. The fee sponsor pays the network fee.

   ```bash
   pnpm --filter @kalea/api operator dispute:submit --signed ../signed-1.json,../signed-2.json
   ```

| Outcome | Meaning | Reasons |
| --- | --- | --- |
| `release` | The fiat was paid: the order ends `released` | `payment_verified` |
| `refund` | The fiat was not paid, or the USDC cannot be delivered: the order ends `cancelled` | `payment_not_found`, `payment_wrong_amount`, `payment_reversed`, `recipient_cannot_receive` |

- The order changes when the event of its escrow arrives, not when the command ends. The entry of its history then has
  the reason, which the integrator can read.
- `confirmed: false` means that the result is not known yet. Submitting the same files again does not send it again. If
  the order is still `disputed` a few minutes later, build and sign a new resolution. The contract resolves a dispute
  only once.
- If the result was not seen and its event never arrives either, the order still closes, without a reason in its history.
- If the depositor concedes first by releasing, the network refuses the resolution.
- The signers of the arbiter account, their weights and its threshold are set on the network. The command asks for two
  signatures, and the network checks that they are enough.

## Demo data

With `DATABASE_URL` set, the API seeds no demo integrators or merchants. Set `SEED_DEMO_DATA=true` to seed them, for
local development for example. Demo rows already stored are not removed.

`INTEGRATOR_API_KEYS` and `MERCHANT_*` still work and are replaced on every start. Keys and links made with these
commands are kept.

The variables only add keys and account links; they do not create their integrator or merchant. If it is not stored,
the API starts and logs a warning that names it: an integrator key is rejected with `401 invalid_api_key`, and a
merchant account cannot use the API. With `DATABASE_URL` set, ids such as `int_wallet` or `mer_andes` exist only with
`SEED_DEMO_DATA=true` or after they were stored. After creating a missing integrator, restart the API so that its
configured key is loaded.
