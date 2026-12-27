// Runs one whole buy order on the Stellar testnet escrow, from a clean clone and with no keys to configure.
// Usage: pnpm demo:stellar [<amount in USDC, default 3>] [--escrow <C...>]
//
// Every key is generated here, funded by Friendbot and discarded on exit. The fiat payment is simulated.
import { randomBytes } from 'node:crypto';
import { pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';
import {
  Asset,
  Contract,
  Keypair,
  Networks,
  Operation,
  rpc,
  scValToNative,
  type xdr,
} from '@stellar/stellar-sdk';
import { REFLECTOR_TESTNET, createReflectorReader, sorobanLastPrice } from '@kalea/rates-reflector';
import { DEMO_CORRIDOR_PRICING, DEMO_INTEGRATORS, computeQuote, toBaseUnits } from '@kalea/shared';
import { lockCall, markPaidCall, releaseCall } from '../escrow-calls';
import { createStellarSettlementReader } from '../settlement';
import {
  authorize,
  buildTransaction,
  requestAuthorization,
  retry as retryAfter,
  submitSponsored,
  submitTransaction,
  type ContractCall,
} from '../sponsored-call';

/** contracts/stellar/deployments/testnet.md */
const ESCROW = 'CCR73MFQ7LAKWAGYZZAD3L72XZSODDOTI7AB6YV7BMTOCMVAQO5434OH';
const USDC = new Asset('USDC', 'GBBD47IF6LWK7P7MDEVSCWR7DPUWV3NY3DTQEVFL4NAT4AQH3ZLLFLA5');
const CHAIN = 'stellar:testnet';
const DECIMALS = 7;
const MAX_USDC = 20;
const EXPLORER = 'https://stellar.expert/explorer/testnet';
/** How long a signed authorization can be submitted: 60 seconds, at 5 seconds per ledger. */
const AUTH_LEDGERS = 12;

const server = new rpc.Server(REFLECTOR_TESTNET.rpcUrl, { timeout: 10_000 });
const testnet = { server, networkPassphrase: Networks.TESTNET, pollIntervalMs: 2_000 };
const retry = <T>(request: () => Promise<T>) => retryAfter(request, 2_000, 10);

async function send(source: Keypair, operations: xdr.Operation[]): Promise<void> {
  const tx = await buildTransaction(testnet, source.publicKey(), operations);
  tx.sign(source);
  await submitTransaction(testnet, tx);
}

async function fund(account: Keypair): Promise<void> {
  await retry(async () => {
    const response = await fetch(`https://friendbot.stellar.org?addr=${account.publicKey()}`, {
      signal: AbortSignal.timeout(20_000),
    });
    // 400 also means that an earlier attempt funded it, so the account itself decides.
    if (!response.ok) await server.getAccount(account.publicKey());
  });
}

/** The owner signs only the authorization of this call; the sponsor sends it and pays the network fee. */
async function sponsored(call: ContractCall, owner: Keypair, sponsor: Keypair) {
  const request = await requestAuthorization(testnet, call, sponsor.publicKey(), AUTH_LEDGERS);
  const signed = await authorize(request, owner, Networks.TESTNET);
  return submitSponsored(testnet, call, signed, sponsor);
}

/** Keys are never printed on purpose; this also covers the text of an unexpected error. */
export const withoutSeeds = (text: string) =>
  text.replace(/\bS[A-Z2-7]{55}\b/g, '[secret removed]');

const usdc = (units: bigint) => String(Number(units) / 10 ** DECIMALS);
const print = (text: string) => console.log(withoutSeeds(text));
const step = (text: string) => print(`\n${text}`);
const link = (hash: string) => print(`   ${EXPLORER}/tx/${hash}`);

/** Prices the order from the Reflector oracles on Stellar, which need no API key. */
export async function price(usdcAmount: number, now = Date.now()) {
  let failure: unknown;
  const reader = createReflectorReader({
    ...REFLECTOR_TESTNET,
    lastPrice: sorobanLastPrice(REFLECTOR_TESTNET),
    timeoutMs: 10_000,
    ttlMs: 0,
    onError: (error) => (failure = error),
  });
  const reference = await retry(async () => {
    failure = undefined;
    const rate = await reader.get('BRL');
    if (failure) throw new Error('Could not reach the Reflector oracles: check the connection.');
    if (!rate) throw new Error('Reflector has no recent BRL price: try again in a few minutes.');
    return rate;
  });
  return { reference, quote: quoteBuy(usdcAmount, reference.midRate, now) };
}

export function quoteBuy(usdcAmount: number, midRate: number, now: number) {
  const pricing = DEMO_CORRIDOR_PRICING.find((p) => p.country === 'BR')!;
  return computeQuote({
    pricing: { ...pricing, midRate },
    integrator: DEMO_INTEGRATORS[0]!,
    chain: CHAIN,
    side: 'buy',
    rail: 'pix',
    amount: usdcAmount,
    amountIn: 'usdc',
    now,
  });
}

export function parseCommand(argv: string[]): { amount: number; escrow: string } {
  const { values, positionals } = parseArgs({
    args: argv,
    allowPositionals: true,
    options: { escrow: { type: 'string', default: ESCROW } },
  });
  const amount = Number(positionals[0] ?? 3);
  if (positionals.length > 1 || !(amount >= 1 && amount <= MAX_USDC))
    throw new Error(`Usage: pnpm demo:stellar [<1 to ${MAX_USDC} USDC>] [--escrow <C...>]`);
  return { amount, escrow: values.escrow };
}

async function main() {
  const { amount, escrow } = parseCommand(process.argv.slice(2));
  print('Kalea: one buy order on Stellar testnet. Test money only; the Pix payment is simulated.');
  print('It calls the escrow directly: the Kalea API does not use the escrow yet.');
  print(`Escrow: ${EXPLORER}/contract/${escrow}`);

  step('1. Price the order from the Reflector oracles on Stellar');
  const { reference, quote } = await price(amount);
  const { recipientUsdc, merchantRewardUsdc, insuranceUsdc } = quote.breakdown;
  const units = (value: number) => toBaseUnits(value, DECIMALS, 'floor');
  const amounts = {
    recipient: units(recipientUsdc),
    reward: units(merchantRewardUsdc),
    insurance: units(insuranceUsdc),
  };
  const total = amounts.recipient + amounts.reward + amounts.insurance;
  print(`   Mid-market ${reference.midRate.toFixed(4)} BRL per USDC, at ${reference.asOf}`);
  print(`   The user pays ${quote.fiatAmount} BRL and receives ${quote.usdcAmount} USDC`);

  step('2. Create and fund throwaway accounts: a merchant, a user and a fee sponsor');
  const [merchant, user, sponsor] = [Keypair.random(), Keypair.random(), Keypair.random()];
  await Promise.all([merchant, user, sponsor].map(fund));
  const trust = Operation.changeTrust({ asset: USDC });
  await Promise.all([
    send(user, [trust]),
    send(merchant, [
      trust,
      Operation.pathPaymentStrictReceive({
        sendAsset: Asset.native(),
        sendMax: '5000',
        destination: merchant.publicKey(),
        destAsset: USDC,
        destAmount: usdc(total),
      }),
    ]),
  ]);
  print(`   The merchant holds ${usdc(total)} test USDC. The user holds 0.`);

  // The depositor signs the arbiter and payout accounts, so the lock names the ones in use.
  const read = await buildTransaction(testnet, sponsor.publicKey(), [
    new Contract(escrow).call('get_config'),
  ]);
  const simulation = await retry(() => server.simulateTransaction(read));
  if (!rpc.Api.isSimulationSuccess(simulation) || !simulation.result)
    throw new Error('Could not read the escrow configuration');
  const config = scValToNative(simulation.result.retval);

  step(`3. The merchant locks ${usdc(total)} USDC, before the user pays anything`);
  const lock = lockCall(escrow, {
    depositor: merchant.publicKey(),
    recipient: user.publicKey(),
    merchant: merchant.publicKey(),
    recipientAmount: amounts.recipient,
    reward: amounts.reward,
    insurance: amounts.insurance,
    paymentTimeoutSecs: 3600,
    confirmationTimeoutSecs: 3600,
    externalRef: randomBytes(32),
    arbiter: config.arbiter,
    rewardVault: config.reward_vault,
    insuranceFund: config.insurance_fund,
  });
  const locked = await sponsored(lock, merchant, sponsor);
  link(locked.hash);
  const id: bigint = scValToNative(locked.returnValue!);

  step(`4. The user pays ${quote.fiatAmount} BRL by Pix (simulated) and marks order ${id} as paid`);
  link((await sponsored(markPaidCall(escrow, id, randomBytes(32)), user, sponsor)).hash);

  step('5. The merchant confirms the payment and the escrow pays everyone in one transaction');
  link((await sponsored(releaseCall(escrow, id), merchant, sponsor)).hash);

  step('6. Read the order back from the network with the adapter the API will use');
  const reader = createStellarSettlementReader({
    chain: CHAIN,
    rpcUrl: REFLECTOR_TESTNET.rpcUrl,
    escrowContractId: escrow,
    cursor: { load: async () => null, save: async () => {} },
  });
  const order = await retry(() => reader.getEscrow({ chain: CHAIN, escrowId: `${escrow}:${id}` }));
  // The SDK reports a failed connection as a missing trustline, so its error would mislead here.
  const balance = await retry(() => server.getAssetBalance(user.publicKey(), USDC)).catch(() => {
    throw new Error(`Order ${id} is released, but the user's balance could not be read back.`);
  });
  const received = BigInt(balance.balanceEntry?.amount ?? 0);
  if (order?.status !== 'released' || received !== amounts.recipient)
    throw new Error(`Unexpected result: ${order?.status}, the user holds ${usdc(received)} USDC`);
  print(`   Order ${id}: ${order.status}`);
  print(`   User            +${usdc(received)} USDC`);
  print(`   Merchant reward +${usdc(amounts.reward)} USDC`);
  print(`   Insurance fund  +${usdc(amounts.insurance)} USDC`);
  print('   Neither the merchant nor the user paid a fee for these three steps.');
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch((error: unknown) => {
    const message = error instanceof Error ? error.message : String(error);
    console.error(withoutSeeds(`\nThe demo stopped: ${message}`));
    process.exitCode = 1;
  });
}
