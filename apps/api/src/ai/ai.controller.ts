import {
  Body,
  Controller,
  HttpCode,
  HttpStatus,
  Post,
  UseGuards,
  UsePipes,
  ValidationPipe,
} from '@nestjs/common';
import {
  ApiBadRequestResponse,
  ApiBearerAuth,
  ApiForbiddenResponse,
  ApiInternalServerErrorResponse,
  ApiOkResponse,
  ApiOperation,
  ApiTags,
  ApiUnauthorizedResponse,
} from '@nestjs/swagger';
import { JwtGuard } from '../auth/guard/jwt.guard';
import { AiService } from './ai.service';
import { TranslateDto } from './dto/req/translate.dto';
import { TranslateResDto } from './dto/res/translateRes.dto';

@ApiTags('ai')
@ApiBearerAuth('jwt')
@ApiForbiddenResponse({ description: 'Consent required' })
@UseGuards(JwtGuard)
@Controller('ai')
@UsePipes(new ValidationPipe({ transform: true }))
export class AiController {
  constructor(private readonly aiService: AiService) {}

  @ApiOperation({
    summary: 'Translate text',
    description:
      'Translate text to the target language. HTML tags, attributes, and links are preserved on a best-effort basis by the LLM and are not strictly verified against the source structure.',
  })
  @ApiOkResponse({
    type: TranslateResDto,
    description: 'Return translated text',
  })
  @ApiBadRequestResponse({ description: 'Bad Request' })
  @ApiUnauthorizedResponse({ description: 'Unauthorized' })
  @ApiInternalServerErrorResponse({ description: 'Internal Server Error' })
  @Post('translate')
  @HttpCode(HttpStatus.OK)
  async translate(
    @Body() translateDto: TranslateDto,
  ): Promise<TranslateResDto> {
    return this.aiService.translate(translateDto);
  }
}
