jest.mock('@lib/custom-config', () => ({ CustomConfigService: class {} }));

import { ForbiddenException } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { CustomConfigService } from '@lib/custom-config';
import { PrismaService } from '@lib/prisma';
import { NoticeSearchService } from '@lib/notice-search';
import { NoticeRepository } from '../../src/notice/notice.repository';
import { NoticeService } from '../../src/notice/notice.service';

describe('Notice reads with and without a logged-in user', () => {
  let service: NoticeService;
  let repository: NoticeRepository;
  const findUniqueOrThrow = jest.fn();
  const findMany = jest.fn();
  const count = jest.fn();
  const update = jest.fn();
  const upsertRecord = jest.fn();
  const userUuid = '123e4567-e89b-42d3-a456-426614174000';

  beforeAll(async () => {
    const module = await Test.createTestingModule({
      providers: [
        NoticeService,
        NoticeRepository,
        {
          provide: PrismaService,
          useValue: {
            notice: { findUniqueOrThrow, findMany, count, update },
            userRecord: { upsert: upsertRecord },
          },
        },
        { provide: NoticeSearchService, useValue: {} },
        { provide: CustomConfigService, useValue: { FCM_DELAY: 0 } },
      ],
    })
      .useMocker(() => ({}))
      .compile();
    service = module.get(NoticeService);
    repository = module.get(NoticeRepository);
  });

  beforeEach(() => {
    jest.clearAllMocks();
    upsertRecord.mockResolvedValue({});
    const notice = {
      id: 1,
      titleKo: 'Notice',
      titleEn: null,
      previewKo: 'Body',
      previewEn: null,
      contents: [
        { id: 1, lang: 'ko', title: 'Notice', body: 'Body', deadline: null },
      ],
      files: [],
      crawls: [],
      tags: [],
      reactions: [],
      reminders: [],
      UserRecord: [],
    };
    findUniqueOrThrow.mockResolvedValue(notice);
    update.mockImplementation(async ({ include }) => ({
      ...notice,
      UserRecord:
        typeof include?.UserRecord?.where?.userUuid === 'string'
          ? [{ isViewed: true, isBookmarked: true }]
          : [],
    }));
    findMany.mockResolvedValue([notice]);
    count.mockResolvedValue(1);
  });

  it('increments views without writing or fetching personal records for a guest when isViewed is true', async () => {
    const notice = await service.getNotice(1, { isViewed: true });
    expect(upsertRecord).not.toHaveBeenCalled();
    expect(findUniqueOrThrow).not.toHaveBeenCalled();
    expect(update).toHaveBeenCalledWith(
      expect.objectContaining({
        data: { views: { increment: 1 } },
        include: expect.objectContaining({
          UserRecord: expect.objectContaining({
            where: { userUuid: { in: [] } },
          }),
        }),
      }),
    );
    expect(notice.isViewed).toBe(false);
    expect(notice.isBookmarked).toBe(false);
  });

  it('does not increment views for a guest when isViewed is false', async () => {
    const notice = await service.getNotice(1, { isViewed: false });
    expect(upsertRecord).not.toHaveBeenCalled();
    expect(update).not.toHaveBeenCalled();
    expect(findUniqueOrThrow).toHaveBeenCalledWith(
      expect.objectContaining({
        include: expect.objectContaining({
          UserRecord: expect.objectContaining({
            where: { userUuid: { in: [] } },
          }),
        }),
      }),
    );
    expect(notice.isViewed).toBe(false);
    expect(notice.isBookmarked).toBe(false);
  });

  it('excludes personal records from guest lists as well', async () => {
    const result = await service.getNoticeList({});
    expect(result.total).toBe(1);
    expect(result.list[0].isViewed).toBe(false);
    expect(result.list[0].isBookmarked).toBe(false);
    expect(findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        include: expect.objectContaining({
          UserRecord: expect.objectContaining({
            where: { userUuid: { in: [] } },
          }),
        }),
      }),
    );
  });

  it('preserves read writes and bookmarks for a logged-in user', async () => {
    const notice = await service.getNotice(1, { isViewed: true }, userUuid);
    expect(upsertRecord).toHaveBeenCalledTimes(1);
    expect(update).toHaveBeenCalledTimes(1);
    expect(update).toHaveBeenCalledWith(
      expect.objectContaining({
        include: expect.objectContaining({
          UserRecord: expect.objectContaining({ where: { userUuid } }),
        }),
      }),
    );
    expect(notice.isViewed).toBe(true);
    expect(notice.isBookmarked).toBe(true);
  });

  it('does not mark a logged-in read when isViewed is false', async () => {
    await service.getNotice(1, { isViewed: false }, userUuid);
    expect(upsertRecord).not.toHaveBeenCalled();
    expect(update).not.toHaveBeenCalled();
  });

  it.each(['own', 'reminders', 'bookmarked'] as const)(
    'rejects a guest my=%s filter before accessing storage',
    async (my) => {
      await expect(service.getNoticeList({ my })).rejects.toBeInstanceOf(
        ForbiddenException,
      );
      expect(findMany).not.toHaveBeenCalled();
      expect(count).not.toHaveBeenCalled();
      // Repository callers also fail closed without a user identity.
      await expect(repository.getNoticeList({ my })).resolves.toEqual([]);
      await expect(repository.getTotalCount({ my })).resolves.toBe(0);
      expect(findMany).not.toHaveBeenCalled();
      expect(count).not.toHaveBeenCalled();
    },
  );
});
