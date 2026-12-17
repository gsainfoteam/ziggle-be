jest.mock('@lib/custom-config', () =>
  jest.requireActual('@lib/custom-config/custom-config.service'),
);

import { INestApplication, Logger } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { Prisma, User } from '@generated/prisma/client';
import { PrismaService } from '@lib/prisma';
import { CustomConfigService } from '@lib/custom-config';
import { sign } from 'jsonwebtoken';
import request from 'supertest';
import { AiController } from '../../src/ai/ai.controller';
import { AiService } from '../../src/ai/ai.service';
import { AuthRepository } from '../../src/auth/auth.repository';
import { AuthService } from '../../src/auth/auth.service';
import { JwtGuard } from '../../src/auth/guard/jwt.guard';
import { JwtStrategy } from '../../src/auth/guard/jwt.strategy';
import { LlmService } from '../../src/shared/llm/llm.service';

describe('AI translate API', () => {
  let app: INestApplication;
  let users: Map<string, User>;
  const userUuid = '123e4567-e89b-42d3-a456-426614174000';
  const missingUuid = '123e4567-e89b-42d3-a456-426614174001';
  const secret = 'ai-integration-test-secret';
  const findUniqueOrThrow = jest.fn();
  const translateMock = jest.fn();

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
        JwtStrategy,
        JwtGuard,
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
    ]);
    jest.resetAllMocks();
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
});
