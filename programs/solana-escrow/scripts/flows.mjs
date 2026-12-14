// Devnet lifecycle flows for kalea-escrow. Usage: node flows.mjs <user-keypair.json> <flow...>
// Flows: buy, sell, cancel, expire, dispute-release, dispute-refund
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

const rpc = createSolanaRpc('https://api.devnet.solana.com');
const rpcSubscriptions = createSolanaRpcSubscriptions('wss://api.devnet.solana.com');
const send = sendAndConfirmTransactionFactory({ rpc, rpcSubscriptions });
const enc = getAddressEncoder();

const loadSigner = async (p) =>
  createKeyPairSignerFromBytes(new Uint8Array(JSON.parse(readFileSync(p, 'utf8'))));
// The deployer plays the merchant and also holds the admin / arbiter / operator roles on devnet.
const merchant = await loadSigner(`${homedir()}/.config/solana/deployer.json`);
const user = await loadSigner(process.argv[2]);
const flows = process.argv.slice(3);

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

// 1 USDC to the recipient, 1.5% merchant reward, 0.1% insurance (6 decimals).
const RECIPIENT_AMOUNT = 1_000_000n,
  REWARD = 15_000n,
  INSURANCE = 1_000n;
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
  await send(tx, { commitment: 'confirmed' });
  const sig = getSignatureFromTransaction(tx);
  console.log(`  ${label}: ${sig}`);
  return sig;
}

// Creates an order; returns the addresses later instructions need.
async function lock({ depositor, recipient, paymentTimeout = 3600n }) {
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
