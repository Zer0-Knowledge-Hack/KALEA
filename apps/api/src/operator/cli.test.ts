import { execFile } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { describe, expect, it } from 'vitest';

const cli = fileURLToPath(new URL('./cli.ts', import.meta.url));

/** Runs the CLI without a database and returns what it printed on failure. */
async function failure(args: string[]): Promise<string> {
  try {
    await promisify(execFile)(process.execPath, ['--import', 'tsx', cli, ...args], {
      env: { ...process.env, DATABASE_URL: '' },
    });
    return '';
  } catch (error) {
    return (error as { stderr: string }).stderr;
  }
}

describe('operator CLI options', { timeout: 30_000 }, () => {
  it.each([
    ['integrator:create', ['--id', 'int_a', '--name', 'A', '--fee-bps', '30', '--amount', '500']],
    ['merchant:capacity', ['--id', 'mer_a', '--capacity', '5', '--rating', '4']],
    [
      'sponsor:balance',
      ['--account', 'GAAZI4TCR3TY5OJHCTJC2A4QSY6CJWJH5IAJTGKIN2ER7LBNVKOCCWN7', '--amount', '5'],
    ],
  ])('%s refuses an option it would ignore', async (command, args) => {
    expect(await failure([command, ...args])).toContain(`${command} does not take --`);
  });

  it('requires an account or FEE_SPONSOR_SECRET for sponsor:balance', async () => {
    expect(await failure(['sponsor:balance'])).toContain('Pass --account');
  });

  it('accepts the options of the command', async () => {
    expect(await failure(['integrator:credit', '--id', 'int_a', '--amount', '5'])).toContain(
      'DATABASE_URL is not set',
    );
  });
});
