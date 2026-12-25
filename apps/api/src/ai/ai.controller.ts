import {
  Body,
  Controller,
  HttpCode,
  HttpStatus,
  Post,
  UnauthorizedException,
  UseGuards,
  UseInterceptors,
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
  ApiTooManyRequestsResponse,
  ApiUnauthorizedResponse,
} from '@nestjs/swagger';
import { User } from '@generated/prisma/client';
import { JwtGuard } from '../auth/guard/jwt.guard';
import { GetUser } from '../user/decorator/get-user.decorator';
import { AiService } from './ai.service';
import { TranslateDto } from './dto/req/translate.dto';
import { TranslateResDto } from './dto/res/translateRes.dto';
import { TranslateRateLimitInterceptor } from './translate-rate-limit.interceptor';
import { TranslateRateLimitService } from './translate-rate-limit.service';

@ApiTags('ai')
@ApiBearerAuth('jwt')
@ApiForbiddenResponse({ description: 'Consent required' })
@UseGuards(JwtGuard)
@Controller('ai')
@UsePipes(new ValidationPipe({ transform: true }))
export class AiController {
  constructor(
    private readonly aiService: AiService,
    private readonly translateRateLimitService: TranslateRateLimitService,
  ) {}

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
  @ApiTooManyRequestsResponse({
    description: 'Too Many Requests',
    headers: {
      'Retry-After': {
        description: 'Seconds until the rate limit window resets',
        schema: { type: 'integer' },
      },
    },
  })
  @ApiInternalServerErrorResponse({ description: 'Internal Server Error' })
  @Post('translate')
  @HttpCode(HttpStatus.OK)
  @UseInterceptors(TranslateRateLimitInterceptor)
  async translate(
    @GetUser() user: User,
    @Body() translateDto: TranslateDto,
  ): Promise<TranslateResDto> {
    if (!user?.uuid) {
      throw new UnauthorizedException();
    }
    await this.translateRateLimitService.consume(user.uuid);
    return this.aiService.translate(translateDto);
  }
}
