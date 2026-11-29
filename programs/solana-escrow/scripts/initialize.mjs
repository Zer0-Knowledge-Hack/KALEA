// Calls kalea-escrow `initialize` on devnet. Usage: node initialize.mjs [--send]
import { readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { homedir } from 'node:os';
import {
  address,
  AccountRole,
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

const PROGRAM_ID = address('EENC3ZjZmVkcCFAXPAaiByTsW5bTeeq1MtTji6E85Zvu');
const MINT = address('4zMMC9srt5Ri5X14GAgXhaHii3GnPAEERYPJgZJDncDU');
const REWARD_VAULT = address('HqHjJ1U7q2CEE31DPKw74NmUh9GipT2YBRDaHVP2QyJL');
const INSURANCE_FUND = address('B9ZYxhBiS1GsbgVCZSfb9KCvvDJbrGRUSrEs6LRfGhfD');
const LOADER = address('BPFLoaderUpgradeab1e11111111111111111111111');
const SYSTEM = address('11111111111111111111111111111111');

const rpc = createSolanaRpc('https://api.devnet.solana.com');
const rpcSubs = createSolanaRpcSubscriptions('wss://api.devnet.solana.com');
const enc = getAddressEncoder();

const keyBytes = new Uint8Array(
  JSON.parse(readFileSync(`${homedir()}/.config/solana/deployer.json`, 'utf8')),
);
const admin = await createKeyPairSignerFromBytes(keyBytes);
// Demo roles: arbiter and operator are the admin; rotate later with `set_roles`.
const arbiter = admin.address;
const operator = admin.address;

const [config] = await getProgramDerivedAddress({ programAddress: PROGRAM_ID, seeds: ['config'] });
const [programData] = await getProgramDerivedAddress({
  programAddress: LOADER,
  seeds: [enc.encode(PROGRAM_ID)],
});

const disc = createHash('sha256').update('global:initialize').digest().subarray(0, 8);
const data = new Uint8Array([...disc, ...enc.encode(arbiter), ...enc.encode(operator)]);

const ix = {
  programAddress: PROGRAM_ID,
  accounts: [
    { address: admin.address, role: AccountRole.WRITABLE_SIGNER, signer: admin },
    { address: config, role: AccountRole.WRITABLE },
    { address: MINT, role: AccountRole.READONLY },
    { address: REWARD_VAULT, role: AccountRole.READONLY },
    { address: INSURANCE_FUND, role: AccountRole.READONLY },
    { address: PROGRAM_ID, role: AccountRole.READONLY },
    { address: programData, role: AccountRole.READONLY },
    { address: SYSTEM, role: AccountRole.READONLY },
  ],
  data,
};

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
