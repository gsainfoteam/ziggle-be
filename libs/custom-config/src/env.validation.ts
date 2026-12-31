import { plainToInstance } from 'class-transformer';
import {
  IsInt,
  IsNotEmpty,
  Min,
  IsNumber,
  IsOptional,
  IsString,
  MinLength,
  validateSync,
} from 'class-validator';

export class EnvironmentVariables {
  @IsString()
  @IsNotEmpty()
  IDP_URL!: string;

  @IsString()
  @IsNotEmpty()
  IDP_BASE_URL!: string;

  @IsString()
  @IsNotEmpty()
  DATABASE_URL!: string;

  @IsString()
  @IsNotEmpty()
  SWAGGER_USER!: string;

  @IsString()
  @IsNotEmpty()
  SWAGGER_PASSWORD!: string;

  @IsString()
  @IsNotEmpty()
  SWAGGER_AUTH_URL!: string;

  @IsString()
  @IsNotEmpty()
  SWAGGER_TOKEN_URL!: string;

  @IsString()
  @IsNotEmpty()
  FCM_PROJECT_ID!: string;

  @IsString()
  @IsNotEmpty()
  FCM_CLIENT_EMAIL!: string;

  @IsString()
  @IsNotEmpty()
  FCM_PRIVATE_KEY!: string;

  @IsString()
  @IsNotEmpty()
  AWS_S3_BUCKET_NAME!: string;

  @IsString()
  @IsNotEmpty()
  AWS_S3_REGION!: string;

  @IsString()
  @IsNotEmpty()
  CLIENT_ID!: string;

  @IsString()
  @IsNotEmpty()
  CLIENT_SECRET!: string;

  @IsString()
  @IsNotEmpty()
  REDIS_HOST!: string;

  @IsNumber()
  @IsNotEmpty()
  REDIS_PORT!: number;

  @IsNumber()
  @IsNotEmpty()
  FCM_DELAY!: number;

  @IsString()
  @IsNotEmpty()
  GROUPS_URL!: string;

  @IsString()
  @IsNotEmpty()
  API_URL!: string;

  @IsString()
  @IsNotEmpty()
  CORS_ALLOWED_ORIGINS!: string;

  @IsString()
  @IsNotEmpty()
  CRAWLING_UPTIME_URI!: string;

  @IsString()
  @IsNotEmpty()
  JWT_SECRET!: string;

  @IsString()
  @IsNotEmpty()
  JWT_ISSUER!: string;

  @IsString()
  @IsNotEmpty()
  JWT_AUDIENCE!: string;

  @IsString()
  @IsNotEmpty()
  JWT_EXPIRE!: string;

  @IsString()
  @IsNotEmpty()
  REFRESH_TOKEN_EXPIRE!: string;

  @IsString()
  @IsNotEmpty()
  LETSUR_GATEWAY_URL!: string;

  @IsString()
  @IsNotEmpty()
  LETSUR_API_KEY!: string;

  @IsString()
  @IsNotEmpty()
  LLM_MODEL!: string;

  @IsOptional()
  @IsString()
  @MinLength(32)
  MCP_API_KEY?: string;

  @IsOptional()
  @IsNumber()
  @Min(200)
  HEALTH_MEMORY_RSS_LIMIT_MB?: number;

  @IsOptional()
  @IsInt()
  @Min(1)
  TRANSLATE_RATE_LIMIT_USER_PER_MINUTE?: number;

  @IsOptional()
  @IsInt()
  @Min(1)
  TRANSLATE_RATE_LIMIT_USER_PER_DAY?: number;

  @IsOptional()
  @IsInt()
  @Min(1)
  TRANSLATE_RATE_LIMIT_GLOBAL_PER_MINUTE?: number;

  @IsOptional()
  @IsString()
  CAMPUS_NETWORK_CIDRS?: string;

  @IsOptional()
  @IsString()
  TRUSTED_PROXY_CIDRS?: string;

  @IsOptional()
  @IsInt()
  @Min(1)
  CAMPUS_SESSION_RATE_LIMIT_PER_IP_PER_MINUTE?: number;
}

export type EnvironmentVariableKeys = keyof EnvironmentVariables;

export function validate(config: Record<string, unknown>) {
  const validatedConfiguration = plainToInstance(EnvironmentVariables, config, {
    enableImplicitConversion: true,
  });

  const errors = validateSync(validatedConfiguration, {
    skipMissingProperties: false,
  });

  if (errors.length > 0) {
    throw new Error(errors.toString());
  }

  return validatedConfiguration;
}
