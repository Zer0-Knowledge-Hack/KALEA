import { mkdir, open, readFile, rm, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { parseArgs } from 'node:util';
import { signStellarResolution } from '@kalea/chain-stellar';
import { env } from '../env.js';
import { createPgDatabase } from '../persistence/database.js';
import type { Persistence } from '../persistence/port.js';
import { createPostgresPersistence } from '../persistence/postgres.js';
import { RESOLUTION_REASONS } from '../resolution.js';
import { liveDisputes } from '../settlement-live.js';
import {
  createIntegrator,
  createMerchant,
  creditBalance,
  linkAccount,
  setCapacity,
} from './commands.js';
import {
  buildResolution,
  builtFileSchema,
  showDispute,
  signedFileSchema,
  submitResolution,
} from './disputes.js';

const USAGE = `Usage: operator <command> [options]

  integrator:create --id int_name --name <name> --fee-bps <bps>
  integrator:credit --id int_name --amount <usdc>
  merchant:create   --id mer_name --alias <name> --countries BO,PE --rails qr_simple
                    --chains stellar:testnet --capacity <usdc> [--rating 0-5]
  merchant:link     --id mer_name --account <account>
  merchant:capacity --id mer_name --capacity <usdc>

  dispute:show      --order <order id> [--out <new folder for the files>]
  dispute:build     --order <order id> --outcome release|refund --reason <reason> --out <file>
  dispute:sign      --in <file> --escrow <escrow id> --outcome release|refund --out <file>
  dispute:submit    --signed <file>,<file>

Reasons to release: ${RESOLUTION_REASONS.release.join(', ')}
Reasons to refund:  ${RESOLUTION_REASONS.refund.join(', ')}

dispute:sign reads the key from ARBITER_SECRET and needs no database.

The other commands need DATABASE_URL, which must point at the environment's database.`;

const text = { type: 'string' } as const;

/** The options each command reads. Any other one is refused, so nothing is silently dropped. */
const OPTIONS: Record<string, readonly string[]> = {
  'integrator:create': ['id', 'name', 'fee-bps'],
  'integrator:credit': ['id', 'amount'],
  'merchant:create': ['id', 'alias', 'countries', 'rails', 'chains', 'capacity', 'rating'],
  'merchant:link': ['id', 'account'],
  'merchant:capacity': ['id', 'capacity'],
  'dispute:show': ['order', 'out'],
  'dispute:build': ['order', 'outcome', 'reason', 'out'],
  'dispute:sign': ['in', 'escrow', 'outcome', 'out'],
  'dispute:submit': ['signed'],
};

/** pnpm runs this in `apps/api`, but a path is relative to where the operator typed the command. */
const pathOf = (path: string) => resolve(process.env.INIT_CWD ?? '', path);
const readJson = async (path: string): Promise<unknown> =>
  JSON.parse(await readFile(pathOf(path), 'utf8'));
/** Never replaces a file. Only its owner can read it: evidence is private. */
const writeNew = (path: string, content: string | Uint8Array) =>
  writeFile(pathOf(path), content, { flag: 'wx', mode: 0o600 });
const toJson = (value: unknown) => `${JSON.stringify(value, null, 2)}\n`;

async function main() {
  const { values, positionals } = parseArgs({
    allowPositionals: true,
    options: {
      id: text,
      name: text,
      'fee-bps': text,
      amount: text,
      alias: text,
      countries: text,
      rails: text,
      chains: text,
      capacity: text,
      rating: text,
      account: text,
      order: text,
      outcome: text,
      reason: text,
      out: text,
      in: text,
      escrow: text,
      signed: text,
    },
  });
  const required = (name: keyof typeof values) => {
    const value = values[name]?.trim();
    if (!value) throw new Error(`Missing --${name}`);
    return value;
  };
  const number = (name: keyof typeof values) => Number(required(name));
  const list = (name: keyof typeof values) =>
    required(name)
      .split(',')
      .map((entry) => entry.trim())
      .filter(Boolean);

  const disputes = (persistence: Persistence) => {
    const network = liveDisputes(persistence);
    if (!network) throw new Error('Set ESCROW_CONTRACT_ID and FEE_SPONSOR_SECRET, as in the API.');
    return network;
  };

  /** The ones that need no database. */
  const local: Record<string, () => Promise<unknown>> = {
    'dispute:sign': async () => {
      const secret = process.env.ARBITER_SECRET?.trim();
      if (!secret) throw new Error('ARBITER_SECRET is not set: it is the key that signs.');
      const out = required('out');
      const built = builtFileSchema.parse(await readJson(required('in')));
      const { signed, signer, resolution } = await signStellarResolution(
        built,
        { escrowId: required('escrow'), outcome: required('outcome') },
        secret,
      );
      const { id, orderId } = built;
      await writeNew(out, toJson({ id, orderId, ...signed }));
      return { orderId, signer, ...resolution, file: out };
    },
  };

  const commands: Record<string, (persistence: Persistence) => Promise<unknown>> = {
    'integrator:create': async (p) => {
      const created = await createIntegrator(p, {
        id: required('id'),
        name: required('name'),
        feeBps: number('fee-bps'),
      });
      return { ...created, note: 'The API key is shown only once. Store it now.' };
    },
    'integrator:credit': (p) =>
      creditBalance(p, { integratorId: required('id'), amountUsdc: number('amount') }),
    'merchant:create': (p) =>
      createMerchant(p, env.chainRegistry, {
        id: required('id'),
        alias: required('alias'),
        countries: list('countries'),
        rails: list('rails'),
        chains: list('chains'),
        capacityUsdc: number('capacity'),
        ...(values.rating === undefined ? {} : { rating: number('rating') }),
      }),
    'merchant:link': (p) =>
      linkAccount(p, env, { merchantId: required('id'), account: required('account') }),
    'merchant:capacity': (p) =>
      setCapacity(p, { merchantId: required('id'), capacityUsdc: number('capacity') }),
    'dispute:show': async (p) => {
      const { dispute, files } = await showDispute(p, required('order'));
      if (values.out === undefined) return dispute;
      const folder = required('out');
      await mkdir(pathOf(folder), { mode: 0o700 });
      for (const { name, content } of files) await writeNew(join(folder, name), content);
      return dispute;
    },
    'dispute:build': async (p) => {
      const out = required('out');
      const network = disputes(p);
      const input = {
        orderId: required('order'),
        outcome: required('outcome'),
        reason: required('reason'),
      };
      // Reserved first, so that a path that cannot be written stores nothing.
      const file = await open(pathOf(out), 'wx', 0o600);
      let built;
      try {
        built = await buildResolution(p, network, input);
        await file.writeFile(toJson(built));
      } catch (error) {
        await file.close();
        await rm(pathOf(out));
        throw error;
      }
      await file.close();
      const { payload: _payload, ...shown } = built;
      return { ...shown, file: out };
    },
    'dispute:submit': async (p) => {
      const files = await Promise.all(
        list('signed').map(async (path) => signedFileSchema.parse(await readJson(path))),
      );
      return submitResolution(p, disputes(p), files);
    },
  };

  const [name = ''] = positionals;
  if (!Object.hasOwn(OPTIONS, name) || positionals.length !== 1) throw new Error(USAGE);
  const unused = Object.keys(values).find((option) => !OPTIONS[name]!.includes(option));
  if (unused) throw new Error(`${name} does not take --${unused}`);
  if (Object.hasOwn(local, name)) return console.log(toJson(await local[name]!()).trimEnd());
  if (!env.databaseUrl)
    throw new Error('DATABASE_URL is not set: there is no stored state to change.');

  const persistence = await createPostgresPersistence(
    createPgDatabase({ connectionString: env.databaseUrl }),
  );
  try {
    console.log(JSON.stringify(await commands[name]!(persistence), null, 2));
  } finally {
    await persistence.close();
  }
}

main().catch((error: Error) => {
  console.error(error.message);
  process.exitCode = 1;
});
