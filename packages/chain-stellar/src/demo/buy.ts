// Runs one whole buy order on the Stellar testnet escrow, from a clean clone and with no keys to configure.
// Usage: pnpm demo:stellar [<amount in USDC, default 3>] [--escrow <C...>]
//
// Every key is generated here, funded by Friendbot and discarded on exit. The fiat payment is simulated.
import { randomBytes } from 'node:crypto';
import { pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';
import { DEMO_CORRIDOR_PRICING, DEMO_INTEGRATORS, computeQuote, toBaseUnits } from '@kalea/shared';
import { createStellarSettlementReader } from '../settlement';
import {
  ESCROW,
  RPC_URL,
  contractLink,
  createBuyParties,
  print,
  referenceBrl,
  retry,
  runDemo,
  txLink,
  usdc,
} from './testnet';

const CHAIN = 'stellar:testnet';
const DECIMALS = 7;
const MAX_USDC = 20;

const step = (text: string) => print(`\n${text}`);
const link = (hash: string) => print(`   ${txLink(hash)}`);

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
  print(
    'It calls the escrow directly. `pnpm demo:stellar:api` runs the same order through the Kalea API.',
  );
  print(`Escrow: ${contractLink(escrow)}`);

  step('1. Price the order from the Reflector oracles on Stellar');
  const reference = await referenceBrl();
  const quote = quoteBuy(amount, reference.midRate, Date.now());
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
  const parties = await createBuyParties(escrow, total);
  print(`   The merchant holds ${usdc(total)} test USDC. The user holds 0.`);

  step(`3. The merchant locks ${usdc(total)} USDC, before the user pays anything`);
  const { hash, id } = await parties.lock({
    depositor: parties.merchant,
    recipient: parties.user,
    merchant: parties.merchant,
    recipientAmount: amounts.recipient,
    reward: amounts.reward,
    insurance: amounts.insurance,
    paymentTimeoutSecs: 3600,
    confirmationTimeoutSecs: 3600,
    externalRef: randomBytes(32),
  });
  link(hash);

  step(`4. The user pays ${quote.fiatAmount} BRL by Pix (simulated) and marks order ${id} as paid`);
  link((await parties.markPaid(id)).hash);

  step('5. The merchant confirms the payment and the escrow pays everyone in one transaction');
  link((await parties.release(id)).hash);

  step('6. Read the order back from the network with the adapter the API uses');
  const reader = createStellarSettlementReader({
    chain: CHAIN,
    rpcUrl: RPC_URL,
    escrowContractId: escrow,
    cursor: { load: async () => null, save: async () => {} },
  });
  const order = await retry(() => reader.getEscrow({ chain: CHAIN, escrowId: `${escrow}:${id}` }));
  const received = await parties.userBalance();
  if (order?.status !== 'released' || received !== amounts.recipient)
    throw new Error(`Unexpected result: ${order?.status}, the user holds ${usdc(received)} USDC`);
  print(`   Order ${id}: ${order.status}`);
  print(`   User            +${usdc(received)} USDC`);
  print(`   Merchant reward +${usdc(amounts.reward)} USDC`);
  print(`   Insurance fund  +${usdc(amounts.insurance)} USDC`);
  print('   Neither the merchant nor the user paid a fee for these three steps.');
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  runDemo(main);
}
