import { Module } from '@nestjs/common';
import { CustomConfigModule } from '@lib/custom-config';
import { LoggerModule } from '@lib/logger';
import { AuthModule } from '../auth/auth.module';
import { LlmService } from '../shared/llm/llm.service';
import { AiController } from './ai.controller';
import { AiService } from './ai.service';

@Module({
  imports: [AuthModule, CustomConfigModule, LoggerModule],
  controllers: [AiController],
  providers: [AiService, LlmService],
})
export class AiModule {}
