jest.mock('@lib/custom-config', () =>
  jest.requireActual('@lib/custom-config/custom-config.service'),
);

import { INestApplication, UnauthorizedException } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { CustomConfigService } from '@lib/custom-config';
import { User } from '@generated/prisma/client';
import { sign } from 'jsonwebtoken';
import request from 'supertest';
import cookieParser from 'cookie-parser';
import express from 'express';
import { NoticeController } from '../../src/notice/notice.controller';
import { NoticeService } from '../../src/notice/notice.service';
import { CampusNoticeGuard } from '../../src/auth/guard/campus-notice.guard';
import { CampusAccessService } from '../../src/auth/campus-access.service';
import { CampusAccessController } from '../../src/auth/campus-access.controller';
import { CampusRateLimitException } from '../../src/auth/exceptions/campus-rate-limit.exception';
import { AuthService } from '../../src/auth/auth.service';
import { JwtStrategy } from '../../src/auth/guard/jwt.strategy';
import { JwtGuard } from '../../src/auth/guard/jwt.guard';
import { AdminGuard } from '../../src/auth/guard/admin.guard';
import {
  CAMPUS_COOKIE,
  CAMPUS_SESSION_SECONDS,
} from '../../src/auth/constants/campus-access.constants';
import {
  isIpInSubnets,
  parseSubnetList,
} from '../../src/shared/utils/ip-network.util';

describe('Campus notice and administrative HTTP authorization', () => {
  let app: INestApplication;
  const secret = 'campus-integration-test-secret';
  const uuid = '123e4567-e89b-42d3-a456-426614174000';
  let consent: Date | null;
  let isAdmin = false;
  const getNotice = jest.fn().mockResolvedValue({ id: 1 });
  const getNoticeList = jest.fn().mockResolvedValue({ notices: [] });
  const updatePolicy = jest.fn().mockResolvedValue({ enabled: true });
  const revokeSession = jest.fn().mockResolvedValue(undefined);
  const issueSession = jest.fn().mockResolvedValue({
    token: 'opaque-test-token',
    expiresAt: '2027-03-01T00:00:00Z',
  });
  const getStatus = jest.fn().mockResolvedValue({
    enabled: true,
    startsAt: '2027-02-14T00:00:00.000Z',
    emailIssuedAt: '2027-02-25T00:00:00.000Z',
    endsAt: '2027-03-04T00:00:00.000Z',
    acceptingNewSessions: true,
    sessionDurationSeconds: CAMPUS_SESSION_SECONDS,
    session: { expiresAt: '2027-03-01T00:00:00Z' },
  });
  const cookie = `${CAMPUS_COOKIE}=valid-session`;
  const token = () =>
    sign({}, secret, {
      subject: uuid,
      issuer: 'test',
      audience: 'test',
      expiresIn: '1h',
    });
  const policy = {
    enabled: true,
    startsAt: '2027-02-14T00:00:00+09:00',
    emailIssuedAt: '2027-02-25T00:00:00+09:00',
  };

  beforeAll(async () => {
    const module = await Test.createTestingModule({
      controllers: [NoticeController, CampusAccessController],
      providers: [
        CampusNoticeGuard,
        JwtStrategy,
        JwtGuard,
        AdminGuard,
        { provide: NoticeService, useValue: { getNotice, getNoticeList } },
        {
          provide: CampusAccessService,
          useValue: {
            getStatus,
            updatePolicy,
            revokeSession,
            issueSession,
            requireSession: async (value: string) => {
              if (value !== 'valid-session') throw new UnauthorizedException();
            },
          },
        },
        {
          provide: AuthService,
          useValue: {
            findUserByUuid: async () => ({ uuid, consent, isAdmin }) as User,
          },
        },
        {
          provide: CustomConfigService,
          useValue: {
            JWT_SECRET: secret,
            JWT_ISSUER: 'test',
            JWT_AUDIENCE: 'test',
          },
        },
      ],
    }).compile();
    app = module.createNestApplication();
    app.use(cookieParser());
    await app.init();
  });
  beforeEach(() => {
    consent = new Date();
    isAdmin = false;
    jest.clearAllMocks();
  });
  afterAll(async () => {
    await app?.close();
  });

  it('returns status with no-store cache headers', async () => {
    const response = await request(app.getHttpServer())
      .get('/auth/campus/status')
      .set('Cookie', cookie)
      .expect(200);
    expect(getStatus).toHaveBeenCalledWith('valid-session');
    expect(response.headers['cache-control']).toBe('no-store');
    expect(response.body.session).toEqual({
      expiresAt: '2027-03-01T00:00:00Z',
    });
  });

  it('issues an HttpOnly secure cookie without returning the bearer token', async () => {
    const response = await request(app.getHttpServer())
      .post('/auth/campus/session')
      .expect(201);
    expect(response.body).toEqual({
      expiresAt: '2027-03-01T00:00:00Z',
      scope: 'notice:read',
    });
    expect(response.headers['set-cookie'][0]).toMatch(
      /__Host-campus_session=opaque-test-token; Path=\/;.*HttpOnly; Secure; SameSite=Strict/,
    );
    expect(response.headers['cache-control']).toBe('no-store');
  });

  it('returns 429 with Retry-After when campus session rate limit is exceeded', async () => {
    issueSession.mockRejectedValueOnce(new CampusRateLimitException(42));
    const response = await request(app.getHttpServer())
      .post('/auth/campus/session')
      .expect(429);
    expect(response.headers['retry-after']).toBe('42');
    expect(response.headers['cache-control']).toBe('no-store');
    expect(response.body).toMatchObject({
      statusCode: 429,
      code: 'CAMPUS_RATE_LIMIT_EXCEEDED',
    });
  });

  it('revokes the session and clears the cookie with matching attributes', async () => {
    const response = await request(app.getHttpServer())
      .delete('/auth/campus/session')
      .set('Cookie', cookie)
      .expect(204);
    expect(revokeSession).toHaveBeenCalledWith('valid-session');
    expect(response.headers['set-cookie'][0]).toMatch(
      /__Host-campus_session=; Path=\/; Expires=Thu, 01 Jan 1970 00:00:00 GMT; HttpOnly; Secure; SameSite=Strict/,
    );
    expect(response.headers['cache-control']).toBe('no-store');
  });

  it('restricts policy updates to consenting administrators', async () => {
    await request(app.getHttpServer())
      .patch('/auth/campus/policy')
      .set('Cookie', cookie)
      .send(policy)
      .expect(401);
    await request(app.getHttpServer())
      .patch('/auth/campus/policy')
      .set('Authorization', `Bearer ${token()}`)
      .send(policy)
      .expect(403);
    isAdmin = true;
    consent = null;
    await request(app.getHttpServer())
      .patch('/auth/campus/policy')
      .set('Authorization', `Bearer ${token()}`)
      .send(policy)
      .expect(403);
    consent = new Date();
    await request(app.getHttpServer())
      .patch('/auth/campus/policy')
      .set('Authorization', `Bearer ${token()}`)
      .send(policy)
      .expect(200);
    expect(updatePolicy).toHaveBeenCalledTimes(1);
    expect(updatePolicy).toHaveBeenCalledWith(policy, uuid);
  });

  it.each([
    { ...policy, enabled: 'true' },
    { ...policy, startsAt: '2027-02-14' },
    { ...policy, emailIssuedAt: '2027-02-25T00:00:00' },
  ])('rejects invalid administrative input %j', async (body) => {
    isAdmin = true;
    await request(app.getHttpServer())
      .patch('/auth/campus/policy')
      .set('Authorization', `Bearer ${token()}`)
      .send(body)
      .expect(400);
    expect(updatePolicy).not.toHaveBeenCalled();
  });

  it('allows campus list/detail with an explicitly absent user identity', async () => {
    await request(app.getHttpServer())
      .get('/notice')
      .set('Cookie', cookie)
      .expect(200);
    await request(app.getHttpServer())
      .get('/notice/1?isViewed=true')
      .set('Cookie', cookie)
      .expect(200);
    expect(getNoticeList).toHaveBeenCalledWith(expect.anything(), undefined);
    expect(getNotice).toHaveBeenCalledWith(
      1,
      expect.objectContaining({ isViewed: true }),
      undefined,
    );
  });

  it('rejects missing/invalid sessions', async () => {
    await request(app.getHttpServer()).get('/notice').expect(401);
    await request(app.getHttpServer())
      .get('/notice')
      .set('Cookie', `${CAMPUS_COOKIE}=wrong`)
      .expect(401);
    expect(getNoticeList).not.toHaveBeenCalled();
  });

  it.each([
    ['post', '/notice'],
    ['patch', '/notice/1/bookmark'],
    ['delete', '/notice/1'],
    ['post', '/notice/1/reaction'],
  ])('rejects campus-only %s %s', async (method, path) => {
    const client = request(app.getHttpServer());
    const response =
      method === 'post'
        ? client.post(path)
        : method === 'patch'
          ? client.patch(path)
          : client.delete(path);
    await response.set('Cookie', cookie).send({}).expect(401);
  });

  it('does not fall back to campus for empty/invalid JWTs or missing consent', async () => {
    await request(app.getHttpServer())
      .get('/notice')
      .set('Cookie', cookie)
      .set('Authorization', '')
      .expect(401);
    await request(app.getHttpServer())
      .get('/notice')
      .set('Cookie', cookie)
      .set('Authorization', 'Bearer invalid')
      .expect(401);
    consent = null;
    await request(app.getHttpServer())
      .get('/notice')
      .set('Cookie', cookie)
      .set('Authorization', `Bearer ${token()}`)
      .expect(403);
    expect(getNoticeList).not.toHaveBeenCalled();
  });

  it('preserves logged-in user identity and read processing', async () => {
    await request(app.getHttpServer())
      .get('/notice/1?isViewed=true')
      .set('Cookie', cookie)
      .set('Authorization', `Bearer ${token()}`)
      .expect(200);
    expect(getNotice).toHaveBeenCalledWith(
      1,
      expect.objectContaining({ isViewed: true }),
      uuid,
    );
  });
});

describe('Proxy trust', () => {
  it('ignores forwarded headers from untrusted peers', async () => {
    const app = express();
    const trusted = parseSubnetList('192.0.2.0/24');
    app.set('trust proxy', (ip: string) => isIpInSubnets(ip, trusted));
    app.get('/', (req, res) => {
      res.json({
        campus: isIpInSubnets(req.ip, parseSubnetList('203.237.32.0/19')),
      });
    });
    await request(app)
      .get('/')
      .set('X-Forwarded-For', '203.237.40.1')
      .set('X-Real-IP', '203.237.40.1')
      .expect(200, { campus: false });
  });

  it('stops at the first untrusted hop rather than a forged leftmost IP', async () => {
    const app = express();
    const trusted = parseSubnetList('127.0.0.0/8,::1/128');
    app.set('trust proxy', (ip: string) => isIpInSubnets(ip, trusted));
    app.get('/', (req, res) => {
      res.json({ ip: req.ip });
    });
    await request(app)
      .get('/')
      .set('X-Forwarded-For', '203.237.40.1, 8.8.8.8')
      .expect(200, { ip: '8.8.8.8' });
    await request(app)
      .get('/')
      .set('X-Forwarded-For', '203.237.40.1')
      .expect(200, { ip: '203.237.40.1' });
  });
});
