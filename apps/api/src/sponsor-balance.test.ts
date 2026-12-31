import { createStellarKeypair } from '@kalea/chain-stellar';
import { describe, expect, it, vi } from 'vitest';
import { checkSponsorBalance, fetchNativeBalanceXlm } from './sponsor-balance.js';

const ACCOUNT = 'GBRPYHIL2CI3FNQ4BXLFMNDLFJUNPU2HY3ZMFSHONUCEOASW7QC7OX2H';

function mockFetch(status: number, body: unknown): typeof fetch {
  return vi.fn(async () => new Response(JSON.stringify(body), { status })) as typeof fetch;
}

describe('sponsor balance check', () => {
  it('reads the native XLM balance from Horizon for a raw or CAIP-10 account', async () => {
    const fetchImpl = mockFetch(200, {
      balances: [
        { asset_type: 'credit_alphanum4', balance: '50.0000000' },
        { asset_type: 'native', balance: '42.5000000' },
      ],
    });
    expect(await fetchNativeBalanceXlm('stellar:testnet', ACCOUNT, fetchImpl)).toBe(42.5);
    expect(
      await fetchNativeBalanceXlm('stellar:testnet', `stellar:testnet:${ACCOUNT}`, fetchImpl),
    ).toBe(42.5);
  });

  it('flags balances below the minimum threshold', async () => {
    const low = await checkSponsorBalance({
      chain: 'stellar:testnet',
      account: ACCOUNT,
      minXlm: 20,
      fetchImpl: mockFetch(200, { balances: [{ asset_type: 'native', balance: '12.5' }] }),
    });
    expect(low).toEqual({
      chain: 'stellar:testnet',
      account: ACCOUNT,
      balanceXlm: 12.5,
      minXlm: 20,
      low: true,
    });

    const healthy = await checkSponsorBalance({
      chain: 'stellar:testnet',
      account: ACCOUNT,
      minXlm: 20,
      fetchImpl: mockFetch(200, { balances: [{ asset_type: 'native', balance: '20.0' }] }),
    });
    expect(healthy.low).toBe(false);
  });

  it('rejects HTTP errors, missing native balance, and mismatched networks', async () => {
    await expect(
      fetchNativeBalanceXlm('stellar:testnet', ACCOUNT, mockFetch(404, {})),
    ).rejects.toThrow('Horizon answered 404');
    await expect(
      fetchNativeBalanceXlm('stellar:testnet', ACCOUNT, mockFetch(200, { balances: [] })),
    ).rejects.toThrow('Native XLM balance missing');
    await expect(
      fetchNativeBalanceXlm('stellar:testnet', `stellar:pubnet:${ACCOUNT}`, mockFetch(200, {})),
    ).rejects.toThrow('Expected a Stellar public key (G...) on stellar:testnet');
  });

  it('refuses a secret key before any request, without repeating it', async () => {
    const { secret } = createStellarKeypair();
    const fetchImpl = mockFetch(200, {});

    for (const account of [secret, `stellar:testnet:${secret}`]) {
      const error = await checkSponsorBalance({
        chain: 'stellar:testnet',
        account,
        minXlm: 20,
        fetchImpl,
      }).catch((e: Error) => e);
      expect(error).toBeInstanceOf(Error);
      expect((error as Error).message).not.toContain(secret);
    }
    expect(fetchImpl).not.toHaveBeenCalled();
  });
});
