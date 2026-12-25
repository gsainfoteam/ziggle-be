jest.mock('@lib/prisma', () => ({
  PrismaService: class PrismaService {},
}));
jest.mock(
  '@lib/notice-search',
  () => ({
    NoticeSearchService: class NoticeSearchService {
      refresh = jest.fn();
    },
  }),
  { virtual: true },
);

import { BadRequestException, ValidationPipe } from '@nestjs/common';
import { Category } from '@generated/prisma/client';
import { PrismaService } from '@lib/prisma';
import { NoticeSearchService } from '@lib/notice-search';
import { GetAllNoticeQueryDto } from '../../src/notice/dto/req/getAllNotice.dto';
import { NoticeRepository } from '../../src/notice/notice.repository';

describe('Notice author-id filter', () => {
  const authorA = '550e8400-e29b-41d4-a716-446655440001';
  const authorB = '550e8400-e29b-41d4-a716-446655440002';

  describe('GetAllNoticeQueryDto validation', () => {
    const pipe = new ValidationPipe({ transform: true });
    const metadata = {
      type: 'query' as const,
      metatype: GetAllNoticeQueryDto,
    };

    it('accepts requests without author-id', async () => {
      const result = await pipe.transform({}, metadata);
      expect(result).toBeInstanceOf(GetAllNoticeQueryDto);
      expect(result.authorId).toBeUndefined();
    });

    it('maps and accepts a valid author-id UUID', async () => {
      const result = await pipe.transform({ 'author-id': authorA }, metadata);
      expect(result).toBeInstanceOf(GetAllNoticeQueryDto);
      expect(result.authorId).toBe(authorA);
    });

    it('rejects a non-UUID author-id with 400', async () => {
      await expect(
        pipe.transform({ 'author-id': 'not-a-uuid' }, metadata),
      ).rejects.toThrow(BadRequestException);
    });

    it('rejects an empty author-id with 400', async () => {
      await expect(
        pipe.transform({ 'author-id': '' }, metadata),
      ).rejects.toThrow(BadRequestException);
    });
  });

  describe('NoticeRepository', () => {
    let repository: NoticeRepository;
    let countMock: jest.Mock;
    let findManyMock: jest.Mock;

    beforeEach(() => {
      countMock = jest.fn().mockResolvedValue(0);
      findManyMock = jest.fn().mockResolvedValue([]);
      const prismaService = {
        notice: {
          count: countMock,
          findMany: findManyMock,
        },
      } as unknown as PrismaService;
      const noticeSearchService = {
        refresh: jest.fn(),
      } as unknown as NoticeSearchService;

      repository = new NoticeRepository(prismaService, noticeSearchService);
    });

    it('does not add authorId filter when neither authorId nor my=own is given', async () => {
      await repository.getTotalCount({}, authorA);
      await repository.getNoticeList({}, authorA);

      expect(countMock.mock.calls[0][0].where).not.toHaveProperty('authorId');
      expect(countMock.mock.calls[0][0].where).not.toHaveProperty('AND');
      expect(findManyMock.mock.calls[0][0].where).not.toHaveProperty(
        'authorId',
      );
      expect(findManyMock.mock.calls[0][0].where).not.toHaveProperty('AND');
    });

    it('filters by authorId in both getTotalCount and getNoticeList', async () => {
      await repository.getTotalCount({ authorId: authorB }, authorA);
      await repository.getNoticeList({ authorId: authorB }, authorA);

      expect(countMock.mock.calls[0][0].where).toMatchObject({
        deletedAt: null,
        authorId: authorB,
      });
      expect(findManyMock.mock.calls[0][0].where).toMatchObject({
        deletedAt: null,
        authorId: authorB,
      });
    });

    it('keeps existing my=own behavior when authorId is omitted', async () => {
      await repository.getTotalCount({ my: 'own' }, authorA);
      await repository.getNoticeList({ my: 'own' }, authorA);

      expect(countMock.mock.calls[0][0].where).toMatchObject({
        deletedAt: null,
        authorId: authorA,
      });
      expect(findManyMock.mock.calls[0][0].where).toMatchObject({
        deletedAt: null,
        authorId: authorA,
      });
    });

    it('combines my=own and authorId with AND in both queries', async () => {
      await repository.getTotalCount({ my: 'own', authorId: authorB }, authorA);
      await repository.getNoticeList({ my: 'own', authorId: authorB }, authorA);

      expect(countMock.mock.calls[0][0].where).toMatchObject({
        deletedAt: null,
        AND: [{ authorId: authorA }, { authorId: authorB }],
      });
      expect(countMock.mock.calls[0][0].where).not.toHaveProperty('authorId');

      expect(findManyMock.mock.calls[0][0].where).toMatchObject({
        deletedAt: null,
        AND: [{ authorId: authorA }, { authorId: authorB }],
      });
      expect(findManyMock.mock.calls[0][0].where).not.toHaveProperty(
        'authorId',
      );
    });

    it('combines authorId with category and search in both queries', async () => {
      const query: GetAllNoticeQueryDto = {
        authorId: authorA,
        category: Category.EVENT,
        search: 'festival',
      };

      await repository.getTotalCount(query, authorA);
      await repository.getNoticeList(query, authorA);

      const expected = {
        deletedAt: null,
        authorId: authorA,
        category: Category.EVENT,
        plainBody: { contains: 'festival', mode: 'insensitive' },
      };
      expect(countMock.mock.calls[0][0].where).toMatchObject(expected);
      expect(findManyMock.mock.calls[0][0].where).toMatchObject(expected);
    });
  });
});
