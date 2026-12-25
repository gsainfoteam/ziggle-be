import {
  CallHandler,
  ExecutionContext,
  Injectable,
  NestInterceptor,
} from '@nestjs/common';
import { Response } from 'express';
import { Observable } from 'rxjs';
import { tap } from 'rxjs/operators';
import { TranslateRateLimitException } from './translate-rate-limit.exception';

@Injectable()
export class TranslateRateLimitInterceptor implements NestInterceptor {
  intercept(context: ExecutionContext, next: CallHandler): Observable<unknown> {
    const res = context.switchToHttp().getResponse<Response>();

    return next.handle().pipe(
      tap({
        error: (err: unknown) => {
          if (err instanceof TranslateRateLimitException) {
            res.setHeader('Retry-After', String(err.retryAfterSeconds));
          }
        },
      }),
    );
  }
}
