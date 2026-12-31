import { randomBytes } from 'node:crypto';
import { COUNTRIES, USDC_DECIMALS, isChainId, isRailSupported, roundTo } from '@kalea/shared';
import type { Merchant, Rail } from '@kalea/shared';
import type { ChainRegistry } from '@kalea/settlement';
import { z } from 'zod';
import { assertMerchantLinks, hashApiKey, isSolanaAccount, type AuthConfig } from '../auth.js';
import { isPrivyDid } from '../env.js';
import { parseWebhookUrl, publicAddresses, type ResolveHost } from '../webhook-address.js';
import { newWebhookSecret } from '../webhooks.js';
import type { MerchantAccount, Persistence, Repositories } from '../persistence/port.js';

const id = (prefix: 'int' | 'mer') =>
  z.string().regex(new RegExp(`^${prefix}_[a-z0-9_]{1,40}$`), `must look like ${prefix}_name`);
const usdc = z
  .number()
  .min(0)
  .max(1_000_000_000)
  .refine((n) => roundTo(n, USDC_DECIMALS) === n, `at most ${USDC_DECIMALS} decimals`);

const integratorSchema = z.strictObject({
  id: id('int'),
  name: z.string().trim().min(1).max(100),
  feeBps: z.int().min(0).max(1_000),
});

const merchantSchema = z.strictObject({
  id: id('mer'),
  alias: z.string().trim().min(1).max(100),
  countries: z.array(z.enum(COUNTRIES)).min(1),
  rails: z.array(z.string()).min(1),
  chains: z.array(z.string()).min(1),
  rating: z.number().min(0).max(5).default(5),
  capacityUsdc: usdc,
});

async function merchantById(repos: Repositories, merchantId: string): Promise<Merchant> {
  const merchant = (await repos.merchants.list()).find((m) => m.id === merchantId);
  if (!merchant) throw new Error(`Merchant ${merchantId} not found`);
  return merchant;
}

/** Creates an integrator with no balance and one API key. The key is returned here and only its hash is stored. */
export async function createIntegrator(persistence: Persistence, input: unknown) {
  const integrator = { ...integratorSchema.parse(input), prefundedBalanceUsdc: 0 };
  const apiKey = `kl_${randomBytes(32).toString('base64url')}`;
  await persistence.transaction(async (repos) => {
    if (await repos.integrators.get(integrator.id))
      throw new Error(`Integrator ${integrator.id} already exists`);
    await repos.integrators.create(integrator);
    await repos.integrators.addKey({ integratorId: integrator.id, keyHash: hashApiKey(apiKey) });
  });
  return { integrator, apiKey };
}

/** Adds test USDC to a prefunded balance and records it in the ledger, in one unit of work. */
export async function creditBalance(
  persistence: Persistence,
  input: { integratorId: string; amountUsdc: number },
  now: () => number = Date.now,
) {
  const amountUsdc = usdc.positive().parse(input.amountUsdc);
  return persistence.transaction(async (repos) => {
    const integrator = await repos.integrators.get(input.integratorId);
    if (!integrator) throw new Error(`Integrator ${input.integratorId} not found`);
    const balanceUsdc = roundTo(integrator.prefundedBalanceUsdc + amountUsdc, USDC_DECIMALS);
    await repos.integrators.setBalance(integrator.id, balanceUsdc);
    await repos.ledger.addCredit({
      integratorId: integrator.id,
      amountUsdc,
      at: new Date(now()).toISOString(),
    });
    return { integratorId: integrator.id, balanceUsdc };
  });
}

/** Sets where an integrator receives its webhooks, with a new signing secret that replaces the previous one. */
export async function setWebhook(
  persistence: Persistence,
  input: { integratorId: string; url: string },
  resolve?: ResolveHost,
) {
  const url = parseWebhookUrl(input.url);
  await publicAddresses(url, resolve);
  const secret = newWebhookSecret();
  await persistence.transaction(async (repos) => {
    if (!(await repos.integrators.get(input.integratorId)))
      throw new Error(`Integrator ${input.integratorId} not found`);
    await repos.webhooks.setEndpoint(input.integratorId, { url: url.href, secret });
  });
  return { integratorId: input.integratorId, url: url.href, secret };
}

export async function createMerchant(
  persistence: Persistence,
  chainRegistry: ChainRegistry,
  input: unknown,
): Promise<Merchant> {
  const parsed = merchantSchema.parse(input);
  const chains = parsed.chains.map((chain) => {
    if (!isChainId(chain) || !chainRegistry.chains().includes(chain))
      throw new Error(`Chain not enabled: ${chain}`);
    return chain;
  });
  const rails = parsed.rails.map((rail) => {
    if (!parsed.countries.some((country) => isRailSupported(country, rail as Rail)))
      throw new Error(`Rail ${rail} is not available in ${parsed.countries.join(', ')}`);
    return rail as Rail;
  });
  const merchant: Merchant = { ...parsed, chains, rails };
  await persistence.transaction(async (repos) => {
    if ((await repos.merchants.list()).some((m) => m.id === merchant.id))
      throw new Error(`Merchant ${merchant.id} already exists`);
    await repos.merchants.create(merchant);
  });
  return merchant;
}

/** Links a sign-in account under the same rules as the configured links. */
export async function linkAccount(
  persistence: Persistence,
  config: Pick<AuthConfig, 'chainRegistry' | 'defaultChain'>,
  link: MerchantAccount,
): Promise<MerchantAccount> {
  const { chainRegistry } = config;
  const valid =
    isPrivyDid(link.account) ||
    isSolanaAccount(link.account) ||
    chainRegistry
      .chains()
      .some((chain) => chainRegistry.get(chain).walletAuth.isValidAccount(link.account));
  if (!valid) throw new Error(`Not a valid account on any enabled chain: ${link.account}`);
  await persistence.transaction(async (repos) => {
    await merchantById(repos, link.merchantId);
    assertMerchantLinks([...(await repos.merchants.accounts()), link], config.defaultChain);
    await repos.merchants.addAccount(link);
  });
  return link;
}

export async function setCapacity(
  persistence: Persistence,
  input: { merchantId: string; capacityUsdc: number },
) {
  const capacityUsdc = usdc.parse(input.capacityUsdc);
  await persistence.transaction(async (repos) => {
    await merchantById(repos, input.merchantId);
    await repos.merchants.setCapacity(input.merchantId, capacityUsdc);
  });
  return { merchantId: input.merchantId, capacityUsdc };
}
