import { ExecutionContext, Injectable } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { Request } from 'express';
import { CampusAccessService } from '../campus-access.service';
import {
  CAMPUS_COOKIE,
  CAMPUS_READ,
} from '../constants/campus-access.constants';
import { JwtGuard } from './jwt.guard';

@Injectable()
export class CampusNoticeGuard extends JwtGuard {
  constructor(
    private readonly reflector: Reflector,
    private readonly campusAccessService: CampusAccessService,
  ) {
    super();
  }

  override async canActivate(context: ExecutionContext): Promise<boolean> {
    const request = context.switchToHttp().getRequest<Request>();
    if (this.isCampusReadRequest(context, request)) {
      await this.campusAccessService.requireSession(
        request.cookies?.[CAMPUS_COOKIE],
      );
      return true;
    }
    return (await super.canActivate(context)) as boolean;
  }

  private isCampusReadRequest(
    context: ExecutionContext,
    request: Request,
  ): boolean {
    // Any supplied Authorization header must pass the existing JWT and consent checks.
    return (
      request.headers.authorization === undefined &&
      request.method === 'GET' &&
      this.reflector.get<boolean>(CAMPUS_READ, context.getHandler()) === true
    );
  }
}
