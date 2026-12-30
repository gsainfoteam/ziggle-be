import {
  BadRequestException,
  ForbiddenException,
  Injectable,
  InternalServerErrorException,
  Logger,
  NotFoundException,
  UnauthorizedException,
} from '@nestjs/common';
import { GetAllNoticeQueryDto } from './dto/req/getAllNotice.dto';
import { GeneralNoticeListDto } from './dto/res/generalNotice.dto';
import { NoticeRepository } from './notice.repository';
import { GetNoticeDto } from './dto/req/getNotice.dto';
import { ExpandedGeneralNoticeDto } from './dto/res/expandedGeneralNotice.dto';
import { NoticeFullContent } from './types/noticeFullContent';
import { CreateNoticeDto } from './dto/req/createNotice.dto';
import { AdditionalNoticeDto } from './dto/req/additionalNotice.dto';
import { ForeignContentDto } from './dto/req/foreignContent.dto';
import { ReactionDto } from './dto/req/reaction.dto';
import {
  UpdateNoticeDto,
  UpdateNoticeQueryDto,
} from './dto/req/updateNotice.dto';
import { htmlToText } from 'html-to-text';
import { Notification } from 'firebase-admin/messaging';
import { Loggable } from '@lib/logger/decorator/loggable';
import { CustomConfigService } from '@lib/custom-config';
import { ImageService } from '../image/image.service';
import { DocumentService } from '../document/document.service';
import { FileService } from '@lib/file/file.service';
import { FcmService } from '../fcm/fcm.service';
import { FcmTargetUser } from '../fcm/types/fcmTargetUser.type';
import {
  GroupsUserInfo,
  Permission,
} from '@lib/infoteam-groups/types/groups.type';
import { CreateNoticeResDto } from './dto/res/createNoticeRes.dto';
import { Trace } from '../otel/trace.decorator';
import {
  toCreateNoticeResDto,
  toExpandedNoticeDto,
  toGeneralNoticeListDto,
} from './notice.mapper';
import { SummarizeNoticeService } from './summarize-notice/summarize-notice.service';

@Injectable()
@Loggable()
@Trace()
export class NoticeService {
  private readonly logger = new Logger(NoticeService.name);
  private fcmDelay: number;
  constructor(
    private readonly imageService: ImageService,
    private readonly documentService: DocumentService,
    private readonly fileService: FileService,
    private readonly noticeRepository: NoticeRepository,
    private readonly fcmService: FcmService,
    private readonly customConfigService: CustomConfigService,
    private readonly summarizeNoticeService: SummarizeNoticeService,
  ) {
    this.fcmDelay = Number(this.customConfigService.FCM_DELAY);
  }

  async getNoticeList(
    getAllNoticeQueryDto: GetAllNoticeQueryDto,
    userUuid?: string,
  ): Promise<GeneralNoticeListDto> {
    if (!userUuid && getAllNoticeQueryDto.my) {
      throw new ForbiddenException('Login required for personal notices');
    }
    const [notices, total] = await Promise.all([
      this.noticeRepository.getNoticeList(getAllNoticeQueryDto, userUuid),
      this.noticeRepository.getTotalCount(getAllNoticeQueryDto, userUuid),
    ]);

    return toGeneralNoticeListDto(
      notices,
      total,
      this.fileService,
      getAllNoticeQueryDto.lang,
      userUuid,
    );
  }

  async getNotice(
    id: number,
    getNoticeDto: GetNoticeDto,
    userUuid?: string,
  ): Promise<ExpandedGeneralNoticeDto> {
    let notice: NoticeFullContent;
    if (getNoticeDto.isViewed) {
      if (userUuid) {
        await this.noticeRepository.updateUserRecord(id, userUuid);
      }
      notice = await this.noticeRepository.getNoticeWithView(id, userUuid);
    } else {
      notice = await this.noticeRepository.getNotice(id, userUuid);
    }

    return toExpandedNoticeDto(
      notice,
      this.fileService,
      getNoticeDto.lang,
      userUuid,
    );
  }

  async createNotice(
    createNoticeDto: CreateNoticeDto,
    userUuid: string,
    groups?: GroupsUserInfo[],
  ): Promise<CreateNoticeResDto> {
    let matchingGroup;

    if (createNoticeDto.groupId !== undefined && groups !== undefined) {
      matchingGroup = groups.find(
        (group) =>
          group.uuid === createNoticeDto.groupId &&
          group.Role.some((role) =>
            role.RoleExternalPermission.some(
              ({ permission }) => permission === Permission.WRITE,
            ),
          ),
      );

      if (!matchingGroup) {
        throw new ForbiddenException();
      }
    } else if (createNoticeDto.groupId) {
      throw new UnauthorizedException();
    }

    if (createNoticeDto.images.length) {
      await this.imageService.validateImages(createNoticeDto.images);
    }
    if (createNoticeDto.documents.length) {
      await this.documentService.validateDocuments(createNoticeDto.documents);
    }
    const createdNotice = await this.noticeRepository.createNotice(
      createNoticeDto,
      {
        userUuid,
        publishedAt: new Date(new Date().getTime() + this.fcmDelay),
        createdAt: undefined,
        group: matchingGroup,
      },
    );

    const notice = toCreateNoticeResDto(createdNotice, this.fileService);

    const notification = {
      title: notice.title,
      body: notice.content,
    };

    await this.fcmService.postMessageWithDelay(
      createdNotice.id.toString(),
      this.convertNotificationBodyToString(notification),
      FcmTargetUser.All,
      {
        path: `/notice/${createdNotice.id}`,
      },
    );

    // Queue summarization job
    await this.summarizeNoticeService.enqueueSummarization(
      createdNotice.id,
      createdNotice.contents[0]?.body || '',
      createdNotice.lastEditedAt,
    );

    return notice;
  }

  async sendNotice(
    id: number,
    userUuid: string,
  ): Promise<ExpandedGeneralNoticeDto> {
    const notice = await this.getNotice(id, { isViewed: false }, userUuid);
    if (notice.author.uuid !== userUuid) {
      throw new ForbiddenException('not author of the notice');
    }
    if (notice.publishedAt < new Date()) {
      throw new ForbiddenException('a message already sent');
    }

    const notification = {
      title: notice.title,
      body: notice.content,
    };

    await this.noticeRepository
      .updatePublishedAt(id, new Date())
      .catch((error) => {
        this.logger.error(
          `Failed to update publishedAt for notice ${id}: `,
          error,
        );
        throw new InternalServerErrorException('failed to update publishedAt');
      });

    await this.fcmService.deleteMessageJobIdPattern(notice.id.toString());
    await this.fcmService
      .postMessageImmediately(
        notice.id.toString(),
        this.convertNotificationBodyToString(notification),
        FcmTargetUser.All,
        {
          path: `/notice/${id}`,
        },
      )
      .catch((error) => {
        this.logger.error(
          `Failed to send notification for notice ${id}: `,
          error,
        );
        throw new InternalServerErrorException('failed to send notification');
      });

    return notice;
  }

  async addNoticeAdditional(
    additionalNoticeDto: AdditionalNoticeDto,
    id: number,
    userUuid: string,
  ): Promise<ExpandedGeneralNoticeDto> {
    const notice = await this.noticeRepository.getNotice(id, userUuid);
    if (notice.currentDeadline === null && additionalNoticeDto.deadline) {
      throw new BadRequestException("Can't add deadline");
    }

    const updatedNotice = await this.noticeRepository
      .addAdditionalNotice(additionalNoticeDto, id, userUuid)
      .catch((error) => {
        if (error instanceof NotFoundException) {
          throw new ForbiddenException();
        }
        throw error;
      });

    // Summarize the original notice together with all existing and new additions.
    const contentBody = updatedNotice.contents
      .map((content) => content.body)
      .filter(Boolean)
      .join('\n\n');
    await this.summarizeNoticeService.enqueueSummarization(
      id,
      contentBody,
      updatedNotice.lastEditedAt,
    );

    return this.getNotice(id, { isViewed: false }, userUuid);
  }

  async addForeignContent(
    foreignContentDto: ForeignContentDto,
    id: number,
    idx: number,
    userUuid: string,
  ): Promise<ExpandedGeneralNoticeDto> {
    const updatedNotice = await this.noticeRepository
      .addForeignContent(foreignContentDto, id, idx, userUuid)
      .catch((error) => {
        if (error instanceof NotFoundException) {
          throw new ForbiddenException();
        }
        throw error;
      });

    const contentBody = updatedNotice.contents
      .map((content) => content.body)
      .filter(Boolean)
      .join('\n\n');
    if (contentBody) {
      await this.summarizeNoticeService.enqueueSummarization(
        id,
        contentBody,
        updatedNotice.lastEditedAt,
      );
    }

    return this.getNotice(id, { isViewed: false }, userUuid);
  }

  async addNoticeReaction(
    { emoji }: ReactionDto,
    id: number,
    userUuid: string,
  ): Promise<ExpandedGeneralNoticeDto> {
    await this.noticeRepository.addReaction(emoji, id, userUuid);

    return this.getNotice(id, { isViewed: false }, userUuid);
  }

  async updateNotice(
    body: UpdateNoticeDto,
    query: UpdateNoticeQueryDto,
    id: number,
    userUuid: string,
    groups?: GroupsUserInfo[],
  ): Promise<ExpandedGeneralNoticeDto> {
    const notice = await this.noticeRepository.getNotice(id, userUuid);

    if (notice.groupId !== undefined && groups !== undefined) {
      const matchingGroup = groups.find(
        (group) =>
          group.uuid === notice.groupId &&
          group.Role.some((role) =>
            role.RoleExternalPermission.some(
              ({ permission }) => permission === Permission.WRITE,
            ),
          ),
      );

      if (!matchingGroup) {
        throw new ForbiddenException();
      }
    } else if (notice.groupId) {
      throw new UnauthorizedException();
    }

    if (notice.author.uuid !== userUuid) {
      throw new ForbiddenException();
    }
    if (notice.createdAt.getTime() + 1000 * 60 * 30 < new Date().getTime()) {
      throw new ForbiddenException();
    }
    const updatedNotice = await this.noticeRepository.updateNotice(
      body,
      query,
      id,
      userUuid,
    );

    // Queue summarization job for updated notice
    const contentBody = updatedNotice.contents
      .map((content) => content.body)
      .filter(Boolean)
      .join('\n\n');
    await this.summarizeNoticeService.enqueueSummarization(
      id,
      contentBody,
      updatedNotice.lastEditedAt,
    );

    return this.getNotice(id, { isViewed: false }, userUuid);
  }

  async removeNoticeReaction(
    { emoji }: ReactionDto,
    id: number,
    userUuid: string,
  ): Promise<ExpandedGeneralNoticeDto> {
    await this.noticeRepository.removeReaction(emoji, id, userUuid);

    return this.getNotice(id, { isViewed: false }, userUuid);
  }

  async deleteNotice(
    id: number,
    userUuid: string,
    groups?: GroupsUserInfo[],
  ): Promise<void> {
    await this.fcmService.deleteMessageJobIdPattern(id.toString());
    const notice = await this.noticeRepository.getNotice(id, userUuid);

    if (notice.groupId !== undefined && groups !== undefined) {
      const matchingGroup = groups.find(
        (group) =>
          group.uuid === notice.groupId &&
          group.Role.some((role) =>
            role.RoleExternalPermission.some(
              ({ permission }) => permission === Permission.DELETE,
            ),
          ),
      );

      if (!matchingGroup) {
        throw new ForbiddenException();
      }
    } else if (notice.groupId) {
      throw new UnauthorizedException();
    }

    if (notice.author.uuid !== userUuid) {
      throw new ForbiddenException();
    }
    await this.fileService.deleteFiles(notice.files.map(({ url }) => url));
    await this.noticeRepository.deleteNotice(id, userUuid);
  }

  async updateBookmark(
    noticeId: number,
    userUuid: string,
    isBookmarked: boolean,
  ): Promise<void> {
    await this.noticeRepository.updateBookmark(
      noticeId,
      userUuid,
      isBookmarked,
    );
  }

  private convertNotificationBodyToString(notification: Notification) {
    return {
      ...notification,
      body: notification.body
        ? htmlToText(notification.body, {
            selectors: [
              { selector: 'a', options: { ignoreHref: true } },
              { selector: 'img', format: 'skip' },
            ],
          })
            .slice(0, 1000)
            .replaceAll(/\s+/gm, ' ')
        : undefined,
    };
  }
}
