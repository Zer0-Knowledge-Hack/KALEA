// Calls kalea-escrow `initialize` on devnet. Usage: node initialize.mjs [--send]
import { readFileSync } from 'node:fs';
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
  findConfigPda,
  getInitializeInstructionAsync,
  KALEA_ESCROW_PROGRAM_ADDRESS,
} from '@kalea/escrow-solana-client';

const MINT = address('4zMMC9srt5Ri5X14GAgXhaHii3GnPAEERYPJgZJDncDU');
const REWARD_VAULT = address('HqHjJ1U7q2CEE31DPKw74NmUh9GipT2YBRDaHVP2QyJL');
const INSURANCE_FUND = address('B9ZYxhBiS1GsbgVCZSfb9KCvvDJbrGRUSrEs6LRfGhfD');
const LOADER = address('BPFLoaderUpgradeab1e11111111111111111111111');

const rpc = createSolanaRpc('https://api.devnet.solana.com');
const rpcSubs = createSolanaRpcSubscriptions('wss://api.devnet.solana.com');

const keyBytes = new Uint8Array(
  JSON.parse(readFileSync(`${homedir()}/.config/solana/deployer.json`, 'utf8')),
);
const admin = await createKeyPairSignerFromBytes(keyBytes);
// Demo roles: arbiter and operator are the admin; rotate later with `set_roles`.
const arbiter = admin.address;
const operator = admin.address;

const [config] = await findConfigPda();
// The upgradeable loader's ProgramData account, which proves `admin` is the upgrade authority.
const [programData] = await getProgramDerivedAddress({
  programAddress: LOADER,
  seeds: [getAddressEncoder().encode(KALEA_ESCROW_PROGRAM_ADDRESS)],
});

const ix = await getInitializeInstructionAsync({
  admin,
  mint: MINT,
  rewardVault: REWARD_VAULT,
  insuranceFund: INSURANCE_FUND,
  programData,
  arbiter,
  operator,
});

console.log({ admin: admin.address, config, programData, arbiter, operator });

const { value: blockhash } = await rpc.getLatestBlockhash().send();
const msg = pipe(
  createTransactionMessage({ version: 0 }),
  (m) => setTransactionMessageFeePayerSigner(admin, m),
  (m) => setTransactionMessageLifetimeUsingBlockhash(blockhash, m),
  (m) => appendTransactionMessageInstruction(ix, m),
);
const tx = await signTransactionMessageWithSigners(msg);

const sim = await rpc
  .simulateTransaction(getBase64EncodedWireTransaction(tx), {
    encoding: 'base64',
    commitment: 'confirmed',
  })
  .send();
console.log('simulation err:', sim.value.err);
console.log(sim.value.logs?.join('\n'));
if (sim.value.err || !process.argv.includes('--send')) process.exit(sim.value.err ? 1 : 0);

await sendAndConfirmTransactionFactory({ rpc, rpcSubscriptions: rpcSubs })(tx, {
  commitment: 'confirmed',
});
console.log('signature:', getSignatureFromTransaction(tx));
