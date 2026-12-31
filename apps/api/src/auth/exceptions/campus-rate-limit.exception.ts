import { HttpException, HttpStatus } from '@nestjs/common';

export const CAMPUS_RATE_LIMIT_MESSAGE =
  'Too many campus authentication requests. Please try again later.';

export class CampusRateLimitException extends HttpException {
  constructor(public readonly retryAfterSeconds: number) {
    super(
      {
        statusCode: HttpStatus.TOO_MANY_REQUESTS,
        code: 'CAMPUS_RATE_LIMIT_EXCEEDED',
        message: CAMPUS_RATE_LIMIT_MESSAGE,
        error: 'Too Many Requests',
      },
      HttpStatus.TOO_MANY_REQUESTS,
    );
  }
}
