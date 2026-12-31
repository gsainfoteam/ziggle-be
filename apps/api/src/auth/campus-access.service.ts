import {
  BadRequestException,
  ForbiddenException,
  Injectable,
  UnauthorizedException,
} from '@nestjs/common';
import { CampusAccessPolicy } from '@generated/prisma/client';
import {
  CustomConfigService,
  DEFAULT_CAMPUS_SESSION_RATE_LIMIT_PER_IP_PER_MINUTE,
} from '@lib/custom-config';
import { randomBytes } from 'node:crypto';
import { BlockList } from 'node:net';
import {
  isIpInSubnets,
  normalizeIpAddress,
  parseSubnetList,
} from '../shared/utils/ip-network.util';
import { CampusAccessRepository } from './campus-access.repository';
import { CampusRateLimitException } from './exceptions/campus-rate-limit.exception';
import {
  CAMPUS_ENROLLMENT_GRACE_DAYS,
  CAMPUS_ENROLLMENT_GRACE_MS,
  CAMPUS_SESSION_MS,
  CAMPUS_SESSION_SECONDS,
  CAMPUS_TOKEN_BYTES,
  CAMPUS_TOKEN_PATTERN,
} from './constants/campus-access.constants';
import { UpdateCampusPolicyDto } from './dto/req/updateCampusPolicy.dto';
import {
  CampusPolicyResDto,
  CampusStatusResDto,
} from './dto/res/campusAccessRes.dto';
import { CampusSession, IssuedCampusSession } from './types/campusSession.type';

@Injectable()
export class CampusAccessService {
  private readonly campusNetworks: BlockList;
  private readonly sessionRateLimitPerIpPerMinute: number;

  constructor(
    private readonly repository: CampusAccessRepository,
    config: CustomConfigService,
  ) {
    this.campusNetworks = parseSubnetList(config.CAMPUS_NETWORK_CIDRS);
    const configuredLimit = config.CAMPUS_SESSION_RATE_LIMIT_PER_IP_PER_MINUTE;
    this.sessionRateLimitPerIpPerMinute =
      typeof configuredLimit === 'number' &&
      Number.isFinite(configuredLimit) &&
      configuredLimit >= 1
        ? Math.floor(configuredLimit)
        : DEFAULT_CAMPUS_SESSION_RATE_LIMIT_PER_IP_PER_MINUTE;
  }

  async getPolicy(): Promise<CampusPolicyResDto> {
    const policy = await this.repository.findPolicy();
    return this.toPolicyResponse(policy);
  }

  async getStatus(token: unknown): Promise<CampusStatusResDto> {
    const [policy, session] = await Promise.all([
      this.getPolicy(),
      this.getSession(token),
    ]);
    return { ...policy, session };
  }

  async updatePolicy(
    body: UpdateCampusPolicyDto,
    updatedBy: string,
  ): Promise<CampusPolicyResDto> {
    const { startsAt, emailIssuedAt } = this.parsePolicyWindow(body);
    const policy = await this.repository.upsertPolicy({
      enabled: body.enabled,
      startsAt,
      emailIssuedAt,
      updatedBy,
    });
    return this.toPolicyResponse(policy);
  }

  async getSession(token: unknown): Promise<CampusSession | null> {
    if (!this.isSessionToken(token)) {
      return null;
    }
    return this.findActiveSession(token);
  }

  async issueSession(
    ip: string | undefined,
    existingToken: unknown,
  ): Promise<IssuedCampusSession> {
    // Repeated authentication preserves the original expiry, even after enrollment closes.
    if (this.isSessionToken(existingToken)) {
      const existing = await this.findActiveSession(existingToken);
      if (existing) {
        return { ...existing, token: existingToken };
      }
    }

    const policy = await this.getPolicy();
    if (!policy.acceptingNewSessions) {
      throw new ForbiddenException({
        code: 'CAMPUS_ENROLLMENT_CLOSED',
        message:
          'New campus authentication is closed. Please use your school account.',
      });
    }

    if (!ip || !isIpInSubnets(ip, this.campusNetworks)) {
      throw new ForbiddenException({
        code: 'CAMPUS_NETWORK_REQUIRED',
        message: 'Connect to the GIST network to authenticate.',
      });
    }

    const rateLimit = await this.repository.consumeSessionRateLimit(
      normalizeIpAddress(ip),
      this.sessionRateLimitPerIpPerMinute,
    );
    if (!rateLimit.allowed) {
      throw new CampusRateLimitException(rateLimit.retryAfterSeconds);
    }

    const token = randomBytes(CAMPUS_TOKEN_BYTES).toString('hex');
    const session: CampusSession = {
      expiresAt: new Date(Date.now() + CAMPUS_SESSION_MS).toISOString(),
    };
    await this.repository.saveSession(token, session);
    return { token, ...session };
  }

  async requireSession(token: unknown): Promise<void> {
    if (!(await this.getSession(token))) {
      throw new UnauthorizedException('Campus session missing or expired');
    }
  }

  async revokeSession(token: unknown): Promise<void> {
    if (this.isSessionToken(token)) {
      await this.repository.deleteSession(token);
    }
  }

  private async findActiveSession(
    token: string,
  ): Promise<CampusSession | null> {
    const session = await this.repository.findSession(token);
    if (!session || Date.parse(session.expiresAt) <= Date.now()) {
      return null;
    }
    return session;
  }

  private isSessionToken(token: unknown): token is string {
    return typeof token === 'string' && CAMPUS_TOKEN_PATTERN.test(token);
  }

  private parsePolicyWindow(body: UpdateCampusPolicyDto): {
    startsAt: Date;
    emailIssuedAt: Date;
  } {
    const startsAt = new Date(body.startsAt);
    const emailIssuedAt = new Date(body.emailIssuedAt);
    const endsAt = this.computeEnrollmentEnd(emailIssuedAt);

    if (
      !Number.isFinite(startsAt.getTime()) ||
      !Number.isFinite(emailIssuedAt.getTime()) ||
      startsAt.getTime() >= endsAt.getTime()
    ) {
      throw new BadRequestException(
        `Authentication start must precede email issuance + ${CAMPUS_ENROLLMENT_GRACE_DAYS} days`,
      );
    }

    return { startsAt, emailIssuedAt };
  }

  private computeEnrollmentEnd(emailIssuedAt: Date): Date {
    return new Date(emailIssuedAt.getTime() + CAMPUS_ENROLLMENT_GRACE_MS);
  }

  private toPolicyResponse(
    policy: CampusAccessPolicy | null,
  ): CampusPolicyResDto {
    const endsAt = policy
      ? this.computeEnrollmentEnd(policy.emailIssuedAt)
      : null;
    const now = Date.now();

    return {
      enabled: policy?.enabled ?? false,
      startsAt: policy?.startsAt ?? null,
      emailIssuedAt: policy?.emailIssuedAt ?? null,
      endsAt,
      acceptingNewSessions:
        policy !== null &&
        endsAt !== null &&
        policy.enabled &&
        now >= policy.startsAt.getTime() &&
        now < endsAt.getTime(),
      sessionDurationSeconds: CAMPUS_SESSION_SECONDS,
    };
  }
}
