import { ApiProperty } from '@nestjs/swagger';
import { Transform } from 'class-transformer';
import { IsIn, IsString, Matches, MaxLength } from 'class-validator';
import { TranslationLanguage } from '../../../shared/llm/llm.service';

const TRANSLATION_LANGUAGES = [
  'ko',
  'en-US',
] as const satisfies readonly TranslationLanguage[];

export class TranslateDto {
  @ApiProperty({
    example: '공지 내용',
    description: '번역할 텍스트',
    required: true,
    maxLength: 50000,
  })
  @IsString()
  @Matches(/\S/, { message: 'text must not be blank' })
  @MaxLength(50000)
  text!: string;

  @ApiProperty({
    enum: ['ko', 'en', 'en-US'],
    example: 'en',
    description: '번역 대상 언어, en은 en-US로 처리됨',
    required: true,
  })
  @Transform(({ value }) => (value === 'en' ? 'en-US' : value))
  @IsIn(TRANSLATION_LANGUAGES, {
    message: 'targetLang must be one of the following values: ko, en, en-US',
  })
  targetLang!: TranslationLanguage;
}
