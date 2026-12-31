import { Module } from '@nestjs/common';
import { AnonymousStrategy } from './guard/anonymous.strategy';
import { AuthRepository } from './auth.repository';
import { PrismaModule } from '@lib/prisma';
import { InfoteamIdpModule } from '@lib/infoteam-idp';
import { LoggerModule } from '@lib/logger';
import { CustomConfigModule, CustomConfigService } from '@lib/custom-config';
import { JwtGuard, JwtOptionalGuard } from './guard/jwt.guard';
import { JwtOptionalStrategy } from './guard/jwtOptional.strategy';
import { JwtStrategy } from './guard/jwt.strategy';
import { JwtModule } from '@nestjs/jwt';
import { RedisModule } from 'libs/redis/src';
import ms, { StringValue } from 'ms';
import { AuthService } from './auth.service';
import { AuthController } from './auth.controller';
import { AdminGuard } from './guard/admin.guard';
import { CampusAccessService } from './campus-access.service';
import { CampusAccessController } from './campus-access.controller';
import { CampusNoticeGuard } from './guard/campus-notice.guard';
import { CampusAccessRepository } from './campus-access.repository';

@Module({
  imports: [
    CustomConfigModule,
    PrismaModule,
    InfoteamIdpModule,
    LoggerModule,
    JwtModule.registerAsync({
      imports: [CustomConfigModule],
      inject: [CustomConfigService],
      useFactory: (customConfigService: CustomConfigService) => ({
        secret: customConfigService.JWT_SECRET,
        signOptions: {
          expiresIn: ms(customConfigService.JWT_EXPIRE as StringValue) / 1000,
          algorithm: 'HS256',
          audience: customConfigService.JWT_AUDIENCE,
          issuer: customConfigService.JWT_ISSUER,
        },
      }),
    }),
    RedisModule,
  ],
  providers: [
    CampusAccessService,
    CampusAccessRepository,
    CampusNoticeGuard,
    AuthService,
    AuthRepository,
    JwtGuard,
    AdminGuard,
    JwtOptionalGuard,
    JwtStrategy,
    JwtOptionalStrategy,
    AnonymousStrategy,
  ],
  controllers: [AuthController, CampusAccessController],
  exports: [
    JwtOptionalGuard,
    JwtGuard,
    AdminGuard,
    CampusNoticeGuard,
    CampusAccessService,
  ],
})
export class AuthModule {}
