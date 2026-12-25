jest.mock('@lib/custom-config', () =>
  jest.requireActual('@lib/custom-config/custom-config.service'),
);

import { Logger } from '@nestjs/common';
import { ConfigModule } from '@nestjs/config';
import { Test } from '@nestjs/testing';
import {
  CustomConfigService,
  DEFAULT_TRANSLATE_RATE_LIMIT_GLOBAL_PER_MINUTE,
  DEFAULT_TRANSLATE_RATE_LIMIT_USER_PER_DAY,
  DEFAULT_TRANSLATE_RATE_LIMIT_USER_PER_MINUTE,
} from '@lib/custom-config';
import { validate } from '@lib/custom-config/env.validation';
import Redis from 'ioredis';
import {
  TRANSLATE_RATE_LIMIT_COOLDOWN_MS,
  TRANSLATE_RATE_LIMIT_DAY_WINDOW_SECONDS,
  TRANSLATE_RATE_LIMIT_KEY_PREFIX,
  TRANSLATE_RATE_LIMIT_LUA_SCRIPT,
  TRANSLATE_RATE_LIMIT_MAX_IN_FLIGHT,
  TRANSLATE_RATE_LIMIT_MINUTE_WINDOW_SECONDS,
  TRANSLATE_RATE_LIMIT_REDIS_TIMEOUT_MS,
  TranslateRateLimitService,
} from '../../src/ai/translate-rate-limit.service';
import {
  TRANSLATE_RATE_LIMIT_MESSAGE,
  TranslateRateLimitException,
} from '../../src/ai/translate-rate-limit.exception';

interface CounterEntry {
  count: number;
  expiresAtMs: number | null;
}

function createFakeRedis() {
  let nowMs = 1_700_000_000_000;
  const store = new Map<string, CounterEntry>();

  const getValidEntry = (key: string): CounterEntry | undefined => {
    const entry = store.get(key);
    if (!entry) {
      return undefined;
    }
    if (entry.expiresAtMs !== null && entry.expiresAtMs <= nowMs) {
      store.delete(key);
      return undefined;
    }
    return entry;
  };

  const evalMock = jest.fn(
    async (
      _script: string,
      numKeys: number,
      ...args: (string | number)[]
    ): Promise<[number, number, number]> => {
      const keys = args.slice(0, numKeys).map(String);
      const argv = args.slice(numKeys).map(Number);
      const limits = [argv[0], argv[2], argv[4]];
      const windows = [argv[1], argv[3], argv[5]];

      let blocked = false;
      let maxRetryAfter = 0;
      let blockedBucket = 0;

      for (let i = 0; i < 3; i++) {
        const entry = getValidEntry(keys[i]);
        const current = entry?.count ?? 0;
        if (current >= limits[i]) {
          blocked = true;
          let pttlMs: number;
          if (!entry || entry.expiresAtMs === null) {
            if (entry) {
              entry.expiresAtMs = nowMs + windows[i] * 1000;
            }
            pttlMs = windows[i] * 1000;
          } else {
            pttlMs = entry.expiresAtMs - nowMs;
            if (pttlMs <= 0) {
              pttlMs = 1000;
            }
          }
          const retryAfter = Math.ceil(pttlMs / 1000);
          if (retryAfter > maxRetryAfter) {
            maxRetryAfter = retryAfter;
            blockedBucket = i + 1;
          }
        }
      }

      if (blocked) {
        return [0, maxRetryAfter, blockedBucket];
      }

      for (let i = 0; i < 3; i++) {
        const existing = getValidEntry(keys[i]);
        if (!existing) {
          store.set(keys[i], {
            count: 1,
            expiresAtMs: nowMs + windows[i] * 1000,
          });
        } else {
          existing.count += 1;
          if (existing.expiresAtMs === null) {
            existing.expiresAtMs = nowMs + windows[i] * 1000;
          }
        }
      }

      return [1, 0, 0];
    },
  );

  return {
    redis: { eval: evalMock } as unknown as Redis,
    evalMock,
    store,
    advanceMs(ms: number) {
      nowMs += ms;
    },
  };
}

describe('TranslateRateLimitService', () => {
  const userA = '11111111-1111-4111-8111-111111111111';
  const userB = '22222222-2222-4222-8222-222222222222';
  const userC = '33333333-3333-4333-8333-333333333333';

  let warnSpy: jest.SpyInstance;

  beforeEach(() => {
    warnSpy = jest.spyOn(Logger.prototype, 'warn').mockImplementation();
  });

  afterEach(() => {
    warnSpy.mockRestore();
  });

  it('uses code-constant defaults when optional env values are absent', async () => {
    const fake = createFakeRedis();
    const service = new TranslateRateLimitService(
      fake.redis,
      {} as CustomConfigService,
    );

    await service.consume(userA);

    expect(fake.evalMock).toHaveBeenCalledWith(
      TRANSLATE_RATE_LIMIT_LUA_SCRIPT,
      3,
      `${TRANSLATE_RATE_LIMIT_KEY_PREFIX}:user:${userA}:min`,
      `${TRANSLATE_RATE_LIMIT_KEY_PREFIX}:user:${userA}:day`,
      `${TRANSLATE_RATE_LIMIT_KEY_PREFIX}:global:min`,
      DEFAULT_TRANSLATE_RATE_LIMIT_USER_PER_MINUTE,
      TRANSLATE_RATE_LIMIT_MINUTE_WINDOW_SECONDS,
      DEFAULT_TRANSLATE_RATE_LIMIT_USER_PER_DAY,
      TRANSLATE_RATE_LIMIT_DAY_WINDOW_SECONDS,
      DEFAULT_TRANSLATE_RATE_LIMIT_GLOBAL_PER_MINUTE,
      TRANSLATE_RATE_LIMIT_MINUTE_WINDOW_SECONDS,
    );
  });

  it('enforces per-user minute limit and allows again after window expiration', async () => {
    const fake = createFakeRedis();
    const service = new TranslateRateLimitService(fake.redis, {
      TRANSLATE_RATE_LIMIT_USER_PER_MINUTE: 2,
      TRANSLATE_RATE_LIMIT_USER_PER_DAY: 10,
      TRANSLATE_RATE_LIMIT_GLOBAL_PER_MINUTE: 10,
    } as CustomConfigService);

    await service.consume(userA);
    fake.advanceMs(15_000);
    await service.consume(userA);

    await expect(service.consume(userA)).rejects.toMatchObject({
      status: 429,
      retryAfterSeconds: 45,
      response: {
        statusCode: 429,
        message: TRANSLATE_RATE_LIMIT_MESSAGE,
        error: 'Too Many Requests',
      },
    });

    // Rejected request must not burn user's daily quota or global quota
    expect(
      fake.store.get(`${TRANSLATE_RATE_LIMIT_KEY_PREFIX}:user:${userA}:day`)
        ?.count,
    ).toBe(2);
    expect(
      fake.store.get(`${TRANSLATE_RATE_LIMIT_KEY_PREFIX}:global:min`)?.count,
    ).toBe(2);

    // After the 60s window expires, userA can request again while day counter continues
    fake.advanceMs(45_000);
    await expect(service.consume(userA)).resolves.toBeUndefined();
    expect(
      fake.store.get(`${TRANSLATE_RATE_LIMIT_KEY_PREFIX}:user:${userA}:day`)
        ?.count,
    ).toBe(3);
  });

  it('enforces per-user daily limit across minute windows', async () => {
    const fake = createFakeRedis();
    const service = new TranslateRateLimitService(fake.redis, {
      TRANSLATE_RATE_LIMIT_USER_PER_MINUTE: 2,
      TRANSLATE_RATE_LIMIT_USER_PER_DAY: 3,
      TRANSLATE_RATE_LIMIT_GLOBAL_PER_MINUTE: 10,
    } as CustomConfigService);

    await service.consume(userA);
    await service.consume(userA);
    fake.advanceMs(60_000);
    await service.consume(userA);

    // 4th request exceeds daily limit even though minute bucket only has 1
    let caught: unknown;
    try {
      await service.consume(userA);
    } catch (error) {
      caught = error;
    }

    expect(caught).toBeInstanceOf(TranslateRateLimitException);
    expect((caught as TranslateRateLimitException).retryAfterSeconds).toBe(
      TRANSLATE_RATE_LIMIT_DAY_WINDOW_SECONDS - 60,
    );

    // Another user is unaffected
    await expect(service.consume(userB)).resolves.toBeUndefined();

    // After 24h expires, userA is allowed again
    fake.advanceMs((TRANSLATE_RATE_LIMIT_DAY_WINDOW_SECONDS - 60) * 1000);
    await expect(service.consume(userA)).resolves.toBeUndefined();
  });

  it('enforces global per-minute limit across all users without burning rejected users quota', async () => {
    const fake = createFakeRedis();
    const service = new TranslateRateLimitService(fake.redis, {
      TRANSLATE_RATE_LIMIT_USER_PER_MINUTE: 5,
      TRANSLATE_RATE_LIMIT_USER_PER_DAY: 50,
      TRANSLATE_RATE_LIMIT_GLOBAL_PER_MINUTE: 3,
    } as CustomConfigService);

    await service.consume(userA);
    await service.consume(userA);
    fake.advanceMs(10_000);
    await service.consume(userB);

    // Global minute limit (3) reached -> userC must be rejected with ~50s Retry-After
    await expect(service.consume(userC)).rejects.toMatchObject({
      status: 429,
      retryAfterSeconds: 50,
    });

    // userC's own counters should remain untouched
    expect(
      fake.store.get(`${TRANSLATE_RATE_LIMIT_KEY_PREFIX}:user:${userC}:min`),
    ).toBeUndefined();
    expect(
      fake.store.get(`${TRANSLATE_RATE_LIMIT_KEY_PREFIX}:user:${userC}:day`),
    ).toBeUndefined();

    // Once global minute window expires, userC can proceed
    fake.advanceMs(50_000);
    await expect(service.consume(userC)).resolves.toBeUndefined();
  });

  it('fails open with a warning log when Redis throws an error', async () => {
    const evalMock = jest
      .fn()
      .mockRejectedValueOnce(new Error('Connection refused'));
    const service = new TranslateRateLimitService(
      { eval: evalMock } as unknown as Redis,
      {} as CustomConfigService,
    );

    await expect(service.consume(userA)).resolves.toBeUndefined();
    expect(warnSpy).toHaveBeenCalledWith(
      'Translate rate limit Redis check failed; failing open (reason=Error)',
    );
  });

  it.each<unknown>([
    'unexpected',
    [null, null, null],
    [0, -1, 99],
    [0, 0, 1],
    [0, 10, 4],
    [0, 1.5, 1],
    [1, 5, 1],
    [1, 0, 0, 0],
    ['0', '10', '1'],
  ])(
    'fails open with a warning log when Redis returns malformed response %p',
    async (malformed) => {
      const evalMock = jest.fn().mockResolvedValueOnce(malformed);
      const service = new TranslateRateLimitService(
        { eval: evalMock } as unknown as Redis,
        {} as CustomConfigService,
      );

      await expect(service.consume(userA)).resolves.toBeUndefined();
      expect(warnSpy).toHaveBeenCalledWith(
        'Translate rate limit received unexpected Redis response; failing open',
      );
    },
  );

  it('fails open without enqueuing eval when Redis client status is not ready', async () => {
    const evalMock = jest.fn();
    const service = new TranslateRateLimitService(
      { status: 'reconnecting', eval: evalMock } as unknown as Redis,
      {} as CustomConfigService,
    );

    await expect(service.consume(userA)).resolves.toBeUndefined();
    expect(evalMock).not.toHaveBeenCalled();
    expect(warnSpy).toHaveBeenCalledWith(
      'Translate rate limit Redis client is not ready; failing open (status=reconnecting)',
    );
  });

  it('fails open with a warning log when Redis eval hangs past timeout and opens circuit during cooldown', async () => {
    jest.useFakeTimers();
    try {
      const evalMock = jest
        .fn()
        .mockReturnValueOnce(new Promise<unknown>(() => undefined))
        .mockResolvedValueOnce([1, 0, 0]);
      const service = new TranslateRateLimitService(
        { eval: evalMock } as unknown as Redis,
        {} as CustomConfigService,
      );

      const consumePromise = service.consume(userA);
      await jest.advanceTimersByTimeAsync(
        TRANSLATE_RATE_LIMIT_REDIS_TIMEOUT_MS,
      );

      await expect(consumePromise).resolves.toBeUndefined();
      expect(warnSpy).toHaveBeenCalledWith(
        'Translate rate limit Redis check failed; failing open (reason=TimeoutError)',
      );

      // During cooldown window, subsequent requests fail open without enqueuing new evals
      await expect(service.consume(userA)).resolves.toBeUndefined();
      expect(evalMock).toHaveBeenCalledTimes(1);

      // After cooldown expires, a single probe runs and closes the circuit on success
      await jest.advanceTimersByTimeAsync(TRANSLATE_RATE_LIMIT_COOLDOWN_MS);
      await expect(service.consume(userA)).resolves.toBeUndefined();
      expect(evalMock).toHaveBeenCalledTimes(2);
    } finally {
      jest.useRealTimers();
    }
  });

  it('fails open without enqueuing eval once in-flight limit is reached', async () => {
    jest.useFakeTimers();
    try {
      const resolvers: Array<(value: unknown) => void> = [];
      const evalMock = jest.fn(
        () =>
          new Promise<unknown>((resolve) => {
            resolvers.push(resolve);
          }),
      );
      const service = new TranslateRateLimitService(
        { eval: evalMock } as unknown as Redis,
        {} as CustomConfigService,
      );

      const pending = Array.from(
        { length: TRANSLATE_RATE_LIMIT_MAX_IN_FLIGHT },
        () => service.consume(userA),
      );
      expect(evalMock).toHaveBeenCalledTimes(
        TRANSLATE_RATE_LIMIT_MAX_IN_FLIGHT,
      );

      // Excess concurrent request fails open immediately without calling redis.eval
      await expect(service.consume(userA)).resolves.toBeUndefined();
      expect(evalMock).toHaveBeenCalledTimes(
        TRANSLATE_RATE_LIMIT_MAX_IN_FLIGHT,
      );
      expect(warnSpy).toHaveBeenCalledWith(
        'Translate rate limit Redis in-flight limit reached; failing open',
      );

      resolvers.forEach((resolve) => resolve([1, 0, 0]));
      await Promise.all(pending);
    } finally {
      jest.useRealTimers();
    }
  });

  it('bounds half-open probes by in-flight limit and recovers once a slot settles', async () => {
    jest.useFakeTimers();
    try {
      const resolvers: Array<(value: unknown) => void> = [];
      const evalMock = jest.fn(
        () =>
          new Promise<unknown>((resolve) => {
            resolvers.push(resolve);
          }),
      );
      const service = new TranslateRateLimitService(
        { eval: evalMock } as unknown as Redis,
        {} as CustomConfigService,
      );

      // Fill all in-flight slots and let their request timeouts open the circuit
      const stalled = Array.from(
        { length: TRANSLATE_RATE_LIMIT_MAX_IN_FLIGHT },
        () => service.consume(userA),
      );
      await jest.advanceTimersByTimeAsync(
        TRANSLATE_RATE_LIMIT_REDIS_TIMEOUT_MS,
      );
      await Promise.all(stalled);
      expect(evalMock).toHaveBeenCalledTimes(
        TRANSLATE_RATE_LIMIT_MAX_IN_FLIGHT,
      );

      // Even after cooldown expires, a half-open probe must not exceed MAX_IN_FLIGHT
      await jest.advanceTimersByTimeAsync(TRANSLATE_RATE_LIMIT_COOLDOWN_MS);
      await expect(service.consume(userA)).resolves.toBeUndefined();
      expect(evalMock).toHaveBeenCalledTimes(
        TRANSLATE_RATE_LIMIT_MAX_IN_FLIGHT,
      );

      // Once one stalled Redis promise settles, a single recovery probe runs
      resolvers[0]([1, 0, 0]);
      await Promise.resolve();
      await Promise.resolve();

      evalMock.mockResolvedValueOnce([1, 0, 0]);
      await expect(service.consume(userA)).resolves.toBeUndefined();
      expect(evalMock).toHaveBeenCalledTimes(
        TRANSLATE_RATE_LIMIT_MAX_IN_FLIGHT + 1,
      );

      resolvers.slice(1).forEach((resolve) => resolve([1, 0, 0]));
    } finally {
      jest.useRealTimers();
    }
  });

  it('does not let an earlier ordinary request clear a newly opened circuit', async () => {
    jest.useFakeTimers();
    try {
      let resolveSecond!: (value: unknown) => void;
      const evalMock = jest
        .fn()
        .mockReturnValueOnce(new Promise<unknown>(() => undefined))
        .mockReturnValueOnce(
          new Promise<unknown>((resolve) => {
            resolveSecond = resolve;
          }),
        )
        .mockResolvedValueOnce([1, 0, 0]);
      const service = new TranslateRateLimitService(
        { eval: evalMock } as unknown as Redis,
        {} as CustomConfigService,
      );

      // Request A starts at t=0
      const reqA = service.consume(userA);
      await jest.advanceTimersByTimeAsync(500);

      // Request B starts at t=500 before circuit opens
      const reqB = service.consume(userA);
      await jest.advanceTimersByTimeAsync(500);

      // At t=1000, Request A times out and opens circuit until t=11000
      await expect(reqA).resolves.toBeUndefined();

      // At t=1100, Request B succeeds, but must NOT clear the newly opened circuit
      await jest.advanceTimersByTimeAsync(100);
      resolveSecond([1, 0, 0]);
      await expect(reqB).resolves.toBeUndefined();

      // At t=1200 (still inside cooldown), Request C fails open without calling eval
      await jest.advanceTimersByTimeAsync(100);
      await expect(service.consume(userA)).resolves.toBeUndefined();
      expect(evalMock).toHaveBeenCalledTimes(2);

      // After cooldown expires at t=11000, half-open probe runs and succeeds
      await jest.advanceTimersByTimeAsync(
        TRANSLATE_RATE_LIMIT_COOLDOWN_MS - 200,
      );
      await expect(service.consume(userA)).resolves.toBeUndefined();
      expect(evalMock).toHaveBeenCalledTimes(3);
    } finally {
      jest.useRealTimers();
    }
  });
});

describe('Translate rate limit env validation', () => {
  const baseEnv = {
    IDP_URL: 'https://idp.example.com',
    IDP_BASE_URL: 'https://idp.example.com',
    DATABASE_URL: 'postgresql://localhost:5432/ziggle',
    SWAGGER_USER: 'admin',
    SWAGGER_PASSWORD: 'password',
    SWAGGER_AUTH_URL: 'https://idp.example.com/auth',
    SWAGGER_TOKEN_URL: 'https://idp.example.com/token',
    FCM_PROJECT_ID: 'proj',
    FCM_CLIENT_EMAIL: 'fcm@example.com',
    FCM_PRIVATE_KEY: 'key',
    AWS_S3_BUCKET_NAME: 'bucket',
    AWS_S3_REGION: 'ap-northeast-2',
    CLIENT_ID: 'client-id',
    CLIENT_SECRET: 'client-secret',
    REDIS_HOST: 'localhost',
    REDIS_PORT: '6379',
    FCM_DELAY: '0',
    GROUPS_URL: 'https://groups.example.com',
    API_URL: 'http://localhost:3000',
    CORS_ALLOWED_ORIGINS: 'http://localhost:3000',
    CRAWLING_UPTIME_URI: 'https://uptime.example.com',
    JWT_SECRET: 'test-secret',
    JWT_ISSUER: 'ziggle',
    JWT_AUDIENCE: 'ziggle',
    JWT_EXPIRE: '1h',
    REFRESH_TOKEN_EXPIRE: '7d',
    LETSUR_GATEWAY_URL: 'https://gateway.example.com',
    LETSUR_API_KEY: 'api-key',
    LLM_MODEL: 'gpt-4o-mini',
  };

  it('passes when optional rate limit env variables are omitted', () => {
    const validated = validate(baseEnv);
    expect(validated.TRANSLATE_RATE_LIMIT_USER_PER_MINUTE).toBeUndefined();
    expect(validated.TRANSLATE_RATE_LIMIT_USER_PER_DAY).toBeUndefined();
    expect(validated.TRANSLATE_RATE_LIMIT_GLOBAL_PER_MINUTE).toBeUndefined();
  });

  it('parses valid positive integer overrides', () => {
    const validated = validate({
      ...baseEnv,
      TRANSLATE_RATE_LIMIT_USER_PER_MINUTE: '2',
      TRANSLATE_RATE_LIMIT_USER_PER_DAY: '50',
      TRANSLATE_RATE_LIMIT_GLOBAL_PER_MINUTE: '10',
    });
    expect(validated.TRANSLATE_RATE_LIMIT_USER_PER_MINUTE).toBe(2);
    expect(validated.TRANSLATE_RATE_LIMIT_USER_PER_DAY).toBe(50);
    expect(validated.TRANSLATE_RATE_LIMIT_GLOBAL_PER_MINUTE).toBe(10);
  });

  it.each([
    { TRANSLATE_RATE_LIMIT_USER_PER_MINUTE: '0' },
    { TRANSLATE_RATE_LIMIT_USER_PER_MINUTE: '-1' },
    { TRANSLATE_RATE_LIMIT_USER_PER_DAY: '1.5' },
    { TRANSLATE_RATE_LIMIT_GLOBAL_PER_MINUTE: 'invalid' },
  ])('rejects invalid override %p', (override) => {
    expect(() => validate({ ...baseEnv, ...override })).toThrow();
  });

  it('exposes numeric overrides through CustomConfigService with ConfigModule validation', async () => {
    const moduleRef = await Test.createTestingModule({
      imports: [
        ConfigModule.forRoot({
          ignoreEnvFile: true,
          validate: () =>
            validate({
              ...baseEnv,
              TRANSLATE_RATE_LIMIT_USER_PER_MINUTE: '2',
              TRANSLATE_RATE_LIMIT_USER_PER_DAY: '50',
              TRANSLATE_RATE_LIMIT_GLOBAL_PER_MINUTE: '10',
            }),
        }),
      ],
      providers: [CustomConfigService],
    }).compile();

    try {
      const configService = moduleRef.get(CustomConfigService);
      expect(configService.TRANSLATE_RATE_LIMIT_USER_PER_MINUTE).toBe(2);
      expect(configService.TRANSLATE_RATE_LIMIT_USER_PER_DAY).toBe(50);
      expect(configService.TRANSLATE_RATE_LIMIT_GLOBAL_PER_MINUTE).toBe(10);
    } finally {
      await moduleRef.close();
    }
  });
});
