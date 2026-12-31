import { Injectable, Logger, OnModuleDestroy } from '@nestjs/common';
import Redis from 'ioredis';

import { CacheNotFoundException } from './exceptions/cacheNotFound.exception';
import { CacheConfig } from './types/cacheConfig.type';
import { CustomConfigService } from '@lib/custom-config';

const FIXED_WINDOW_RATE_LIMIT_LUA_SCRIPT = `
local limit = tonumber(ARGV[1])
local window = tonumber(ARGV[2])
local current = tonumber(redis.call('GET', KEYS[1])) or 0
if current >= limit then
  local pttl = redis.call('PTTL', KEYS[1])
  if pttl < 0 then
    redis.call('EXPIRE', KEYS[1], window)
    pttl = window * 1000
  elseif pttl == 0 then
    pttl = 1000
  end
  return { 0, math.ceil(pttl / 1000) }
end
local nextCount = redis.call('INCR', KEYS[1])
if nextCount == 1 or redis.call('TTL', KEYS[1]) < 0 then
  redis.call('EXPIRE', KEYS[1], window)
end
return { 1, 0 }
`;

@Injectable()
export class RedisService implements OnModuleDestroy {
  private readonly redisClient: Redis;
  private readonly logger = new Logger(RedisService.name);

  constructor(private readonly customConfigService: CustomConfigService) {
    this.redisClient = new Redis(
      `redis://${customConfigService.REDIS_HOST}:${customConfigService.REDIS_PORT}`,
    );
  }

  async ping(): Promise<'PONG'> {
    return this.redisClient.ping();
  }

  async set<T>(
    key: string,
    value: T,
    { prefix = 'default', ttl }: CacheConfig,
  ): Promise<void> {
    this.logger.log(`Setting cache for key: ${key}`);
    await this.redisClient.set(
      `${prefix}:${key}`,
      JSON.stringify(value),
      'EX',
      ttl,
    );
  }

  async get<T>(
    key: string,
    { prefix = 'default' }: Pick<CacheConfig, 'prefix'>,
  ): Promise<T | null> {
    this.logger.log(`Getting cache for key: ${key}`);
    const value = await this.redisClient.get(`${prefix}:${key}`);
    return value ? (JSON.parse(value) as T) : null;
  }

  async getOrThrow<T>(
    key: string,
    { prefix = 'default' }: Pick<CacheConfig, 'prefix'>,
  ): Promise<T> {
    const value = await this.get<T>(key, { prefix });
    if (!value) {
      this.logger.debug(`Cache not found for key: ${key}`);
      throw new CacheNotFoundException(`${prefix}:${key}`);
    }
    return value;
  }

  async del(
    key: string,
    { prefix = 'default' }: Pick<CacheConfig, 'prefix'>,
  ): Promise<void> {
    this.logger.log(`Deleting cache for key: ${key}`);
    await this.redisClient.del(`${prefix}:${key}`);
  }

  async consumeFixedWindowRateLimit(
    key: string,
    { prefix = 'default', ttl, limit }: CacheConfig & { limit: number },
  ): Promise<{ allowed: boolean; retryAfterSeconds: number }> {
    const result = (await this.redisClient.eval(
      FIXED_WINDOW_RATE_LIMIT_LUA_SCRIPT,
      1,
      `${prefix}:${key}`,
      limit,
      ttl,
    )) as [number, number];
    return {
      allowed: result[0] === 1,
      retryAfterSeconds: result[1],
    };
  }

  async onModuleDestroy() {
    await this.redisClient.quit();
  }
}
