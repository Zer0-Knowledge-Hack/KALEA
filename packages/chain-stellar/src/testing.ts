/** Test support, exported as `@kalea/chain-stellar/testing`. Not for production code. */
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { Networks, TransactionBuilder, scValToNative, type Operation } from '@stellar/stellar-sdk';
// Raw RPC answers of the testnet escrow recorded in contracts/stellar/deployments/testnet.md, captured 2026-12-26.
import recorded from './fixtures/testnet-escrow.json';

const position = (ledger: number) => `${String(BigInt(ledger) << 32n).padStart(19, '0')}`;
/** The cursor the RPC answers once it has read everything up to and including `ledger`. */
export const endOf = (ledger: number) =>
  `${String((BigInt(ledger + 1) << 32n) - 1n).padStart(19, '0')}-4294967295`;
export const LATEST = recorded.events.at(-1)!.ledger + 100;

/** An RPC server that answers from the recorded data, so the real SDK does the parsing. */
export async function recordedTestnetRpc(overrides: { oldestLedger?: number } = {}) {
  const state = {
    events: recorded.events,
    oldestLedger: overrides.oldestLedger ?? recorded.events[0]!.ledger - 100,
    orders: recorded.orders as Record<string, string | null>,
    failNext: 0,
    pageSize: 100,
    /** The answers to `getLedgerEntries`: entry by key, both as base64 XDR. */
    ledgerEntries: {} as Record<string, string>,
  };
  const answer = (method: string, params: any) => {
    const history = { latestLedger: LATEST, oldestLedger: state.oldestLedger };
    if (method === 'getHealth') return { result: { status: 'healthy', ...history } };
    if (method === 'getEvents') {
      const { cursor } = params.pagination;
      const limit = Math.min(params.pagination.limit, state.pageSize);
      const start = cursor ? Number(BigInt(cursor.split('-')[0]) >> 32n) : params.startLedger;
      if (start < state.oldestLedger || start > LATEST)
        return { error: { code: -32600, message: 'startLedger must be within the ledger range' } };
      const from = cursor ?? position(start);
      const events = state.events.filter((e) => e.id > from).slice(0, limit);
      const next = events.length === limit ? events.at(-1)!.id : endOf(LATEST);
      return { result: { events, cursor: next, ...history } };
    }
    if (method === 'simulateTransaction') {
      const tx = TransactionBuilder.fromXDR(params.transaction, Networks.TESTNET);
      const { func } = tx.operations[0] as Operation.InvokeHostFunction;
      const call = (func as any).invokeContract;
      const args = typeof call === 'function' ? call.call(func).args() : call.args;
      const xdr = state.orders[String(scValToNative(args[0]))];
      if (!xdr)
        return { result: { error: 'HostError: Error(Contract, #5)', events: [], ...history } };
      return {
        result: {
          transactionData: '',
          minResourceFee: '1',
          results: [{ auth: [], xdr }],
          ...history,
        },
      };
    }
    if (method === 'getLedgerEntries') {
      const entries = (params.keys as string[])
        .filter((key) => state.ledgerEntries[key])
        .map((key) => ({ key, xdr: state.ledgerEntries[key], lastModifiedLedgerSeq: 1 }));
      return { result: { entries, ...history } };
    }
    throw new Error(`Unexpected ${method}`);
  };
  const server: Server = createServer((req, res) => {
    let body = '';
    req.on('data', (chunk) => (body += chunk));
    req.on('end', () => {
      if (state.failNext > 0) {
        state.failNext--;
        res.writeHead(503).end();
        return;
      }
      const { id, method, params } = JSON.parse(body);
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ jsonrpc: '2.0', id, ...answer(method, params) }));
    });
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  return {
    state,
    contractId: recorded.contractId,
    url: `http://127.0.0.1:${(server.address() as AddressInfo).port}`,
    close: () => new Promise((resolve) => server.close(resolve)),
  };
}
