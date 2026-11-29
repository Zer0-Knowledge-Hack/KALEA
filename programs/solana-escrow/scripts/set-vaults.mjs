// Points the escrow config at dedicated reward / insurance token accounts. Usage: node set-vaults.mjs <reward> <insurance>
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
const [reward, insurance] = process.argv.slice(2).map(address);

const rpc = createSolanaRpc('https://api.devnet.solana.com');
const rpcSubscriptions = createSolanaRpcSubscriptions('wss://api.devnet.solana.com');
const admin = await createKeyPairSignerFromBytes(
  new Uint8Array(JSON.parse(readFileSync(`${homedir()}/.config/solana/deployer.json`, 'utf8'))),
);
const [config] = await getProgramDerivedAddress({ programAddress: PROGRAM_ID, seeds: ['config'] });

const ix = {
  programAddress: PROGRAM_ID,
  accounts: [
    { address: admin.address, role: AccountRole.READONLY_SIGNER, signer: admin },
    { address: config, role: AccountRole.WRITABLE },
    { address: MINT, role: AccountRole.READONLY },
    { address: reward, role: AccountRole.READONLY },
    { address: insurance, role: AccountRole.READONLY },
  ],
  data: new Uint8Array(createHash('sha256').update('global:set_vaults').digest().subarray(0, 8)),
};

const { value: blockhash } = await rpc.getLatestBlockhash().send();
const tx = await signTransactionMessageWithSigners(
  pipe(
    createTransactionMessage({ version: 0 }),
    (m) => setTransactionMessageFeePayerSigner(admin, m),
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
  console.error('simulation failed', sim.value.err, '\n' + sim.value.logs?.join('\n'));
  process.exit(1);
}
await sendAndConfirmTransactionFactory({ rpc, rpcSubscriptions })(tx, { commitment: 'confirmed' });
console.log('set_vaults:', getSignatureFromTransaction(tx));
