import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  HttpStatus,
  Patch,
  Post,
  Req,
  Res,
  UseGuards,
  UsePipes,
  ValidationPipe,
} from '@nestjs/common';
import {
  ApiBadRequestResponse,
  ApiBearerAuth,
  ApiCreatedResponse,
  ApiForbiddenResponse,
  ApiNoContentResponse,
  ApiOkResponse,
  ApiOperation,
  ApiTags,
  ApiTooManyRequestsResponse,
  ApiUnauthorizedResponse,
} from '@nestjs/swagger';
import { Request, Response } from 'express';
import { User } from '@generated/prisma/client';
import { GetUser } from '../user/decorator/get-user.decorator';
import { CampusAccessService } from './campus-access.service';
import {
  CAMPUS_COOKIE,
  CAMPUS_COOKIE_OPTIONS,
  CAMPUS_SESSION_SCOPE,
} from './constants/campus-access.constants';
import { UpdateCampusPolicyDto } from './dto/req/updateCampusPolicy.dto';
import { CampusRateLimitException } from './exceptions/campus-rate-limit.exception';
import {
  CampusPolicyResDto,
  CampusSessionResDto,
  CampusStatusResDto,
} from './dto/res/campusAccessRes.dto';
import { JwtGuard } from './guard/jwt.guard';
import { AdminGuard } from './guard/admin.guard';

@ApiTags('auth')
@Controller('auth/campus')
@UsePipes(new ValidationPipe({ whitelist: true, forbidNonWhitelisted: true }))
export class CampusAccessController {
  constructor(private readonly campusAccessService: CampusAccessService) {}

  @Get('status')
  @ApiOperation({
    summary: 'Campus enrollment availability and current session expiry',
  })
  @ApiOkResponse({ type: CampusStatusResDto })
  async status(
    @Req() req: Request,
    @Res({ passthrough: true }) res: Response,
  ): Promise<CampusStatusResDto> {
    res.setHeader('Cache-Control', 'no-store');
    return this.campusAccessService.getStatus(req.cookies?.[CAMPUS_COOKIE]);
  }

  @Post('session')
  @ApiOperation({
    summary: 'Authenticate on GIST network for 14 days of notice reading',
  })
  @ApiCreatedResponse({ type: CampusSessionResDto })
  @ApiForbiddenResponse({
    description: 'Campus enrollment closed or off-campus network',
  })
  @ApiTooManyRequestsResponse({
    description: 'Too Many Requests',
    headers: {
      'Retry-After': {
        description: 'Seconds until the rate limit window resets',
        schema: { type: 'integer' },
      },
    },
  })
  async issue(
    @Req() req: Request,
    @Res({ passthrough: true }) res: Response,
  ): Promise<CampusSessionResDto> {
    res.setHeader('Cache-Control', 'no-store');
    let issued: { token: string; expiresAt: string };
    try {
      issued = await this.campusAccessService.issueSession(
        req.ip,
        req.cookies?.[CAMPUS_COOKIE],
      );
    } catch (error) {
      if (error instanceof CampusRateLimitException) {
        res.setHeader('Retry-After', String(error.retryAfterSeconds));
      }
      throw error;
    }
    res.cookie(CAMPUS_COOKIE, issued.token, {
      ...CAMPUS_COOKIE_OPTIONS,
      expires: new Date(issued.expiresAt),
    });
    return { expiresAt: issued.expiresAt, scope: CAMPUS_SESSION_SCOPE };
  }

  @Delete('session')
  @HttpCode(HttpStatus.NO_CONTENT)
  @ApiOperation({ summary: 'Revoke temporary campus session' })
  @ApiNoContentResponse({ description: 'Campus session revoked' })
  async revoke(
    @Req() req: Request,
    @Res({ passthrough: true }) res: Response,
  ): Promise<void> {
    res.setHeader('Cache-Control', 'no-store');
    await this.campusAccessService.revokeSession(req.cookies?.[CAMPUS_COOKIE]);
    res.clearCookie(CAMPUS_COOKIE, CAMPUS_COOKIE_OPTIONS);
  }

  @Patch('policy')
  @UseGuards(JwtGuard, AdminGuard)
  @ApiBearerAuth('jwt')
  @ApiOperation({ summary: 'Update campus authentication window (admin)' })
  @ApiOkResponse({ type: CampusPolicyResDto })
  @ApiBadRequestResponse({ description: 'Invalid policy window or payload' })
  @ApiUnauthorizedResponse({ description: 'Unauthorized' })
  @ApiForbiddenResponse({ description: 'Consent or admin permission required' })
  updatePolicy(
    @Body() body: UpdateCampusPolicyDto,
    @GetUser() user: User,
  ): Promise<CampusPolicyResDto> {
    return this.campusAccessService.updatePolicy(body, user.uuid);
  }
}
