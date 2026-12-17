jest.mock('@lib/custom-config', () =>
  jest.requireActual('@lib/custom-config/custom-config.service'),
);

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

  it('throws on non-OK HTTP responses', async () => {
    fetchMock.mockResolvedValueOnce({
      ok: false,
      status: 502,
    });

    await expect(
      llmService.translate({ text: '안녕', targetLang: 'en-US' }),
    ).rejects.toThrow('Translation gateway returned HTTP 502');
  });

  it.each([
    {
      choices: [{ finish_reason: 'length', message: { content: 'Truncated' } }],
    },
    { choices: [{ finish_reason: 'stop', message: { content: '   ' } }] },
    { choices: [] },
  ])('throws on invalid or incomplete gateway response %p', async (payload) => {
    fetchMock.mockResolvedValueOnce({
      ok: true,
      json: async () => payload,
    });

    await expect(
      llmService.translate({ text: '안녕', targetLang: 'en-US' }),
    ).rejects.toThrow('Invalid or incomplete translation');
  });
});
