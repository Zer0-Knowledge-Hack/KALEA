/**
 * What the testnet demos share, exported as `@kalea/chain-stellar/demo`. Not for production code: every key is
 * generated here, funded by Friendbot and kept in memory only, so callers see addresses and never a secret.
 */
import { randomBytes } from 'node:crypto';
import { inspect } from 'node:util';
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
import { lockCall, markPaidCall, releaseCall, type LockTerms } from '../escrow-calls';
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
export const ESCROW = 'CCR73MFQ7LAKWAGYZZAD3L72XZSODDOTI7AB6YV7BMTOCMVAQO5434OH';
export const RPC_URL = REFLECTOR_TESTNET.rpcUrl;
const USDC = new Asset('USDC', 'GBBD47IF6LWK7P7MDEVSCWR7DPUWV3NY3DTQEVFL4NAT4AQH3ZLLFLA5');
const DECIMALS = 7;
const EXPLORER = 'https://stellar.expert/explorer/testnet';
/** How long a signed authorization can be submitted: 60 seconds, at 5 seconds per ledger. */
const AUTH_LEDGERS = 12;

const server = new rpc.Server(RPC_URL, { timeout: 10_000 });
const testnet = { server, networkPassphrase: Networks.TESTNET, pollIntervalMs: 2_000 };
export const retry = <T>(request: () => Promise<T>) => retryAfter(request, 2_000, 10);

/** Keys are never printed on purpose; this also covers the text of an unexpected error. */
export const withoutSeeds = (text: string) =>
  text.replace(/\bS[A-Z2-7]{55}\b/g, '[secret removed]');
/** Exact decimal text, never in exponent form. */
export const usdc = (units: bigint) => {
  const digits = String(units).padStart(DECIMALS + 1, '0');
  return `${digits.slice(0, -DECIMALS)}.${digits.slice(-DECIMALS)}`.replace(/\.?0+$/, '');
};
export const print = (text: string) => console.log(withoutSeeds(text));
export const txLink = (hash: string) => `${EXPLORER}/tx/${hash}`;
export const contractLink = (contractId: string) => `${EXPLORER}/contract/${contractId}`;

/** The text of anything thrown: the Stellar SDK throws a JSON-RPC error as a plain `{ code, message }`. */
function messageOf(thrown: unknown): string {
  if (thrown instanceof Error) return thrown.message;
  if (typeof thrown !== 'object' || thrown === null) return String(thrown);
  const { code, message } = thrown as { code?: unknown; message?: unknown };
  if (typeof message !== 'string') return inspect(thrown);
  return code === undefined ? message : `${message} (code ${String(code)})`;
}

/** The message of an error, and one line for each of its causes. */
function describeError(error: unknown): string {
  const seen = new Set<unknown>();
  const messages: string[] = [];
  for (let next = error; next !== undefined && !seen.has(next);) {
    seen.add(next);
    messages.push(messageOf(next));
    next = next instanceof Error ? next.cause : undefined;
  }
  return messages.join('\n  Cause: ');
}

/** Runs a demo command: an error ends it with a readable message, its causes and a failed exit code. */
export function runDemo(main: () => Promise<unknown>): void {
  main().catch((error: unknown) => {
    console.error(withoutSeeds(`\nThe demo stopped: ${describeError(error)}`));
    process.exitCode = 1;
  });
}

/** The BRL price from the Reflector oracles on Stellar, which need no API key. */
export async function referenceBrl() {
  let failure: unknown;
  const reader = createReflectorReader({
    ...REFLECTOR_TESTNET,
    lastPrice: sorobanLastPrice(REFLECTOR_TESTNET),
    timeoutMs: 10_000,
    ttlMs: 0,
    onError: (error) => (failure = error),
  });
  return retry(async () => {
    failure = undefined;
    const rate = await reader.get('BRL');
    if (failure) throw new Error('Could not reach the Reflector oracles: check the connection.');
    if (!rate) throw new Error('Reflector has no recent BRL price: try again in a few minutes.');
    return rate;
  });
}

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

/** The depositor signs the arbiter and payout accounts, so the lock names the ones in use. */
async function configuredAccounts(escrow: string, source: string) {
  const read = await buildTransaction(testnet, source, [new Contract(escrow).call('get_config')]);
  const simulation = await retry(() => server.simulateTransaction(read));
  if (!rpc.Api.isSimulationSuccess(simulation) || !simulation.result)
    throw new Error('Could not read the escrow configuration');
  const config = scValToNative(simulation.result.retval);
  return {
    arbiter: config.arbiter as string,
    rewardVault: config.reward_vault as string,
    insuranceFund: config.insurance_fund as string,
  };
}

/** The lock of a buy: the escrow configuration completes the terms. */
export type DemoLock = Omit<LockTerms, 'arbiter' | 'rewardVault' | 'insuranceFund'>;

/** The two sides of one buy order. Both sign their own calls, and a third account pays the fees. */
export interface BuyParties {
  merchant: string;
  user: string;
  lock(terms: DemoLock): Promise<{ hash: string; id: bigint }>;
  markPaid(id: bigint): Promise<{ hash: string }>;
  release(id: bigint): Promise<{ hash: string }>;
  /** USDC the user holds, in base units. */
  userBalance(): Promise<bigint>;
}

/** Creates throwaway accounts: a merchant that holds `merchantUsdc`, a user without USDC and a fee sponsor. */
export async function createBuyParties(escrow: string, merchantUsdc: bigint): Promise<BuyParties> {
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
        destAmount: usdc(merchantUsdc),
      }),
    ]),
  ]);
  return {
    merchant: merchant.publicKey(),
    user: user.publicKey(),
    async lock(terms) {
      const config = await configuredAccounts(escrow, sponsor.publicKey());
      const sent = await sponsored(lockCall(escrow, { ...terms, ...config }), merchant, sponsor);
      return { hash: sent.hash, id: scValToNative(sent.returnValue!) as bigint };
    },
    markPaid: (id) => sponsored(markPaidCall(escrow, id, randomBytes(32)), user, sponsor),
    release: (id) => sponsored(releaseCall(escrow, id), merchant, sponsor),
    async userBalance() {
      // The SDK reports a failed connection as a missing trustline, so its error would mislead here.
      const balance = await retry(() => server.getAssetBalance(user.publicKey(), USDC)).catch(
        () => {
          throw new Error("The order is released, but the user's balance could not be read back.");
        },
      );
      return BigInt(balance.balanceEntry?.amount ?? 0);
    },
  };
}

/** A watcher position after every event so far, so that a demo reads only what happens from now on. */
export async function currentCursor(): Promise<string> {
  const { sequence } = await retry(() => server.getLatestLedger());
  return `${String((BigInt(sequence + 1) << 32n) - 1n).padStart(19, '0')}-4294967295`;
}
