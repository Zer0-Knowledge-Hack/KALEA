# Devnet deployments

## Escrow (Solana)

Date: 2026-11-29 (UTC). anchor-lang 1.2.2, Solana CLI 4.4.2 (Agave), `cargo build-sbf` (platform-tools v1.57). Lifecycle: `escrow_locked -> fiat_sent -> released`, plus `cancelled`, `expired`, `disputed`, the same as `kalea-escrow` v1 on Soroban.

| Piece | Address |
| --- | --- |
| Program `kalea_escrow` | [EENC3ZjZmVkcCFAXPAaiByTsW5bTeeq1MtTji6E85Zvu](https://explorer.solana.com/address/EENC3ZjZmVkcCFAXPAaiByTsW5bTeeq1MtTji6E85Zvu?cluster=devnet) |
| ProgramData | J8EzLTowgqkH3LUQBE4QTTDojx5k4BtLqm6VM4XSJU3d |
| Upgrade authority, admin, arbiter, operator | 4RyKxGo8CewK2jM3SevZza8sncTX9R3UZVJWg3DS3Uhf |
| Config PDA (`["config"]`) | [J7bXJ1WMfY4MUMtGzEBHaTCWyLnfGdEXdJ8hBSC2gs6g](https://explorer.solana.com/address/J7bXJ1WMfY4MUMtGzEBHaTCWyLnfGdEXdJ8hBSC2gs6g?cluster=devnet) |
| USDC mint (Circle devnet, SPL Token, 6 decimals) | 4zMMC9srt5Ri5X14GAgXhaHii3GnPAEERYPJgZJDncDU |
| Reward vault (plain token account until a vault program exists) | HqHjJ1U7q2CEE31DPKw74NmUh9GipT2YBRDaHVP2QyJL (owner CkGbXWdwQHSBWcYjAcLCkKKuYmMGNaGbXKhUVGni69FC) |
| Insurance fund (plain token account until a fund program exists) | B9ZYxhBiS1GsbgVCZSfb9KCvvDJbrGRUSrEs6LRfGhfD (owner 8mxeQRpwJzg3Ys2GSCPA11UZckPZu1FnTuxQTHgFYALi) |
| Merchant (test liquidity provider, same key as the admin) | 4RyKxGo8CewK2jM3SevZza8sncTX9R3UZVJWg3DS3Uhf, USDC account EoQ2D8KsrFuF5JfsUSb4kjnepQ2M3Ge5UpV83E4xJmLo |
| End user (test counterparty) | FyAmUbRxKN6sEqx8NLZTxnmbur1MaXSakoPHB8TKJRuQ, USDC account FZBkcjneRStjGygf5ThRagCXK2uFN5mLt6nZKQ2Lt8ZG |

On devnet one key holds the admin, arbiter and operator roles and also plays the merchant. `set_roles` and `propose_admin` / `accept_admin` split them before any wider use.

| Step | Transaction |
| --- | --- |
| Deploy (slot 527421341) | [2QhE4KrV…5mmSD](https://explorer.solana.com/tx/2QhE4KrVbMxpZvZnSNS8ZFbQUgH3zaCqQVnFsL9buT8BMKb61VWJCT6QQLuyGyA36JFPzfMenah6DvDQdQB5mmSD?cluster=devnet) |
| `initialize` | [2xnoTFaN…sfjx](https://explorer.solana.com/tx/2xnoTFaNpsu6BEaoHENHD2UvuoQQ849yB2HXWaPE4cC717L4XySXDhS4yM4wwgX3ceifJm8ofynJUhr8SHfsxfjx?cluster=devnet) |
| Reward vault account | [266m12Ht…FrrKc](https://explorer.solana.com/tx/266m12HtECcjyFtNvPSf3RPbak8G3zT4Unf4avpbVb1Qb4U2BEEY2euSY4Tquav2F9MvRtCwBZKxMt2DUBpFrrKc?cluster=devnet) |
| Insurance fund account | [51chESjz…8jbFG](https://explorer.solana.com/tx/51chESjz3iLf3KA3QKqkR9Roy2PAREjLU69Qc1VzN6rm4LNFkgW4aym7iFbTDTa1x7XCfV6QESfyPhdYCo8jbFG?cluster=devnet) |
| `set_vaults` (dedicated reward vault and insurance fund) | [4EForbuW…Mchn6c](https://explorer.solana.com/tx/4EForbuWrvxDXsCusokDUhZXzheJcHjroDiNHbvwiqBjh7w19vn2odQo3jeAyYnpQkjC7ANASjGncCbMY5Mchn6c?cluster=devnet) |

`initialize` first pointed at two of the merchant's own token accounts (EoQ2D8KsrFuF5JfsUSb4kjnepQ2M3Ge5UpV83E4xJmLo and FjncEmY68S8aEMeFZ463zjxVxqa265aLWPdPda7XRPCW). One buy order ran against that config (order rPTNeCJGJcVjnjNXdpxkMKyjx2J2PvpxhSRbWqHv3UN, [release](https://explorer.solana.com/tx/27jhXtyRSvJPFWRCNSp5MFtCyRKGVLSfPQU8aPUTNjCmw6PB4Y6ZnamJvVTmKrYkRWZWR3cbgAULYVGVmFiaF2GV?cluster=devnet)). `set_vaults` then moved both roles to dedicated accounts before the flows below.

## Orders executed on-chain

Order 0 locks 2 USDC to the recipient + 0.03 reward + 0.002 insurance = 2.032. Orders 1 to 5 lock 1 + 0.015 + 0.001 = 1.016. Every step was simulated before it was sent.

| # | Flow | Order | Transactions |
| --- | --- | --- | --- |
| 0 | Buy: merchant locks, end user marks fiat paid, merchant releases | HdVEdvDY1Zz3NeM3VJkEZJRtXihWkFh4GEqHwo19fKUG | [lock](https://explorer.solana.com/tx/2sLM5DfxKXY7KmX7koNFwEk7fKj5NBoZQpfWHPTvTz4KFsm4gGr382uYA4yoRcJUjCAorHN6S1NVXeznof4sKdMZ?cluster=devnet) · [mark_paid](https://explorer.solana.com/tx/63eakumCka6eqh1DNXgi7h7N7vnUkBEXWLy1T9jGUfn7fe7hofZ55WvBNHzPX6M4YEQHmP4CTu6pUTB7NhCZwzrX?cluster=devnet) · [release](https://explorer.solana.com/tx/2rxEMN3Kt7VCb2FNjqhQ3SfXNDmKZC14C3Z2sfvnf7dmSsVYhL5dgjRxTR8rC2VTanfGoJddmm51jJy69ziZ1YDS?cluster=devnet) |
| 1 | Sell: end user locks, merchant marks fiat paid, end user releases | EtZYm47djFSMfMkwnaZktUPZtUw6qUcfsc1XyYFHVMoE | [lock](https://explorer.solana.com/tx/4JhLWetu8qwQYchRhJbRL9n3CjbVzAfXa35Afs1WzN6MtoC7ibCgTtbSpn7PYTc4ViXfApNqrPCoiC6qWi3oduKf?cluster=devnet) · [mark_paid](https://explorer.solana.com/tx/fcRSvQ1fKRYTEZp9HgD6L1f2qeNeizWfyTsMcWPJU4R3Y3kHGFGutn3LT4LcvThRqtCjcjQrxZs9E1WWyBveXDy?cluster=devnet) · [release](https://explorer.solana.com/tx/5A1yuEhBHgtp7vEaS2aG9aq11A2a5x1AzjWmS9cqMuQkY1m9AH4PkVtZp5H6a1kWnmdDxLQZrB3mEDe7BBCDCHqH?cluster=devnet) |
| 2 | Cancel: end user cancels before any fiat is sent, full refund to the merchant | 6dGnp5k3iQveCqpMNHTgWM9Md8s92njUBv2CXgEMMmJr | [lock](https://explorer.solana.com/tx/33WrS6MG7ARw75a4ZfCjhfmzpPNqsGCxoRCVKCjdNUZuded38BvXK9tNzBohWtCQ3wWgAbs6T3GDc1TKHTDrz8h9?cluster=devnet) · [cancel](https://explorer.solana.com/tx/4vkSTCQLrut391kZv272H1ksPUR5PdphsPoS6aBQVKRHA1J5KUvCqmD1tptkBobFNZyDND1VvebsBmyjUJjXMy6E?cluster=devnet) |
| 3 | Dispute: end user marks paid and disputes, arbiter rules fiat was paid, split released | AD7cuMBf8bN2NwmEKK1D73mzReM1kutX3R8oPdSMQBSU | [lock](https://explorer.solana.com/tx/1t9wqEaqpwYRrKquTci7jrAxgTwNVQea775U5YGj1v3iVJWJ5Jbc36pboXSxXHWcidfRQ3TZ3wtWTfQjmjsoqfQ?cluster=devnet) · [mark_paid](https://explorer.solana.com/tx/4nsKf9LQyEPVdM8xQAx6YAb8bwyfZ7tuY2bqJ1FtGb8JjpXxH3JoiXn5GDnphF6ApBLHLaUi46uU31YZvt9MnKcF?cluster=devnet) · [dispute](https://explorer.solana.com/tx/888tGyN15CEMjZy2i1WQETBmqJ5oM5KF2TxBP3HbD7jEBaxmFmRPybcsxXhiRoLAnKnpYyga449QjbxC7qBkKvZ?cluster=devnet) · [resolve_release](https://explorer.solana.com/tx/31CawYXatn2Rr1JpiscUJEJVn61jtkBSrrEj7bus1QasLDVqCAXpe3JXHnbEWfVpWGUWPLGLjwc3wcdo5SRrqTM8?cluster=devnet) |
| 4 | Dispute: merchant disputes after fiat is marked paid, arbiter rules fiat was not paid, full refund | BLsRWNEHhcCVKYWXxXLWSPpSzFfQgsQicZX2HyhwN85F | [lock](https://explorer.solana.com/tx/2gzfQNM4ETYnMuy7UK8saMvdc7WmVoCpMnohuthJ2ZLnxRWbHp1BbKHtsxTVomRVeCSeAwrRVGnme1ydJPQRAjbZ?cluster=devnet) · [mark_paid](https://explorer.solana.com/tx/4UhLsCLXq6DRpiskJMRnE4hHDE4nzXdjFQvcnHDRzvFfns4cspFjGxqpBPH7rmUUeL6uMGTpt6QqvRYPjWYrKpqL?cluster=devnet) · [dispute](https://explorer.solana.com/tx/629QJAq271RrbJYuWQ3FkSy2muYK4UtqaRvqWRAw9WjecB2SyeY9Za9Mxh5pMPFyiaBtEGdBRNmnddSfc4HHQ9mM?cluster=devnet) · [resolve_refund](https://explorer.solana.com/tx/5kHPAkzQVLyJ51UHAN4wsSH4uudTeYQVsqdvMgBFHy6oxLz9871umzgjk9s9TqVdbEdXJ3PBXgVfeg2CE4oGXZgN?cluster=devnet) |
| 5 | Expire: 60 s payment timeout, nobody marks paid, refunded to the merchant | 2yKkideU3hFZfRRhBFoT7K9iPR9TKdNjzGpgViqCK3Bm | [lock](https://explorer.solana.com/tx/5rXZtKFBesSfNTCtiUAvRx3hvFeU4yR5G4cpjRoiHdV1amwid9pBrdD1hP7zzPS9UmZTvRmvc7KcFticjxwiB73b?cluster=devnet) · [expire](https://explorer.solana.com/tx/5N4hAPbr8e3ESu7hyRPhZ74KFivvgCzxGhbg8XLxQUfM3sjwcff3QSXKPj9peE8w1D4HaehCJSsHre1YBKmArj9Q?cluster=devnet) |

Every settled order closes its vault, so no USDC stays in the program and the vault rent goes back to the depositor.

Balances from the moment `set_vaults` ran to the end of order 5 (USDC). They reconcile to the base unit:

| Account | Start | End | Breakdown |
| --- | --- | --- | --- |
| Merchant | 7.998 | 5.95 | −2.032 (order 0) +1 (order 1) −1.016 (order 3); orders 2, 4 and 5 fully refunded |
| End user | 2 | 3.984 | +2 (order 0) −1.016 (order 1) +1 (order 3) |
| Reward vault | 0 | 0.06 | 0.03 + 0.015 + 0.015 (orders 0, 1, 3) |
| Insurance fund | 0 | 0.004 | 0.002 + 0.001 + 0.001 (orders 0, 1, 3) |

## Order priced from a live CoinGecko quote (issue #72)

Date: 2026-12-15 (UTC). The amounts come from `pnpm --filter @kalea/api devnet:quote BR buy 20 fiat` with a CoinGecko key, so the escrow locks USDC priced from the live reference rate:

| Quote field | Value |
| --- | --- |
| Corridor | Brazil, buy, 20 BRL in, Pix |
| Reference rate | USDC/BRL mid 5.78, `rateSource: coingecko`, `rateAsOf` 2026-12-15T18:00:57Z |
| All-in rate | 5.8956 BRL per USDC |
| Quote expiry | 2026-12-15T18:06:12Z; `flows.mjs` refuses to lock after it |
| Escrow amounts (base units) | recipient 3392360, reward 50885, insurance 3392, locked 3446637 |

The end user is a fresh devnet-only test wallet, ALnisLALBdUuCwXRnxN1TuDd6GuNuspPcQH2Eh3DcTqq, with USDC account 2rUQDWLATrUPiyBPvUiCzYqxJ4vVX9gCr9sE5nA49gEZ ([created](https://explorer.solana.com/tx/2u28H1QBuWuDzoW2UM7mLUYvFN6b5dWxcA1PZSkZkwoM7nDnma3185Q3xQAiqQ2i8EXnYjX5cUaHQXm11rzqMUAn?cluster=devnet) with the merchant as fee payer). Every step was simulated before it was sent:

```sh
node flows.mjs <end-user-keypair.json> buy --amounts 3392360,50885,3392 --quote-expires 2026-12-15T18:06:12.129Z --send
```

| # | Flow | Order | Transactions |
| --- | --- | --- | --- |
| 6 | Buy: merchant locks, end user marks fiat paid, merchant releases | [7qP9r8TG52jetAHjBECDuDa58cKe4irq4ee1rUa59L1u](https://explorer.solana.com/address/7qP9r8TG52jetAHjBECDuDa58cKe4irq4ee1rUa59L1u?cluster=devnet) | [lock](https://explorer.solana.com/tx/5Rg2NGfWun6JwrvLekMDwTNzqAexWAUf1mMxxePCDE91nc2YyXuVuEkDLStewRCV4nA2zJxoYtJFh2BjimA4UEWa?cluster=devnet) · [mark_paid](https://explorer.solana.com/tx/4cotg61LbSUFi1B696odtivCLNf7oTYpXD5WMsjXZ4v2oU1ZfuMVNvamTU4WcwvyFcUjHw2253RXuFwMXu39LS8v?cluster=devnet) · [release](https://explorer.solana.com/tx/55J9vFNJM21b5nGxEvdtCQxveLVLV1fTs7S5cYxmP2gvB16R7ozwY9HVpdciqfKubT6shLkbADRTUpGNUUPd7rz5?cluster=devnet) |

`read.mjs` shows the order as `Released` with the quoted amounts. Balances after it reconcile to the base unit (USDC):

| Account | Before | After | Change |
| --- | --- | --- | --- |
| Merchant | 5.95 | 2.503363 | −3.446637 locked |
| End user (new test wallet) | 0 | 3.39236 | +3.39236 recipient amount |
| Reward vault | 0.06 | 0.110885 | +0.050885 |
| Insurance fund | 0.004 | 0.007392 | +0.003392 |

The scripts in [`../scripts`](../scripts) reproduce every step: `initialize.mjs`, `set-vaults.mjs` and `flows.mjs`.
