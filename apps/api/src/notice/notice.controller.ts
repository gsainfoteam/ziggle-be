import {
  Body,
  Controller,
  Delete,
  Get,
  Param,
  ParseIntPipe,
  Patch,
  Post,
  Query,
  UseGuards,
  UseInterceptors,
  UsePipes,
  ValidationPipe,
} from '@nestjs/common';
import {
  ApiBearerAuth,
  ApiForbiddenResponse,
  ApiInternalServerErrorResponse,
  ApiOkResponse,
  ApiOperation,
  ApiSecurity,
  ApiTags,
  ApiUnauthorizedResponse,
} from '@nestjs/swagger';
import { NoticeService } from './notice.service';
import { GeneralNoticeListDto } from './dto/res/generalNotice.dto';
import { GetAllNoticeQueryDto } from './dto/req/getAllNotice.dto';
import { User } from '@generated/prisma/client';
import { ExpandedGeneralNoticeDto } from './dto/res/expandedGeneralNotice.dto';
import { CreateNoticeDto } from './dto/req/createNotice.dto';
import { ForeignContentDto } from './dto/req/foreignContent.dto';
import { ReactionDto } from './dto/req/reaction.dto';
import {
  UpdateNoticeDto,
  UpdateNoticeQueryDto,
} from './dto/req/updateNotice.dto';
import { AdditionalNoticeDto } from './dto/req/additionalNotice.dto';
import { GetUser } from '../user/decorator/get-user.decorator';
import { GroupsGuard } from '@lib/infoteam-groups/guard/groups.guard';
import { GetGroups } from '../user/decorator/get-groups.decorator';
import { GroupsUserInfo } from '@lib/infoteam-groups/types/groups.type';
import { CampusNoticeGuard } from '../auth/guard/campus-notice.guard';
import { CampusRead } from '../auth/decorator/campus-read.decorator';
import { CreateNoticeResDto } from './dto/res/createNoticeRes.dto';
import { OtelClassSerializerInterceptor } from '../otel/otel-class-serializer.interceptor';
import { GetNoticeDto } from './dto/req/getNotice.dto';
import { BookmarkNoticeDto } from './dto/req/bookmarkNotice.dto';

@ApiTags('notice')
@ApiBearerAuth('jwt')
@ApiSecurity('groups-auth')
@ApiForbiddenResponse({ description: 'Consent required' })
@UseGuards(CampusNoticeGuard)
@Controller('notice')
@UsePipes(new ValidationPipe({ transform: true }))
@UseInterceptors(OtelClassSerializerInterceptor)
export class NoticeController {
  constructor(private readonly noticeService: NoticeService) {}

  @ApiOperation({
    summary: 'Get notice list',
    description: 'Get notice list',
  })
  @ApiOkResponse({
    type: GeneralNoticeListDto,
    description: 'Return notice list',
  })
  @ApiUnauthorizedResponse({ description: 'Unauthorized' })
  @ApiInternalServerErrorResponse({ description: 'Internal Server Error' })
  @Get()
  @CampusRead()
  async getNoticeList(
    @Query() query: GetAllNoticeQueryDto,
    @GetUser() user: User | undefined,
  ): Promise<GeneralNoticeListDto> {
    return this.noticeService.getNoticeList(query, user?.uuid);
  }

  @ApiOperation({
    summary: 'Get notice',
    description: 'Get notice',
  })
  @ApiOkResponse({
    type: ExpandedGeneralNoticeDto,
    description: 'Return notice',
  })
  @ApiUnauthorizedResponse({ description: 'Unauthorized' })
  @ApiInternalServerErrorResponse({ description: 'Internal Server Error' })
  @Get(':id')
  @CampusRead()
  async getNotice(
    @Param('id', ParseIntPipe) id: number,
    @Query() query: GetNoticeDto,
    @GetUser() user: User | undefined,
  ): Promise<ExpandedGeneralNoticeDto> {
    return this.noticeService.getNotice(id, query, user?.uuid);
  }

  @ApiOperation({
    summary: 'Create notice',
    description: 'Create notice',
  })
  @ApiOkResponse({
    type: CreateNoticeResDto,
    description: 'Return notice',
  })
  @ApiUnauthorizedResponse({ description: 'Unauthorized' })
  @ApiInternalServerErrorResponse({ description: 'Internal Server Error' })
  @Post()
  @UseGuards(GroupsGuard)
  async createNotice(
    @GetUser() user: User,
    @GetGroups() groups: GroupsUserInfo[],
    @Body() createNoticeDto: CreateNoticeDto,
  ): Promise<CreateNoticeResDto> {
    return this.noticeService.createNotice(createNoticeDto, user.uuid, groups);
  }

  @ApiOperation({
    summary: 'Send notice alarm',
    description: 'Send notice alarm when new notice is created',
  })
  @ApiOkResponse({ description: 'Return notice' })
  @ApiUnauthorizedResponse({ description: 'Unauthorized' })
  @ApiInternalServerErrorResponse({ description: 'Internal Server Error' })
  @Post(':id/alarm')
  async sendNotice(
    @GetUser() user: User,
    @Param('id', ParseIntPipe) id: number,
  ): Promise<ExpandedGeneralNoticeDto> {
    return this.noticeService.sendNotice(id, user.uuid);
  }

  @ApiOperation({
    summary: 'Write additional notice',
    description: 'Write additional notice',
  })
  @ApiOkResponse({
    type: ExpandedGeneralNoticeDto,
    description: 'Return notice',
  })
  @ApiUnauthorizedResponse({ description: 'Unauthorized' })
  @ApiInternalServerErrorResponse({ description: 'Internal Server Error' })
  @Post(':id/additional')
  async createAdditionalNotice(
    @Param('id', ParseIntPipe) id: number,
    @GetUser() user: User,
    @Body() additionalNoticeDto: AdditionalNoticeDto,
  ): Promise<ExpandedGeneralNoticeDto> {
    return this.noticeService.addNoticeAdditional(
      additionalNoticeDto,
      id,
      user.uuid,
    );
  }

  @ApiOperation({
    summary: 'Write foreign content',
    description: 'Write notice contents for foreigners',
  })
  @ApiOkResponse({
    type: ExpandedGeneralNoticeDto,
    description: 'Return notice',
  })
  @ApiUnauthorizedResponse({ description: 'Unauthorized' })
  @ApiInternalServerErrorResponse({ description: 'Internal Server Error' })
  @Post(':id/:contentIdx/foreign')
  async addForeignContent(
    @Param('id', ParseIntPipe) id: number,
    @Param('contentIdx', ParseIntPipe) contentIdx: number,
    @GetUser() user: User,
    @Body() foreignContentDto: ForeignContentDto,
  ): Promise<ExpandedGeneralNoticeDto> {
    return this.noticeService.addForeignContent(
      foreignContentDto,
      id,
      contentIdx,
      user.uuid,
    );
  }

  @ApiOperation({
    summary: 'Add reaction',
    description: 'Add reaction to the notice',
  })
  @ApiOkResponse({
    type: ExpandedGeneralNoticeDto,
    description: 'Return notice',
  })
  @ApiUnauthorizedResponse({ description: 'Unauthorized' })
  @ApiInternalServerErrorResponse({ description: 'Internal Server Error' })
  @Post(':id/reaction')
  async addReaction(
    @GetUser() user: User,
    @Param('id', ParseIntPipe) id: number,
    @Body() body: ReactionDto,
  ): Promise<ExpandedGeneralNoticeDto> {
    return this.noticeService.addNoticeReaction(body, id, user.uuid);
  }

  @ApiOperation({
    summary: 'modify notice content',
    description: 'modify notice content',
  })
  @ApiOkResponse({
    type: ExpandedGeneralNoticeDto,
    description: 'Return notice',
  })
  @ApiUnauthorizedResponse({ description: 'Unauthorized' })
  @ApiInternalServerErrorResponse({ description: 'Internal Server Error' })
  @Patch(':id')
  @UseGuards(GroupsGuard)
  async updateNotice(
    @Param('id', ParseIntPipe) id: number,
    @GetUser() user: User,
    @GetGroups() groups: GroupsUserInfo[],
    @Query() query: UpdateNoticeQueryDto,
    @Body() body: UpdateNoticeDto,
  ): Promise<ExpandedGeneralNoticeDto> {
    return this.noticeService.updateNotice(body, query, id, user.uuid, groups);
  }

  @ApiOperation({
    summary: 'Update bookmark status',
    description: 'Update bookmark status for a notice',
  })
  @ApiOkResponse({ description: 'Update bookmark status' })
  @ApiUnauthorizedResponse({ description: 'Unauthorized' })
  @ApiInternalServerErrorResponse({ description: 'Internal Server Error' })
  @Patch(':id/bookmark')
  async updateBookmark(
    @Param('id', ParseIntPipe) id: number,
    @GetUser() user: User,
    @Body() body: BookmarkNoticeDto,
  ): Promise<void> {
    await this.noticeService.updateBookmark(id, user.uuid, body.bookmarked);
  }

  @ApiOperation({
    summary: 'Delete notice reaction',
    description: 'Delete notice reaction',
  })
  @ApiOkResponse({
    type: ExpandedGeneralNoticeDto,
    description: 'Return notice',
  })
  @ApiUnauthorizedResponse({ description: 'Unauthorized' })
  @ApiInternalServerErrorResponse({ description: 'Internal Server Error' })
  @Delete(':id/reaction')
  async deleteReaction(
    @GetUser() user: User,
    @Param('id', ParseIntPipe) id: number,
    @Body() body: ReactionDto,
  ): Promise<ExpandedGeneralNoticeDto> {
    return this.noticeService.removeNoticeReaction(body, id, user.uuid);
  }

  @ApiOperation({
    summary: 'Delete notice',
    description: 'Delete notice',
  })
  @ApiOkResponse({ description: 'Return notice' })
  @ApiUnauthorizedResponse({ description: 'Unauthorized' })
  @ApiInternalServerErrorResponse({ description: 'Internal Server Error' })
  @Delete(':id')
  @UseGuards(GroupsGuard)
  async deleteNotice(
    @GetUser() user: User,
    @GetGroups() groups: GroupsUserInfo[],
    @Param('id', ParseIntPipe)
    id: number,
  ) {
    return this.noticeService.deleteNotice(id, user.uuid, groups);
  }
}
