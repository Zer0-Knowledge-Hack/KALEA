import { Keypair } from '@stellar/stellar-sdk';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { runDemo } from './testnet';

describe('runDemo', () => {
  afterEach(() => {
    vi.restoreAllMocks();
    process.exitCode = undefined;
  });

  async function outputOf(error: unknown): Promise<string> {
    const print = vi.spyOn(console, 'error').mockImplementation(() => {});
    runDemo(() => Promise.reject(error));
    await vi.waitFor(() => expect(print).toHaveBeenCalledOnce());
    expect(process.exitCode).toBe(1);
    return print.mock.calls[0][0];
  }

  it('shows every cause of the error, without secrets', async () => {
    const seed = Keypair.random().secret();
    const network = new Error(`connect ECONNREFUSED ${seed}`);
    const read = new Error('Could not read the events', { cause: network });
    const output = await outputOf(new Error('The API still reports created', { cause: read }));
    expect(output).toBe(
      '\nThe demo stopped: The API still reports created' +
        '\n  Cause: Could not read the events' +
        '\n  Cause: connect ECONNREFUSED [secret removed]',
    );
  });

  it('shows only the message without a cause, and stops at a cause that repeats', async () => {
    expect(await outputOf(new Error('No price'))).toBe('\nThe demo stopped: No price');
    vi.restoreAllMocks();
    const loop = new Error('Loop');
    loop.cause = loop;
    expect(await outputOf(loop)).toBe('\nThe demo stopped: Loop');
  });

  it('shows a cause that is not an error', async () => {
    expect(await outputOf(new Error('Stopped', { cause: 'timeout' }))).toBe(
      '\nThe demo stopped: Stopped\n  Cause: timeout',
    );
  });

  it('shows the message and code of a JSON-RPC error, which the SDK throws as a plain object', async () => {
    const seed = Keypair.random().secret();
    const cause = { code: -32600, message: `startLedger is out of range ${seed}` };
    expect(await outputOf(new Error('Stopped', { cause }))).toBe(
      '\nThe demo stopped: Stopped\n  Cause: startLedger is out of range [secret removed] (code -32600)',
    );
  });

  it('shows the content of an object without a message', async () => {
    expect(await outputOf(new Error('Stopped', { cause: { status: 503 } }))).toBe(
      '\nThe demo stopped: Stopped\n  Cause: { status: 503 }',
    );
  });
});
