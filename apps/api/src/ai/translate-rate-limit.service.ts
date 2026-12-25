import { InjectRedis } from '@nestjs-modules/ioredis';
import { Injectable, Logger } from '@nestjs/common';
import {
  CustomConfigService,
  DEFAULT_TRANSLATE_RATE_LIMIT_GLOBAL_PER_MINUTE,
  DEFAULT_TRANSLATE_RATE_LIMIT_USER_PER_DAY,
  DEFAULT_TRANSLATE_RATE_LIMIT_USER_PER_MINUTE,
} from '@lib/custom-config';
import { Loggable } from '@lib/logger/decorator/loggable';
import Redis from 'ioredis';
import { Trace } from '../otel/trace.decorator';
import { TranslateRateLimitException } from './translate-rate-limit.exception';

export const TRANSLATE_RATE_LIMIT_MINUTE_WINDOW_SECONDS = 60;
export const TRANSLATE_RATE_LIMIT_DAY_WINDOW_SECONDS = 86_400;
export const TRANSLATE_RATE_LIMIT_REDIS_TIMEOUT_MS = 1_000;
export const TRANSLATE_RATE_LIMIT_MAX_IN_FLIGHT = 16;
export const TRANSLATE_RATE_LIMIT_COOLDOWN_MS = 10_000;
export const TRANSLATE_RATE_LIMIT_KEY_PREFIX = 'rate-limit:{ai:translate}';

const BLOCKED_SCOPE_BY_INDEX: Record<number, string> = {
  1: 'user_minute',
  2: 'user_day',
  3: 'global_minute',
};

/**
 * Atomically checks user-minute, user-day, and global-minute fixed-window
 * counters before incrementing any of them. Rejected requests do not burn
 * quota in other buckets, and missing TTLs are healed automatically.
 */
export const TRANSLATE_RATE_LIMIT_LUA_SCRIPT = `
local limits = { tonumber(ARGV[1]), tonumber(ARGV[3]), tonumber(ARGV[5]) }
local windows = { tonumber(ARGV[2]), tonumber(ARGV[4]), tonumber(ARGV[6]) }

local blocked = false
local maxRetryAfter = 0
local blockedBucket = 0

for i = 1, 3 do
  local current = tonumber(redis.call('GET', KEYS[i])) or 0
  if current >= limits[i] then
    blocked = true
    local pttl = redis.call('PTTL', KEYS[i])
    if pttl == -1 then
      redis.call('EXPIRE', KEYS[i], windows[i])
      pttl = windows[i] * 1000
    elseif pttl <= 0 then
      pttl = 1000
    end
    local retryAfter = math.ceil(pttl / 1000)
    if retryAfter > maxRetryAfter then
      maxRetryAfter = retryAfter
      blockedBucket = i
    end
  end
end

if blocked then
  return { 0, maxRetryAfter, blockedBucket }
end

for i = 1, 3 do
  local newCount = redis.call('INCR', KEYS[i])
  if newCount == 1 then
    redis.call('EXPIRE', KEYS[i], windows[i])
  else
    local ttl = redis.call('TTL', KEYS[i])
    if ttl < 0 then
      redis.call('EXPIRE', KEYS[i], windows[i])
    end
  end
end

return { 1, 0, 0 }
`;

@Injectable()
@Loggable()
@Trace()
export class TranslateRateLimitService {
  private readonly logger = new Logger(TranslateRateLimitService.name);
  private inFlightEvalCount = 0;
  private circuitOpenUntilMs = 0;
  private probeInFlight = false;

  constructor(
    @InjectRedis() private readonly redis: Redis,
    private readonly configService: CustomConfigService,
  ) {}

  async consume(userUuid: string): Promise<void> {
    if (
      typeof this.redis.status === 'string' &&
      this.redis.status !== 'ready'
    ) {
      this.logger.warn(
        `Translate rate limit Redis client is not ready; failing open (status=${this.redis.status})`,
      );
      return;
    }

    const isHalfOpenProbe = this.circuitOpenUntilMs > 0;
    if (isHalfOpenProbe) {
      if (Date.now() < this.circuitOpenUntilMs || this.probeInFlight) {
        this.logger.debug(
          'Translate rate limit Redis circuit is open; failing open',
        );
        return;
      }
    }

    if (this.inFlightEvalCount >= TRANSLATE_RATE_LIMIT_MAX_IN_FLIGHT) {
      this.logger.warn(
        'Translate rate limit Redis in-flight limit reached; failing open',
      );
      return;
    }

    if (isHalfOpenProbe) {
      this.probeInFlight = true;
    }

    const userPerMinute = this.resolveLimit(
      this.configService.TRANSLATE_RATE_LIMIT_USER_PER_MINUTE,
      DEFAULT_TRANSLATE_RATE_LIMIT_USER_PER_MINUTE,
    );
    const userPerDay = this.resolveLimit(
      this.configService.TRANSLATE_RATE_LIMIT_USER_PER_DAY,
      DEFAULT_TRANSLATE_RATE_LIMIT_USER_PER_DAY,
    );
    const globalPerMinute = this.resolveLimit(
      this.configService.TRANSLATE_RATE_LIMIT_GLOBAL_PER_MINUTE,
      DEFAULT_TRANSLATE_RATE_LIMIT_GLOBAL_PER_MINUTE,
    );

    const userMinuteKey = `${TRANSLATE_RATE_LIMIT_KEY_PREFIX}:user:${userUuid}:min`;
    const userDayKey = `${TRANSLATE_RATE_LIMIT_KEY_PREFIX}:user:${userUuid}:day`;
    const globalMinuteKey = `${TRANSLATE_RATE_LIMIT_KEY_PREFIX}:global:min`;

    let rawResult: unknown;
    try {
      const evalPromise = this.redis.eval(
        TRANSLATE_RATE_LIMIT_LUA_SCRIPT,
        3,
        userMinuteKey,
        userDayKey,
        globalMinuteKey,
        userPerMinute,
        TRANSLATE_RATE_LIMIT_MINUTE_WINDOW_SECONDS,
        userPerDay,
        TRANSLATE_RATE_LIMIT_DAY_WINDOW_SECONDS,
        globalPerMinute,
        TRANSLATE_RATE_LIMIT_MINUTE_WINDOW_SECONDS,
      );
      this.inFlightEvalCount += 1;
      void evalPromise
        .catch(() => undefined)
        .finally(() => {
          this.inFlightEvalCount = Math.max(0, this.inFlightEvalCount - 1);
        });

      rawResult = await this.executeEvalWithTimeout(evalPromise);
      if (isHalfOpenProbe) {
        this.circuitOpenUntilMs = 0;
      }
    } catch (error) {
      const reason = error instanceof Error ? error.name : 'UnknownError';
      if (reason === 'TimeoutError' || isHalfOpenProbe) {
        this.circuitOpenUntilMs = Date.now() + TRANSLATE_RATE_LIMIT_COOLDOWN_MS;
      }
      this.logger.warn(
        `Translate rate limit Redis check failed; failing open (reason=${reason})`,
      );
      return;
    } finally {
      if (isHalfOpenProbe) {
        this.probeInFlight = false;
      }
    }

    const parsed = this.parseEvalResult(rawResult);
    if (!parsed) {
      this.logger.warn(
        'Translate rate limit received unexpected Redis response; failing open',
      );
      return;
    }

    const { allowed, retryAfterSeconds, blockedBucket } = parsed;
    if (!allowed) {
      const scope = BLOCKED_SCOPE_BY_INDEX[blockedBucket] ?? 'unknown';
      this.logger.warn(
        `Translate rate limit exceeded (scope=${scope}, retryAfter=${retryAfterSeconds}s)`,
      );
      throw new TranslateRateLimitException(retryAfterSeconds);
    }
  }

  private async executeEvalWithTimeout(
    evalPromise: Promise<unknown>,
  ): Promise<unknown> {
    let timeoutId: NodeJS.Timeout | undefined;
    // Suppress late rejections if the timeout wins the race
    evalPromise.catch(() => undefined);

    try {
      return await Promise.race([
        evalPromise,
        new Promise<never>((_, reject) => {
          timeoutId = setTimeout(() => {
            const timeoutError = new Error('Redis rate limit check timed out');
            timeoutError.name = 'TimeoutError';
            reject(timeoutError);
          }, TRANSLATE_RATE_LIMIT_REDIS_TIMEOUT_MS);
          timeoutId.unref?.();
        }),
      ]);
    } finally {
      if (timeoutId !== undefined) {
        clearTimeout(timeoutId);
      }
    }
  }

  private resolveLimit(
    configured: number | undefined,
    fallback: number,
  ): number {
    if (
      typeof configured === 'number' &&
      Number.isFinite(configured) &&
      configured >= 1
    ) {
      return Math.floor(configured);
    }
    return fallback;
  }

  private parseEvalResult(rawResult: unknown): {
    allowed: boolean;
    retryAfterSeconds: number;
    blockedBucket: number;
  } | null {
    if (!Array.isArray(rawResult) || rawResult.length !== 3) {
      return null;
    }
    const [rawAllowed, rawRetryAfter, rawBlockedBucket] = rawResult;

    if (
      typeof rawAllowed !== 'number' ||
      typeof rawRetryAfter !== 'number' ||
      typeof rawBlockedBucket !== 'number' ||
      !Number.isInteger(rawAllowed) ||
      !Number.isInteger(rawRetryAfter) ||
      !Number.isInteger(rawBlockedBucket)
    ) {
      return null;
    }

    if (rawAllowed === 1) {
      if (rawRetryAfter !== 0 || rawBlockedBucket !== 0) {
        return null;
      }
      return {
        allowed: true,
        retryAfterSeconds: 0,
        blockedBucket: 0,
      };
    }

    if (rawAllowed === 0) {
      if (
        rawRetryAfter < 1 ||
        !Object.prototype.hasOwnProperty.call(
          BLOCKED_SCOPE_BY_INDEX,
          rawBlockedBucket,
        )
      ) {
        return null;
      }
      return {
        allowed: false,
        retryAfterSeconds: rawRetryAfter,
        blockedBucket: rawBlockedBucket,
      };
    }

    return null;
  }
}
