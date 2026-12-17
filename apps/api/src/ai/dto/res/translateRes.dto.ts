import { ApiProperty } from '@nestjs/swagger';
import { TranslationLanguage } from '../../../shared/llm/llm.service';

export class TranslateResDto {
  @ApiProperty({
    example: 'Notice content',
    description: '번역된 텍스트',
  })
  text!: string;

  @ApiProperty({
    enum: ['ko', 'en-US'],
    example: 'en-US',
    description: '번역된 언어',
  })
  lang!: TranslationLanguage;
}
