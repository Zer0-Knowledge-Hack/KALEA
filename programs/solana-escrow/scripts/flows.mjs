// Devnet lifecycle flows for kalea-escrow.
// Usage: node flows.mjs <user-keypair.json> <flow...> [--amounts <recipient>,<reward>,<insurance>]
//          [--quote-expires <iso-time>] [--send]
// Flows: buy, sell, cancel, expire, dispute-release, dispute-refund
// Without --send the script prints the plan, simulates the first order's lock and sends nothing
// (--simulate says the same explicitly). The user keypair may then be replaced by `-`, which uses a
// fresh throwaway recipient.
// --amounts: USDC base units (6 decimals) for every order, e.g. from `pnpm --filter @kalea/api devnet:quote`.
// --quote-expires: the quote's expiresAt; the script refuses to run once it has passed.
// --send: submit the transactions to devnet.
import { readFileSync } from 'node:fs';
import { createHash, randomBytes } from 'node:crypto';
import { homedir } from 'node:os';
import {
  address,
  appendTransactionMessageInstruction,
  createKeyPairSignerFromBytes,
  createSolanaRpc,
  createSolanaRpcSubscriptions,
  createTransactionMessage,
  generateKeyPairSigner,
  getAddressEncoder,
  getBase64EncodedWireTransaction,
  getProgramDerivedAddress,
  getSignatureFromTransaction,
  pipe,
  sendAndConfirmTransactionFactory,
  setTransactionMessageFeePayerSigner,
  setTransactionMessageLifetimeUsingBlockhash,
  signTransactionMessageWithSigners,
} from '@solana/kit';
import {
  KALEA_ESCROW_PROGRAM_ADDRESS,
  findOrderPda,
  getCancelInstructionAsync,
  getDisputeInstruction,
  getExpireInstructionAsync,
  getLockInstructionAsync,
  getMarkPaidInstruction,
  getReleaseInstructionAsync,
  getResolveRefundInstructionAsync,
  getResolveReleaseInstructionAsync,
} from '@kalea/escrow-solana-client';

const MINT = address('4zMMC9srt5Ri5X14GAgXhaHii3GnPAEERYPJgZJDncDU');
const REWARD_VAULT = address('HqHjJ1U7q2CEE31DPKw74NmUh9GipT2YBRDaHVP2QyJL');
const INSURANCE_FUND = address('B9ZYxhBiS1GsbgVCZSfb9KCvvDJbrGRUSrEs6LRfGhfD');
const TOKEN_PROGRAM = address('TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA');
const ATA_PROGRAM = address('ATokenGPvbdGVxr1b2hvZbsiqW5xWH25efTNsLJA8knL');

const RPC_URL = 'https://api.devnet.solana.com';
const rpc = createSolanaRpc(RPC_URL);
const rpcSubscriptions = createSolanaRpcSubscriptions('wss://api.devnet.solana.com');
const send = sendAndConfirmTransactionFactory({ rpc, rpcSubscriptions });
const enc = getAddressEncoder();

const loadSigner = async (p) => {
  let bytes;
  try {
    bytes = new Uint8Array(JSON.parse(readFileSync(p, 'utf8')));
  } catch (e) {
    // Never echo e.message: a JSON parse error quotes the file's contents.
    throw new Error(`cannot read keypair file ${p}: ${e.code ?? 'not a JSON byte array'}`);
  }
  return createKeyPairSignerFromBytes(bytes);
};

const args = process.argv.slice(3);
const SEND = args.includes('--send');
if (SEND && args.includes('--simulate'))
  throw new Error('--send and --simulate exclude each other');
const SIMULATE = !SEND;
if (process.argv[2]?.startsWith('--'))
  throw new Error('the first argument is the user keypair path (or -), not an option');
const valueOf = (name) => {
  const at = args.indexOf(name);
  if (args.lastIndexOf(name) !== at) throw new Error(`${name} given twice`);
  if (at === -1) return { at, value: null };
  const value = args[at + 1];
  if (!value || value.startsWith('--')) throw new Error(`${name} needs a value`);
  return { at, value };
};
const { at: amountsAt, value: amountsArg } = valueOf('--amounts');
const { at: expiresAt, value: expiresArg } = valueOf('--quote-expires');
const valueAt = new Set([amountsAt, expiresAt].filter((at) => at !== -1).map((at) => at + 1));
const flows = args.filter((a, i) => !a.startsWith('--') && !valueAt.has(i));
// A mistyped option must fail, never fall back to defaults and send.
const OPTIONS = ['--simulate', '--send', '--amounts', '--quote-expires'];
for (const a of args)
  if (a.startsWith('--') && !OPTIONS.includes(a)) throw new Error(`unknown option: ${a}`);
if (flows.length === 0) throw new Error('name at least one flow');
// Keep in sync with the FLOWS keys below (checked again before each flow runs).
const FLOW_NAMES = ['buy', 'sell', 'cancel', 'expire', 'dispute-release', 'dispute-refund'];
for (const f of flows) if (!FLOW_NAMES.includes(f)) throw new Error(`unknown flow: ${f}`);
if (!process.argv[2])
  throw new Error('missing the user keypair path (or - for a throwaway user, without --send)');
if (process.argv[2] === '-' && SEND) throw new Error("'-' (a throwaway end user) cannot --send");
if (SEND && amountsArg !== null && expiresArg === null)
  throw new Error('--send with --amounts needs --quote-expires from the same devnet:quote run');
const QUOTE_EXPIRY = expiresArg === null ? null : Date.parse(expiresArg);
if (Number.isNaN(QUOTE_EXPIRY)) throw new Error(`--quote-expires: not a date: ${expiresArg}`);
// Checked at start and again before every lock, since flows can run for minutes.
const checkQuote = () => {
  if (QUOTE_EXPIRY !== null && QUOTE_EXPIRY <= Date.now())
    throw new Error(`the quote expired at ${expiresArg}: run devnet:quote again for fresh amounts`);
};
checkQuote();
// Default: 1 USDC to the recipient, 1.5% merchant reward, 0.1% insurance (6 decimals).
const parseAmounts = (arg) => {
  const parts = arg.split(',');
  if (parts.length !== 3 || !parts.every((p) => /^\d+$/.test(p)))
    throw new Error('--amounts takes three base-unit integers: <recipient>,<reward>,<insurance>');
  const [recipient, reward, insurance] = parts.map(BigInt);
  // The program's lock rules: recipient >= 1 USDC, reward <= 3% and insurance <= 0.5% of it.
  if (recipient < 1_000_000n) throw new Error('--amounts: the escrow minimum is 1 USDC (1000000)');
  // Guards against a typo in base units; demo orders are a few USDC.
  if (recipient > 1_000_000_000n) throw new Error('--amounts: above the 1000 USDC demo cap');
  if (reward * 10_000n > recipient * 300n)
    throw new Error('--amounts: reward above 3% of recipient');
  if (insurance * 10_000n > recipient * 50n)
    throw new Error('--amounts: insurance above 0.5% of recipient');
  return [recipient, reward, insurance];
};
const [RECIPIENT_AMOUNT, REWARD, INSURANCE] = amountsArg
  ? parseAmounts(amountsArg)
  : [1_000_000n, 15_000n, 1_000n];
// Keypairs are read only after every argument is valid.
// The deployer plays the merchant and also holds the admin / arbiter / operator roles on devnet.
const merchant = await loadSigner(`${homedir()}/.config/solana/deployer.json`);
const user =
  process.argv[2] === '-' ? await generateKeyPairSigner() : await loadSigner(process.argv[2]);

// Everything a transaction will touch, printed before anything is simulated or sent.
console.log(
  [
    `cluster: devnet (${RPC_URL})`,
    `program: ${KALEA_ESCROW_PROGRAM_ADDRESS}`,
    `mint: ${MINT} (USDC, 6 decimals)`,
    `merchant (fee payer): ${merchant.address}`,
    `end user: ${user.address}${process.argv[2] === '-' ? ' (throwaway)' : ''}`,
    `flows: ${flows.join(' ')}`,
    `amounts per order (base units): recipient ${RECIPIENT_AMOUNT}, reward ${REWARD}, ` +
      `insurance ${INSURANCE}, locked ${RECIPIENT_AMOUNT + REWARD + INSURANCE}`,
    `quote expires: ${expiresArg ?? 'not given'}`,
    `mode: ${SEND ? 'SEND to devnet' : 'simulate the first lock only, send nothing (add --send to submit)'}`,
  ].join('\n'),
);

const ata = async (owner) =>
  (
    await getProgramDerivedAddress({
      programAddress: ATA_PROGRAM,
      seeds: [enc.encode(owner), enc.encode(TOKEN_PROGRAM), enc.encode(MINT)],
    })
  )[0];
const tokenOf = {
  [merchant.address]: await ata(merchant.address),
  [user.address]: await ata(user.address),
};

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function run(label, ix) {
  const { value: blockhash } = await rpc.getLatestBlockhash().send();
  const tx = await signTransactionMessageWithSigners(
    pipe(
      createTransactionMessage({ version: 0 }),
      (m) => setTransactionMessageFeePayerSigner(merchant, m),
      (m) => setTransactionMessageLifetimeUsingBlockhash(blockhash, m),
      (m) => appendTransactionMessageInstruction(ix, m),
    ),
  );
  const sim = await rpc
    .simulateTransaction(getBase64EncodedWireTransaction(tx), {
      encoding: 'base64',
      commitment: 'confirmed',
    })
    .send();
  if (sim.value.err) {
    console.error(`${label} simulation failed`, sim.value.err, '\n' + sim.value.logs?.join('\n'));
    process.exit(1);
  }
  if (SIMULATE) {
    console.log(`  ${label} simulated OK (${sim.value.unitsConsumed} CU), not sent`);
    process.exit(0);
  }
  await send(tx, { commitment: 'confirmed' });
  const sig = getSignatureFromTransaction(tx);
  console.log(`  ${label}: ${sig}`);
  return sig;
}

// Creates an order; returns the addresses later instructions need.
async function lock({ depositor, recipient, paymentTimeout = 3600n }) {
  checkQuote();
  const externalRef = randomBytes(32);
  const [order] = await findOrderPda({ depositor: depositor.address, externalRef });
  console.log(`  order: ${order}`);
  await run(
    'lock',
    await getLockInstructionAsync({
      depositor,
      mint: MINT,
      order,
      depositorToken: tokenOf[depositor.address],
      recipient: recipient.address,
      merchant: merchant.address, // the merchant is always one of the two parties
      recipientAmount: RECIPIENT_AMOUNT,
      reward: REWARD,
      insurance: INSURANCE,
      paymentTimeout,
      confirmationTimeout: 3600n,
      externalRef,
    }),
  );
  return { order, depositor, recipient };
}

const markPaid = (o) =>
  run(
    'mark_paid',
    getMarkPaidInstruction({
      recipient: o.recipient,
      order: o.order,
      evidence: createHash('sha256').update(`receipt ${o.order}`).digest(),
    }),
  );

const dispute = (o, caller) => run('dispute', getDisputeInstruction({ caller, order: o.order }));

const RELEASES = {
  release: getReleaseInstructionAsync,
  resolve_release: getResolveReleaseInstructionAsync,
};
const releaseIx = async (name, o, caller) =>
  run(
    name,
    await RELEASES[name]({
      caller,
      mint: MINT,
      order: o.order,
      depositor: o.depositor.address,
      recipientToken: tokenOf[o.recipient.address],
      rewardVault: REWARD_VAULT,
      insuranceFund: INSURANCE_FUND,
    }),
  );

const REFUNDS = {
  cancel: getCancelInstructionAsync,
  expire: getExpireInstructionAsync,
  resolve_refund: getResolveRefundInstructionAsync,
};
const refundIx = async (name, o, caller) =>
  run(
    name,
    await REFUNDS[name]({
      caller,
      mint: MINT,
      order: o.order,
      depositor: o.depositor.address,
      depositorToken: tokenOf[o.depositor.address],
    }),
  );

const FLOWS = {
  // The merchant sells USDC: the merchant locks, the user sends fiat and marks it, the merchant releases.
  buy: async () => {
    const o = await lock({ depositor: merchant, recipient: user });
    await markPaid(o);
    await releaseIx('release', o, merchant);
  },
  // The user sells USDC: the user locks, the merchant sends fiat and marks it, the user releases.
  sell: async () => {
    const o = await lock({ depositor: user, recipient: merchant });
    await markPaid(o);
    await releaseIx('release', o, user);
  },
  // Buy order cancelled by the counterparty before any fiat is sent.
  cancel: async () => {
    const o = await lock({ depositor: merchant, recipient: user });
    await refundIx('cancel', o, user);
  },
  // Buy order with the minimum 60 s payment timeout; after it, anyone can return the funds.
  expire: async () => {
    const o = await lock({ depositor: merchant, recipient: user, paymentTimeout: 60n });
    console.log('  waiting 75 s for the payment deadline...');
    await sleep(75_000);
    await refundIx('expire', o, user);
  },
  // Fiat marked sent, the user disputes, the arbiter releases to the recipient.
  'dispute-release': async () => {
    const o = await lock({ depositor: merchant, recipient: user });
    await markPaid(o);
    await dispute(o, user);
    await releaseIx('resolve_release', o, merchant);
  },
  // Fiat marked sent, the merchant disputes, the arbiter refunds the depositor.
  'dispute-refund': async () => {
    const o = await lock({ depositor: merchant, recipient: user });
    await markPaid(o);
    await dispute(o, merchant);
    await refundIx('resolve_refund', o, merchant);
  },
};

for (const f of flows) {
  if (!FLOWS[f]) throw new Error(`unknown flow: ${f}`);
  console.log(`== ${f}`);
  await FLOWS[f]();
}
