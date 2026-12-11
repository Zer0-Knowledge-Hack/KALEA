// Reads the escrow config and, optionally, orders from devnet. Sends nothing.
// Usage: [RPC_URL=...] node read.mjs [order-address...]
import { address, createSolanaRpc } from '@solana/kit';
import { fetchConfig, fetchOrder, findConfigPda, Status } from '@kalea/escrow-solana-client';

const rpc = createSolanaRpc(process.env.RPC_URL ?? 'https://api.devnet.solana.com');
const show = (data) =>
  JSON.stringify(
    data,
    (_, v) =>
      typeof v === 'bigint'
        ? v.toString()
        : v instanceof Uint8Array
          ? Buffer.from(v).toString('hex')
          : v,
    2,
  );

const [configAddress] = await findConfigPda();
const config = await fetchConfig(rpc, configAddress);
console.log(`config ${configAddress}\n${show(config.data)}`);

for (const arg of process.argv.slice(2)) {
  const order = await fetchOrder(rpc, address(arg));
  console.log(`order ${arg} (${Status[order.data.status]})\n${show(order.data)}`);
}
