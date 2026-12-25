jest.mock('@lib/custom-config', () =>
  jest.requireActual('@lib/custom-config/custom-config.service'),
);

import { Logger } from '@nestjs/common';
import { CustomConfigService } from '@lib/custom-config';
import { LlmService } from '../../src/shared/llm/llm.service';

describe('LlmService.translate', () => {
  const originalFetch = global.fetch;
  const fetchMock = jest.fn();
  const configService = {
    LETSUR_GATEWAY_URL: 'https://gateway.example.com/v1/',
    LETSUR_API_KEY: 'test-gateway-key',
    LLM_MODEL: 'test-model',
  } as CustomConfigService;

  let llmService: LlmService;

  beforeEach(() => {
    jest.resetAllMocks();
    global.fetch = fetchMock as unknown as typeof fetch;
    llmService = new LlmService(configService);
  });

  afterAll(() => {
    global.fetch = originalFetch;
  });

  it('calls the Letsur gateway and returns the trimmed translation', async () => {
    fetchMock.mockResolvedValueOnce({
      ok: true,
      json: async () => ({
        choices: [
          {
            finish_reason: 'stop',
            message: { content: '  <p>Hello world</p>\n' },
          },
        ],
      }),
    });

    const result = await llmService.translate({
      text: '<p>안녕 세상</p>',
      targetLang: 'en-US',
    });

    expect(result).toBe('<p>Hello world</p>');
    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [url, init] = fetchMock.mock.calls[0];
    expect(url).toBe('https://gateway.example.com/v1/chat/completions');
    expect(init.method).toBe('POST');
    expect(init.headers).toEqual({
      Authorization: 'Bearer test-gateway-key',
      'Content-Type': 'application/json',
    });
    const body = JSON.parse(init.body);
    expect(body.model).toBe('test-model');
    expect(body.max_completion_tokens).toBe(8192);
    expect(body.messages[0].role).toBe('system');
    expect(body.messages[0].content).toContain('American English');
    expect(body.messages[1]).toEqual({
      role: 'user',
      content: '<p>안녕 세상</p>',
    });
    expect(init.signal).toBeInstanceOf(AbortSignal);
  });

  it('requests Korean translation when targetLang is ko', async () => {
    fetchMock.mockResolvedValueOnce({
      ok: true,
      json: async () => ({
        choices: [
          {
            finish_reason: 'stop',
            message: { content: '안녕하세요' },
          },
        ],
      }),
    });

    const result = await llmService.translate({
      text: 'Hello',
      targetLang: 'ko',
    });

    expect(result).toBe('안녕하세요');
    const [, init] = fetchMock.mock.calls[0];
    const body = JSON.parse(init.body);
    expect(body.messages[0].content).toContain('Korean');
  });

  it('rejects blank input without calling fetch', async () => {
    await expect(
      llmService.translate({ text: '   ', targetLang: 'en-US' }),
    ).rejects.toThrow('Text to translate cannot be empty');
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('preserves leading and trailing whitespace on short inputs', async () => {
    fetchMock.mockResolvedValueOnce({
      ok: true,
      json: async () => ({
        choices: [
          {
            finish_reason: 'stop',
            message: { content: '   Hello world   ' },
          },
        ],
      }),
    });

    const result = await llmService.translate({
      text: '\n  안녕 세상\n',
      targetLang: 'en-US',
    });

    expect(result).toBe('\n  Hello world\n');
  });

  it('throws on non-OK HTTP responses and cancels the response body', async () => {
    const loggerErrorSpy = jest
      .spyOn(Logger.prototype, 'error')
      .mockImplementation();
    const cancel = jest.fn().mockRejectedValueOnce(new Error('cancel failed'));
    fetchMock.mockResolvedValueOnce({
      ok: false,
      status: 502,
      body: { cancel },
    });

    await expect(
      llmService.translate({ text: '안녕', targetLang: 'en-US' }),
    ).rejects.toThrow('Translation gateway returned HTTP 502');
    expect(cancel).toHaveBeenCalledTimes(1);
    loggerErrorSpy.mockRestore();
  });

  it('throws a sanitized error without leaking body text when gateway JSON parsing fails', async () => {
    const loggerErrorSpy = jest
      .spyOn(Logger.prototype, 'error')
      .mockImplementation();
    fetchMock.mockResolvedValueOnce({
      ok: true,
      json: async () => {
        throw new SyntaxError(
          'Unexpected token \'P\', "PRIVATE_TRANSLATION_BODY" is not valid JSON',
        );
      },
    });

    await expect(
      llmService.translate({ text: '안녕', targetLang: 'en-US' }),
    ).rejects.toThrow('Failed to parse translation gateway response');

    try {
      fetchMock.mockResolvedValueOnce({
        ok: true,
        json: async () => {
          throw new SyntaxError(
            'Unexpected token \'P\', "PRIVATE_TRANSLATION_BODY" is not valid JSON',
          );
        },
      });
      await llmService.translate({ text: '안녕', targetLang: 'en-US' });
    } catch (err) {
      expect(err instanceof Error ? err.message : '').not.toContain(
        'PRIVATE_TRANSLATION_BODY',
      );
      expect(err instanceof Error ? err.stack : '').not.toContain(
        'PRIVATE_TRANSLATION_BODY',
      );
    }

    expect(String(loggerErrorSpy.mock.calls[0]?.[0] ?? '')).not.toContain(
      'PRIVATE_TRANSLATION_BODY',
    );
    loggerErrorSpy.mockRestore();
  });

  it('rethrows non-SyntaxError body read errors such as TimeoutError unchanged', async () => {
    const loggerErrorSpy = jest
      .spyOn(Logger.prototype, 'error')
      .mockImplementation();
    const timeoutError = new DOMException(
      'The operation was aborted due to timeout',
      'TimeoutError',
    );
    fetchMock.mockResolvedValueOnce({
      ok: true,
      json: async () => {
        throw timeoutError;
      },
    });

    await expect(
      llmService.translate({ text: '안녕', targetLang: 'en-US' }),
    ).rejects.toBe(timeoutError);
    loggerErrorSpy.mockRestore();
  });

  it.each([
    {
      choices: [{ finish_reason: 'length', message: { content: 'Truncated' } }],
    },
    { choices: [{ finish_reason: 'stop', message: { content: '   ' } }] },
    { choices: [] },
  ])('throws on invalid or incomplete gateway response %p', async (payload) => {
    const loggerErrorSpy = jest
      .spyOn(Logger.prototype, 'error')
      .mockImplementation();
    fetchMock.mockResolvedValueOnce({
      ok: true,
      json: async () => payload,
    });

    await expect(
      llmService.translate({ text: '안녕', targetLang: 'en-US' }),
    ).rejects.toThrow('Invalid or incomplete translation');
    loggerErrorSpy.mockRestore();
  });

  it('logs finish_reason and usage metadata on incomplete response without leaking content or key', async () => {
    const loggerErrorSpy = jest
      .spyOn(Logger.prototype, 'error')
      .mockImplementation();
    fetchMock.mockResolvedValueOnce({
      ok: true,
      json: async () => ({
        choices: [
          {
            finish_reason: 'length',
            message: { content: 'SECRET_TRANSLATION_BODY' },
          },
        ],
        usage: {
          prompt_tokens: 1200,
          completion_tokens: 8192,
          total_tokens: 9392,
        },
      }),
    });

    await expect(
      llmService.translate({
        text: 'SECRET_SOURCE_TEXT',
        targetLang: 'en-US',
      }),
    ).rejects.toThrow('Invalid or incomplete translation');

    expect(loggerErrorSpy).toHaveBeenCalledTimes(1);
    const loggedMessage = String(loggerErrorSpy.mock.calls[0][0]);
    expect(loggedMessage).toContain('finish_reason=length');
    expect(loggedMessage).toContain('"completion_tokens":8192');
    expect(loggedMessage).not.toContain('SECRET_SOURCE_TEXT');
    expect(loggedMessage).not.toContain('SECRET_TRANSLATION_BODY');
    expect(loggedMessage).not.toContain('test-gateway-key');
    loggerErrorSpy.mockRestore();
  });

  it('translates long HTML in bounded parallel chunks (concurrency <= 4) and reassembles in order', async () => {
    const blocks = Array.from(
      { length: 24 },
      (_, i) =>
        `<p data-idx="${i}">공지 항목 ${i}: ${'가나다라마바사아자차카타파하 '.repeat(45)}</p>`,
    );
    const html = blocks.join('\n');

    let inFlight = 0;
    let maxInFlight = 0;
    let callCounter = 0;

    fetchMock.mockImplementation(async (_url, init) => {
      inFlight += 1;
      maxInFlight = Math.max(maxInFlight, inFlight);
      const myCall = ++callCounter;
      const body = JSON.parse(init.body);
      const chunkText: string = body.messages[1].content;
      // Vary delay so later chunks finish before earlier chunks
      const delayMs = myCall % 2 === 0 ? 5 : 20;
      await new Promise((resolve) => setTimeout(resolve, delayMs));
      inFlight -= 1;
      return {
        ok: true,
        json: async () => ({
          choices: [
            {
              finish_reason: 'stop',
              message: {
                content: chunkText.replaceAll('공지 항목', 'Notice item'),
              },
            },
          ],
        }),
      };
    });

    const result = await llmService.translate({
      text: html,
      targetLang: 'en-US',
    });

    expect(fetchMock.mock.calls.length).toBeGreaterThan(4);
    expect(maxInFlight).toBeGreaterThan(1);
    expect(maxInFlight).toBeLessThanOrEqual(4);
    expect(result).toBe(html.replaceAll('공지 항목', 'Notice item'));
  });

  it('fails the entire translation if any chunk fails without returning partial output', async () => {
    const loggerErrorSpy = jest
      .spyOn(Logger.prototype, 'error')
      .mockImplementation();
    const blocks = Array.from(
      { length: 16 },
      (_, i) =>
        `<p>단락 ${i}: ${'학사공지 상세 안내 문구입니다. '.repeat(30)}</p>`,
    );
    const html = blocks.join('\n');

    let callCount = 0;
    fetchMock.mockImplementation(async (_url, init) => {
      callCount += 1;
      if (callCount === 2) {
        return { ok: false, status: 503 };
      }
      const body = JSON.parse(init.body);
      return {
        ok: true,
        json: async () => ({
          choices: [
            {
              finish_reason: 'stop',
              message: { content: body.messages[1].content },
            },
          ],
        }),
      };
    });

    await expect(
      llmService.translate({ text: html, targetLang: 'en-US' }),
    ).rejects.toThrow('Translation gateway returned HTTP 503');

    loggerErrorSpy.mockRestore();
  });
});
