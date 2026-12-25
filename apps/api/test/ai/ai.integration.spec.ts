jest.mock('@lib/custom-config', () =>
  jest.requireActual('@lib/custom-config/custom-config.service'),
);

import { getRedisConnectionToken } from '@nestjs-modules/ioredis';
import { INestApplication, Logger } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { Prisma, User } from '@generated/prisma/client';
import { PrismaService } from '@lib/prisma';
import {
  CustomConfigService,
  DEFAULT_TRANSLATE_RATE_LIMIT_GLOBAL_PER_MINUTE,
  DEFAULT_TRANSLATE_RATE_LIMIT_USER_PER_DAY,
  DEFAULT_TRANSLATE_RATE_LIMIT_USER_PER_MINUTE,
} from '@lib/custom-config';
import { sign } from 'jsonwebtoken';
import request from 'supertest';
import { AiController } from '../../src/ai/ai.controller';
import { AiService } from '../../src/ai/ai.service';
import { TRANSLATE_RATE_LIMIT_MESSAGE } from '../../src/ai/translate-rate-limit.exception';
import { TranslateRateLimitInterceptor } from '../../src/ai/translate-rate-limit.interceptor';
import { TranslateRateLimitService } from '../../src/ai/translate-rate-limit.service';
import { AuthRepository } from '../../src/auth/auth.repository';
import { AuthService } from '../../src/auth/auth.service';
import { JwtGuard } from '../../src/auth/guard/jwt.guard';
import { JwtStrategy } from '../../src/auth/guard/jwt.strategy';
import { LlmService } from '../../src/shared/llm/llm.service';

interface CounterEntry {
  count: number;
  expiresAtMs: number;
}

function createInMemoryRedis() {
  let nowMs = 1_700_000_000_000;
  let nextError: Error | null = null;
  const store = new Map<string, CounterEntry>();

  const getValidEntry = (key: string): CounterEntry | undefined => {
    const entry = store.get(key);
    if (!entry) {
      return undefined;
    }
    if (entry.expiresAtMs <= nowMs) {
      store.delete(key);
      return undefined;
    }
    return entry;
  };

  return {
    eval: jest.fn(
      async (
        _script: string,
        numKeys: number,
        ...args: (string | number)[]
      ): Promise<[number, number, number]> => {
        if (nextError) {
          const error = nextError;
          nextError = null;
          throw error;
        }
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
            const pttlMs = Math.max(
              1000,
              (entry?.expiresAtMs ?? nowMs) - nowMs,
            );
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
          }
        }

        return [1, 0, 0];
      },
    ),
    reset() {
      nowMs = 1_700_000_000_000;
      nextError = null;
      store.clear();
    },
    advanceMs(ms: number) {
      nowMs += ms;
    },
    failNextWith(error: Error) {
      nextError = error;
    },
  };
}

describe('AI translate API', () => {
  let app: INestApplication;
  let users: Map<string, User>;
  const userUuid = '123e4567-e89b-42d3-a456-426614174000';
  const secondUserUuid = '123e4567-e89b-42d3-a456-426614174002';
  const missingUuid = '123e4567-e89b-42d3-a456-426614174001';
  const secret = 'ai-integration-test-secret';
  const findUniqueOrThrow = jest.fn();
  const translateMock = jest.fn();
  const fakeRedis = createInMemoryRedis();
  const rateLimitConfig = {
    TRANSLATE_RATE_LIMIT_USER_PER_MINUTE:
      DEFAULT_TRANSLATE_RATE_LIMIT_USER_PER_MINUTE,
    TRANSLATE_RATE_LIMIT_USER_PER_DAY:
      DEFAULT_TRANSLATE_RATE_LIMIT_USER_PER_DAY,
    TRANSLATE_RATE_LIMIT_GLOBAL_PER_MINUTE:
      DEFAULT_TRANSLATE_RATE_LIMIT_GLOBAL_PER_MINUTE,
  };

  const token = (uuid: string, signingSecret = secret) =>
    sign({}, signingSecret, {
      subject: uuid,
      issuer: 'ziggle-test',
      audience: 'ziggle-test',
      expiresIn: '1h',
    });

  beforeAll(async () => {
    const prisma = { user: { findUniqueOrThrow } };
    const authRepository = new AuthRepository(
      prisma as unknown as PrismaService,
    );
    const module = await Test.createTestingModule({
      controllers: [AiController],
      providers: [
        AiService,
        TranslateRateLimitService,
        TranslateRateLimitInterceptor,
        JwtStrategy,
        JwtGuard,
        { provide: getRedisConnectionToken(), useValue: fakeRedis },
        { provide: LlmService, useValue: { translate: translateMock } },
        {
          provide: AuthService,
          useValue: {
            findUserByUuid: (uuid: string) =>
              authRepository.findUserByUuid(uuid),
          },
        },
        {
          provide: CustomConfigService,
          useValue: {
            JWT_SECRET: secret,
            JWT_ISSUER: 'ziggle-test',
            JWT_AUDIENCE: 'ziggle-test',
            get TRANSLATE_RATE_LIMIT_USER_PER_MINUTE() {
              return rateLimitConfig.TRANSLATE_RATE_LIMIT_USER_PER_MINUTE;
            },
            get TRANSLATE_RATE_LIMIT_USER_PER_DAY() {
              return rateLimitConfig.TRANSLATE_RATE_LIMIT_USER_PER_DAY;
            },
            get TRANSLATE_RATE_LIMIT_GLOBAL_PER_MINUTE() {
              return rateLimitConfig.TRANSLATE_RATE_LIMIT_GLOBAL_PER_MINUTE;
            },
          },
        },
      ],
    }).compile();

    app = module.createNestApplication();
    app.useLogger(false);
    await app.init();
  });

  beforeEach(() => {
    users = new Map([
      [
        userUuid,
        {
          uuid: userUuid,
          name: 'Test user',
          email: null,
          picture: null,
          createdAt: new Date(),
          consent: new Date(),
          isAdmin: false,
        },
      ],
      [
        secondUserUuid,
        {
          uuid: secondUserUuid,
          name: 'Second user',
          email: null,
          picture: null,
          createdAt: new Date(),
          consent: new Date(),
          isAdmin: false,
        },
      ],
    ]);
    rateLimitConfig.TRANSLATE_RATE_LIMIT_USER_PER_MINUTE =
      DEFAULT_TRANSLATE_RATE_LIMIT_USER_PER_MINUTE;
    rateLimitConfig.TRANSLATE_RATE_LIMIT_USER_PER_DAY =
      DEFAULT_TRANSLATE_RATE_LIMIT_USER_PER_DAY;
    rateLimitConfig.TRANSLATE_RATE_LIMIT_GLOBAL_PER_MINUTE =
      DEFAULT_TRANSLATE_RATE_LIMIT_GLOBAL_PER_MINUTE;
    fakeRedis.reset();
    translateMock.mockReset();
    findUniqueOrThrow.mockReset();
    fakeRedis.eval.mockClear();
    findUniqueOrThrow.mockImplementation(async ({ where }) => {
      const user = users.get(where.uuid);
      if (!user) {
        throw new Prisma.PrismaClientKnownRequestError('User not found', {
          code: 'P2025',
          clientVersion: '7.8.0',
        });
      }
      return { ...user };
    });
  });

  afterAll(async () => {
    await app.close();
  });

  const postTranslate = (body: object, caller = userUuid) =>
    request(app.getHttpServer())
      .post('/ai/translate')
      .auth(token(caller), { type: 'bearer' })
      .send(body);

  it('translates text and normalizes targetLang en to en-US', async () => {
    translateMock.mockResolvedValueOnce('<p>Hello world!</p>');

    const response = await postTranslate({
      text: '<p>안녕 세상!</p>',
      targetLang: 'en',
    }).expect(200);

    expect(translateMock).toHaveBeenCalledWith({
      text: '<p>안녕 세상!</p>',
      targetLang: 'en-US',
    });
    expect(response.body).toEqual({
      text: '<p>Hello world!</p>',
      lang: 'en-US',
    });
  });

  it('accepts targetLang en-US directly', async () => {
    translateMock.mockResolvedValueOnce('Notice content');

    const response = await postTranslate({
      text: '공지 내용',
      targetLang: 'en-US',
    }).expect(200);

    expect(translateMock).toHaveBeenCalledWith({
      text: '공지 내용',
      targetLang: 'en-US',
    });
    expect(response.body).toEqual({
      text: 'Notice content',
      lang: 'en-US',
    });
  });

  it('translates text into ko', async () => {
    translateMock.mockResolvedValueOnce('안녕하세요');

    const response = await postTranslate({
      text: 'Hello',
      targetLang: 'ko',
    }).expect(200);

    expect(translateMock).toHaveBeenCalledWith({
      text: 'Hello',
      targetLang: 'ko',
    });
    expect(response.body).toEqual({
      text: '안녕하세요',
      lang: 'ko',
    });
  });

  it('accepts text at the maximum allowed length', async () => {
    const maxText = 'a'.repeat(50000);
    translateMock.mockResolvedValueOnce('translated');

    await postTranslate({ text: maxText, targetLang: 'en' }).expect(200);

    expect(translateMock).toHaveBeenCalledWith({
      text: maxText,
      targetLang: 'en-US',
    });
  });

  it('ignores unrelated fields in the request body', async () => {
    translateMock.mockResolvedValueOnce('Hello');

    const response = await postTranslate({
      text: '안녕',
      targetLang: 'en',
      extraField: 'ignored',
    }).expect(200);

    expect(translateMock).toHaveBeenCalledWith({
      text: '안녕',
      targetLang: 'en-US',
    });
    expect(response.body).toEqual({
      text: 'Hello',
      lang: 'en-US',
    });
  });

  it('rejects unauthenticated requests', async () => {
    await request(app.getHttpServer())
      .post('/ai/translate')
      .send({ text: '안녕', targetLang: 'en' })
      .expect(401);

    expect(translateMock).not.toHaveBeenCalled();
  });

  it('rejects JWTs signed with another secret', async () => {
    await request(app.getHttpServer())
      .post('/ai/translate')
      .auth(token(userUuid, 'wrong-secret'), { type: 'bearer' })
      .send({ text: '안녕', targetLang: 'en' })
      .expect(401);

    expect(translateMock).not.toHaveBeenCalled();
  });

  it('rejects tokens for users who no longer exist', async () => {
    await postTranslate({ text: '안녕', targetLang: 'en' }, missingUuid).expect(
      401,
    );

    expect(translateMock).not.toHaveBeenCalled();
  });

  it('requires user consent', async () => {
    users.get(userUuid)!.consent = null;

    await postTranslate({ text: '안녕', targetLang: 'en' }).expect(403);

    expect(translateMock).not.toHaveBeenCalled();
  });

  it('rejects text exceeding the maximum allowed length', async () => {
    await postTranslate({
      text: 'a'.repeat(50001),
      targetLang: 'en',
    }).expect(400);
    expect(translateMock).not.toHaveBeenCalled();
  });

  it.each([
    {},
    { targetLang: 'en' },
    { text: '', targetLang: 'en' },
    { text: '   \n\t ', targetLang: 'en' },
    { text: 123, targetLang: 'en' },
    { text: '안녕' },
    { text: '안녕', targetLang: 'ja' },
    { text: '안녕', targetLang: 'EN' },
    { text: '안녕', targetLang: 123 },
  ])('rejects invalid request body %p', async (body) => {
    await postTranslate(body).expect(400);
    expect(translateMock).not.toHaveBeenCalled();
  });

  it('logs upstream errors and returns a generic 500 error', async () => {
    const loggerErrorSpy = jest
      .spyOn(Logger.prototype, 'error')
      .mockImplementation();
    translateMock.mockRejectedValueOnce(
      new Error('Gateway 502: internal upstream failure'),
    );

    const response = await postTranslate({
      text: '안녕',
      targetLang: 'en',
    }).expect(500);

    expect(response.body.message).toBe('Failed to translate text');
    expect(response.body.message).not.toContain('502');
    expect(loggerErrorSpy).toHaveBeenCalledWith(
      'Failed to translate text to en-US',
      expect.stringContaining('Gateway 502: internal upstream failure'),
    );
    loggerErrorSpy.mockRestore();
  });

  describe('rate limiting', () => {
    it('returns 429 with Retry-After after exceeding per-user minute limit and allows again after window expires', async () => {
      rateLimitConfig.TRANSLATE_RATE_LIMIT_USER_PER_MINUTE = 2;
      rateLimitConfig.TRANSLATE_RATE_LIMIT_GLOBAL_PER_MINUTE = 10;
      translateMock.mockResolvedValue('Hello');

      await postTranslate({ text: '안녕', targetLang: 'en' }).expect(200);
      fakeRedis.advanceMs(10_000);
      await postTranslate({ text: '안녕', targetLang: 'en' }).expect(200);

      const limited = await postTranslate({
        text: '안녕',
        targetLang: 'en',
      }).expect(429);

      expect(limited.headers['retry-after']).toBe('50');
      expect(limited.body).toEqual({
        statusCode: 429,
        message: TRANSLATE_RATE_LIMIT_MESSAGE,
        error: 'Too Many Requests',
      });
      expect(translateMock).toHaveBeenCalledTimes(2);

      // Another user is not affected by the first user's limit
      await postTranslate(
        { text: '안녕', targetLang: 'en' },
        secondUserUuid,
      ).expect(200);
      expect(translateMock).toHaveBeenCalledTimes(3);

      // After the window expires, the first user can translate again
      fakeRedis.advanceMs(50_000);
      await postTranslate({ text: '안녕', targetLang: 'en' }).expect(200);
      expect(translateMock).toHaveBeenCalledTimes(4);
    });

    it('runs auth (401/403) and validation (400) before rate limiting and does not consume quota on failures', async () => {
      rateLimitConfig.TRANSLATE_RATE_LIMIT_USER_PER_MINUTE = 1;
      rateLimitConfig.TRANSLATE_RATE_LIMIT_GLOBAL_PER_MINUTE = 1;
      translateMock.mockResolvedValue('Hello');

      // Invalid body (400) before limit does not consume quota
      await postTranslate({ text: '', targetLang: 'en' }).expect(400);
      expect(fakeRedis.eval).not.toHaveBeenCalled();

      // Valid request consumes the single quota slot
      await postTranslate({ text: '안녕', targetLang: 'en' }).expect(200);
      expect(translateMock).toHaveBeenCalledTimes(1);

      // Once rate-limited, invalid body still returns 400 (not 429)
      await postTranslate({ text: '', targetLang: 'en' }).expect(400);

      // Once rate-limited, unauthenticated (401) and unconsented (403) still run first
      await request(app.getHttpServer())
        .post('/ai/translate')
        .send({ text: '안녕', targetLang: 'en' })
        .expect(401);

      users.get(userUuid)!.consent = null;
      await postTranslate({ text: '안녕', targetLang: 'en' }).expect(403);

      // Valid request from a consented user hits 429
      users.get(userUuid)!.consent = new Date();
      const limited = await postTranslate({
        text: '안녕',
        targetLang: 'en',
      }).expect(429);
      expect(Number(limited.headers['retry-after'])).toBeGreaterThanOrEqual(1);
      expect(translateMock).toHaveBeenCalledTimes(1);
    });

    it('enforces global per-minute limit across all users with 429 and Retry-After', async () => {
      rateLimitConfig.TRANSLATE_RATE_LIMIT_USER_PER_MINUTE = 5;
      rateLimitConfig.TRANSLATE_RATE_LIMIT_GLOBAL_PER_MINUTE = 2;
      translateMock.mockResolvedValue('Hello');

      await postTranslate({ text: '안녕', targetLang: 'en' }, userUuid).expect(
        200,
      );
      await postTranslate(
        { text: '안녕', targetLang: 'en' },
        secondUserUuid,
      ).expect(200);

      const limitedFirst = await postTranslate(
        { text: '안녕', targetLang: 'en' },
        userUuid,
      ).expect(429);
      expect(limitedFirst.headers['retry-after']).toBe('60');

      const limitedSecond = await postTranslate(
        { text: '안녕', targetLang: 'en' },
        secondUserUuid,
      ).expect(429);
      expect(limitedSecond.headers['retry-after']).toBe('60');
      expect(translateMock).toHaveBeenCalledTimes(2);
    });

    it('fails open when Redis is unavailable and logs a warning without leaking text', async () => {
      const warnSpy = jest.spyOn(Logger.prototype, 'warn').mockImplementation();
      fakeRedis.failNextWith(new Error('Redis down'));
      translateMock.mockResolvedValueOnce('Hello');

      const response = await postTranslate({
        text: '비밀 텍스트 원문',
        targetLang: 'en',
      }).expect(200);

      expect(response.body).toEqual({ text: 'Hello', lang: 'en-US' });
      expect(translateMock).toHaveBeenCalledTimes(1);
      expect(warnSpy).toHaveBeenCalledTimes(1);
      expect(warnSpy.mock.calls[0][0]).not.toContain('비밀 텍스트 원문');
      warnSpy.mockRestore();
    });
  });
});
