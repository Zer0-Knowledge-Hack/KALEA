# Operator guide: onboarding pilot integrators and merchants

These commands add integrators and merchants to a running environment without editing environment variables or
restarting the API. They write to the database, so they need `DATABASE_URL`.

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

## Set the webhooks of an integrator

```bash
pnpm --filter @kalea/api operator integrator:webhook --id int_acme --url https://acme.example/kalea
```

It prints the signing secret once. Give it to the integrator over a private channel, as with the API key. Running the
command again changes the URL and replaces the secret at once.

## Add a merchant

```bash
pnpm --filter @kalea/api operator merchant:create --id mer_acme --alias "Acme Liquidity" \
  --countries BO --rails qr_simple --chains stellar:testnet --capacity 200
pnpm --filter @kalea/api operator merchant:link --id mer_acme --account <account>
pnpm --filter @kalea/api operator merchant:capacity --id mer_acme --capacity 300
```

`merchant:link` accepts an account on an enabled chain, a Privy DID or a Solana wallet. A merchant has at most one
account per chain.

## Check the fee sponsor balance

```bash
pnpm --filter @kalea/api operator sponsor:balance --account <G...> [--min-xlm 20]
```

This command reads Horizon directly and does not need `DATABASE_URL`. When `--account` is omitted, it derives the public
key from `FEE_SPONSOR_SECRET`. It prints the balance as JSON and exits with code `1` when the balance is below
`--min-xlm` (or `FEE_SPONSOR_MIN_XLM`, default `20`).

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
