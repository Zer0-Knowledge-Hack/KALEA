import { parseArgs } from 'node:util';
import { stellarAccountOf } from '@kalea/chain-stellar';
import { env } from '../env.js';
import { createPgDatabase } from '../persistence/database.js';
import type { Persistence } from '../persistence/port.js';
import { createPostgresPersistence } from '../persistence/postgres.js';
import { checkSponsorBalance } from '../sponsor-balance.js';
import {
  createIntegrator,
  createMerchant,
  creditBalance,
  linkAccount,
  setCapacity,
  setWebhook,
} from './commands.js';

const USAGE = `Usage: operator <command> [options]

  integrator:create --id int_name --name <name> --fee-bps <bps>
  integrator:credit --id int_name --amount <usdc>
  integrator:webhook --id int_name --url <https url>
  merchant:create   --id mer_name --alias <name> --countries BO,PE --rails qr_simple
                    --chains stellar:testnet --capacity <usdc> [--rating 0-5]
  merchant:link     --id mer_name --account <account>
  merchant:capacity --id mer_name --capacity <usdc>
  sponsor:balance   [--account <G...>] [--min-xlm <xlm>]

DATABASE_URL must point at the environment's database (not needed for sponsor:balance).`;

const text = { type: 'string' } as const;

/** The options each command reads. Any other one is refused, so nothing is silently dropped. */
const OPTIONS: Record<string, readonly string[]> = {
  'integrator:create': ['id', 'name', 'fee-bps'],
  'integrator:credit': ['id', 'amount'],
  'integrator:webhook': ['id', 'url'],
  'merchant:create': ['id', 'alias', 'countries', 'rails', 'chains', 'capacity', 'rating'],
  'merchant:link': ['id', 'account'],
  'merchant:capacity': ['id', 'capacity'],
  'sponsor:balance': ['account', 'min-xlm'],
};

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
      'min-xlm': text,
      url: text,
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
    'integrator:webhook': async (p) => {
      const set = await setWebhook(p, { integratorId: required('id'), url: required('url') });
      return { ...set, note: 'The signing secret is shown only once. Store it now.' };
    },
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
  };

  const [name = ''] = positionals;
  if (name === 'sponsor:balance' && positionals.length === 1) {
    const unused = Object.keys(values).find((option) => !OPTIONS[name]!.includes(option));
    if (unused) throw new Error(`${name} does not take --${unused}`);
    const chain = env.stellarNetwork === 'public' ? 'stellar:pubnet' : 'stellar:testnet';
    const account =
      values.account?.trim() ||
      (env.feeSponsorSecret ? stellarAccountOf(chain, env.feeSponsorSecret) : '');
    if (!account) throw new Error('Pass --account <G...> or set FEE_SPONSOR_SECRET');
    const minXlm = values['min-xlm'] ? Number(values['min-xlm']) : env.feeSponsorMinXlm;
    if (!Number.isFinite(minXlm) || minXlm <= 0)
      throw new Error('--min-xlm must be a positive number');
    const status = await checkSponsorBalance({ chain, account, minXlm });
    console.log(JSON.stringify(status, null, 2));
    if (status.low) process.exitCode = 1;
    return;
  }
  const command = Object.hasOwn(commands, name) && positionals.length === 1 && commands[name];
  if (!command) throw new Error(USAGE);
  const unused = Object.keys(values).find((option) => !OPTIONS[name]!.includes(option));
  if (unused) throw new Error(`${name} does not take --${unused}`);
  if (!env.databaseUrl)
    throw new Error('DATABASE_URL is not set: there is no stored state to change.');

  const persistence = await createPostgresPersistence(
    createPgDatabase({ connectionString: env.databaseUrl }),
  );
  try {
    console.log(JSON.stringify(await command(persistence), null, 2));
  } finally {
    await persistence.close();
  }
}

main().catch((error: Error) => {
  console.error(error.message);
  process.exitCode = 1;
});
