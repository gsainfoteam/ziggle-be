import { load } from 'cheerio';

export const DEFAULT_MAX_CHUNK_CHARS = 3500;

interface SourceCodeTagLocation {
  startOffset: number;
  endOffset: number;
}

interface SourceCodeLocation {
  startOffset: number;
  endOffset: number;
  startTag?: SourceCodeTagLocation;
  endTag?: SourceCodeTagLocation;
}

interface DomNode {
  type: string;
  name?: string;
  data?: string;
  children?: DomNode[];
  sourceCodeLocation?: SourceCodeLocation;
}

interface WrapperSpec {
  open: string;
  close: string;
  tagChain: readonly string[];
}

type TemplateSegment =
  | { kind: 'literal'; text: string }
  | { kind: 'chunk'; chunkIndex: number; wrapper?: WrapperSpec };

export interface TranslationPlan {
  chunks: string[];
  reassemble: (translatedChunks: string[]) => string;
}

const CONTAINER_WRAPPERS: Record<string, WrapperSpec> = {
  table: { open: '<table>', close: '</table>', tagChain: ['table'] },
  thead: {
    open: '<table><thead>',
    close: '</thead></table>',
    tagChain: ['table', 'thead'],
  },
  tbody: {
    open: '<table><tbody>',
    close: '</tbody></table>',
    tagChain: ['table', 'tbody'],
  },
  tfoot: {
    open: '<table><tfoot>',
    close: '</tfoot></table>',
    tagChain: ['table', 'tfoot'],
  },
  tr: {
    open: '<table><tbody><tr>',
    close: '</tr></tbody></table>',
    tagChain: ['table', 'tbody', 'tr'],
  },
  ul: { open: '<ul>', close: '</ul>', tagChain: ['ul'] },
  ol: { open: '<ol>', close: '</ol>', tagChain: ['ol'] },
  dl: { open: '<dl>', close: '</dl>', tagChain: ['dl'] },
};

const NON_TRANSLATABLE_TAGS = new Set([
  'colgroup',
  'col',
  'style',
  'script',
  'template',
  'noscript',
]);

const ENTITY_PATTERN = /&(?:#[0-9]+|#x[0-9a-fA-F]+|[a-zA-Z][a-zA-Z0-9]+);/g;

type CheerioLoadFragment = (
  content: string,
  options: Record<string, unknown>,
  isDocument: boolean,
) => ReturnType<typeof load>;

const loadFragment = load as unknown as CheerioLoadFragment;

export function planTranslationChunks(
  source: string,
  maxChunkChars = DEFAULT_MAX_CHUNK_CHARS,
): TranslationPlan {
  if (source.length <= maxChunkChars) {
    return {
      chunks: [source],
      reassemble: (translatedChunks: string[]) => {
        if (translatedChunks.length !== 1) {
          throw new Error(
            `Expected 1 translated chunk, received ${translatedChunks.length}`,
          );
        }
        return translatedChunks[0];
      },
    };
  }

  const $ = loadFragment(source, { sourceCodeLocationInfo: true }, false);
  const rootNodes = $.root().contents().toArray() as unknown as DomNode[];
  const chunks: string[] = [];
  const segments: TemplateSegment[] = [];

  const pushLiteral = (text: string) => {
    if (text.length === 0) {
      return;
    }
    const last = segments[segments.length - 1];
    if (last && last.kind === 'literal') {
      last.text += text;
    } else {
      segments.push({ kind: 'literal', text });
    }
  };

  const pushChunk = (raw: string, wrapper?: WrapperSpec) => {
    if (raw.length === 0) {
      return;
    }
    const leadingMatch = raw.match(/^\s*/);
    const trailingMatch = raw.match(/\s*$/);
    const leading = leadingMatch ? leadingMatch[0] : '';
    const trailing = trailingMatch ? trailingMatch[0] : '';
    const coreEnd = raw.length - trailing.length;
    if (leading.length >= coreEnd) {
      pushLiteral(raw);
      return;
    }
    const core = raw.slice(leading.length, coreEnd);
    pushLiteral(leading);
    const chunkIndex = chunks.length;
    chunks.push(wrapper ? `${wrapper.open}${core}${wrapper.close}` : core);
    segments.push({ kind: 'chunk', chunkIndex, wrapper });
    pushLiteral(trailing);
  };

  const emitPlainText = (
    text: string,
    limit: number,
    wrapper?: WrapperSpec,
  ) => {
    const pieces = splitPlainText(text, limit);
    for (const piece of pieces) {
      if (piece.trim().length === 0) {
        pushLiteral(piece);
      } else {
        pushChunk(piece, wrapper);
      }
    }
  };

  const emitNodesInRange = (
    nodes: DomNode[],
    rangeStart: number,
    rangeEnd: number,
    parentTag?: string,
  ) => {
    const flatNodes = flattenImplicitNodes(nodes);
    const located: Array<{ node: DomNode; start: number; end: number }> = [];
    let monotonic = true;
    let prevEnd = rangeStart;

    for (const node of flatNodes) {
      const loc = node.sourceCodeLocation;
      if (!loc) {
        monotonic = false;
        break;
      }
      if (
        loc.startOffset < prevEnd ||
        loc.endOffset < loc.startOffset ||
        loc.endOffset > rangeEnd
      ) {
        monotonic = false;
        break;
      }
      located.push({ node, start: loc.startOffset, end: loc.endOffset });
      prevEnd = loc.endOffset;
    }

    if (!monotonic) {
      emitFallbackFragment(source.slice(rangeStart, rangeEnd), maxChunkChars);
      return;
    }

    let cursor = rangeStart;
    let groupStart: number | null = null;
    let groupEnd: number | null = null;
    let groupHasTranslatable = false;
    let groupWrapper: WrapperSpec | undefined;

    const flushGroup = () => {
      if (groupStart === null || groupEnd === null) {
        return;
      }
      const slice = source.slice(groupStart, groupEnd);
      if (groupHasTranslatable) {
        pushChunk(slice, groupWrapper);
      } else {
        pushLiteral(slice);
      }
      cursor = groupEnd;
      groupStart = null;
      groupEnd = null;
      groupHasTranslatable = false;
      groupWrapper = undefined;
    };

    for (const { node, start, end } of located) {
      const nodeSlice = source.slice(start, end);
      const wrapper = resolveChildWrapper(parentTag, node);
      const wrapperOverhead = wrapper
        ? wrapper.open.length + wrapper.close.length
        : 0;
      const effectiveLimit = Math.max(1, maxChunkChars - wrapperOverhead);
      const translatable = hasTranslatableText(node);
      const isPureWhitespaceNode =
        node.type === 'text' && nodeSlice.trim().length === 0;

      if (!translatable && isPureWhitespaceNode) {
        if (groupStart !== null && groupEnd !== null) {
          // Keep whitespace outside the chunk boundary unless another node joins the group.
          continue;
        }
        pushLiteral(source.slice(cursor, end));
        cursor = end;
        continue;
      }

      if (!translatable && groupStart === null) {
        pushLiteral(source.slice(cursor, end));
        cursor = end;
        continue;
      }

      // If this single node exceeds the limit, flush any pending group and split the node.
      if (nodeSlice.length > effectiveLimit) {
        flushGroup();
        if (cursor < start) {
          pushLiteral(source.slice(cursor, start));
          cursor = start;
        }

        if (!translatable) {
          pushLiteral(nodeSlice);
        } else if (node.type === 'text') {
          emitPlainText(nodeSlice, effectiveLimit, wrapper);
        } else {
          splitOversizedElement(node, start, end, wrapper);
        }
        cursor = end;
        continue;
      }

      // Check whether this node can be appended to the active group.
      const sameWrapper = isSameWrapper(groupWrapper, wrapper);
      if (
        groupStart !== null &&
        groupEnd !== null &&
        sameWrapper &&
        end - groupStart <= effectiveLimit
      ) {
        groupEnd = end;
        groupHasTranslatable = groupHasTranslatable || translatable;
        continue;
      }

      // Flush current group and start a new one.
      flushGroup();
      if (cursor < start) {
        pushLiteral(source.slice(cursor, start));
        cursor = start;
      }
      if (!translatable) {
        pushLiteral(nodeSlice);
        cursor = end;
      } else {
        groupStart = start;
        groupEnd = end;
        groupHasTranslatable = true;
        groupWrapper = wrapper;
      }
    }

    flushGroup();
    if (cursor < rangeEnd) {
      pushLiteral(source.slice(cursor, rangeEnd));
    }
  };

  const splitOversizedElement = (
    node: DomNode,
    start: number,
    end: number,
    wrapper?: WrapperSpec,
  ) => {
    const loc = node.sourceCodeLocation;
    const tagName = node.name?.toLowerCase();
    const children = node.children ?? [];

    if (
      !loc?.startTag ||
      children.length === 0 ||
      (tagName && NON_TRANSLATABLE_TAGS.has(tagName))
    ) {
      // Cannot split structurally further; emit as a single chunk if translatable.
      if (hasTranslatableText(node)) {
        pushChunk(source.slice(start, end), wrapper);
      } else {
        pushLiteral(source.slice(start, end));
      }
      return;
    }

    const innerStart = loc.startTag.endOffset;
    const innerEnd = loc.endTag ? loc.endTag.startOffset : end;
    if (innerStart > innerEnd || innerStart < start || innerEnd > end) {
      pushChunk(source.slice(start, end), wrapper);
      return;
    }

    const openTag = source.slice(start, innerStart);
    const closeTag = source.slice(innerEnd, end);

    pushLiteral(openTag);
    emitNodesInRange(children, innerStart, innerEnd, tagName);
    pushLiteral(closeTag);
  };

  const emitFallbackFragment = (fragment: string, limit: number) => {
    if (fragment.length <= limit || !hasTagSyntax(fragment)) {
      emitPlainText(fragment, limit);
      return;
    }
    // Safe tag-aware fallback: split only outside tags/entities at boundary points.
    const parts = splitAtSafeHtmlBoundaries(fragment, limit);
    for (const part of parts) {
      if (part.trim().length === 0) {
        pushLiteral(part);
      } else {
        pushChunk(part);
      }
    }
  };

  emitNodesInRange(rootNodes, 0, source.length);

  return {
    chunks,
    reassemble: (translatedChunks: string[]) => {
      if (translatedChunks.length !== chunks.length) {
        throw new Error(
          `Expected ${chunks.length} translated chunks, received ${translatedChunks.length}`,
        );
      }
      return segments
        .map((segment) => {
          if (segment.kind === 'literal') {
            return segment.text;
          }
          const translated = translatedChunks[segment.chunkIndex];
          return segment.wrapper
            ? unwrapTranslatedChunk(translated, segment.wrapper)
            : translated;
        })
        .join('');
    },
  };
}

function flattenImplicitNodes(nodes: DomNode[]): DomNode[] {
  const result: DomNode[] = [];
  for (const node of nodes) {
    if (
      node.type === 'tag' &&
      !node.sourceCodeLocation &&
      node.children &&
      node.children.length > 0
    ) {
      result.push(...flattenImplicitNodes(node.children));
    } else {
      result.push(node);
    }
  }
  return result;
}

function resolveChildWrapper(
  parentTag: string | undefined,
  child: DomNode,
): WrapperSpec | undefined {
  if (!parentTag) {
    return undefined;
  }
  const childTag = child.type === 'tag' ? child.name?.toLowerCase() : undefined;
  if (parentTag === 'table' && childTag === 'tr') {
    return CONTAINER_WRAPPERS.tbody;
  }
  return CONTAINER_WRAPPERS[parentTag];
}

function isSameWrapper(
  a: WrapperSpec | undefined,
  b: WrapperSpec | undefined,
): boolean {
  if (a === b) {
    return true;
  }
  if (!a || !b) {
    return false;
  }
  return a.open === b.open && a.close === b.close;
}

function hasTranslatableText(node: DomNode): boolean {
  if (node.type === 'comment' || node.type === 'directive') {
    return false;
  }
  if (node.type === 'text') {
    return isNonEmptyVisibleText(node.data ?? '');
  }
  if (node.type === 'tag') {
    const tagName = node.name?.toLowerCase();
    if (tagName && NON_TRANSLATABLE_TAGS.has(tagName)) {
      return false;
    }
    if (!node.children || node.children.length === 0) {
      return false;
    }
    return node.children.some((child) => hasTranslatableText(child));
  }
  return false;
}

function isNonEmptyVisibleText(text: string): boolean {
  return text.replace(/\u00a0/g, ' ').trim().length > 0;
}

function hasTagSyntax(text: string): boolean {
  return /<\/?[a-zA-Z][^>]*>/.test(text);
}

export function unwrapTranslatedChunk(
  translated: string,
  wrapper: WrapperSpec,
): string {
  const trimmed = translated.trim();
  if (trimmed.startsWith(wrapper.open) && trimmed.endsWith(wrapper.close)) {
    return trimmed.slice(
      wrapper.open.length,
      trimmed.length - wrapper.close.length,
    );
  }

  // Try matching full tagChain with flexible whitespace/attributes around wrapper tags.
  const fullRegex = buildWrapperRegex(wrapper.tagChain);
  const fullMatch = trimmed.match(fullRegex);
  if (fullMatch) {
    return fullMatch[1];
  }

  // If the model dropped an intermediate or outer wrapper tag, try fallback chains.
  if (wrapper.tagChain.length > 1) {
    const fallbackChains: string[][] = [];
    if (wrapper.tagChain.length === 3) {
      fallbackChains.push([wrapper.tagChain[0], wrapper.tagChain[2]]);
      fallbackChains.push([wrapper.tagChain[1], wrapper.tagChain[2]]);
    }
    fallbackChains.push([wrapper.tagChain[0]]);
    fallbackChains.push([wrapper.tagChain[wrapper.tagChain.length - 1]]);

    for (const chain of fallbackChains) {
      const match = trimmed.match(buildWrapperRegex(chain));
      if (match) {
        return match[1];
      }
    }
  }

  return trimmed;
}

function buildWrapperRegex(tagChain: readonly string[]): RegExp {
  const openPattern = tagChain.map((tag) => `<${tag}\\b[^>]*>`).join('\\s*');
  const closePattern = [...tagChain]
    .reverse()
    .map((tag) => `<\\/${tag}\\s*>`)
    .join('\\s*');
  return new RegExp(`^\\s*${openPattern}([\\s\\S]*)${closePattern}\\s*$`, 'i');
}

export function splitPlainText(text: string, maxChunkChars: number): string[] {
  if (text.length <= maxChunkChars) {
    return [text];
  }

  const pieces: string[] = [];
  let offset = 0;

  while (offset < text.length) {
    const remaining = text.length - offset;
    if (remaining <= maxChunkChars) {
      pieces.push(text.slice(offset));
      break;
    }

    const windowEnd = offset + maxChunkChars;
    const splitPoint = findPlainTextSplitPoint(text, offset, windowEnd);
    pieces.push(text.slice(offset, splitPoint));
    offset = splitPoint;
  }

  return pieces;
}

function findPlainTextSplitPoint(
  text: string,
  start: number,
  maxEnd: number,
): number {
  const slice = text.slice(start, maxEnd);
  const minProgress = Math.max(1, Math.floor((maxEnd - start) * 0.25));

  // 1. Paragraph break (\n\n+)
  const paraIdx = findLastBoundary(slice, /\n\n+/g, minProgress);
  if (paraIdx !== -1) {
    return start + paraIdx;
  }

  // 2. Single line break (\n)
  const lineIdx = findLastBoundary(slice, /\n/g, minProgress);
  if (lineIdx !== -1) {
    return start + lineIdx;
  }

  // 3. Sentence ending followed by whitespace
  const sentenceIdx = findLastBoundary(
    slice,
    /[.!?。！？]+(?=\s)/g,
    minProgress,
  );
  if (sentenceIdx !== -1) {
    return start + sentenceIdx;
  }

  // 4. Whitespace boundary
  const spaceIdx = findLastBoundary(slice, /\s+/g, minProgress);
  if (spaceIdx !== -1) {
    return start + spaceIdx;
  }

  // 5. Hard boundary avoiding HTML entities and UTF-16 surrogate pairs
  return adjustOutOfEntityOrSurrogate(text, start, maxEnd);
}

function findLastBoundary(
  slice: string,
  regex: RegExp,
  minOffset: number,
): number {
  let best = -1;
  for (const match of slice.matchAll(regex)) {
    const end = (match.index ?? 0) + match[0].length;
    if (end >= minOffset) {
      best = end;
    }
  }
  return best;
}

function adjustOutOfEntityOrSurrogate(
  text: string,
  start: number,
  candidate: number,
): number {
  let point = candidate;

  // Avoid splitting inside an HTML entity like &nbsp; or &#160;
  const searchStart = Math.max(start, candidate - 16);
  const searchEnd = Math.min(text.length, candidate + 16);
  const region = text.slice(searchStart, searchEnd);
  for (const match of region.matchAll(ENTITY_PATTERN)) {
    const entityStart = searchStart + (match.index ?? 0);
    const entityEnd = entityStart + match[0].length;
    if (entityStart < point && point < entityEnd) {
      point = entityStart > start ? entityStart : entityEnd;
      break;
    }
  }

  // Avoid splitting a UTF-16 surrogate pair
  if (point > start && point < text.length) {
    const prevCode = text.charCodeAt(point - 1);
    if (prevCode >= 0xd800 && prevCode <= 0xdbff) {
      point = point - 1 > start ? point - 1 : point + 1;
    }
  }

  return Math.max(start + 1, point);
}

function splitAtSafeHtmlBoundaries(
  fragment: string,
  maxChunkChars: number,
): string[] {
  const parts: string[] = [];
  let offset = 0;

  while (offset < fragment.length) {
    if (fragment.length - offset <= maxChunkChars) {
      parts.push(fragment.slice(offset));
      break;
    }
    const maxEnd = offset + maxChunkChars;
    let inTag = false;
    let lastSafe = -1;

    for (let i = offset; i < maxEnd; i++) {
      const ch = fragment[i];
      if (ch === '<') {
        if (!inTag && i > offset) {
          lastSafe = i;
        }
        inTag = true;
      } else if (ch === '>') {
        inTag = false;
        lastSafe = i + 1;
      } else if (!inTag && (ch === '\n' || ch === ' ')) {
        lastSafe = i + 1;
      }
    }

    let splitPoint = lastSafe > offset ? lastSafe : maxEnd;
    if (inTag && lastSafe <= offset) {
      const closeBracket = fragment.indexOf('>', maxEnd);
      splitPoint = closeBracket !== -1 ? closeBracket + 1 : fragment.length;
    }
    splitPoint = adjustOutOfEntityOrSurrogate(fragment, offset, splitPoint);
    parts.push(fragment.slice(offset, splitPoint));
    offset = splitPoint;
  }

  return parts;
}
