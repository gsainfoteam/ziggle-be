import { HttpException, HttpStatus } from '@nestjs/common';

export const TRANSLATE_RATE_LIMIT_MESSAGE =
  'Too many translation requests. Please try again later.';

export class TranslateRateLimitException extends HttpException {
  constructor(public readonly retryAfterSeconds: number) {
    super(
      {
        statusCode: HttpStatus.TOO_MANY_REQUESTS,
        message: TRANSLATE_RATE_LIMIT_MESSAGE,
        error: 'Too Many Requests',
      },
      HttpStatus.TOO_MANY_REQUESTS,
    );
  }
}
