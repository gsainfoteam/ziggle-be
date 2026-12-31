import { ApiProperty } from '@nestjs/swagger';
import { IsBoolean, IsISO8601, Matches } from 'class-validator';

const ISO_TIMESTAMP_WITH_OFFSET = /T.*(Z|[+-]\d{2}:\d{2})$/;
const TIMESTAMP_OFFSET_MESSAGE =
  '$property must be an ISO 8601 timestamp with a timezone offset (e.g. Z or +09:00)';

export class UpdateCampusPolicyDto {
  @ApiProperty()
  @IsBoolean()
  enabled!: boolean;

  @ApiProperty({ example: '2027-02-14T00:00:00+09:00' })
  @IsISO8601({ strict: true })
  @Matches(ISO_TIMESTAMP_WITH_OFFSET, { message: TIMESTAMP_OFFSET_MESSAGE })
  startsAt!: string;

  @ApiProperty({
    example: '2027-02-25T00:00:00+09:00',
    description: 'New authentication closes seven days after this instant.',
  })
  @IsISO8601({ strict: true })
  @Matches(ISO_TIMESTAMP_WITH_OFFSET, { message: TIMESTAMP_OFFSET_MESSAGE })
  emailIssuedAt!: string;
}
