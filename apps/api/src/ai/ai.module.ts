import { RedisModule } from '@nestjs-modules/ioredis';
import { Module } from '@nestjs/common';
import { CustomConfigModule } from '@lib/custom-config';
import { LoggerModule } from '@lib/logger';
import { AuthModule } from '../auth/auth.module';
import { LlmService } from '../shared/llm/llm.service';
import { AiController } from './ai.controller';
import { AiService } from './ai.service';
import { TranslateRateLimitInterceptor } from './translate-rate-limit.interceptor';
import { TranslateRateLimitService } from './translate-rate-limit.service';

@Module({
  imports: [AuthModule, CustomConfigModule, LoggerModule, RedisModule],
  controllers: [AiController],
  providers: [
    AiService,
    LlmService,
    TranslateRateLimitService,
    TranslateRateLimitInterceptor,
  ],
})
export class AiModule {}
