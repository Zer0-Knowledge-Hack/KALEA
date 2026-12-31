import { execFile } from 'node:child_process';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { createStellarKeypair } from '@kalea/chain-stellar';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { signedFileSchema, type BuiltFile } from './disputes.js';

// Every run starts its own process, which takes seconds on a slow or busy machine.
vi.setConfig({ testTimeout: 60_000 });

const ESCROW_ID = 'CCR73MFQ7LAKWAGYZZAD3L72XZSODDOTI7AB6YV7BMTOCMVAQO5434OH:7';
/** A `resolve` that refunds that escrow, as `dispute:build` writes it. */
const BUILT: BuiltFile = {
  id: 'tx_1',
  orderId: 'ord_1',
  escrowId: ESCROW_ID,
  outcome: 'refund',
  reason: 'payment_not_found',
  chain: 'stellar:testnet',
  payload:
    'AAAAAAAAAAGj/bCw+sCrANjOQD2v+r5k4Y3TR8AfYr8LJuEyoIO7zQAAAAdyZXNvbHZlAAAAAAIAAAAFAAAAAAAAAAcAAAAAAAAAAAAAAAEAAAABAAAAAAAAAABi/B0L0JGythwN1lY0aypo19NHxvLCyO5tBEcCVvwF9wAAAAAAAAABAAADhAAAAAEAAAAAAAAAAaP9sLD6wKsA2M5APa/6vmThjdNHwB9ivwsm4TKgg7vNAAAAB3Jlc29sdmUAAAAAAgAAAAUAAAAAAAAABwAAAAAAAAAAAAAAAA==',
  expiresAt: '2027-01-15T13:00:00.000Z',
};
const { publicKey, secret } = createStellarKeypair();

let folder: string;
beforeEach(async () => {
  folder = await mkdtemp(join(tmpdir(), 'kalea-cli-'));
  await writeFile(join(folder, 'built.json'), JSON.stringify(BUILT));
});
afterEach(() => rm(folder, { recursive: true }));

/** Runs the command from `folder` as pnpm does: in the package, with the folder in INIT_CWD. */
const sign = (outcome: string) =>
  promisify(execFile)(
    process.execPath,
    [
      ...['--import', 'tsx', fileURLToPath(new URL('./cli.ts', import.meta.url)), 'dispute:sign'],
      ...[
        '--in',
        'built.json',
        '--escrow',
        ESCROW_ID,
        '--outcome',
        outcome,
        '--out',
        'signed.json',
      ],
    ],
    { env: { ...process.env, DATABASE_URL: '', INIT_CWD: folder, ARBITER_SECRET: secret } },
  );

it('signs a file without a database, for dispute:submit to read, and never replaces one', async () => {
  const { stdout } = await sign('refund');
  expect(JSON.parse(stdout)).toMatchObject({ orderId: 'ord_1', signer: publicKey });
  const written = await readFile(join(folder, 'signed.json'), 'utf8');
  expect(signedFileSchema.parse(JSON.parse(written))).toMatchObject({ id: 'tx_1' });
  expect(stdout + written).not.toContain(secret);
  await expect(sign('refund')).rejects.toThrow('already exists');
  expect(await readFile(join(folder, 'signed.json'), 'utf8')).toBe(written);
});

it('writes nothing when the file does not do what the signer decided', async () => {
  await expect(sign('release')).rejects.toThrow('not what you decided');
  await expect(readFile(join(folder, 'signed.json'))).rejects.toThrow('ENOENT');
});
