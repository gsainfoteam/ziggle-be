import { Injectable, Logger } from '@nestjs/common';
import OpenAI from 'openai';
import pLimit from 'p-limit';
import { z } from 'zod/v4';
import { CustomConfigService } from '@lib/custom-config';
import {
  buildNoticeSummaryUserPrompt,
  buildTranslationSystemPrompt,
  NOTICE_SUMMARY_SYSTEM_PROMPT,
} from './llm.prompts';
import {
  DEFAULT_MAX_CHUNK_CHARS,
  planTranslationChunks,
} from './translation-chunker';

export type TranslationLanguage = 'ko' | 'en-US';

const TRANSLATION_CONCURRENCY = 4;
const TRANSLATION_CHUNK_MAX_CHARS = DEFAULT_MAX_CHUNK_CHARS;
const TRANSLATION_CHUNK_TIMEOUT_MS = 60_000;
const TRANSLATION_MAX_COMPLETION_TOKENS = 8192;

const translationResponse = z.object({
  choices: z
    .array(
      z.object({
        finish_reason: z.literal('stop'),
        message: z.object({ content: z.string().trim().min(1) }),
      }),
    )
    .min(1),
});

const gatewayMetadataSchema = z.object({
  choices: z
    .array(
      z.object({
        finish_reason: z.unknown().optional(),
      }),
    )
    .optional(),
  usage: z
    .object({
      prompt_tokens: z.number().optional(),
      completion_tokens: z.number().optional(),
      total_tokens: z.number().optional(),
    })
    .optional(),
});

function formatGatewayMetadata(payload: unknown): {
  finishReason: string;
  usage: string;
} {
  const parsed = gatewayMetadataSchema.safeParse(payload);
  if (!parsed.success) {
    return { finishReason: 'unknown', usage: 'unavailable' };
  }
  const rawFinishReason = parsed.data.choices?.[0]?.finish_reason;
  const finishReason =
    typeof rawFinishReason === 'string' ? rawFinishReason : 'unknown';
  const usage = parsed.data.usage
    ? JSON.stringify(parsed.data.usage)
    : 'unavailable';
  return { finishReason, usage };
}

export interface NoticeSummary {
  summary: string;
  keywords: string[];
}

@Injectable()
export class LlmService {
  private readonly logger = new Logger(LlmService.name);
  private client?: OpenAI;

  constructor(private readonly configService: CustomConfigService) {}

  async translate({
    text,
    targetLang,
  }: {
    text: string;
    targetLang: TranslationLanguage;
  }): Promise<string> {
    if (!text || text.trim().length === 0) {
      throw new Error('Text to translate cannot be empty');
    }

    const plan = planTranslationChunks(text, TRANSLATION_CHUNK_MAX_CHARS);
    if (plan.chunks.length === 0) {
      return text;
    }

    if (plan.chunks.length === 1) {
      const translated = await this.translateChunk({
        text: plan.chunks[0],
        targetLang,
        chunkIndex: 0,
        totalChunks: 1,
      });
      const reassembled = plan.reassemble([translated]);
      if (plan.chunks[0] !== text) {
        return reassembled;
      }
      const leading = text.match(/^\s*/)?.[0] ?? '';
      const trailing = text.match(/\s*$/)?.[0] ?? '';
      return `${leading}${reassembled}${trailing}`;
    }

    const limit = pLimit(TRANSLATION_CONCURRENCY);
    const batchController = new AbortController();

    const translatedChunks = await Promise.all(
      plan.chunks.map((chunk, chunkIndex) =>
        limit(async () => {
          if (batchController.signal.aborted) {
            throw new Error('Translation batch aborted');
          }
          try {
            return await this.translateChunk({
              text: chunk,
              targetLang,
              chunkIndex,
              totalChunks: plan.chunks.length,
              abortSignal: batchController.signal,
            });
          } catch (error) {
            batchController.abort();
            throw error;
          }
        }),
      ),
    );

    return plan.reassemble(translatedChunks);
  }

  private async translateChunk({
    text,
    targetLang,
    chunkIndex,
    totalChunks,
    abortSignal,
  }: {
    text: string;
    targetLang: TranslationLanguage;
    chunkIndex: number;
    totalChunks: number;
    abortSignal?: AbortSignal;
  }): Promise<string> {
    const startedAt = Date.now();
    const baseUrl = this.configService.LETSUR_GATEWAY_URL.replace(/\/+$/, '');
    const language = targetLang === 'ko' ? 'Korean' : 'American English';
    const timeoutSignal = AbortSignal.timeout(TRANSLATION_CHUNK_TIMEOUT_MS);
    const signal = abortSignal
      ? AbortSignal.any([abortSignal, timeoutSignal])
      : timeoutSignal;

    let response: Response;
    try {
      response = await fetch(`${baseUrl}/chat/completions`, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${this.configService.LETSUR_API_KEY}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          model: this.configService.LLM_MODEL,
          messages: [
            { role: 'system', content: buildTranslationSystemPrompt(language) },
            { role: 'user', content: text },
          ],
          max_completion_tokens: TRANSLATION_MAX_COMPLETION_TOKENS,
        }),
        signal,
      });
    } catch (error) {
      const elapsedMs = Date.now() - startedAt;
      const reason = error instanceof Error ? error.name : 'UnknownError';
      this.logger.error(
        `Translation chunk request failed (chunk=${chunkIndex + 1}/${totalChunks}, chars=${text.length}, elapsedMs=${elapsedMs}, reason=${reason})`,
      );
      throw error;
    }

    const elapsedMs = Date.now() - startedAt;
    if (!response.ok) {
      this.logger.error(
        `Translation gateway returned HTTP ${response.status} (chunk=${chunkIndex + 1}/${totalChunks}, chars=${text.length}, elapsedMs=${elapsedMs})`,
      );
      await response.body?.cancel().catch(() => undefined);
      throw new Error(`Translation gateway returned HTTP ${response.status}`);
    }

    let payload: unknown;
    try {
      payload = await response.json();
    } catch (error) {
      const reason = error instanceof Error ? error.name : 'UnknownError';
      if (error instanceof SyntaxError) {
        this.logger.error(
          `Failed to parse translation gateway JSON (chunk=${chunkIndex + 1}/${totalChunks}, chars=${text.length}, elapsedMs=${elapsedMs}, reason=${reason})`,
        );
        throw new Error('Failed to parse translation gateway response');
      }
      this.logger.error(
        `Failed to read translation gateway response body (chunk=${chunkIndex + 1}/${totalChunks}, chars=${text.length}, elapsedMs=${elapsedMs}, reason=${reason})`,
      );
      throw error;
    }

    const result = translationResponse.safeParse(payload);
    if (!result.success) {
      const { finishReason, usage } = formatGatewayMetadata(payload);
      this.logger.error(
        `Invalid or incomplete translation (chunk=${chunkIndex + 1}/${totalChunks}, chars=${text.length}, finish_reason=${finishReason}, usage=${usage}, elapsedMs=${elapsedMs})`,
      );
      throw new Error('Invalid or incomplete translation');
    }
    return result.data.choices[0].message.content;
  }

  async summarize(
    text: string,
    deadline: Date | null = null,
  ): Promise<NoticeSummary> {
    if (!text || text.trim().length === 0) {
      throw new Error('Text to summarize cannot be empty');
    }

    const deadlineDate = deadline?.toISOString().slice(0, 10);
    const deadlineDateLabel = deadline
      ? `${deadline.getUTCFullYear()}년 ${deadline.getUTCMonth() + 1}월 ${deadline.getUTCDate()}일`
      : null;
    this.client ??= new OpenAI({
      apiKey: this.configService.LETSUR_API_KEY,
      baseURL: this.configService.LETSUR_GATEWAY_URL,
    });
    const response = await this.client.chat.completions.create({
      model: this.configService.LLM_MODEL,
      messages: [
        {
          role: 'system',
          content: NOTICE_SUMMARY_SYSTEM_PROMPT,
        },
        {
          role: 'user',
          content: buildNoticeSummaryUserPrompt(text, deadlineDateLabel),
        },
      ],
      response_format: {
        type: 'json_schema',
        json_schema: {
          name: 'notice_summary',
          strict: true,
          schema: {
            type: 'object',
            properties: {
              summary: { type: 'string' },
              keywords: {
                type: 'array',
                items: { type: 'string' },
              },
            },
            required: ['summary', 'keywords'],
            additionalProperties: false,
          },
        },
      },
      max_completion_tokens: 1000,
    });

    const content = response.choices[0]?.message?.content?.trim();
    if (!content) {
      throw new Error('Failed to generate summary and keywords');
    }

    let result: unknown;
    try {
      result = JSON.parse(content);
    } catch {
      throw new Error('Failed to parse generated summary and keywords');
    }

    if (
      !result ||
      typeof result !== 'object' ||
      !('summary' in result) ||
      typeof result.summary !== 'string' ||
      !('keywords' in result) ||
      !Array.isArray(result.keywords)
    ) {
      throw new Error('Generated summary and keywords have an invalid format');
    }

    const parsed = result as { summary: string; keywords: unknown[] };
    let summary = parsed.summary.trim();
    if (!summary) {
      throw new Error('Failed to generate summary');
    }

    if (deadlineDate && deadlineDateLabel) {
      summary = summary.replaceAll(deadlineDate, deadlineDateLabel);
      if (!summary.includes(deadlineDateLabel)) {
        summary = `${summary} 마감일은 ${deadlineDateLabel}입니다.`;
      }
    }

    const keywords = [
      ...new Set(
        parsed.keywords
          .filter((keyword): keyword is string => typeof keyword === 'string')
          .map((keyword) => keyword.trim())
          .filter(Boolean),
      ),
    ].slice(0, 12);
    if (keywords.length === 0) {
      throw new Error('Failed to generate search keywords');
    }

    if (summary.length > 500) {
      if (
        deadlineDateLabel &&
        !summary.substring(0, 497).includes(deadlineDateLabel)
      ) {
        const deadlineSuffix = `마감일은 ${deadlineDateLabel}입니다.`;
        const summaryLength = 500 - deadlineSuffix.length - 4;
        summary = `${summary.substring(0, summaryLength).trimEnd()}... ${deadlineSuffix}`;
      } else {
        summary = `${summary.substring(0, 497)}...`;
      }
    }

    return { summary, keywords };
  }
}
