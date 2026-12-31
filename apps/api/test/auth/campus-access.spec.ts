jest.mock('@lib/custom-config', () =>
  jest.requireActual('@lib/custom-config/custom-config.service'),
);

import { ForbiddenException, UnauthorizedException } from '@nestjs/common';
import { CustomConfigService } from '@lib/custom-config';
import { PrismaService } from '@lib/prisma';
import { RedisService } from 'libs/redis/src';
import { CampusAccessService } from '../../src/auth/campus-access.service';
import { CampusAccessRepository } from '../../src/auth/campus-access.repository';
import { CampusRateLimitException } from '../../src/auth/exceptions/campus-rate-limit.exception';
import {
  CAMPUS_RATE_LIMIT_PREFIX,
  CAMPUS_RATE_LIMIT_WINDOW_SECONDS,
  CAMPUS_SESSION_SECONDS,
} from '../../src/auth/constants/campus-access.constants';
import {
  isIpInSubnets,
  parseSubnetList,
} from '../../src/shared/utils/ip-network.util';
import { DEFAULT_GIST_NETWORK_CIDRS } from '../../../../libs/custom-config/src/gist-networks';

describe('Campus session policy', () => {
  let service: CampusAccessService;
  let policy: { enabled: boolean; startsAt: Date; emailIssuedAt: Date } | null;
  let store: Map<string, unknown>;
  let rateCounts: Map<string, number>;
  const set = jest.fn();
  const upsert = jest.fn();
  const consumeFixedWindowRateLimit = jest.fn();
  beforeEach(() => {
    jest.useFakeTimers().setSystemTime(new Date('2027-02-15T00:00:00Z'));
    policy = {
      enabled: true,
      startsAt: new Date('2027-02-14T00:00:00Z'),
      emailIssuedAt: new Date('2027-02-20T00:00:00Z'),
    };
    store = new Map();
    rateCounts = new Map();
    set.mockImplementation(async (key: string, value: unknown) => {
      store.set(key, value);
    });
    consumeFixedWindowRateLimit.mockImplementation(
      async (key: string, { limit }: { limit: number }) => {
        const count = rateCounts.get(key) ?? 0;
        if (count >= limit) {
          return { allowed: false, retryAfterSeconds: 45 };
        }
        rateCounts.set(key, count + 1);
        return { allowed: true, retryAfterSeconds: 0 };
      },
    );
    service = new CampusAccessService(
      new CampusAccessRepository(
        {
          campusAccessPolicy: { findUnique: async () => policy, upsert },
        } as unknown as PrismaService,
        {
          get: async (key: string) => store.get(key) ?? null,
          set,
          del: async (key: string) => {
            store.delete(key);
          },
          consumeFixedWindowRateLimit,
        } as unknown as RedisService,
      ),
      {
        CAMPUS_NETWORK_CIDRS: DEFAULT_GIST_NETWORK_CIDRS,
        CAMPUS_SESSION_RATE_LIMIT_PER_IP_PER_MINUTE: 2,
      } as CustomConfigService,
    );
  });
  afterEach(() => {
    jest.useRealTimers();
    jest.clearAllMocks();
  });

  it('issues exactly 14 days and stores a digest instead of the token', async () => {
    const result = await service.issueSession('::ffff:203.237.40.1', undefined);
    expect(Date.parse(result.expiresAt) - Date.now()).toBe(
      CAMPUS_SESSION_SECONDS * 1000,
    );
    expect(set.mock.calls[0][0]).not.toBe(result.token);
    expect(set.mock.calls[0][2]).toEqual({
      prefix: 'campusSession',
      ttl: CAMPUS_SESSION_SECONDS,
    });
    await expect(service.requireSession(result.token)).resolves.toBeUndefined();
  });

  it('returns combined policy and session status', async () => {
    const issued = await service.issueSession('203.237.40.1', undefined);
    const status = await service.getStatus(issued.token);
    expect(status).toMatchObject({
      enabled: true,
      acceptingNewSessions: true,
      sessionDurationSeconds: CAMPUS_SESSION_SECONDS,
      session: { expiresAt: issued.expiresAt },
    });
    expect((await service.getStatus(undefined)).session).toBeNull();
  });

  it.each([
    '8.8.8.8',
    '203.237.64.1',
    '203.230.50.1',
    '203.230.51.1',
    '203.237.40.1, 8.8.8.8',
    undefined,
  ])('rejects off-campus or malformed IP %s', async (ip) => {
    await expect(service.issueSession(ip, undefined)).rejects.toBeInstanceOf(
      ForbiddenException,
    );
    expect(set).not.toHaveBeenCalled();
  });

  it('defaults closed without a configured policy', async () => {
    policy = null;
    await expect(
      service.issueSession('203.237.40.1', undefined),
    ).rejects.toBeInstanceOf(ForbiddenException);
  });

  it('accepts the start boundary and excludes the end boundary', async () => {
    jest.setSystemTime(policy!.startsAt);
    await expect(
      service.issueSession('203.237.40.1', undefined),
    ).resolves.toBeDefined();
    jest.setSystemTime(new Date('2027-02-27T00:00:00Z'));
    await expect(
      service.issueSession('203.237.40.1', undefined),
    ).rejects.toBeInstanceOf(ForbiddenException);
  });

  it('preserves existing sessions off campus after closing without extending expiry', async () => {
    const result = await service.issueSession('203.237.40.1', undefined);
    jest.setSystemTime(new Date('2027-02-28T00:00:00Z'));
    policy!.enabled = false;
    await expect(
      service.issueSession('8.8.8.8', result.token),
    ).resolves.toEqual(result);
    expect(set).toHaveBeenCalledTimes(1);
    jest.setSystemTime(new Date(result.expiresAt));
    await expect(service.requireSession(result.token)).rejects.toBeInstanceOf(
      UnauthorizedException,
    );
  });

  it('revokes sessions and rejects malformed tokens', async () => {
    const result = await service.issueSession('203.237.40.1', undefined);
    await service.revokeSession(result.token);
    for (const token of [result.token, undefined, [], 'bad'])
      await expect(service.requireSession(token)).rejects.toBeInstanceOf(
        UnauthorizedException,
      );
  });

  it('rate limits new session issuance per normalized IP without penalizing existing sessions', async () => {
    const first = await service.issueSession('::ffff:203.237.40.1', undefined);
    await service.issueSession('203.237.40.1', undefined);

    expect(consumeFixedWindowRateLimit).toHaveBeenCalledTimes(2);
    expect(consumeFixedWindowRateLimit).toHaveBeenNthCalledWith(
      1,
      '203.237.40.1',
      {
        prefix: CAMPUS_RATE_LIMIT_PREFIX,
        ttl: CAMPUS_RATE_LIMIT_WINDOW_SECONDS,
        limit: 2,
      },
    );

    await expect(
      service.issueSession('203.237.40.1', undefined),
    ).rejects.toMatchObject({
      retryAfterSeconds: 45,
    });
    await expect(
      service.issueSession('203.237.40.1', undefined),
    ).rejects.toBeInstanceOf(CampusRateLimitException);
    expect(set).toHaveBeenCalledTimes(2);

    // Existing valid sessions bypass rate limiting and preserve expiry.
    await expect(
      service.issueSession('203.237.40.1', first.token),
    ).resolves.toEqual(first);
    // Another campus IP has its own bucket.
    await expect(
      service.issueSession('203.237.40.2', undefined),
    ).resolves.toBeDefined();
  });

  it('rejects invalid administrative date order', async () => {
    await expect(
      service.updatePolicy(
        {
          enabled: true,
          startsAt: '2027-03-01T00:00:00Z',
          emailIssuedAt: '2027-02-20T00:00:00Z',
        },
        'admin',
      ),
    ).rejects.toThrow();
    expect(upsert).not.toHaveBeenCalled();
  });

  it('returns the saved policy with its administrator and derived cutoff', async () => {
    upsert.mockImplementationOnce(async ({ create }) => create);
    const result = await service.updatePolicy(
      {
        enabled: true,
        startsAt: '2027-02-14T00:00:00Z',
        emailIssuedAt: '2027-02-21T00:00:00Z',
      },
      'admin',
    );
    expect(upsert).toHaveBeenCalledWith(
      expect.objectContaining({
        update: expect.objectContaining({
          updatedBy: 'admin',
          emailIssuedAt: new Date('2027-02-21T00:00:00Z'),
        }),
      }),
    );
    expect(result.endsAt).toEqual(new Date('2027-02-28T00:00:00Z'));
    expect(result.acceptingNewSessions).toBe(true);
  });

  it('checks 27 reviewed prefixes, IPv6, uppercase mapped IPv4, empty configuration and invalid CIDRs', () => {
    expect(DEFAULT_GIST_NETWORK_CIDRS.split(',')).toHaveLength(27);
    const networks = parseSubnetList(DEFAULT_GIST_NETWORK_CIDRS);
    for (const ip of [
      '203.230.48.1',
      '203.230.59.254',
      '203.237.63.254',
      '210.107.176.1',
      '210.107.191.254',
      '::FFFF:203.237.40.1',
    ])
      expect(isIpInSubnets(ip, networks)).toBe(true);
    expect(isIpInSubnets('2001:db8::1', parseSubnetList('2001:db8::/32'))).toBe(
      true,
    );
    expect(isIpInSubnets('2001:db9::1', parseSubnetList('2001:db8::/32'))).toBe(
      false,
    );
    expect(isIpInSubnets('203.237.40.1', parseSubnetList(''))).toBe(false);
    for (const cidr of [
      'bad/24',
      '0.0.0.0/-1',
      '203.237.32.0/33',
      '203.237.32.0/',
      '203.237.32.0/24/1',
      '203.237.32.0/24/',
    ])
      expect(() => parseSubnetList(cidr)).toThrow();
  });
});
