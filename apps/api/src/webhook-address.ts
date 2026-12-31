/** Which addresses a webhook may be sent to: only public ones, so that an endpoint cannot reach a private network. */
import { resolve4, resolve6 } from 'node:dns/promises';
import { BlockList, isIP } from 'node:net';

/** Every address of a host name. Rejects when it has none. */
export type ResolveHost = (host: string) => Promise<string[]>;

const LOOKUP_TIMEOUT_MS = 5_000;

export const resolveHost: ResolveHost = async (host) => {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(
      () => reject(new Error(`${host} was not resolved in time`)),
      LOOKUP_TIMEOUT_MS,
    );
  });
  try {
    const answers = await Promise.race([
      Promise.allSettled([resolve4(host), resolve6(host)]),
      timeout,
    ]);
    const addresses = answers.flatMap((a) => (a.status === 'fulfilled' ? a.value : []));
    if (addresses.length === 0) throw new Error(`${host} has no address`);
    return addresses;
  } finally {
    clearTimeout(timer);
  }
};

// Special-purpose ranges of the IANA registries.
const reserved = new BlockList();
for (const [network, prefix] of [
  ['0.0.0.0', 8],
  ['10.0.0.0', 8],
  ['100.64.0.0', 10],
  ['127.0.0.0', 8],
  ['169.254.0.0', 16],
  ['172.16.0.0', 12],
  ['192.0.0.0', 24],
  ['192.0.2.0', 24],
  ['192.88.99.0', 24],
  ['192.168.0.0', 16],
  ['198.18.0.0', 15],
  ['198.51.100.0', 24],
  ['203.0.113.0', 24],
  ['224.0.0.0', 3],
] as const)
  reserved.addSubnet(network, prefix, 'ipv4');
for (const [network, prefix] of [
  ['2001::', 23],
  ['2001:db8::', 32],
  ['2002::', 16],
  ['3fff::', 20],
] as const)
  reserved.addSubnet(network, prefix, 'ipv6');
// The only range with public IPv6 addresses. It leaves out the ones that carry an IPv4 address.
const globalIpv6 = new BlockList();
globalIpv6.addSubnet('2000::', 3, 'ipv6');

export function isPublicAddress(address: string): boolean {
  if (isIP(address) === 4) return !reserved.check(address, 'ipv4');
  return (
    isIP(address) === 6 && globalIpv6.check(address, 'ipv6') && !reserved.check(address, 'ipv6')
  );
}

/** Checks the form of an endpoint. The addresses of its host are checked by `publicAddresses`. */
export function parseWebhookUrl(raw: string): URL {
  const url = URL.canParse(raw) ? new URL(raw) : undefined;
  if (url?.protocol !== 'https:') throw new Error('The webhook URL must start with https://');
  if (url.username || url.password) throw new Error('The webhook URL must not have credentials');
  if (isIP(url.hostname.replace(/^\[|\]$/g, '')))
    throw new Error('The webhook URL must use a host name, not an IP address');
  return url;
}

/** The addresses of the endpoint. Rejects unless all of them are public. */
export async function publicAddresses(
  url: URL,
  resolve: ResolveHost = resolveHost,
): Promise<string[]> {
  const addresses = await resolve(url.hostname);
  if (addresses.length === 0 || !addresses.every(isPublicAddress))
    throw new Error(`${url.hostname} is not a public address`);
  return addresses;
}
