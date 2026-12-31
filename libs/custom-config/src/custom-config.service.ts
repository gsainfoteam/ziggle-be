import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { EnvironmentVariableKeys } from '@lib/custom-config/env.validation';
import { DEFAULT_GIST_NETWORK_CIDRS } from './gist-networks';

export const DEFAULT_TRANSLATE_RATE_LIMIT_USER_PER_MINUTE = 10;
export const DEFAULT_TRANSLATE_RATE_LIMIT_USER_PER_DAY = 100;
export const DEFAULT_TRANSLATE_RATE_LIMIT_GLOBAL_PER_MINUTE = 60;
export const DEFAULT_CAMPUS_SESSION_RATE_LIMIT_PER_IP_PER_MINUTE = 30;

@Injectable()
export class CustomConfigService {
  constructor(private configService: ConfigService) {}

  private getEnvVariable(key: EnvironmentVariableKeys) {
    return this.configService.getOrThrow(key);
  }

  get IDP_URL(): string {
    return this.getEnvVariable('IDP_URL');
  }

  get IDP_BASE_URL(): string {
    return this.getEnvVariable('IDP_BASE_URL');
  }

  get DATABASE_URL(): string {
    return this.getEnvVariable('DATABASE_URL');
  }

  get SWAGGER_USER(): string {
    return this.getEnvVariable('SWAGGER_USER');
  }

  get SWAGGER_PASSWORD(): string {
    return this.getEnvVariable('SWAGGER_PASSWORD');
  }

  get SWAGGER_AUTH_URL(): string {
    return this.getEnvVariable('SWAGGER_AUTH_URL');
  }

  get SWAGGER_TOKEN_URL(): string {
    return this.getEnvVariable('SWAGGER_TOKEN_URL');
  }

  get API_URL(): string {
    return this.getEnvVariable('API_URL');
  }

  get CORS_ALLOWED_ORIGINS(): string {
    return this.getEnvVariable('CORS_ALLOWED_ORIGINS');
  }

  get FCM_PROJECT_ID(): string {
    return this.getEnvVariable('FCM_PROJECT_ID');
  }

  get FCM_CLIENT_EMAIL(): string {
    return this.getEnvVariable('FCM_CLIENT_EMAIL');
  }

  get FCM_PRIVATE_KEY(): string {
    return this.getEnvVariable('FCM_PRIVATE_KEY');
  }

  get AWS_S3_BUCKET_NAME(): string {
    return this.getEnvVariable('AWS_S3_BUCKET_NAME');
  }

  get AWS_S3_REGION(): string {
    return this.getEnvVariable('AWS_S3_REGION');
  }

  get CLIENT_ID(): string {
    return this.getEnvVariable('CLIENT_ID');
  }

  get CLIENT_SECRET(): string {
    return this.getEnvVariable('CLIENT_SECRET');
  }

  get REDIS_HOST(): string {
    return this.getEnvVariable('REDIS_HOST');
  }

  get REDIS_PORT(): number {
    return this.getEnvVariable('REDIS_PORT');
  }

  get FCM_DELAY(): number {
    return this.getEnvVariable('FCM_DELAY');
  }

  get GROUPS_URL(): string {
    return this.getEnvVariable('GROUPS_URL');
  }

  get CRAWLING_UPTIME_URI(): string {
    return this.getEnvVariable('CRAWLING_UPTIME_URI');
  }

  get JWT_SECRET(): string {
    return this.getEnvVariable('JWT_SECRET');
  }

  get JWT_ISSUER(): string {
    return this.getEnvVariable('JWT_ISSUER');
  }

  get LETSUR_GATEWAY_URL(): string {
    return this.getEnvVariable('LETSUR_GATEWAY_URL');
  }

  get LETSUR_API_KEY(): string {
    return this.getEnvVariable('LETSUR_API_KEY');
  }

  get LLM_MODEL(): string {
    return this.getEnvVariable('LLM_MODEL');
  }

  get MCP_API_KEY(): string {
    return this.getEnvVariable('MCP_API_KEY');
  }

  get JWT_AUDIENCE(): string {
    return this.getEnvVariable('JWT_AUDIENCE');
  }

  get JWT_EXPIRE(): string {
    return this.getEnvVariable('JWT_EXPIRE');
  }

  get REFRESH_TOKEN_EXPIRE(): string {
    return this.getEnvVariable('REFRESH_TOKEN_EXPIRE');
  }

  get HEALTH_MEMORY_RSS_LIMIT_MB(): number {
    return this.configService.get<number>('HEALTH_MEMORY_RSS_LIMIT_MB') ?? 200;
  }

  get TRANSLATE_RATE_LIMIT_USER_PER_MINUTE(): number {
    return (
      this.configService.get<number>('TRANSLATE_RATE_LIMIT_USER_PER_MINUTE') ??
      DEFAULT_TRANSLATE_RATE_LIMIT_USER_PER_MINUTE
    );
  }

  get TRANSLATE_RATE_LIMIT_USER_PER_DAY(): number {
    return (
      this.configService.get<number>('TRANSLATE_RATE_LIMIT_USER_PER_DAY') ??
      DEFAULT_TRANSLATE_RATE_LIMIT_USER_PER_DAY
    );
  }

  get TRANSLATE_RATE_LIMIT_GLOBAL_PER_MINUTE(): number {
    return (
      this.configService.get<number>(
        'TRANSLATE_RATE_LIMIT_GLOBAL_PER_MINUTE',
      ) ?? DEFAULT_TRANSLATE_RATE_LIMIT_GLOBAL_PER_MINUTE
    );
  }

  get CAMPUS_NETWORK_CIDRS(): string {
    return (
      this.configService.get<string>('CAMPUS_NETWORK_CIDRS') ??
      DEFAULT_GIST_NETWORK_CIDRS
    );
  }

  get TRUSTED_PROXY_CIDRS(): string {
    return this.configService.get<string>('TRUSTED_PROXY_CIDRS') ?? '';
  }

  get CAMPUS_SESSION_RATE_LIMIT_PER_IP_PER_MINUTE(): number {
    return (
      this.configService.get<number>(
        'CAMPUS_SESSION_RATE_LIMIT_PER_IP_PER_MINUTE',
      ) ?? DEFAULT_CAMPUS_SESSION_RATE_LIMIT_PER_IP_PER_MINUTE
    );
  }
}
