import { Injectable } from '@nestjs/common';
import { CampusAccessPolicy } from '@generated/prisma/client';
import { PrismaService } from '@lib/prisma';
import { RedisService } from 'libs/redis/src';
import { createHash } from 'node:crypto';
import {
  CAMPUS_POLICY_ID,
  CAMPUS_RATE_LIMIT_PREFIX,
  CAMPUS_RATE_LIMIT_WINDOW_SECONDS,
  CAMPUS_SESSION_PREFIX,
  CAMPUS_SESSION_SECONDS,
} from './constants/campus-access.constants';
import { CampusSession } from './types/campusSession.type';

@Injectable()
export class CampusAccessRepository {
  constructor(
    private readonly prisma: PrismaService,
    private readonly redis: RedisService,
  ) {}

  findPolicy(): Promise<CampusAccessPolicy | null> {
    return this.prisma.campusAccessPolicy.findUnique({
      where: { id: CAMPUS_POLICY_ID },
    });
  }

  upsertPolicy(
    data: Pick<
      CampusAccessPolicy,
      'enabled' | 'startsAt' | 'emailIssuedAt' | 'updatedBy'
    >,
  ): Promise<CampusAccessPolicy> {
    return this.prisma.campusAccessPolicy.upsert({
      where: { id: CAMPUS_POLICY_ID },
      create: { id: CAMPUS_POLICY_ID, ...data },
      update: data,
    });
  }

  findSession(token: string): Promise<CampusSession | null> {
    return this.redis.get<CampusSession>(this.hashToken(token), {
      prefix: CAMPUS_SESSION_PREFIX,
    });
  }

  saveSession(token: string, session: CampusSession): Promise<void> {
    return this.redis.set(this.hashToken(token), session, {
      prefix: CAMPUS_SESSION_PREFIX,
      ttl: CAMPUS_SESSION_SECONDS,
    });
  }

  deleteSession(token: string): Promise<void> {
    return this.redis.del(this.hashToken(token), {
      prefix: CAMPUS_SESSION_PREFIX,
    });
  }

  consumeSessionRateLimit(
    ip: string,
    limit: number,
  ): Promise<{ allowed: boolean; retryAfterSeconds: number }> {
    return this.redis.consumeFixedWindowRateLimit(ip, {
      prefix: CAMPUS_RATE_LIMIT_PREFIX,
      ttl: CAMPUS_RATE_LIMIT_WINDOW_SECONDS,
      limit,
    });
  }

  private hashToken(token: string): string {
    return createHash('sha256').update(token).digest('hex');
  }
}
