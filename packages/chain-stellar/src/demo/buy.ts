import { randomBytes } from 'node:crypto';
import { pathToFileURL } from 'node:url';
import {
  Account,
  Address,
  Asset,
  BASE_FEE,
  Contract,
  Horizon,
  Keypair,
  Networks,
  Operation,
  TransactionBuilder,
  authorizeEntry,
  nativeToScVal,
  rpc,
  scValToNative,
  xdr,
} from '@stellar/stellar-sdk';

/** Deployed Kalea testnet contracts and assets (see `contracts/stellar/deployments/testnet.md`). */
export const STELLAR_DEMO_CONFIG = {
  rpcUrl: 'https://soroban-testnet.stellar.org',
  horizonUrl: 'https://horizon-testnet.stellar.org',
  friendbotUrl: 'https://friendbot.stellar.org',
  networkPassphrase: Networks.TESTNET,
  escrowContractId: 'CBPQB6FNP3MB7ISLCXNOVBRVPWHSLEDZPDTCE7ON377KEPPJ2MVQNPZP',
  usdcContractId: 'CBIELTK6YBZJU5UP2WWQEUCYKLPU6AUNZ2BQ4WWFEIE3USCIHMXQDAMA',
  usdcCode: 'USDC',
  usdcIssuer: 'GBBD47IF6LWK7P7MDEVSCWR7DPUWV3NY3DTQEVFL4NAT4AQH3ZLLFLA5',
  reflectorFxOracle: 'CCSSOHTBL3LEWUCBBEB5NJFC2OKFRC74OWEIJIZLRJBGAAU4VMU5NV4W',
  reflectorCryptoOracle: 'CCYOZJCOPG34LLQQ7N24YXBM7LL62R7ONMZ3G6WZAAYPB5OYKOMJRN63',
  reflectorDecimals: 14,
  usdcDecimals: 7,
  /** Contract `MIN_RECIPIENT_AMOUNT` (1.0000000 USDC). Keeps testnet SDEX liquidity needs small. */
  defaultRecipientAmount: 10_000_000n,
  rewardBps: 150n,
  insuranceBps: 10n,
  paymentTimeoutSecs: 3600n,
  confirmationTimeoutSecs: 3600n,
  fiatCurrency: 'BRL',
} as const;

const MIN_RECIPIENT_AMOUNT = 10_000_000n;
const MAX_REWARD_BPS = 300n;
const MAX_INSURANCE_BPS = 50n;
const BPS_DENOMINATOR = 10_000n;
const SECRET_SEED_PATTERN = /\bS[A-Z2-7]{55}\b/;

export interface BuySplit {
  recipientAmount: bigint;
  reward: bigint;
  insurance: bigint;
  totalLocked: bigint;
}

/** Computes the exact 3-way escrow split in 7-decimal USDC stroops. */
export function computeBuySplit(
  recipientAmount: bigint,
  rewardBps: bigint = STELLAR_DEMO_CONFIG.rewardBps,
  insuranceBps: bigint = STELLAR_DEMO_CONFIG.insuranceBps,
): BuySplit {
  if (recipientAmount < MIN_RECIPIENT_AMOUNT) {
    throw new RangeError(
      `Recipient amount must be at least ${MIN_RECIPIENT_AMOUNT} stroops (1 USDC)`,
    );
  }
  if (rewardBps < 0n || rewardBps > MAX_REWARD_BPS) {
    throw new RangeError(`Reward bps must be between 0 and ${MAX_REWARD_BPS}`);
  }
  if (insuranceBps < 0n || insuranceBps > MAX_INSURANCE_BPS) {
    throw new RangeError(`Insurance bps must be between 0 and ${MAX_INSURANCE_BPS}`);
  }
  const reward = (recipientAmount * rewardBps) / BPS_DENOMINATOR;
  const insurance = (recipientAmount * insuranceBps) / BPS_DENOMINATOR;
  return {
    recipientAmount,
    reward,
    insurance,
    totalLocked: recipientAmount + reward + insurance,
  };
}

/**
 * Converts two USD-quoted Reflector oracle readings (fiat/USD and USDC/USD) into
 * local currency units per 1 USDC.
 */
export function computeReflectorRate(fiatUsdPrice: bigint, usdcUsdPrice: bigint): number {
  if (fiatUsdPrice <= 0n || usdcUsdPrice <= 0n) {
    throw new RangeError('Reflector oracle prices must be positive');
  }
  const rate = Number(usdcUsdPrice) / Number(fiatUsdPrice);
  if (!Number.isFinite(rate) || rate <= 0) {
    throw new RangeError('Computed Reflector rate is invalid');
  }
  return rate;
}

/** Formats 7-decimal stroops as a fixed decimal string (e.g. `10160000n` -> `"1.0160000"`). */
export function formatStroops(
  units: bigint,
  decimals: number = STELLAR_DEMO_CONFIG.usdcDecimals,
): string {
  const negative = units < 0n;
  const abs = negative ? -units : units;
  const scale = 10n ** BigInt(decimals);
  const whole = abs / scale;
  const frac = (abs % scale).toString().padStart(decimals, '0');
  return `${negative ? '-' : ''}${whole}.${frac}`;
}

/** Throws if a string contains anything shaped like a Stellar secret seed (`S...`). */
export function assertNoSecretLeak(text: string): string {
  if (SECRET_SEED_PATTERN.test(text)) {
    throw new Error('Refusing to emit text containing a Stellar secret seed');
  }
  return text;
}

/** Verifies the on-chain order is `Released` and the user holds the exact expected USDC balance. */
export function assertOrderSettled(
  order: { status: string; recipientAmount: bigint },
  userUsdcBalance: bigint,
  expectedRecipientAmount: bigint,
): void {
  if (order.status !== 'Released') {
    throw new Error(`Expected on-chain order status "Released", got "${order.status}"`);
  }
  if (order.recipientAmount !== expectedRecipientAmount) {
    throw new Error(
      `Expected order recipient_amount ${expectedRecipientAmount}, got ${order.recipientAmount}`,
    );
  }
  if (userUsdcBalance !== expectedRecipientAmount) {
    throw new Error(
      `Expected user USDC balance ${formatStroops(expectedRecipientAmount)} (${expectedRecipientAmount}), ` +
        `got ${formatStroops(userUsdcBalance)} (${userUsdcBalance})`,
    );
  }
}

/** Builds an explicit error when testnet SDEX cannot supply Circle testnet USDC. */
export function formatSdexLiquidityError(neededUsdc: bigint, detail?: string): Error {
  const suffix = detail ? ` (${detail})` : '';
  return new Error(
    `Insufficient Stellar testnet SDEX liquidity to acquire ${formatStroops(neededUsdc)} ` +
      `Circle testnet USDC (issuer ${STELLAR_DEMO_CONFIG.usdcIssuer})${suffix}. ` +
      `This demo will not ask for keys or fall back to an unrelated issuer. ` +
      `Retry later when testnet SDEX offers XLM -> USDC liquidity.`,
  );
}

function log(line: string): void {
  console.log(assertNoSecretLeak(line));
}

function extractStatusName(value: unknown): string {
  if (typeof value === 'string') return value;
  if (Array.isArray(value) && value.length > 0) return String(value[0]);
  return String(value);
}

function authEntryAddress(entry: xdr.SorobanAuthorizationEntry): string | null {
  const creds = entry.credentials;
  if (creds.type === 'sorobanCredentialsAddress') {
    return Address.fromScAddress(creds.address.address).toString();
  }
  if (creds.type === 'sorobanCredentialsAddressV2') {
    return Address.fromScAddress(creds.addressV2.address).toString();
  }
  return null;
}

async function fundWithFriendbot(publicKey: string): Promise<void> {
  const url = `${STELLAR_DEMO_CONFIG.friendbotUrl}?addr=${encodeURIComponent(publicKey)}`;
  const res = await fetch(url);
  if (!res.ok) {
    const body = await res.text();
    throw new Error(`Friendbot failed for ${publicKey}: HTTP ${res.status} ${body}`);
  }
}

async function sendHorizonTx(
  horizon: Horizon.Server,
  sponsor: Keypair,
  opSigners: Keypair[],
  operations: xdr.Operation[],
): Promise<string> {
  const account = await horizon.loadAccount(sponsor.publicKey());
  const builder = new TransactionBuilder(account, {
    fee: BASE_FEE,
    networkPassphrase: STELLAR_DEMO_CONFIG.networkPassphrase,
  });
  for (const op of operations) builder.addOperation(op);
  const tx = builder.setTimeout(60).build();
  tx.sign(sponsor, ...opSigners);
  const result = await horizon.submitTransaction(tx);
  return result.hash;
}

async function addUsdcTrustlines(
  horizon: Horizon.Server,
  sponsor: Keypair,
  usdcAsset: Asset,
  accounts: Keypair[],
): Promise<void> {
  for (const account of accounts) {
    await sendHorizonTx(
      horizon,
      sponsor,
      [account],
      [Operation.changeTrust({ asset: usdcAsset, source: account.publicKey() })],
    );
  }
}

async function acquireCircleUsdcViaSdex(
  horizon: Horizon.Server,
  sponsor: Keypair,
  merchant: Keypair,
  usdcAsset: Asset,
  neededUsdc: bigint,
): Promise<string> {
  const destAmount = formatStroops(neededUsdc);
  let records: Horizon.ServerApi.PaymentPathRecord[];
  try {
    const paths = await horizon.strictReceivePaths([Asset.native()], usdcAsset, destAmount).call();
    records = paths.records;
  } catch (error) {
    const msg = error instanceof Error ? error.message : String(error);
    throw formatSdexLiquidityError(neededUsdc, msg);
  }

  const best = records[0];
  if (!best) {
    throw formatSdexLiquidityError(neededUsdc, 'no XLM -> USDC path returned by Horizon');
  }

  // Allow 10% slippage for testnet order-book depth.
  const maxXlm = (Number(best.source_amount) * 1.1).toFixed(7);
  const path = best.path.map((hop) =>
    hop.asset_type === 'native'
      ? Asset.native()
      : new Asset(hop.asset_code ?? '', hop.asset_issuer ?? ''),
  );

  try {
    return await sendHorizonTx(
      horizon,
      sponsor,
      [merchant],
      [
        Operation.pathPaymentStrictReceive({
          sendAsset: Asset.native(),
          sendMax: maxXlm,
          destination: merchant.publicKey(),
          destAsset: usdcAsset,
          destAmount,
          path,
          source: merchant.publicKey(),
        }),
      ],
    );
  } catch (error) {
    const msg = error instanceof Error ? error.message : String(error);
    throw formatSdexLiquidityError(neededUsdc, msg);
  }
}

async function readReflectorLastPrice(
  rpcServer: rpc.Server,
  oracleId: string,
  symbol: string,
): Promise<{ price: bigint; timestamp: number }> {
  const source = new Account(Keypair.random().publicKey(), '0');
  const asset = xdr.ScVal.scvVec([xdr.ScVal.scvSymbol('Other'), xdr.ScVal.scvSymbol(symbol)]);
  const tx = new TransactionBuilder(source, {
    fee: BASE_FEE,
    networkPassphrase: STELLAR_DEMO_CONFIG.networkPassphrase,
  })
    .addOperation(new Contract(oracleId).call('lastprice', asset))
    .setTimeout(30)
    .build();
  const sim = await rpcServer.simulateTransaction(tx);
  if (rpc.Api.isSimulationError(sim)) {
    throw new Error(`Reflector ${symbol} simulation failed: ${sim.error}`);
  }
  const decoded = sim.result?.retval
    ? (scValToNative(sim.result.retval) as { price?: unknown; timestamp?: unknown } | null)
    : null;
  if (!decoded || typeof decoded.price !== 'bigint' || typeof decoded.timestamp !== 'bigint') {
    throw new Error(`Reflector returned no price for ${symbol}`);
  }
  return { price: decoded.price, timestamp: Number(decoded.timestamp) };
}

async function simulateRead<T>(
  rpcServer: rpc.Server,
  contractId: string,
  method: string,
  args: xdr.ScVal[],
): Promise<T> {
  const source = new Account(Keypair.random().publicKey(), '0');
  const tx = new TransactionBuilder(source, {
    fee: BASE_FEE,
    networkPassphrase: STELLAR_DEMO_CONFIG.networkPassphrase,
  })
    .addOperation(new Contract(contractId).call(method, ...args))
    .setTimeout(30)
    .build();
  const sim = await rpcServer.simulateTransaction(tx);
  if (rpc.Api.isSimulationError(sim)) {
    throw new Error(`${method} simulation failed: ${sim.error}`);
  }
  if (!sim.result?.retval) {
    throw new Error(`${method} returned empty result`);
  }
  return scValToNative(sim.result.retval) as T;
}

async function waitForTx(
  rpcServer: rpc.Server,
  hash: string,
): Promise<rpc.Api.GetSuccessfulTransactionResponse> {
  for (let attempt = 0; attempt < 30; attempt++) {
    const res = await rpcServer.getTransaction(hash);
    if (res.status === rpc.Api.GetTransactionStatus.SUCCESS) {
      return res;
    }
    if (res.status === rpc.Api.GetTransactionStatus.FAILED) {
      throw new Error(`Transaction ${hash} failed on-chain`);
    }
    await new Promise((resolve) => setTimeout(resolve, 1500));
  }
  throw new Error(`Timed out waiting for transaction ${hash}`);
}

/**
 * Submits a Soroban contract call sponsored by `sponsor`:
 * - `sponsor` is the transaction source and pays all network fees.
 * - `authSigners` sign only their Soroban authorization entries.
 */
async function invokeSponsored(
  rpcServer: rpc.Server,
  sponsor: Keypair,
  authSigners: ReadonlyMap<string, Keypair>,
  contractId: string,
  method: string,
  args: xdr.ScVal[],
): Promise<{ hash: string; retval: unknown }> {
  const sponsorAccount = await rpcServer.getAccount(sponsor.publicKey());
  const tx = new TransactionBuilder(sponsorAccount, {
    fee: BASE_FEE,
    networkPassphrase: STELLAR_DEMO_CONFIG.networkPassphrase,
  })
    .addOperation(new Contract(contractId).call(method, ...args))
    .setTimeout(60)
    .build();

  const sim = await rpcServer.simulateTransaction(tx);
  if (rpc.Api.isSimulationError(sim)) {
    throw new Error(`${method} simulation failed: ${sim.error}`);
  }

  const expirationLedger = sim.latestLedger + 100;
  const rawAuth = sim.result?.auth ?? [];
  const signedAuth: xdr.SorobanAuthorizationEntry[] = [];
  for (const entry of rawAuth) {
    const addr = authEntryAddress(entry);
    const signer = addr ? authSigners.get(addr) : undefined;
    if (signer) {
      signedAuth.push(
        await authorizeEntry(
          entry,
          signer,
          expirationLedger,
          STELLAR_DEMO_CONFIG.networkPassphrase,
        ),
      );
    } else {
      signedAuth.push(entry);
    }
  }

  const simWithSignedAuth: rpc.Api.SimulateTransactionSuccessResponse = sim.result
    ? { ...sim, result: { ...sim.result, auth: signedAuth } }
    : sim;
  const assembled = rpc.assembleTransaction(tx, simWithSignedAuth).build();
  assembled.sign(sponsor);

  const sent = await rpcServer.sendTransaction(assembled);
  if (sent.status === 'ERROR') {
    throw new Error(`${method} sendTransaction rejected: ${JSON.stringify(sent.errorResult)}`);
  }

  const confirmed = await waitForTx(rpcServer, sent.hash);
  const retval = confirmed.returnValue ? scValToNative(confirmed.returnValue) : undefined;
  return { hash: sent.hash, retval };
}

async function run(): Promise<void> {
  log('Kalea Stellar Testnet Buy Demo');
  log('==============================');
  log('NOTE: Local Pix payment is simulated. The API does not use the escrow yet.');
  log(`Escrow contract: ${STELLAR_DEMO_CONFIG.escrowContractId}`);
  log(`Circle testnet USDC SAC: ${STELLAR_DEMO_CONFIG.usdcContractId}`);
  log('');

  const sponsor = Keypair.random();
  const merchant = Keypair.random();
  const user = Keypair.random();
  const signers = new Map<string, Keypair>([
    [merchant.publicKey(), merchant],
    [user.publicKey(), user],
  ]);

  log('1. Generated throwaway in-memory keypairs (never written to disk or printed):');
  log(`   sponsor:  ${sponsor.publicKey()}`);
  log(`   merchant: ${merchant.publicKey()}`);
  log(`   user:     ${user.publicKey()}`);

  const horizon = new Horizon.Server(STELLAR_DEMO_CONFIG.horizonUrl);
  const rpcServer = new rpc.Server(STELLAR_DEMO_CONFIG.rpcUrl, { timeout: 15_000 });
  const usdcAsset = new Asset(STELLAR_DEMO_CONFIG.usdcCode, STELLAR_DEMO_CONFIG.usdcIssuer);
  const split = computeBuySplit(STELLAR_DEMO_CONFIG.defaultRecipientAmount);

  log('');
  log('2. Reading BRL/USDC reference rate from Reflector oracles on testnet...');
  const [fiatPoint, usdcPoint] = await Promise.all([
    readReflectorLastPrice(
      rpcServer,
      STELLAR_DEMO_CONFIG.reflectorFxOracle,
      STELLAR_DEMO_CONFIG.fiatCurrency,
    ),
    readReflectorLastPrice(rpcServer, STELLAR_DEMO_CONFIG.reflectorCryptoOracle, 'USDC'),
  ]);
  const midRate = computeReflectorRate(fiatPoint.price, usdcPoint.price);
  const fiatEstimate =
    (Number(split.recipientAmount) / 10 ** STELLAR_DEMO_CONFIG.usdcDecimals) * midRate;
  log(`   Reflector mid-rate: 1 USDC = ${midRate.toFixed(4)} ${STELLAR_DEMO_CONFIG.fiatCurrency}`);
  log(
    `   Order split: ${formatStroops(split.recipientAmount)} user + ` +
      `${formatStroops(split.reward)} reward + ${formatStroops(split.insurance)} insurance = ` +
      `${formatStroops(split.totalLocked)} USDC locked (~${fiatEstimate.toFixed(2)} ${STELLAR_DEMO_CONFIG.fiatCurrency} simulated Pix)`,
  );

  log('');
  log('3. Funding throwaway accounts via Friendbot...');
  await Promise.all([
    fundWithFriendbot(sponsor.publicKey()),
    fundWithFriendbot(merchant.publicKey()),
    fundWithFriendbot(user.publicKey()),
  ]);
  log('   All 3 accounts funded with testnet XLM.');

  log('');
  log('4. Adding Circle testnet USDC trustlines (sponsor pays fee; classic op signatures)...');
  await addUsdcTrustlines(horizon, sponsor, usdcAsset, [merchant, user]);
  log('   Trustlines added for merchant and user.');

  log('');
  log(
    `5. Acquiring ${formatStroops(split.totalLocked)} Circle testnet USDC for merchant via SDEX (sponsor pays fee; classic op signature)...`,
  );
  const swapHash = await acquireCircleUsdcViaSdex(
    horizon,
    sponsor,
    merchant,
    usdcAsset,
    split.totalLocked,
  );
  log(`   SDEX path-payment complete: ${swapHash}`);

  log('');
  log('6. Reading escrow contract config...');
  const config = await simulateRead<{
    arbiter: string;
    reward_vault: string;
    insurance_fund: string;
  }>(rpcServer, STELLAR_DEMO_CONFIG.escrowContractId, 'get_config', []);

  log('');
  log('7. Locking escrow (sponsor pays fee; merchant signs Soroban auth entry)...');
  const externalRef = randomBytes(32);
  const lockParams = xdr.ScVal.scvMap([
    new xdr.ScMapEntry({
      key: xdr.ScVal.scvSymbol('arbiter'),
      val: new Address(config.arbiter).toScVal(),
    }),
    new xdr.ScMapEntry({
      key: xdr.ScVal.scvSymbol('confirmation_timeout'),
      val: nativeToScVal(STELLAR_DEMO_CONFIG.confirmationTimeoutSecs, { type: 'u64' }),
    }),
    new xdr.ScMapEntry({
      key: xdr.ScVal.scvSymbol('depositor'),
      val: new Address(merchant.publicKey()).toScVal(),
    }),
    new xdr.ScMapEntry({
      key: xdr.ScVal.scvSymbol('external_ref'),
      val: nativeToScVal(externalRef, { type: 'bytes' }),
    }),
    new xdr.ScMapEntry({
      key: xdr.ScVal.scvSymbol('insurance'),
      val: nativeToScVal(split.insurance, { type: 'i128' }),
    }),
    new xdr.ScMapEntry({
      key: xdr.ScVal.scvSymbol('insurance_fund'),
      val: new Address(config.insurance_fund).toScVal(),
    }),
    new xdr.ScMapEntry({
      key: xdr.ScVal.scvSymbol('merchant'),
      val: new Address(merchant.publicKey()).toScVal(),
    }),
    new xdr.ScMapEntry({
      key: xdr.ScVal.scvSymbol('payment_timeout'),
      val: nativeToScVal(STELLAR_DEMO_CONFIG.paymentTimeoutSecs, { type: 'u64' }),
    }),
    new xdr.ScMapEntry({
      key: xdr.ScVal.scvSymbol('recipient'),
      val: new Address(user.publicKey()).toScVal(),
    }),
    new xdr.ScMapEntry({
      key: xdr.ScVal.scvSymbol('recipient_amount'),
      val: nativeToScVal(split.recipientAmount, { type: 'i128' }),
    }),
    new xdr.ScMapEntry({
      key: xdr.ScVal.scvSymbol('reward'),
      val: nativeToScVal(split.reward, { type: 'i128' }),
    }),
    new xdr.ScMapEntry({
      key: xdr.ScVal.scvSymbol('reward_vault'),
      val: new Address(config.reward_vault).toScVal(),
    }),
  ]);
  const lockRes = await invokeSponsored(
    rpcServer,
    sponsor,
    signers,
    STELLAR_DEMO_CONFIG.escrowContractId,
    'lock',
    [lockParams],
  );
  const orderId = BigInt(lockRes.retval as bigint | number | string);
  log(`   Order #${orderId} locked: ${lockRes.hash}`);

  log('');
  log(
    '8. Simulating Pix payment and marking order paid (sponsor pays fee; user signs auth entry)...',
  );
  const evidence = randomBytes(32);
  const markPaidRes = await invokeSponsored(
    rpcServer,
    sponsor,
    signers,
    STELLAR_DEMO_CONFIG.escrowContractId,
    'mark_paid',
    [nativeToScVal(orderId, { type: 'u64' }), nativeToScVal(evidence, { type: 'bytes' })],
  );
  log(`   Order #${orderId} marked paid (simulated Pix): ${markPaidRes.hash}`);

  log('');
  log('9. Releasing escrow (sponsor pays fee; merchant signs auth entry)...');
  const releaseRes = await invokeSponsored(
    rpcServer,
    sponsor,
    signers,
    STELLAR_DEMO_CONFIG.escrowContractId,
    'release',
    [nativeToScVal(orderId, { type: 'u64' })],
  );
  log(`   Order #${orderId} released: ${releaseRes.hash}`);

  log('');
  log('10. Verifying on-chain order status and user USDC balance...');
  const order = await simulateRead<{ status: unknown; recipient_amount: bigint }>(
    rpcServer,
    STELLAR_DEMO_CONFIG.escrowContractId,
    'get_order',
    [nativeToScVal(orderId, { type: 'u64' })],
  );
  const userBalance = await simulateRead<bigint>(
    rpcServer,
    STELLAR_DEMO_CONFIG.usdcContractId,
    'balance',
    [new Address(user.publicKey()).toScVal()],
  );
  const status = extractStatusName(order.status);
  assertOrderSettled(
    { status, recipientAmount: BigInt(order.recipient_amount) },
    BigInt(userBalance),
    split.recipientAmount,
  );

  log(`   Verified: order #${orderId} status = ${status}`);
  log(`   Verified: user USDC balance = ${formatStroops(BigInt(userBalance))} USDC`);
  log(`   Explorer: https://stellar.expert/explorer/testnet/tx/${releaseRes.hash}`);
  log('');
  log('Done. Remember: the Pix payment was simulated, and the API does not use the escrow yet.');
}

const isMain =
  typeof process !== 'undefined' &&
  Array.isArray(process.argv) &&
  process.argv[1] !== undefined &&
  import.meta.url === pathToFileURL(process.argv[1]).href;

if (isMain) {
  run().catch((error: unknown) => {
    const message = error instanceof Error ? error.message : String(error);
    console.error(assertNoSecretLeak(`Error: ${message}`));
    process.exit(1);
  });
}
