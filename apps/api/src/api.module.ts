import { Module } from '@nestjs/common';
import { FileModule } from '@lib/file/file.module';
import { UserModule } from './user/user.module';
import { TagModule } from './tag/tag.module';
import { NoticeModule } from './notice/notice.module';
import { DocumentModule } from './document/document.module';
import { ImageModule } from './image/image.module';
import { FcmModule } from './fcm/fcm.module';
import { BullModule } from '@nestjs/bull';
import { CustomConfigModule, CustomConfigService } from '@lib/custom-config';
import { HealthModule } from './health/health.module';
import { RedisModule } from '@nestjs-modules/ioredis';
import { ApiController } from './api.controller';
import { AuthModule } from './auth/auth.module';
import { PrismaModule } from '@lib/prisma';
import { PrismaMetricsService } from './metrics/prisma-metrics.service';
import { McpModule } from './mcp/mcp.module';
import { AiModule } from './ai/ai.module';

@Module({
  imports: [
    AuthModule,
    PrismaModule,
    FileModule,
    UserModule,
    TagModule,
    NoticeModule,
    AiModule,
    McpModule,
    DocumentModule,
    ImageModule,
    FcmModule,
    BullModule.forRootAsync({
      imports: [CustomConfigModule],
      inject: [CustomConfigService],
      useFactory: (customConfigService: CustomConfigService) => ({
        redis: {
          host: customConfigService.REDIS_HOST,
          port: customConfigService.REDIS_PORT,
        },
      }),
    }),
    RedisModule.forRootAsync({
      imports: [CustomConfigModule],
      inject: [CustomConfigService],
      useFactory: (customConfigService: CustomConfigService) => ({
        type: 'single',
        url: `redis://${customConfigService.REDIS_HOST}:${customConfigService.REDIS_PORT}`,
        options: {
          connectTimeout: 10000,
          commandTimeout: 10000,
          socketTimeout: 10000,
        },
      }),
    }),
    HealthModule,
  ],
  controllers: [ApiController],
  providers: [PrismaMetricsService],
})
export class ApiModule {}
