import { BlockList, IPVersion, isIP } from 'node:net';

const IPV4_MAPPED_PREFIX = '::ffff:';

function toIpVersion(family: number): IPVersion {
  return family === 4 ? 'ipv4' : 'ipv6';
}

export function normalizeIpAddress(ip: string): string {
  if (ip.toLowerCase().startsWith(IPV4_MAPPED_PREFIX)) {
    const mappedIpv4 = ip.slice(IPV4_MAPPED_PREFIX.length);
    if (isIP(mappedIpv4) === 4) {
      return mappedIpv4;
    }
  }
  return ip;
}

export function parseSubnetList(cidrs: string): BlockList {
  const list = new BlockList();
  const entries = cidrs
    .split(',')
    .map((entry) => entry.trim())
    .filter(Boolean);

  for (const cidr of entries) {
    const [address, bits, extra] = cidr.split('/');
    const family = isIP(address);
    const prefix = Number(bits);
    const maxPrefix = family === 4 ? 32 : 128;

    if (
      !family ||
      extra !== undefined ||
      bits === undefined ||
      !/^\d+$/.test(bits) ||
      prefix > maxPrefix
    ) {
      throw new Error(`Invalid network CIDR: ${cidr}`);
    }

    list.addSubnet(address, prefix, toIpVersion(family));
  }

  return list;
}

export function isIpInSubnets(
  ip: string | undefined,
  subnets: BlockList,
): boolean {
  if (!ip) {
    return false;
  }

  const address = normalizeIpAddress(ip);
  const family = isIP(address);
  return family !== 0 && subnets.check(address, toIpVersion(family));
}
