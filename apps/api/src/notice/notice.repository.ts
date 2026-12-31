import {
  Injectable,
  InternalServerErrorException,
  Logger,
  NotFoundException,
} from '@nestjs/common';
import { GetAllNoticeQueryDto } from './dto/req/getAllNotice.dto';
import dayjs from 'dayjs';
import { NoticeFullContent } from './types/noticeFullContent';
import { NoticeListContent } from './types/noticeListContent';
import { FileType, Notice, Prisma } from '@generated/prisma/client';
import { CreateNoticeDto } from './dto/req/createNotice.dto';
import { AdditionalNoticeDto } from './dto/req/additionalNotice.dto';
import { ForeignContentDto } from './dto/req/foreignContent.dto';
import {
  UpdateNoticeDto,
  UpdateNoticeQueryDto,
} from './dto/req/updateNotice.dto';
import { PrismaService } from '@lib/prisma';
import { Loggable } from '@lib/logger/decorator/loggable';
import { GroupsUserInfo } from '@lib/infoteam-groups/types/groups.type';
import { Trace } from '../otel/trace.decorator';
import { NoticeSearchService } from '@lib/notice-search';

@Injectable()
@Loggable()
@Trace()
export class NoticeRepository {
  private readonly logger = new Logger(NoticeRepository.name);
  constructor(
    private readonly prismaService: PrismaService,
    private readonly noticeSearchService: NoticeSearchService,
  ) {}

  private getNoticeInclude(
    userUuid?: string,
    isList = false,
  ): Prisma.NoticeInclude {
    return {
      tags: true,
      ...(isList ? {} : { contents: { orderBy: { id: 'asc' } }, crawls: true }),
      reminders: true,
      author: {
        select: {
          name: true,
          uuid: true,
          picture: true,
        },
      },
      files: isList
        ? {
            where: {
              type: FileType.IMAGE,
            },
            orderBy: { order: 'asc' },
          }
        : { orderBy: { order: 'asc' } },
      reactions: {
        where: {
          deletedAt: null,
        },
      },
      group: true,
      UserRecord: {
        where: {
          // An omitted Prisma filter would expose every user's personal record.
          userUuid: userUuid ?? { in: [] },
        },
        select: {
          isViewed: true,
          isBookmarked: true,
        },
      },
    };
  }

  private getAuthorFilter(
    my: GetAllNoticeQueryDto['my'],
    authorId?: string,
    userUuid?: string,
  ): Prisma.NoticeWhereInput {
    const conditions: Prisma.NoticeWhereInput[] = [];
    if (my === 'own' && userUuid !== undefined) {
      conditions.push({ authorId: userUuid });
    }
    if (authorId !== undefined) {
      conditions.push({ authorId });
    }
    if (conditions.length === 0) {
      return {};
    }
    if (conditions.length === 1) {
      return conditions[0];
    }
    return { AND: conditions };
  }

  /**
   * this method is used to get the total count of the notices
   * @param param0 the query dto
   * @param userUuid the user's uuid
   * @returns the total count of the notices
   */
  async getTotalCount(
    {
      search,
      tags,
      orderBy,
      my,
      category,
      groupId,
      authorId,
    }: GetAllNoticeQueryDto,
    userUuid?: string,
  ): Promise<number> {
    if (my && !userUuid) return 0;
    return await this.prismaService.notice.count({
      where: {
        deletedAt: null,
        category,
        groupId,
        ...this.getAuthorFilter(my, authorId, userUuid),
        reminders:
          my === 'reminders' ? { some: { uuid: userUuid } } : undefined,
        UserRecord:
          my === 'bookmarked'
            ? { some: { userUuid, isBookmarked: true } }
            : undefined,
        tags: tags && { some: { name: { in: tags } } },
        ...(orderBy === 'hot'
          ? {
              createdAt: {
                gte: dayjs().startOf('d').subtract(7, 'd').toDate(),
              },
            }
          : {}),
        ...(orderBy === 'deadline'
          ? { currentDeadline: { gte: dayjs().startOf('d').toDate() } }
          : {}),
        ...(search
          ? { plainBody: { contains: search, mode: 'insensitive' } }
          : {}),
      },
    });
  }

  /**
   * this method is used to get the list of notices
   * @param param0 the query dto
   * @param userUuid user's uuid
   * @returns the list of notices
   */
  async getNoticeList(
    {
      offset = 0,
      limit = 10,
      search,
      tags,
      orderBy,
      my,
      category,
      groupId,
      authorId,
    }: GetAllNoticeQueryDto,
    userUuid?: string,
  ): Promise<NoticeListContent[]> {
    if (my && !userUuid) return [];
    return this.prismaService.notice
      .findMany({
        take: limit,
        skip: offset,
        orderBy: {
          currentDeadline: orderBy === 'deadline' ? 'asc' : undefined,
          views: orderBy === 'hot' ? 'desc' : undefined,
          lastEditedAt: orderBy === 'recent' ? 'desc' : undefined,
        },
        where: {
          ...(orderBy === 'deadline'
            ? { currentDeadline: { gte: dayjs().startOf('d').toDate() } }
            : {}),
          ...(orderBy === 'hot'
            ? {
                createdAt: {
                  gte: dayjs().startOf('d').subtract(7, 'd').toDate(),
                },
              }
            : {}),
          deletedAt: null,
          ...this.getAuthorFilter(my, authorId, userUuid),
          reminders:
            my === 'reminders' ? { some: { uuid: userUuid } } : undefined,
          UserRecord:
            my === 'bookmarked'
              ? { some: { userUuid, isBookmarked: true } }
              : undefined,
          tags: tags && { some: { name: { in: tags } } },
          ...(search
            ? { plainBody: { contains: search, mode: 'insensitive' } }
            : {}),
          category,
          groupId,
        },
        include: this.getNoticeInclude(userUuid, true),
      })
      .catch((error) => {
        this.logger.error('getNoticeList error');
        this.logger.debug(error);
        throw new InternalServerErrorException();
      });
  }

  /**
   * this method is used to get the notice
   * @param id the notice id
   * @returns the notice
   */
  async getNotice(id: number, userUuid?: string): Promise<NoticeFullContent> {
    return this.prismaService.notice
      .findUniqueOrThrow({
        where: {
          id,
          deletedAt: null,
        },
        include: this.getNoticeInclude(userUuid),
      })
      .catch((error) => {
        if (error instanceof Prisma.PrismaClientKnownRequestError) {
          if (error.code === 'P2025') {
            this.logger.debug(`Notice with id ${id} not found`);
            throw new NotFoundException(`Notice with id ${id} not found`);
          }
          this.logger.error('getNotice error');
          this.logger.debug(error);
          throw new InternalServerErrorException('Database Error');
        }
        this.logger.error('getNotice error');
        this.logger.debug(error);
        throw new InternalServerErrorException('Unknown Error');
      });
  }

  /**
   * this method is used to get the notice with view
   * @param id the notice id
   * @returns notice object
   */
  async getNoticeWithView(
    id: number,
    userUuid?: string,
  ): Promise<NoticeFullContent> {
    return this.prismaService.notice
      .update({
        where: {
          id,
          deletedAt: null,
        },
        data: {
          views: {
            increment: 1,
          },
        },
        include: this.getNoticeInclude(userUuid),
      })
      .catch((error) => {
        if (error instanceof Prisma.PrismaClientKnownRequestError) {
          if (error.code === 'P2025') {
            this.logger.debug(`Notice with id ${id} not found`);
            throw new NotFoundException(`Notice with id ${id} not found`);
          }
          this.logger.error('getNoticeWithView error');
          this.logger.debug(error);
          throw new InternalServerErrorException('Database Error');
        }
        this.logger.error('getNoticeWithView error');
        this.logger.debug(error);
        throw new InternalServerErrorException('Unknown Error');
      });
  }

  /**
   * this method is used to create the notice
   * @param param0 create notice dto
   * @param userUuid user's uuid
   * @param createdAt created time (optional)
   * @param publishedAt published time : the time that will be sent fcm message.
   * @returns NoticeFullContent
   */
  async createNotice(
    {
      title,
      body,
      deadline,
      tags,
      images,
      documents,
      groupId,
      category,
    }: CreateNoticeDto,
    {
      userUuid,
      publishedAt,
      createdAt,
      group,
    }: {
      userUuid: string;
      publishedAt: Date;
      createdAt?: Date;
      group?: GroupsUserInfo;
    },
  ): Promise<NoticeFullContent> {
    const findTags = await this.prismaService.tag.findMany({
      where: {
        id: {
          in: tags,
        },
      },
    });

    if (groupId && group) {
      await this.prismaService.group.upsert({
        where: {
          uuid: groupId,
        },
        update: {},
        create: {
          uuid: groupId,
          name: group?.name,
          profileImageUrl: group?.profileImageUrl,
        },
      });
    }

    const notice = await this.prismaService
      .$transaction(async (tx) => {
        const created = await tx.notice.create({
          data: {
            author: {
              connect: {
                uuid: userUuid,
              },
            },
            contents: {
              create: {
                id: 1,
                lang: 'ko',
                title,
                body,
                deadline: deadline || null,
              },
            },
            createdAt: createdAt || new Date(),
            currentDeadline: deadline || null,
            tags: {
              connect: findTags,
            },
            files: {
              create: [
                ...images.map((image, idx) => ({
                  order: idx,
                  name: title,
                  type: FileType.IMAGE,
                  url: image,
                })),
                ...documents.map((document, idx) => ({
                  order: idx,
                  name: title,
                  type: FileType.DOCUMENT,
                  url: document,
                })),
              ],
            },
            category,
            group:
              groupId === undefined || group === undefined
                ? undefined
                : {
                    connect: { uuid: groupId },
                  },
            publishedAt,
          },
          include: this.getNoticeInclude(userUuid),
        });

        await this.noticeSearchService.refresh(created.id, tx);

        return created;
      })
      .catch((error) => {
        if (error instanceof Prisma.PrismaClientKnownRequestError) {
          if (error.code === 'P2025') {
            this.logger.debug(`User uuid not found`);
            throw new NotFoundException(`User uuid not found`);
          }
          this.logger.error('createNotice error');
          this.logger.debug(error);
          throw new InternalServerErrorException('Database Error');
        }
        this.logger.error('createNotice error');
        this.logger.debug(error);
        throw new InternalServerErrorException('Unknown Error');
      });

    return notice;
  }

  async updatePublishedAt(id: number, publishedAt: Date): Promise<Notice> {
    return this.prismaService.notice.update({
      where: {
        id,
      },
      data: {
        publishedAt,
      },
    });
  }

  async addAdditionalNotice(
    { title, body, deadline }: AdditionalNoticeDto,
    id: number,
    userUuid: string,
  ): Promise<{ lastEditedAt: Date; contents: { body: string }[] }> {
    const notice = await this.prismaService.notice
      .findUniqueOrThrow({
        where: { id, deletedAt: null, authorId: userUuid },
        include: {
          contents: {
            where: {
              lang: 'ko',
            },
            orderBy: {
              id: 'desc',
            },
          },
        },
      })
      .catch((error) => {
        if (error instanceof Prisma.PrismaClientKnownRequestError) {
          if (error.code === 'P2025') {
            this.logger.debug(`Notice with id ${id} not found`);
            throw new NotFoundException(`Notice with id ${id} not found`);
          }
          this.logger.error('addAdditionalNotice error');
          this.logger.debug(error);
          throw new InternalServerErrorException('Database Error');
        }
        this.logger.error('addAdditionalNotice Unknown Error');
        this.logger.debug(error);
        throw new InternalServerErrorException('Unknown Error');
      });

    return await this.prismaService
      .$transaction(async (tx) => {
        const updated = await tx.notice.update({
          where: { id, deletedAt: null, authorId: userUuid },
          data: {
            contents: {
              create: {
                id:
                  Math.max(...notice.contents.map((content) => content.id)) + 1,
                lang: 'ko',
                title: title ?? notice.contents[0].title,
                body,
                deadline: deadline ?? null,
              },
            },
            ...(deadline ? { currentDeadline: deadline } : {}),
            lastEditedAt: new Date(),
            updatedAt: new Date(),
            summary: null,
            keywords: [],
          },
          include: {
            contents: {
              where: { lang: 'ko' },
              select: { body: true },
              orderBy: { id: 'asc' },
            },
          },
        });

        await this.noticeSearchService.refresh(id, tx);
        return {
          lastEditedAt: updated.lastEditedAt,
          contents: updated.contents,
        };
      })
      .catch((error) => {
        if (error instanceof Prisma.PrismaClientKnownRequestError) {
          this.logger.error('addAdditionalNotice error');
          this.logger.debug(error);
          throw new InternalServerErrorException('Database Error');
        }
        this.logger.error('addAdditionalNotice Unknown Error');
        this.logger.debug(error);
        throw new InternalServerErrorException('Unknown Error');
      });
  }

  async addForeignContent(
    { title, lang, body, deadline }: ForeignContentDto,
    id: number,
    contentIdx: number,
    userUuid: string,
  ): Promise<{ lastEditedAt: Date; contents: { body: string }[] }> {
    return await this.prismaService
      .$transaction(async (tx) => {
        const updatedNotice = await tx.notice.update({
          where: { id, authorId: userUuid, deletedAt: null },
          data: {
            contents: {
              create: {
                id: contentIdx,
                lang,
                title,
                body,
                deadline,
              },
            },
            lastEditedAt: new Date(),
            summary: null,
            keywords: [],
          },
          include: {
            contents: {
              where: { lang: 'ko' },
              select: { body: true },
              orderBy: { id: 'asc' },
            },
          },
        });

        await this.noticeSearchService.refresh(id, tx);
        return {
          lastEditedAt: updatedNotice.lastEditedAt,
          contents: updatedNotice.contents,
        };
      })
      .catch((error) => {
        if (error instanceof Prisma.PrismaClientKnownRequestError) {
          if (error.code === 'P2025') {
            this.logger.debug(`Notice with id ${id} not found`);
            throw new NotFoundException(`Notice with id ${id} not found`);
          }
          this.logger.error('addForeignContent error');
          this.logger.debug(error);
          throw new InternalServerErrorException('Database Error');
        }
        this.logger.error('addForeignContent Unknown Error');
        this.logger.debug(error);
        throw new InternalServerErrorException('Unknown Error');
      });
  }

  async addReaction(
    emoji: string,
    id: number,
    userUuid: string,
  ): Promise<void> {
    const reaction = await this.prismaService.reaction.findUnique({
      where: {
        emoji_noticeId_userId: {
          emoji,
          noticeId: id,
          userId: userUuid,
        },
      },
    });
    if (reaction) {
      await this.prismaService.reaction
        .update({
          where: {
            emoji_noticeId_userId: {
              emoji,
              noticeId: id,
              userId: userUuid,
            },
          },
          data: {
            deletedAt: null,
          },
        })
        .catch((error) => {
          if (error instanceof Prisma.PrismaClientKnownRequestError) {
            this.logger.error('addReaction error');
            this.logger.debug(error);
            throw new InternalServerErrorException('Database Error');
          }
          this.logger.error('addReaction Unknown Error');
          this.logger.debug(error);
          throw new InternalServerErrorException('Unknown Error');
        });
    } else {
      await this.prismaService.reaction
        .create({
          data: {
            emoji,
            notice: {
              connect: {
                id,
              },
            },
            user: {
              connect: {
                uuid: userUuid,
              },
            },
          },
        })
        .catch((error) => {
          if (error instanceof Prisma.PrismaClientKnownRequestError) {
            this.logger.error('addReaction error');
            this.logger.debug(error);
            throw new InternalServerErrorException('Database Error');
          }
          this.logger.error('addReaction Unknown Error');
          this.logger.debug(error);
          throw new InternalServerErrorException('Unknown Error');
        });
    }
  }

  async removeReaction(
    emoji: string,
    id: number,
    userUuid: string,
  ): Promise<void> {
    await this.prismaService.reaction
      .update({
        where: {
          emoji_noticeId_userId: {
            emoji,
            noticeId: id,
            userId: userUuid,
          },
        },
        data: {
          deletedAt: new Date(),
        },
      })
      .catch((error) => {
        if (error instanceof Prisma.PrismaClientKnownRequestError) {
          if (error.code === 'P2025') {
            this.logger.debug(
              `Reaction with emoji ${emoji}, user ${userUuid}, id: ${id} not found`,
            );
            return;
          }
          this.logger.error('removeReaction error');
          this.logger.debug(error);
          throw new InternalServerErrorException('Database Error');
        }
        this.logger.error('removeReaction Unknown Error');
        this.logger.debug(error);
        throw new InternalServerErrorException('Unknown Error');
      });
  }

  async updateNotice(
    { body, deadline }: UpdateNoticeDto,
    { idx = 1, lang = 'ko' }: UpdateNoticeQueryDto,
    id: number,
    userUuid: string,
  ): Promise<{ lastEditedAt: Date; contents: { body: string }[] }> {
    return await this.prismaService
      .$transaction(async (tx) => {
        const updatedNotice = await tx.notice.update({
          where: { id, authorId: userUuid, deletedAt: null },
          data: {
            contents: {
              update: {
                where: {
                  id_lang_noticeId: {
                    lang,
                    id: idx,
                    noticeId: id,
                  },
                },
                data: {
                  body,
                  deadline,
                },
              },
            },
            currentDeadline: deadline,
            lastEditedAt: new Date(),
            summary: null,
            keywords: [],
          },
          include: {
            contents: {
              where: { lang: 'ko' },
              select: { body: true },
              orderBy: { id: 'asc' },
            },
          },
        });

        await this.noticeSearchService.refresh(id, tx);
        return {
          lastEditedAt: updatedNotice.lastEditedAt,
          contents: updatedNotice.contents,
        };
      })
      .catch((error) => {
        if (error instanceof Prisma.PrismaClientKnownRequestError) {
          this.logger.error('updateNotice error');
          this.logger.debug(error);
          throw new InternalServerErrorException('Database Error');
        }
        this.logger.error('updateNotice Unknown Error');
        this.logger.debug(error);
        throw new InternalServerErrorException('Unknown Error');
      });
  }

  async deleteNotice(id: number, userUuid: string): Promise<void> {
    await this.prismaService.notice
      .update({
        where: { id, authorId: userUuid, deletedAt: null },
        data: {
          deletedAt: new Date(),
        },
      })
      .catch((error) => {
        if (error instanceof Prisma.PrismaClientKnownRequestError) {
          if (error.code === 'P2025') {
            this.logger.debug(`Notice with id ${id} not found`);
            throw new NotFoundException(`Notice with id ${id} not found`);
          }
          this.logger.error('deleteNotice error');
          this.logger.debug(error);
          throw new InternalServerErrorException('Database Error');
        }
        this.logger.error('deleteNotice Unknown Error');
        this.logger.debug(error);
        throw new InternalServerErrorException('Unknown Error');
      });
  }

  async updateUserRecord(id: number, userUuid: string): Promise<void> {
    await this.prismaService.userRecord
      .upsert({
        where: {
          userUuid_noticeId: {
            userUuid,
            noticeId: id,
          },
        },
        update: {
          isViewed: true,
          updatedAt: new Date(),
        },
        create: {
          user: {
            connect: {
              uuid: userUuid,
            },
          },
          notice: {
            connect: {
              id,
            },
          },
          isViewed: true,
        },
      })
      .catch((error) => {
        if (error instanceof Prisma.PrismaClientKnownRequestError) {
          if (error.code === 'P2025') {
            this.logger.debug(`Notice with id ${id} not found`);
            throw new NotFoundException(`Notice with id ${id} not found`);
          }
          this.logger.error('updateBookmark error');
          this.logger.debug(error);
          throw new InternalServerErrorException('Database Error');
        }
        this.logger.error('updateBookmark Unknown Error');
        this.logger.debug(error);
        throw new InternalServerErrorException('Unknown Error');
      });
  }

  async updateBookmark(
    noticeId: number,
    userUuid: string,
    isBookmarked: boolean,
  ): Promise<void> {
    await this.prismaService.userRecord
      .upsert({
        where: {
          userUuid_noticeId: {
            userUuid,
            noticeId,
          },
        },
        update: {
          isBookmarked,
          updatedAt: new Date(),
        },
        create: {
          user: {
            connect: {
              uuid: userUuid,
            },
          },
          notice: {
            connect: {
              id: noticeId,
            },
          },
          isBookmarked,
        },
      })
      .catch((error) => {
        if (error instanceof Prisma.PrismaClientKnownRequestError) {
          if (error.code === 'P2025') {
            this.logger.debug(`Notice with id ${noticeId} not found`);
            throw new NotFoundException(`Notice with id ${noticeId} not found`);
          }
          this.logger.error('updateBookmark error');
          this.logger.debug(error);
          throw new InternalServerErrorException('Database Error');
        }
        this.logger.error('updateBookmark Unknown Error');
        this.logger.debug(error);
        throw new InternalServerErrorException('Unknown Error');
      });
  }
}
