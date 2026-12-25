import { load } from 'cheerio';
import {
  planTranslationChunks,
  splitPlainText,
  unwrapTranslatedChunk,
} from '../../src/shared/llm/translation-chunker';

function countTags(html: string, tag: string): number {
  const openMatches = html.match(new RegExp(`<${tag}\\b[^>]*>`, 'gi')) ?? [];
  return openMatches.length;
}

function countClosingTags(html: string, tag: string): number {
  const closeMatches = html.match(new RegExp(`</${tag}\\s*>`, 'gi')) ?? [];
  return closeMatches.length;
}

describe('translation-chunker', () => {
  it('keeps short input as a single chunk without modification', () => {
    const html = '<p>안녕하세요</p><p>짧은 공지입니다.</p>';
    const plan = planTranslationChunks(html, 3500);

    expect(plan.chunks).toEqual([html]);
    expect(plan.reassemble(['<p>Hello</p><p>Short notice.</p>'])).toBe(
      '<p>Hello</p><p>Short notice.</p>',
    );
  });

  it('splits top-level HTML blocks at block boundaries and reassembles identically', () => {
    const blocks = [
      '<h1>2026학년도 학사일정 안내</h1>',
      '<p>첫 번째 문단입니다. 수강신청 기간을 확인해 주세요.</p>',
      '<ul><li>항목 1: 수강신청</li><li>항목 2: 정정기간</li></ul>',
      '<div><p>문의처: <a href="https://gist.ac.kr">학사팀</a></p></div>',
      '<p>마지막 안내 문구입니다.</p>',
    ];
    const html = blocks.join('\n');

    const plan = planTranslationChunks(html, 120);

    expect(plan.chunks.length).toBeGreaterThan(1);
    for (const chunk of plan.chunks) {
      expect(chunk.length).toBeLessThanOrEqual(120);
      expect(countTags(chunk, 'p')).toBe(countClosingTags(chunk, 'p'));
      expect(countTags(chunk, 'ul')).toBe(countClosingTags(chunk, 'ul'));
      expect(countTags(chunk, 'div')).toBe(countClosingTags(chunk, 'div'));
    }
    expect(plan.reassemble(plan.chunks)).toBe(html);
  });

  it('splits a large table by tr groups with balanced table/thead/tbody tags and exact reassembly', () => {
    const rows = Array.from(
      { length: 20 },
      (_, idx) =>
        `    <tr><td style="padding:4px">${idx + 1}</td><td colspan="2"><a href="https://example.com/${idx}">학사공지 항목 ${idx + 1} 상세 내용입니다.</a></td></tr>`,
    ).join('\n');

    const html = [
      '<p>학사공지 상단 안내</p>',
      '<table class="schedule" style="width:100%; border-collapse:collapse">',
      '  <colgroup><col style="width:15%"><col style="width:85%"></colgroup>',
      '  <thead>',
      '    <tr><th>번호</th><th colspan="2">내용</th></tr>',
      '  </thead>',
      '  <tbody>',
      rows,
      '  </tbody>',
      '  <tfoot>',
      '    <tr><td colspan="3">총 20건</td></tr>',
      '  </tfoot>',
      '</table>',
      '<p>하단 안내</p>',
    ].join('\n');

    const plan = planTranslationChunks(html, 700);

    expect(plan.chunks.length).toBeGreaterThan(4);
    for (const chunk of plan.chunks) {
      expect(chunk.length).toBeLessThanOrEqual(700);
      expect(countTags(chunk, 'table')).toBe(countClosingTags(chunk, 'table'));
      expect(countTags(chunk, 'thead')).toBe(countClosingTags(chunk, 'thead'));
      expect(countTags(chunk, 'tbody')).toBe(countClosingTags(chunk, 'tbody'));
      expect(countTags(chunk, 'tfoot')).toBe(countClosingTags(chunk, 'tfoot'));
      expect(countTags(chunk, 'tr')).toBe(countClosingTags(chunk, 'tr'));
      expect(countTags(chunk, 'td')).toBe(countClosingTags(chunk, 'td'));
      // colgroup has no translatable text and should remain literal
      expect(chunk).not.toContain('<colgroup>');
    }

    // Identity reassembly equals exact original HTML
    expect(plan.reassemble(plan.chunks)).toBe(html);

    // Simulated translation keeps a single table with all rows and attributes intact
    const translatedChunks = plan.chunks.map((chunk) =>
      chunk.replaceAll('학사공지 항목', 'Academic Notice Item'),
    );
    const reassembled = plan.reassemble(translatedChunks);
    const $ = load(reassembled);
    expect($('table.schedule').length).toBe(1);
    expect($('table.schedule').attr('style')).toBe(
      'width:100%; border-collapse:collapse',
    );
    expect($('colgroup col').length).toBe(2);
    expect($('thead tr').length).toBe(1);
    expect($('tbody tr').length).toBe(20);
    expect($('tfoot tr').length).toBe(1);
    expect(reassembled).toContain('Academic Notice Item 20');
  });

  it('handles a large table with implicit tbody cleanly', () => {
    const rows = Array.from(
      { length: 12 },
      (_, idx) =>
        `<tr><td>항목 ${idx + 1}</td><td>상세 설명 ${idx + 1}</td></tr>`,
    ).join('\n');
    const html = `<table border="1">\n${rows}\n</table>`;

    const plan = planTranslationChunks(html, 250);

    expect(plan.chunks.length).toBeGreaterThan(1);
    for (const chunk of plan.chunks) {
      expect(chunk.startsWith('<table><tbody>')).toBe(true);
      expect(chunk.endsWith('</tbody></table>')).toBe(true);
      expect(countTags(chunk, 'tr')).toBe(countClosingTags(chunk, 'tr'));
    }
    expect(plan.reassemble(plan.chunks)).toBe(html);
  });

  it('preserves nested tables when unwrapping outer table chunks', () => {
    const nestedRow =
      '<tr><td>바깥 셀<table><tbody><tr><td>안쪽 셀</td></tr></tbody></table></td></tr>';
    const html = `<table><tbody>${nestedRow.repeat(8)}</tbody></table>`;

    const plan = planTranslationChunks(html, 300);

    expect(plan.chunks.length).toBeGreaterThan(1);
    expect(plan.reassemble(plan.chunks)).toBe(html);

    const translated = plan.chunks.map((chunk) =>
      chunk.replaceAll('바깥 셀', 'Outer').replaceAll('안쪽 셀', 'Inner'),
    );
    const reassembled = plan.reassemble(translated);
    expect(countTags(reassembled, 'table')).toBe(9);
    expect(countClosingTags(reassembled, 'table')).toBe(9);
    expect(reassembled).toContain('Outer');
    expect(reassembled).toContain('Inner');
  });

  it('recursively splits an oversized outer div wrapper without duplicating it', () => {
    const innerBlocks = Array.from(
      { length: 10 },
      (_, idx) =>
        `<p data-idx="${idx}">공지 본문 단락 ${idx + 1} 내용입니다.</p>`,
    ).join('\n');
    const html = `<div class="notice-body" style="font-size:14px">\n${innerBlocks}\n</div>`;

    const plan = planTranslationChunks(html, 200);

    expect(plan.chunks.length).toBeGreaterThan(1);
    expect(plan.reassemble(plan.chunks)).toBe(html);
    const translated = plan.reassemble(
      plan.chunks.map((c) => c.replaceAll('공지 본문', 'Notice body')),
    );
    expect(countTags(translated, 'div')).toBe(1);
    expect(countClosingTags(translated, 'div')).toBe(1);
  });

  it('splits oversized unordered lists by li groups with balanced ul tags', () => {
    const items = Array.from(
      { length: 15 },
      (_, idx) => `<li>제출 서류 ${idx + 1}: 신청서 및 증빙자료</li>`,
    ).join('\n');
    const html = `<ul class="docs">\n${items}\n</ul>`;

    const plan = planTranslationChunks(html, 200);

    expect(plan.chunks.length).toBeGreaterThan(1);
    for (const chunk of plan.chunks) {
      expect(chunk.startsWith('<ul>')).toBe(true);
      expect(chunk.endsWith('</ul>')).toBe(true);
      expect(countTags(chunk, 'li')).toBe(countClosingTags(chunk, 'li'));
    }
    expect(plan.reassemble(plan.chunks)).toBe(html);
  });

  it('splits plain text at paragraph, line, and sentence boundaries without losing whitespace', () => {
    const text = [
      '첫 번째 문단입니다. 수강신청 일정을 확인해 주세요. 학점 < 18 기준을 참고하세요.',
      '',
      '두 번째 문단 첫째 줄입니다.',
      '두 번째 문단 둘째 줄입니다.',
      '',
      '세 번째 문단입니다! 마감 기한을 꼭 지켜 주세요.',
    ].join('\n');

    const plan = planTranslationChunks(text, 45);

    expect(plan.chunks.length).toBeGreaterThan(2);
    expect(plan.reassemble(plan.chunks)).toBe(text);
  });

  it('never splits inside HTML entities (short or long) or UTF-16 surrogate pairs', () => {
    const entityHeavy = '&nbsp;'.repeat(40);
    const entityParts = splitPlainText(entityHeavy, 20);
    expect(entityParts.join('')).toBe(entityHeavy);
    for (const part of entityParts) {
      expect(part.startsWith('&nbsp;') || part.length === 0).toBe(true);
      expect(part.endsWith('&nbsp;') || part.length === 0).toBe(true);
    }

    const longEntity = '&CounterClockwiseContourIntegral;';
    const longEntityInput = `${'a'.repeat(3480)}${longEntity}${'b'.repeat(40)}`;
    const longEntityPlan = planTranslationChunks(longEntityInput, 3500);
    expect(longEntityPlan.chunks.length).toBeGreaterThan(1);
    expect(
      longEntityPlan.chunks.some((chunk) => chunk.includes(longEntity)),
    ).toBe(true);
    expect(longEntityPlan.reassemble(longEntityPlan.chunks)).toBe(
      longEntityInput,
    );

    const emojiHeavy = '📢'.repeat(30);
    const emojiParts = splitPlainText(emojiHeavy, 15);
    expect(emojiParts.join('')).toBe(emojiHeavy);
    for (const part of emojiParts) {
      expect([...part].every((ch) => ch === '📢')).toBe(true);
    }
  });

  it('ignores inherited Object.prototype names as wrapper tags', () => {
    for (const tag of ['constructor', 'toString']) {
      const html = `<${tag}>${'가'.repeat(400)}</${tag}>`;
      const plan = planTranslationChunks(html, 200);
      expect(plan.chunks.length).toBeGreaterThan(1);
      expect(plan.reassemble(plan.chunks)).toBe(html);
    }
  });

  it('keeps non-translatable style/script/comment nodes out of translation chunks even after translatable siblings', () => {
    const styleBlock =
      '<style>.notice { color: red; font-weight: 700; }</style>';
    const scriptBlock = '<script>window.__noticeInit = true;</script>';
    const commentBlock = '<!-- internal metadata -->';
    const longBody = `<p>${'학사공지 안내 문단입니다. '.repeat(250)}</p>`;
    const html = [
      '<p>첫 번째 안내 문단</p>',
      styleBlock,
      '<p>두 번째 안내 문단</p>',
      scriptBlock,
      commentBlock,
      '<div><p>중첩 단락</p><style>.inner { margin: 0; }</style></div>',
      longBody,
    ].join('\n');

    const plan = planTranslationChunks(html, 3500);

    expect(plan.chunks.length).toBeGreaterThan(1);
    for (const chunk of plan.chunks) {
      expect(chunk).not.toContain('<style>');
      expect(chunk).not.toContain('<script>');
      expect(chunk).not.toContain('<!--');
    }
    expect(plan.reassemble(plan.chunks)).toBe(html);

    const translated = plan.reassemble(
      plan.chunks.map((chunk) =>
        chunk
          .replaceAll('첫 번째 안내 문단', 'First notice paragraph')
          .replaceAll('두 번째 안내 문단', 'Second notice paragraph')
          .replaceAll('중첩 단락', 'Nested paragraph')
          .replaceAll(
            '학사공지 안내 문단입니다.',
            'Academic notice paragraph.',
          ),
      ),
    );
    expect(translated).toContain(styleBlock);
    expect(translated).toContain(scriptBlock);
    expect(translated).toContain(commentBlock);
    expect(translated).toContain('<style>.inner { margin: 0; }</style>');
    expect(translated).toContain('First notice paragraph');
    expect(translated).toContain('Nested paragraph');
  });

  it('handles deeply nested DOM trees without call stack overflow', () => {
    const closedDeep = `${'<div>'.repeat(4500)}안녕하세요${'</div>'.repeat(4500)}`;
    const closedPlan = planTranslationChunks(closedDeep, 3500);
    expect(closedPlan.chunks).toHaveLength(1);
    expect(closedPlan.chunks[0].length).toBeLessThanOrEqual(3500);
    expect(closedPlan.chunks[0]).toContain('안녕하세요');
    expect(closedPlan.reassemble(closedPlan.chunks)).toBe(closedDeep);

    const unclosedDeep = `${'<div>'.repeat(4500)}안녕하세요`;
    const unclosedPlan = planTranslationChunks(unclosedDeep, 3500);
    expect(unclosedPlan.chunks).toHaveLength(1);
    expect(unclosedPlan.chunks[0].length).toBeLessThanOrEqual(3500);
    expect(unclosedPlan.chunks[0]).toContain('안녕하세요');
    expect(unclosedPlan.reassemble(unclosedPlan.chunks)).toBe(unclosedDeep);
  });

  it('unwraps LLM responses with whitespace, multiple rows, or omitted tbody gracefully', () => {
    const wrapper = {
      open: '<table><tbody>',
      close: '</tbody></table>',
      tagChain: ['table', 'tbody'],
    };

    expect(
      unwrapTranslatedChunk(
        '<table>\n  <tbody>\n    <tr><td>Hi</td></tr>\n    <tr><td>There</td></tr>\n  </tbody>\n</table>',
        wrapper,
      ).trim(),
    ).toBe('<tr><td>Hi</td></tr>\n    <tr><td>There</td></tr>');

    expect(
      unwrapTranslatedChunk('<table><tr><td>Hi</td></tr></table>', wrapper),
    ).toBe('<tr><td>Hi</td></tr>');

    expect(unwrapTranslatedChunk('<tr><td>Hi</td></tr>', wrapper)).toBe(
      '<tr><td>Hi</td></tr>',
    );
  });
});
