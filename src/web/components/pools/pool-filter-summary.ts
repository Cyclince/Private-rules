/**
 * Turns a node pool's `include` / `exclude` pattern into plain-language card copy
 * (B4-W6b). Node pools store a regular expression, which must never reach a list
 * card: the card says "按关键词：家宽、原生、ISP 等 8 个" instead, and the raw
 * expression only shows up in the detail page's collapsed "高级" area.
 *
 * The splitter is deliberately conservative: it only understands the shapes we
 * author ourselves (literal alternatives, optional `^` / `$` anchors, boundary
 * guards such as `(?:^|[^A-Za-z])`, and pure alternation groups). Anything it
 * cannot read is dropped; if nothing readable is left the card says
 * "自定义匹配规则" rather than guessing.
 */

import type { MessageKey } from '../../i18n';

export type PoolFilterSummary = { kind: 'none' } | { kind: 'custom' } | { kind: 'keywords'; words: string[] };

export type PoolFilterChip = {
  key: 'include' | 'exclude';
  /** First few readable keywords (already truncated for display). */
  words: string[];
  /** Total number of readable keywords found. */
  total: number;
  /** True when the pattern could not be read as keywords at all. */
  custom: boolean;
};

/** Literal keyword: letters (incl. CJK), digits, spaces and a few symbolic characters. */
const LITERAL_KEYWORD = /^[\p{L}\p{N} _&@'’:/·-]+$/u;

/** `^`, `$`, or a bracket expression — the only things a boundary guard may contain. */
const BOUNDARY_PART = /^(?:\^|\$|\[\^?[^\]]*\])$/;

function splitTopLevelAlternatives(source: string): string[] {
  const parts: string[] = [];
  let depth = 0;
  let inClass = false;
  let escaped = false;
  let current = '';
  for (const char of source) {
    if (escaped) {
      current += char;
      escaped = false;
      continue;
    }
    if (char === '\\') {
      current += char;
      escaped = true;
      continue;
    }
    if (inClass) {
      current += char;
      if (char === ']') inClass = false;
      continue;
    }
    if (char === '[') {
      current += char;
      inClass = true;
      continue;
    }
    if (char === '(') depth += 1;
    if (char === ')') depth -= 1;
    if (char === '|' && depth === 0) {
      parts.push(current);
      current = '';
      continue;
    }
    current += char;
  }
  parts.push(current);
  return parts;
}

/** Index of the `)` matching the `(` at `start`, or -1. */
function matchingParen(source: string, start: number): number {
  let depth = 0;
  let inClass = false;
  let escaped = false;
  for (let index = start; index < source.length; index += 1) {
    const char = source[index];
    if (escaped) {
      escaped = false;
      continue;
    }
    if (char === '\\') {
      escaped = true;
      continue;
    }
    if (inClass) {
      if (char === ']') inClass = false;
      continue;
    }
    if (char === '[') {
      inClass = true;
      continue;
    }
    if (char === '(') depth += 1;
    if (char === ')') {
      depth -= 1;
      if (depth === 0) return index;
    }
  }
  return -1;
}

/** True when a group only guards word boundaries: `(?:^|[^A-Za-z])` / `(?:$|[^0-9.])`. */
function isBoundaryGroup(inner: string): boolean {
  const parts = splitTopLevelAlternatives(inner);
  return parts.length > 0 && parts.every((part) => BOUNDARY_PART.test(part.trim()));
}

/** Strips the non-capturing/capturing wrapper of a group that spans the whole string. */
function pureGroupInner(source: string): string | null {
  if (!source.startsWith('(')) return null;
  const close = matchingParen(source, 0);
  if (close !== source.length - 1) return null;
  const inner = source.slice(1, close);
  return inner.startsWith('?:') ? inner.slice(2) : inner;
}

/** Removes `(?:...)` boundary guards and bare `^` / `$` anchors from both ends. */
function stripGuards(source: string): string {
  let text = source.trim();
  let changed = true;
  while (changed && text) {
    changed = false;
    if (text.startsWith('^')) {
      text = text.slice(1);
      changed = true;
    }
    if (text.endsWith('$')) {
      text = text.slice(0, -1);
      changed = true;
    }
    if (text.startsWith('(')) {
      const close = matchingParen(text, 0);
      if (close > 0) {
        const inner = text.slice(1, close);
        const plain = inner.startsWith('?:') ? inner.slice(2) : inner;
        if (isBoundaryGroup(plain)) {
          text = text.slice(close + 1);
          changed = true;
          continue;
        }
      }
    }
    if (text.endsWith(')')) {
      // Find the `(` that opens the trailing group.
      for (let start = 0; start < text.length; start += 1) {
        if (text[start] !== '(') continue;
        const close = matchingParen(text, start);
        if (close === text.length - 1) {
          const inner = text.slice(start + 1, close);
          const plain = inner.startsWith('?:') ? inner.slice(2) : inner;
          if (isBoundaryGroup(plain)) {
            text = text.slice(0, start);
            changed = true;
          }
          break;
        }
      }
    }
  }
  return text;
}

function branchKeywords(branch: string, depth = 0): string[] {
  if (depth > 4) return [];
  const text = stripGuards(branch);
  if (!text) return [];
  if (LITERAL_KEYWORD.test(text)) {
    const word = text.trim();
    return word ? [word] : [];
  }
  const inner = pureGroupInner(text);
  if (inner !== null) {
    return splitTopLevelAlternatives(inner).flatMap((part) => branchKeywords(part, depth + 1));
  }
  return [];
}

function dedupeWords(words: readonly string[]): string[] {
  const seen = new Set<string>();
  const result: string[] = [];
  for (const raw of words) {
    const word = raw.trim();
    if (!word) continue;
    const key = word.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    result.push(word);
  }
  return result;
}

/**
 * Reads a pool filter pattern into plain keywords.
 * `(?:^|[^A-Za-z])(?:ISP|Residential|Comcast)(?:$|[^A-Za-z])` -> `['ISP', 'Residential', 'Comcast']`.
 */
export function summarizePoolFilter(pattern?: string | null): PoolFilterSummary {
  const trimmed = pattern?.trim();
  if (!trimmed) return { kind: 'none' };
  const branches = splitTopLevelAlternatives(trimmed);
  const words = dedupeWords(branches.flatMap((branch) => branchKeywords(branch)));
  if (words.length === 0) return { kind: 'custom' };
  return { kind: 'keywords', words };
}

/** Shapes the include/exclude chips a pool card shows (never the pattern itself). */
export function buildPoolFilterChips(include?: string | null, exclude?: string | null, limit = 3): PoolFilterChip[] {
  const chips: PoolFilterChip[] = [];
  for (const [key, pattern] of [
    ['include', include],
    ['exclude', exclude],
  ] as const) {
    const summary = summarizePoolFilter(pattern);
    if (summary.kind === 'none') continue;
    if (summary.kind === 'custom') {
      chips.push({ key, words: [], total: 0, custom: true });
      continue;
    }
    chips.push({ key, words: summary.words.slice(0, limit), total: summary.words.length, custom: false });
  }
  return chips;
}

/** Plain-language label for one chip, e.g. "按关键词：低倍率、低倍、免费 等 9 个". */
export function poolFilterChipLabel(chip: PoolFilterChip, t: (key: MessageKey) => string): string {
  const headKey: MessageKey = chip.custom
    ? chip.key === 'include'
      ? 'pools.includeCustom'
      : 'pools.excludeCustom'
    : chip.key === 'include'
      ? 'pools.includeWords'
      : 'pools.excludeWords';
  if (chip.custom) return t(headKey);
  const label = t(headKey).replace('{words}', chip.words.join(t('pools.filterWordsJoin')));
  if (chip.total <= chip.words.length) return label;
  return t('pools.filterMore').replace('{text}', label).replace('{count}', String(chip.total));
}
