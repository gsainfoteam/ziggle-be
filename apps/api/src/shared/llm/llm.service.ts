import { Injectable } from '@nestjs/common';
import OpenAI from 'openai';
import { z } from 'zod/v4';
import { CustomConfigService } from '@lib/custom-config';
import {
  buildNoticeSummaryUserPrompt,
  buildTranslationSystemPrompt,
  NOTICE_SUMMARY_SYSTEM_PROMPT,
} from './llm.prompts';

export type TranslationLanguage = 'ko' | 'en-US';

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

export interface NoticeSummary {
  summary: string;
  keywords: string[];
}

@Injectable()
export class LlmService {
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

    const baseUrl = this.configService.LETSUR_GATEWAY_URL.replace(/\/+$/, '');
    const language = targetLang === 'ko' ? 'Korean' : 'American English';
    const response = await fetch(`${baseUrl}/chat/completions`, {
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
        max_completion_tokens: 8192,
      }),
      signal: AbortSignal.timeout(60_000),
    });
    if (!response.ok) {
      throw new Error(`Translation gateway returned HTTP ${response.status}`);
    }
    const result = translationResponse.safeParse(await response.json());
    if (!result.success) {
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
