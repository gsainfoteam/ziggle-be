import { BadRequestException, ValidationPipe } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { CustomConfigService } from '@lib/custom-config';
import { NoticeSearchService } from '@lib/notice-search';
import { PrismaService } from '@lib/prisma';
import { AdditionalNoticeDto } from '../../src/notice/dto/req/additionalNotice.dto';
import { NoticeRepository } from '../../src/notice/notice.repository';
import { NoticeService } from '../../src/notice/notice.service';
import { SummarizeNoticeService } from '../../src/notice/summarize-notice/summarize-notice.service';

jest.mock('@lib/custom-config', () => ({ CustomConfigService: class {} }));

describe('NoticeService.addNoticeAdditional', () => {
  const currentDeadline = new Date('2030-01-01T00:00:00.000Z');
  const newDeadline = new Date('2030-02-01T00:00:00.000Z');
  const pipe = new ValidationPipe({ transform: true });
  const findUniqueOrThrow = jest.fn();
  const update = jest.fn();
  const refresh = jest.fn();
  const enqueueSummarization = jest.fn();
  let service: NoticeService;

  const createNoticeRecord = (deadline: Date | null) => ({
    id: 1,
    currentDeadline: deadline,
    contents: [
      {
        id: 1,
        lang: 'ko',
        title: 'Original',
        body: 'Original',
        deadline,
        createdAt: new Date('2029-12-01T00:00:00.000Z'),
      },
    ],
    files: [],
    crawls: [],
    tags: [],
    reactions: [],
    reminders: [],
    UserRecord: [],
  });

  beforeAll(async () => {
    const notice = { findUniqueOrThrow, update };
    const module = await Test.createTestingModule({
      providers: [
        NoticeService,
        NoticeRepository,
        {
          provide: PrismaService,
          useValue: {
            notice,
            $transaction: (
              run: (tx: { notice: typeof notice }) => Promise<unknown>,
            ) => run({ notice }),
          },
        },
        { provide: NoticeSearchService, useValue: { refresh } },
        { provide: CustomConfigService, useValue: { FCM_DELAY: 0 } },
        {
          provide: SummarizeNoticeService,
          useValue: { enqueueSummarization },
        },
      ],
    })
      .useMocker(() => ({}))
      .compile();
    service = module.get(NoticeService);
  });

  const setupNotice = (deadline: Date | null) => {
    const notice = createNoticeRecord(deadline);
    findUniqueOrThrow.mockResolvedValue(notice);
    update.mockImplementation(async ({ data }) => {
      if (data.currentDeadline !== undefined) {
        notice.currentDeadline = data.currentDeadline;
      }
      notice.contents.push({
        ...data.contents.create,
        createdAt: new Date('2029-12-02T00:00:00.000Z'),
      });
      return { ...notice, lastEditedAt: data.lastEditedAt };
    });
    return notice;
  };

  beforeEach(() => {
    jest.clearAllMocks();
    setupNotice(currentDeadline);
  });

  const addNotice = async (input: { deadline?: string | null }) => {
    const dto: AdditionalNoticeDto = await pipe.transform(
      { body: 'Additional', ...input },
      { type: 'body', metatype: AdditionalNoticeDto },
    );
    return service.addNoticeAdditional(dto, 1, 'author');
  };

  it.each([
    ['null', { deadline: null }],
    ['omitted', {}],
  ] as const)(
    'keeps the current deadline without writing currentDeadline when the deadline is %s',
    async (_, input) => {
      const result = await addNotice(input);

      expect(result.currentDeadline).toEqual(currentDeadline);
      expect(result.additionalContents).toMatchObject([{ deadline: null }]);
      expect(update).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({
            contents: {
              create: expect.objectContaining({
                deadline: null,
              }),
            },
          }),
        }),
      );
      expect(update.mock.calls[0][0].data).not.toHaveProperty(
        'currentDeadline',
      );
      expect(enqueueSummarization).toHaveBeenCalledTimes(1);
    },
  );

  it('does not overwrite a concurrently updated currentDeadline when deadline is null', async () => {
    const staleNotice = createNoticeRecord(currentDeadline);
    const liveNotice = createNoticeRecord(newDeadline);
    findUniqueOrThrow
      .mockResolvedValueOnce(staleNotice)
      .mockResolvedValueOnce(staleNotice)
      .mockResolvedValueOnce(liveNotice);
    update.mockImplementationOnce(async ({ data }) => {
      if (data.currentDeadline !== undefined) {
        liveNotice.currentDeadline = data.currentDeadline;
      }
      liveNotice.contents.push({
        ...data.contents.create,
        createdAt: new Date('2029-12-02T00:00:00.000Z'),
      });
      return { ...liveNotice, lastEditedAt: data.lastEditedAt };
    });

    const result = await addNotice({ deadline: null });

    expect(result.currentDeadline).toEqual(newDeadline);
    expect(result.additionalContents).toMatchObject([{ deadline: null }]);
    expect(update.mock.calls[0][0].data).not.toHaveProperty('currentDeadline');
  });

  it('updates an existing deadline when a new date is supplied', async () => {
    const result = await addNotice({ deadline: newDeadline.toISOString() });

    expect(result.currentDeadline).toEqual(newDeadline);
    expect(result.additionalContents).toMatchObject([
      { deadline: newDeadline },
    ]);
    expect(update).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          currentDeadline: newDeadline,
          contents: {
            create: expect.objectContaining({
              deadline: newDeadline,
            }),
          },
        }),
      }),
    );
    expect(enqueueSummarization).toHaveBeenCalledTimes(1);
  });

  it('rejects adding a deadline to a notice without one', async () => {
    setupNotice(null);

    await expect(
      addNotice({ deadline: newDeadline.toISOString() }),
    ).rejects.toThrow(new BadRequestException("Can't add deadline"));
    expect(update).not.toHaveBeenCalled();
    expect(enqueueSummarization).not.toHaveBeenCalled();
  });

  it.each([
    ['null', { deadline: null }],
    ['omitted', {}],
  ] as const)(
    'allows adding content without a deadline when the notice has no deadline (%s)',
    async (_, input) => {
      setupNotice(null);

      const result = await addNotice(input);

      expect(result.currentDeadline).toBeNull();
      expect(result.additionalContents).toMatchObject([{ deadline: null }]);
      expect(enqueueSummarization).toHaveBeenCalledTimes(1);
    },
  );
});
