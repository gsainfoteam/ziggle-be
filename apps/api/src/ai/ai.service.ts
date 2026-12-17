import {
  Injectable,
  InternalServerErrorException,
  Logger,
} from '@nestjs/common';
import { Loggable } from '@lib/logger/decorator/loggable';
import { LlmService } from '../shared/llm/llm.service';
import { Trace } from '../otel/trace.decorator';
import { TranslateDto } from './dto/req/translate.dto';
import { TranslateResDto } from './dto/res/translateRes.dto';

@Injectable()
@Loggable()
@Trace()
export class AiService {
  private readonly logger = new Logger(AiService.name);

  constructor(private readonly llmService: LlmService) {}

  async translate({
    text,
    targetLang,
  }: TranslateDto): Promise<TranslateResDto> {
    try {
      const translatedText = await this.llmService.translate({
        text,
        targetLang,
      });
      return { text: translatedText, lang: targetLang };
    } catch (error) {
      this.logger.error(
        `Failed to translate text to ${targetLang}`,
        error instanceof Error ? error.stack : String(error),
      );
      throw new InternalServerErrorException('Failed to translate text');
    }
  }
}
