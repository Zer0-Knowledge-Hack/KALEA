# Testnet deployments

## Reward vault and insurance fund rehearsal (2026-12-29, withdrawal pending)

A separate rehearsal deployment from commit `0cf0b57` (soroban-sdk 30.1.0, stellar-cli 30.1.0). The pilot
deployment below stays current until the team cuts over. The rehearsal admin and arbiter are throwaway test keys.

| Wasm | SHA-256 | Upload / deploy |
|---|---|---|
| `kalea-insurance-fund.wasm` | `7ee246e4f57f360f9a43b9ee558459e5098c8fb878f509e3e8ba8c41a085d331` | [upload](https://stellar.expert/explorer/testnet/tx/a76ebffbb12159141e73fd6bc9a5f4e0d395b9255f56a42447c394de32108ea7) · [deploy](https://stellar.expert/explorer/testnet/tx/be5a78229ebed5327ec27b4e81a2c4d94a6ddadf0790efd2fe58048cd07c7dbc) |
| `kalea-reward-vault.wasm` | `be89cbc32540974634f273deac1ba0686c3c6121e23ccd7dfa8223131ab993d5` | [upload](https://stellar.expert/explorer/testnet/tx/72dafce7f491008025db70a6251fc8ed344e1fa8d9fd449221824927cb1c9ad4) · [deploy](https://stellar.expert/explorer/testnet/tx/525fa1a8141519c4269aeec39c6fde68a0d11b3b18f31990b3b196ae5770ec6c) |
| `kalea-escrow.wasm` | `3544b5e3c41f81dcc46c4c87f67c348e8b0463ceef4e5358dbbe12c8801b4d73` | [upload](https://stellar.expert/explorer/testnet/tx/5484484e63cc1469760c5aac496c94bc6f6553d28890be30328322ee45ab3e58) · [deploy](https://stellar.expert/explorer/testnet/tx/e3014d3425697416431edfaec3984c407120e5dc2f247f94c400429beceb462e) |

| Piece | Address |
|---|---|
| Escrow | [CDZNNK6MWLY46P46IZ6DL3XHPYEWBMXJYBWZI6MD7ZRL2K5SXHUNQYQQ](https://stellar.expert/explorer/testnet/contract/CDZNNK6MWLY46P46IZ6DL3XHPYEWBMXJYBWZI6MD7ZRL2K5SXHUNQYQQ) |
| Reward vault | [CCBNFZHEPNTCH6KIZMCBE64GUCHLJBHOHNOXO2OXAH6GYTUPNQ7PHPXI](https://stellar.expert/explorer/testnet/contract/CCBNFZHEPNTCH6KIZMCBE64GUCHLJBHOHNOXO2OXAH6GYTUPNQ7PHPXI) |
| Insurance fund | [CAPY3RRVX6EBZBEGFIXUM2N47QIVL43GTPCGFXWYK7FSPQL4S5UJ73VY](https://stellar.expert/explorer/testnet/contract/CAPY3RRVX6EBZBEGFIXUM2N47QIVL43GTPCGFXWYK7FSPQL4S5UJ73VY) |
| Circle testnet USDC (SAC) | [CBIELTK6YBZJU5UP2WWQEUCYKLPU6AUNZ2BQ4WWFEIE3USCIHMXQDAMA](https://stellar.expert/explorer/testnet/contract/CBIELTK6YBZJU5UP2WWQEUCYKLPU6AUNZ2BQ4WWFEIE3USCIHMXQDAMA) |
| Admin | GCVW4S45WNEPXSD2TDR62F477FFONHEXTZHHMEPZA22NZHPDYUJUQZKO |
| Arbiter | GB3ICJABNO5FTPXAESXPZ3LYJQ3W4VZLVRDJ25RJN73KEOPLVWPJBE3E |
| Merchant (depositor) | GC2ESS6MB6O2FEENV5VJCBEJRAGUTHGEFWRZTCTC2NJF3WC4ONNIIL3S |
| End user (recipient) | GAVQDE2HX5AJV4W3JF5RTOPBE4ILPDH4CYCTQXQ3JIDRIDDIQ7PK6PQF |

The vault registers the escrow once: [set_escrow](https://stellar.expert/explorer/testnet/tx/4006a29bf60224a6fa3853557d52da09ebecd26b4c597f520b98c56e384b425b).

Order 0 is a buy of 3 USDC for 17.38 BRL: recipient `30,000,000`, reward `450,000`, insurance `30,000` base units
(`3.048` USDC locked), with `external_ref`
`2e90f8c59994a219de8eb850278d1d82659a50ab0a37a7ecefb3328854e1dcda`:

| Step | Transaction | Result |
|---|---|---|
| `lock` | [91b6048a](https://stellar.expert/explorer/testnet/tx/91b6048a0b203e447e71bdd8cd33f241a10ca54272876f153a5df6a449fc882b) | Order 0 created, 3.048 USDC in escrow |
| `mark_paid` | [244ceb2a](https://stellar.expert/explorer/testnet/tx/244ceb2a0b21e4955d30863331d75a2aca00b793a8e818b284b3ad7106322c40) | Fiat marked sent |
| `release` | [ed36fe76](https://stellar.expert/explorer/testnet/tx/ed36fe7684c4e827267d42b3623e4a8d716c08ab45cdafc2befe454c46c335c9) | 3 USDC to user, 0.045 credited to merchant in vault, 0.003 to insurance fund |
| `payout` | [e095129a](https://stellar.expert/explorer/testnet/tx/e095129a9b7c239138d36832a958b31461c222fa8688757d70b56a69bb04c572) | Admin pays 0.001 USDC from the fund to the user, case `d2b0d71c46860a104a69a7e322ffedc3688154dccc8e545e655c35ae7d95e140` |

After the release, `total`, `unvested` and `total_owed` of the vault read `0.045` USDC and `vested` reads `0`; the
release event sets `vest_at` to `2027-01-06T00:00:00Z`. A `withdraw` simulation before vesting failed with
`Error(Contract, #3)` (`NothingToWithdraw`). The insurance fund balance after the payout is `0.002` USDC.

Balances after the payout: merchant `6.952`, end user `3.001`, reward vault `0.045`, insurance fund `0.002`,
escrow `0` (USDC, sum `10`).

**Pending:** the merchant withdrawal after `2027-01-06T00:00:00Z`; its transaction link and the final balances
must be added here once vesting completes.

## Escrow v1 without the operator role (current)

Date: 2026-12-26. soroban-sdk 30.1.0, stellar-cli 30.1.0. Built from `7395f6b` (#147); the WASM fetched from the contract matches that build.

WASM SHA-256: `758163113f6168ca892b61ba0c36b54cd5b54c002695184d8e33b0ab1509c491`
([upload](https://stellar.expert/explorer/testnet/tx/df24fe74f3df50fe3f1afc60bb23f7623d6d28c829b21fce626d8ace3de87398) ·
[deploy](https://stellar.expert/explorer/testnet/tx/0c07ebd5ea9ac26af905c5b32cde0563639e758c8cd70ce32a2d68d0b2bdf594))

| Piece | Address |
|---|---|
| Escrow | [CCR73MFQ7LAKWAGYZZAD3L72XZSODDOTI7AB6YV7BMTOCMVAQO5434OH](https://stellar.expert/explorer/testnet/contract/CCR73MFQ7LAKWAGYZZAD3L72XZSODDOTI7AB6YV7BMTOCMVAQO5434OH) |
| Circle testnet USDC (SAC, issuer `GBBD47IF6LWK7P7MDEVSCWR7DPUWV3NY3DTQEVFL4NAT4AQH3ZLLFLA5`) | [CBIELTK6YBZJU5UP2WWQEUCYKLPU6AUNZ2BQ4WWFEIE3USCIHMXQDAMA](https://stellar.expert/explorer/testnet/contract/CBIELTK6YBZJU5UP2WWQEUCYKLPU6AUNZ2BQ4WWFEIE3USCIHMXQDAMA) |
| Admin | GAOBZSXVAEI4OK6ANW2BXKI227LNCALZQQ7GKFO64YXX7RSTUDO42VLB |
| Arbiter | GABUUFGKW2DJOQUMY4JWOTIX7ITWNA2QFOXCKSCZGZPLNZREDXND755U |
| Reward vault (plain account until the vault contract exists) | GA3BC3ZWDYGAJVE3IR7BKXWI5YLFP4TOUT4IHFGNYXJCOKMP2THF6KAH |
| Insurance fund (plain account until the fund contract exists) | GDFUJOX3RISYU33X5JSHBR26VS57ZMK47SADXDZ6ZPA6BFU3GFSUMJLP |

The token and the role accounts are the same as in the previous deployment; there is no operator.

The amounts of orders 0 to 3 are priced with the Reflector testnet oracles (BR, PIX, mid rate 5.65 BRL). Orders 7 and 8 lock the same USDC amounts as orders 0 to 2:

| Orders | Quote | Recipient | Reward | Insurance | Locked |
|---|---|---|---|---|---|
| 0 to 2 | buy 3 USDC at 5.76 BRL (17.29 BRL) | 3 | 0.045 | 0.003 | 3.048 |
| 3 | sell 2 USDC at 5.56 BRL (11.12 BRL) | 1.968 | 0.03 | 0.002 | 2 |

| Order | Flow | Transactions |
|---|---|---|
| 0 | Buy: merchant locks, user marks fiat paid, merchant releases (three-way split) | [lock](https://stellar.expert/explorer/testnet/tx/d5f95f2d95f6d8a5de12acd625dc3527c1f5a99867b5511ea2e51936e1c7ae83) · [mark_paid](https://stellar.expert/explorer/testnet/tx/03df35f2ec84e4554a6890f828945e715f4c522c15e51b355c71e7cda2a4fb79) · [release](https://stellar.expert/explorer/testnet/tx/1102bcb285403911c27a0b0d3c45d85e9239d11907758922e645a95c52202fa0) |
| 1 | Expire: 60 s payment timeout, nobody marks paid, refunded to the merchant | [lock](https://stellar.expert/explorer/testnet/tx/cd6e1007b666b874cf7f1759ce3d7de3c94b620eda8fe821e48233d617a74fc5) · [expire](https://stellar.expert/explorer/testnet/tx/4b3a7058c85e43a238f251a3f74f686242dde1018c8f93335602da8582add231) |
| 2 | Cancel: the user cancels before fiat is sent, full refund | [lock](https://stellar.expert/explorer/testnet/tx/47b7c50b4230b116e359105053bf70e265b574e78c9fe685bb7b3eb312209e70) · [cancel](https://stellar.expert/explorer/testnet/tx/5248cf81b8318cd8e42e54356f02b0fca27d179ec87e84a105507a1df7de1aa1) |
| 3 | Sell: user locks, merchant marks fiat paid, user releases | [lock](https://stellar.expert/explorer/testnet/tx/31d9fffb52a0e6b94a386d51a85681617905b6ffcd32d9a0d8aca4a20fab0e06) · [mark_paid](https://stellar.expert/explorer/testnet/tx/58dfad6efb862c2b0f1ce62923e7d4d92146db546fe7f3f60c4b15bd5d028ffc) · [release](https://stellar.expert/explorer/testnet/tx/5298b48e7a485e8a43fe66340a1b948e3a943e9656370fff7a466d7b79e1073f) |
| 7 | Dispute: the user disputes, the arbiter releases to the recipient | [lock](https://stellar.expert/explorer/testnet/tx/63a565fe14667f11ecc69a0a4ee43e86313c5339669f6b92fa03ad53a4668ea7) · [mark_paid](https://stellar.expert/explorer/testnet/tx/ce174a15d4f93517fd9a693c96b497c225989d65d3ee43672796a92acf12fa03) · [dispute](https://stellar.expert/explorer/testnet/tx/b4773e0127bbae91022d9d06b53b3b5d3ffb76e367b7ba674526c8e850f86b39) · [resolve](https://stellar.expert/explorer/testnet/tx/35fb5a34c3cfa5bfcc9f27a04062be2e7675eab5f5bdca90dc0ef0283dc42975) |
| 8 | Dispute: the merchant disputes, the arbiter refunds the depositor | [lock](https://stellar.expert/explorer/testnet/tx/11a02b7cc1c7de0c7d9b2fb58c4e472adfc20c2ab930271cd24bb92bda0d8b15) · [mark_paid](https://stellar.expert/explorer/testnet/tx/10397e57e189154949ea2da76efb2b7f0a5919ed6b3ef6dac23eaeb44912bffe) · [dispute](https://stellar.expert/explorer/testnet/tx/2bcabdba7bce45a6142842fd9ef418e1252fe0dc72b7916abdab852ef4dd3d34) · [resolve](https://stellar.expert/explorer/testnet/tx/f3a359deb8d341d37fb6aada679e01ee1bcde8c4dc5e2f3524bdac88c3112f12) |

Before order 2 was cancelled, a `cancel` signed by the merchant and one signed by an unrelated account were simulated: both were refused with `NotAllowed` (13).

In orders 0 to 3, the merchant and the user are throwaway accounts, one pair for order 0 and another for the rest. They signed only the authorization of each call; a third account sent every transaction and paid its fee. Orders 7 and 8 use the merchant and end user accounts of the previous deployment, below, and each signer sent its own transactions.

Orders 4 to 6 are more buys, run to test the same flow.

## Escrow v1 with review fixes (superseded, had the operator role)

Date: 2026-12-25. soroban-sdk 30.1.0, stellar-cli 30.1.0. Built from `main` at
`f245015451107ef60140c4387ff1f05c5f724eab`; the WASM fetched from the contract matches that build.

WASM SHA-256: `2a026e416a12f5c8f745e1dde9594f5ef6250118e4da065afbf98a7f18048a8b`
([upload](https://stellar.expert/explorer/testnet/tx/df95656cf25b94fa7399359d1cb122abf05e99a80bf77f3c1482c5fed862190d) ·
[deploy](https://stellar.expert/explorer/testnet/tx/73491e93de1f02af4ce984e85d0ca84105d982dbbbb934e4ee83ceb036136ce7))

| Piece | Address |
|---|---|
| Escrow | [CBPQB6FNP3MB7ISLCXNOVBRVPWHSLEDZPDTCE7ON377KEPPJ2MVQNPZP](https://stellar.expert/explorer/testnet/contract/CBPQB6FNP3MB7ISLCXNOVBRVPWHSLEDZPDTCE7ON377KEPPJ2MVQNPZP) |
| Circle testnet USDC (SAC, issuer `GBBD47IF6LWK7P7MDEVSCWR7DPUWV3NY3DTQEVFL4NAT4AQH3ZLLFLA5`) | [CBIELTK6YBZJU5UP2WWQEUCYKLPU6AUNZ2BQ4WWFEIE3USCIHMXQDAMA](https://stellar.expert/explorer/testnet/contract/CBIELTK6YBZJU5UP2WWQEUCYKLPU6AUNZ2BQ4WWFEIE3USCIHMXQDAMA) |
| Admin | GAOBZSXVAEI4OK6ANW2BXKI227LNCALZQQ7GKFO64YXX7RSTUDO42VLB |
| Operator | GBA6WNZHFIZPQZIC7PXNG4ACCYCV34OZDZPD63MI7D53RDEF5XGNHXAZ |
| Arbiter | GABUUFGKW2DJOQUMY4JWOTIX7ITWNA2QFOXCKSCZGZPLNZREDXND755U |
| Reward vault (plain account until the vault contract exists) | GA3BC3ZWDYGAJVE3IR7BKXWI5YLFP4TOUT4IHFGNYXJCOKMP2THF6KAH |
| Insurance fund (plain account until the fund contract exists) | GDFUJOX3RISYU33X5JSHBR26VS57ZMK47SADXDZ6ZPA6BFU3GFSUMJLP |
| Merchant (liquidity provider) | GB4SR75Q5Q6BPW6ZBOFWPCMCHUDN3FY2L2KPV3ANUZ5SD63FIVPFPMVR |
| End user (counterparty) | GBDQ3IJVB5IS5TNGFC4Q3KNRMVLHHLZMBEVD35SSX4EIZY5WP5I2FCR4 |

All role accounts are new, and the token is Circle's testnet USDC instead of the test asset of earlier deployments.

Amounts come from live CoinGecko quotes through `escrow:quote` (BR, PIX, mid rate 5.65 BRL):

| Orders | Quote | Recipient | Reward | Insurance | Locked |
|---|---|---|---|---|---|
| 0 to 4 | buy 3 USDC at 5.763 BRL (17.29 BRL) | 3 | 0.045 | 0.003 | 3.048 |
| 5 | sell 2 USDC at 5.56525 BRL (11.13 BRL) | 1.968 | 0.03 | 0.002 | 2 |

| Order | Flow | Transactions |
|---|---|---|
| 0 | Buy: merchant locks, user marks fiat paid, merchant releases (three-way split) | [lock](https://stellar.expert/explorer/testnet/tx/ae39466213d1f3fb374ea6e294d39f0d39a600f19bf0d594cb8dd0fc4c5cc3a9) · [mark_paid](https://stellar.expert/explorer/testnet/tx/d86942d2889a17dbebc261948102890109e8389e2e2567c9a15cd7f42a76595b) · [release](https://stellar.expert/explorer/testnet/tx/18d2a8efcabbce7b34914f419bfecd77f142c85781a85d8a8ca94016fdb4e9c8) |
| 1 | Cancel: the user cancels before fiat is sent, full refund | [lock](https://stellar.expert/explorer/testnet/tx/27c0d354797b6bad65e6693cc3f84c9a034d6a77e61de9aacd4361c1b64f6b14) · [cancel](https://stellar.expert/explorer/testnet/tx/0be2941b2238a9bbc5fb7dc9522cff076d8226d7b593184a7af0ecd20f52eeec) |
| 2 | Expire: 60 s payment timeout, nobody marks paid, refunded to the merchant | [lock](https://stellar.expert/explorer/testnet/tx/e95f4e5f9e189e753c36468462445c197999818381067f4bf0c51a40cdb20258) · [expire](https://stellar.expert/explorer/testnet/tx/a49c08cfeefc507b2b884c7a58126f892e6a5984bc9792da6dcff20867ed2049) |
| 3 | Dispute: the user disputes, the arbiter releases to the recipient | [lock](https://stellar.expert/explorer/testnet/tx/38aa18205d23abea498a59c2135545d1100b20cab90b93c4039c75b34797bc1e) · [mark_paid](https://stellar.expert/explorer/testnet/tx/5bf040f84d4f54f54fd2c4bcfda6af1ba7317a6d49451a760d137095f0e769ca) · [dispute](https://stellar.expert/explorer/testnet/tx/cf894918e89952ec9dfb59f1f0c48219fa32b007aa73d4bba502de2a602b059c) · [resolve](https://stellar.expert/explorer/testnet/tx/0f68e4a3d100f1ce26bf48437b833a340c1c31237b08c126c2396b6767ff31f7) |
| 4 | Dispute: the merchant disputes, the arbiter refunds the depositor | [lock](https://stellar.expert/explorer/testnet/tx/c851c9aff85c96b9f6e9ba6163736dd297ba4bfd9d0c47bf99426943c8cde7d8) · [mark_paid](https://stellar.expert/explorer/testnet/tx/fff59ef41f8561f3bf1b2f4a08bcb69f91c48cdabf2dc264b3507fda406587a8) · [dispute](https://stellar.expert/explorer/testnet/tx/d570926baabce7ea20794ce2f3ffdccc36495621b283cb818fe71546f7817541) · [resolve](https://stellar.expert/explorer/testnet/tx/d33164c149d026a854ece6df88317e05100e3cf7ba7662829ea226b84c79ccf1) |
| 5 | Sell: user locks, merchant marks fiat paid, user releases | [lock](https://stellar.expert/explorer/testnet/tx/4baba3a9b4609169b00ea72ac0302ec042ee4da19409c42f2ac8fb55d7052bb1) · [mark_paid](https://stellar.expert/explorer/testnet/tx/bcdbdc941ae06acc31f9921ef6503267eb924dbaf2af95bafaca7c6d79278825) · [release](https://stellar.expert/explorer/testnet/tx/ea595fb6ad6e2ee7b145ad4b4031fd06f7af6b92464c7e21f19570f7e3b57795) |

Final balances reconcile to the 20 USDC the merchant started with:

| Account | USDC |
|---|---|
| Merchant | 15.872 |
| End user | 4 |
| Reward vault | 0.12 |
| Insurance fund | 0.008 |
| Escrow | 0 |

## Escrow v1 (superseded, pre-review build)

Date: 2026-11-07. soroban-sdk 28, stellar-cli 28.0.0. Lifecycle: `escrow_locked -> fiat_sent -> released`, plus `cancelled`, `expired`, `disputed`.

| Piece | Address |
|---|---|
| Escrow `kalea-escrow-v1` | [CBKPJ3FD7KN6OMY6LRAP7KYHFVOT5UPLTCRW4CQGBU7NC72JUKGUGD2Q](https://stellar.expert/explorer/testnet/contract/CBKPJ3FD7KN6OMY6LRAP7KYHFVOT5UPLTCRW4CQGBU7NC72JUKGUGD2Q) |
| **Test** USDC (same SAC as v0) | CDZK3ANWKUPLKOMPUXC26F6YM67M7NYSY5S5RJZR2JXEUJ7BZ4DSRJ3M |
| Operator | GAJCSA6IKXW4ZIXXZE5T5AWHQLAMZI3KUX3TQH2P6BQWROHH65DD5YW5 |
| Reward vault (plain account until the vault contract exists) | GA47ZYGJ6QAEP7HXEMRYSCKDULQ5MJ5YOBDACJAJKBV6RQEBYFBCPUQK |
| Insurance fund (plain account until the fund contract exists) | GDADBKIWG6JNVOO6EBGJX6FPZUWZKX3OE66WJSJPSDETYJAWM36U7R3E |

Admin, arbiter, merchant (partner) and integrator (app) are the same accounts as v0. Every order: 100 USDC to the recipient + 1.5 reward + 0.1 insurance = 101.6 locked.

| # | Flow | Transactions |
|---|---|---|
| 0 | Buy: merchant locks, app marks fiat paid, merchant releases | [lock](https://stellar.expert/explorer/testnet/tx/7f8253afb8abb6e3b68917cdb32a6f2d57e1b36f8f3325c4d2e989bee1f70522) · [mark_paid](https://stellar.expert/explorer/testnet/tx/2ca9e9d083cbfcc0fc82eed1040de9de54fd1b3e1877c8c1fac79f3082356c0a) · [release](https://stellar.expert/explorer/testnet/tx/00a80e817a61f65675a4760b0359603b00bfa9ebc3b952b6e551765e6465551a) |
| 1 | Sell: app locks, merchant marks fiat paid, app releases | [lock](https://stellar.expert/explorer/testnet/tx/33b1915e44bfa1fb45b5d2a5d5750d28058f5de0ecc323e8817715add149ec5b) · [mark_paid](https://stellar.expert/explorer/testnet/tx/e43d618e5a906278f9bc6bc2922bbe0bc54a1c110c67ae4700660af8a4b2f5f1) · [release](https://stellar.expert/explorer/testnet/tx/a0af715558052590d6128caa449724e3a0293820d86d5e88d55ab2617f2f1ca8) |
| 2 | Dispute: app marks paid and disputes, arbiter rules fiat was not paid, full refund | [lock](https://stellar.expert/explorer/testnet/tx/14c04a33f7312e83306382fa9682361269006863a7bb0f95c10f6e31d7f7ea8b) · [mark_paid](https://stellar.expert/explorer/testnet/tx/7752f16e7dcaeaf8955e5f890617b20c158cf09059e984fe05e28c0997e51b13) · [dispute](https://stellar.expert/explorer/testnet/tx/4aa2ef2b04921071e1599a86f1886feefd342535ec18ec41437354a43daf2ff8) · [resolve](https://stellar.expert/explorer/testnet/tx/71a1f8f56249eae9ed26af2ddc950fc0c8104bbce550a20707eb21e5fbced38d) |
| 3 | Expire: 60 s payment timeout, nobody marks paid, refunded to the merchant | [lock](https://stellar.expert/explorer/testnet/tx/97f538ba3e303980ff4f4ba5bda2c3e7261ce104a10331d603e6398c19aa797e) · [expire](https://stellar.expert/explorer/testnet/tx/80a2d9b0651b3885f421e50b6077c471c8ee4a4a187da4fe36cbcc02ba95dc05) |

Verified rejections: the app tried to release order 3 (rejected), and a new lock reused order 0's reference (rejected, `DuplicateRef`).

Final balances: merchant 838.4, app 1147.65, reward vault 3, insurance fund 0.2, escrow 0. They reconcile with v0's end state (840 / 1149.25) to the stroop.

## Escrow v0 (superseded)

Date: 2026-11-07. soroban-sdk 28, stellar-cli 28.0.0, fee 0.5% (50 bps).

| Piece | Address |
|---|---|
| Escrow `kalea-escrow` | [CDFCVMPAIZGB732SXSYYRWQLHXJ44AF4RWWSLCQM2MQBIOBYACDXQ6RY](https://stellar.expert/explorer/testnet/contract/CDFCVMPAIZGB732SXSYYRWQLHXJ44AF4RWWSLCQM2MQBIOBYACDXQ6RY) |
| **Test** USDC (SAC, our own issuer) | [CDZK3ANWKUPLKOMPUXC26F6YM67M7NYSY5S5RJZR2JXEUJ7BZ4DSRJ3M](https://stellar.expert/explorer/testnet/contract/CDZK3ANWKUPLKOMPUXC26F6YM67M7NYSY5S5RJZR2JXEUJ7BZ4DSRJ3M) |
| Admin | GCJJIHWIWH5LTBETF5V5ZTR7Z7RG5K5JIWZRRKX2UP62QW6YA2XYZ2FD |
| Arbiter | GBUXMUBIIZL7BO7UOBSI46QOGVNRZV6VINUC26EOB3JQ6DLZ7YWY7VAW |
| Treasury | GDJWOQUNLWRS7QCRDTWFVZDFIGNRMGGCQ6M2YUVEWP4PBANPLFDCNO47 |
| Merchant (test depositor) | GBRF4NYPPQV32EGBINL7TSM6ZR4WZV7IVZAXPMTYYVWL6IVPKX3M3WPC |
| Integrator (test beneficiary) | GAYAPDYMZGNV7YOWTTKECCZSINFMTLT6CRIYTAFVK3AKTVOM2CRC7JLB |

The USDC above is a test asset we issued (`USDC:GDZKUSTW...YM2K`), not Circle's USDC. The pilot will use the official
testnet USDC.

## Orders executed on-chain

| # | Flow | Transactions |
|---|---|---|
| 0 | Buy: merchant locks 100 USDC and releases; integrator receives 99.5, treasury 0.5 | [create](https://stellar.expert/explorer/testnet/tx/e48867ec909ce07ada5010a9b0327719e38513d30feb4eedc997f93ca689b398) · [release](https://stellar.expert/explorer/testnet/tx/8a05707b01f1adfae561de286fd90bd450da358d86b3c9d7a951647da4ed9ccc) |
| 1 | Dispute: 50 USDC; the integrator disputes and the arbiter resolves in its favor (49.75 + 0.25 fee) | [create](https://stellar.expert/explorer/testnet/tx/56e6923b37b988993bcb331d64d33cc555c0dc3605c8f00668bf951c05360848) · [dispute](https://stellar.expert/explorer/testnet/tx/0f2a98946e438d884d8da9d5c94dda37e30cf5c913575ff8210a4cc4fc3029b4) · [resolve](https://stellar.expert/explorer/testnet/tx/f4cc453efb76ad27545c60127245199d1fff107a9c5f91e1a2b5499cf501f50e) |
| 2 | Cancel: 20 USDC; the integrator cancels and the merchant gets everything back, no fee | [create](https://stellar.expert/explorer/testnet/tx/e915eba124d035e60135f4a1caf54491d587129a0eed7a19a8f9b8aa501ecb34) · [cancel](https://stellar.expert/explorer/testnet/tx/ba7ce9bca55ece36f11eff0233d8a832b66eb7aa1af43b82ce90374aa1022b81) |
| 3 | 10 USDC locked and left open (expires after 1 h; then anyone can refund it to the merchant) | [create](https://stellar.expert/explorer/testnet/tx/aa9a88df891218a2aa1a90bde9185ac99a038ad9ee9c2f5fd1195eb21c3c4ded) |

Verified rejections:
- The integrator tried to release order 3. Rejected: the contract requires the merchant's signature.
- A second order reused order 3's reference. Rejected with `Error(Contract, #10)` (`DuplicateRef`).

Final balances (they reconcile to the stroop):

| Account | Balance | Breakdown |
|---|---|---|
| Merchant | 840 | 1000 - 100 - 50 - 20 - 10 + 20 |
| Integrator | 1149.25 | 1000 + 99.5 + 49.75 |
| Treasury | 0.75 | |
| Escrow | 10 | order 3 |
