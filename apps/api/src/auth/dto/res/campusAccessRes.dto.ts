import { ApiProperty } from '@nestjs/swagger';
import { CAMPUS_SESSION_SCOPE } from '../../constants/campus-access.constants';

export class CampusPolicyResDto {
  @ApiProperty()
  enabled!: boolean;

  @ApiProperty({ type: Date, nullable: true })
  startsAt!: Date | null;

  @ApiProperty({ type: Date, nullable: true })
  emailIssuedAt!: Date | null;

  @ApiProperty({ type: Date, nullable: true })
  endsAt!: Date | null;

  @ApiProperty()
  acceptingNewSessions!: boolean;

  @ApiProperty()
  sessionDurationSeconds!: number;
}

export class CampusSessionInfoDto {
  @ApiProperty({ type: String, format: 'date-time' })
  expiresAt!: string;
}

export class CampusSessionResDto extends CampusSessionInfoDto {
  @ApiProperty({ enum: [CAMPUS_SESSION_SCOPE] })
  scope!: typeof CAMPUS_SESSION_SCOPE;
}

export class CampusStatusResDto extends CampusPolicyResDto {
  @ApiProperty({ type: CampusSessionInfoDto, nullable: true })
  session!: CampusSessionInfoDto | null;
}
