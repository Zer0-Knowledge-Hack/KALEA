# Testnet escrow scripts

Run the `kalea-escrow` flows on testnet with amounts priced from a live quote. Requirements: `stellar-cli` 30 or later, Bash and GNU date (Linux, WSL or Git Bash), and `COINGECKO_API_KEY` in `apps/api/.env`.

## 1. Price an order

```sh
pnpm --filter @kalea/api escrow:quote stellar:testnet BR buy 20 fiat   # [rail] is optional
```

The arguments are `<chain> <country> <buy|sell> <amount> <fiat|usdc> [rail]`, where `<chain>` is a CAIP-2 id. The last line holds `--amounts` and `--quote-expires` in the chain's base units (7 decimals on Stellar, 6 on Solana), and `--chain` for Stellar. The quote lasts five minutes. It refuses a demo rate and less than 1 USDC to the recipient.

## 2. Run the flows

Set the deployment's addresses and the Stellar CLI key aliases that sign for them:

| Variable | Value |
|---|---|
| `ESCROW_ID` | Escrow contract address |
| `MERCHANT_KEY`, `MERCHANT_ADDRESS` | Liquidity provider |
| `END_USER_KEY`, `END_USER_ADDRESS` | Counterparty |
| `ARBITER_KEY`, `ARBITER_ADDRESS` | Arbiter in the contract config |
| `REWARD_VAULT`, `INSURANCE_FUND` | Payout addresses in the contract config |

Each alias must belong to its address. `lock` fails with `ConfigChanged` if the arbiter, reward vault or insurance fund differ from the contract config. Every signer needs XLM for fees, and every account that sends or receives USDC needs a trustline and, to lock, a balance.

```sh
cd contracts/stellar/scripts
bash flows.sh --chain stellar:testnet --amounts <recipient>,<reward>,<insurance> --quote-expires <expiresAt> buy          # simulate
bash flows.sh --chain stellar:testnet --amounts <recipient>,<reward>,<insurance> --quote-expires <expiresAt> --send buy   # send
```

Flows: `buy`, `sell`, `cancel`, `expire`, `dispute-release`, `dispute-refund`, and `dispute` for both dispute flows. Use a `buy` quote for the buy-side flows and a `sell` quote for `sell`.

- Without `--send`, only the `lock` of each flow is simulated: later calls need an order that exists.
- With `--send`, every call is simulated first and sent only if the simulation succeeds. The CLI prints each transaction hash on stderr.
- A flow is not atomic. If a call fails after `lock`, the order stays open on-chain; finish it by hand with the order id the script printed.
- No new order is locked once the quote has expired, so quote again between long runs (`expire` waits 75 s).
- `flows.test.sh` tests these guards against a fake CLI, without network or keys; CI runs it.
- The network is always testnet. Aliases are read from the CLI's global config directory.
