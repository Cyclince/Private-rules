import type { IconPackEntry } from '../../domain/templates/icons';
import { matchIconPackEntry } from '../../domain/templates/icon-packs';

/**
 * One icon rule for every configuration block (design revision r3 §1.3): node pools, policy
 * groups, enhancement modules and rule sets all use an external icon pack, never a letter
 * badge and never an emoji.
 *
 * Priority: the icon the user picked (an image URL or a pack entry name), then a keyword match
 * from the block's own name, then a neutral placeholder that depends on the block type.
 * The resolver is pure so the decision can be unit tested without React or the network.
 */

export type BlockIconKind = 'pool' | 'group' | 'module' | 'ruleset' | 'source' | 'preserved';

export const BLOCK_ICON_KINDS: readonly BlockIconKind[] = ['pool', 'group', 'module', 'ruleset', 'source', 'preserved'];

export type BlockIconResolution =
  | {
      type: 'image';
      /** Original icon address; the component rewrites it through the project's cache proxy. */
      url: string;
      source: 'user' | 'match';
      /** Name of the pack entry that was used, for diagnostics and tests. */
      entryName?: string;
      packKey?: string;
      packLabel?: string;
    }
  | { type: 'placeholder'; reason: 'unspecified' | 'unmatched' };

export type BlockIconInput = {
  kind: BlockIconKind;
  name: string;
  /** The block's stored `icon` field: an image URL, a pack entry name, or legacy emoji text. */
  icon?: string | null;
  category?: string | null;
  region?: string | null;
  slug?: string | null;
  /**
   * Extra keywords from a variant-specific helper. Pools and groups pass region terms (they need
   * the region tables); rule sets and modules stay on this light module only.
   */
  extraKeywords?: readonly string[];
};

/**
 * Generic words that never identify an icon. Mirrors the domain stopwords list; kept here so the
 * icon decision stays a small client module (the domain keyword helper drags the emoji tables in).
 */
const KEYWORD_STOPWORDS: ReadonlySet<string> = new Set([
  'group',
  'groups',
  'policy',
  'policies',
  'node',
  'nodes',
  'rule',
  'rules',
  'list',
  'pool',
  'pools',
  'proxy',
  'proxies',
  'select',
  '节点',
  '節點',
  '策略',
  '分组',
  '分組',
  '规则',
  '規則',
  '节点池',
  '節點池',
  '地区',
  '地區',
]);

/** Splits a name into matchable words; emoji, punctuation, digits and stopwords are dropped. */
export function blockIconKeywords(input: BlockIconInput): string[] {
  const keywords: string[] = [];
  const pushTokens = (value?: string | null) => {
    if (!value) return;
    for (const token of value.split(/[^\p{L}\p{N}]+/u)) {
      const trimmed = token.trim();
      if (trimmed.length < 2) continue;
      if (/^\d+$/.test(trimmed)) continue;
      if (KEYWORD_STOPWORDS.has(trimmed.toLowerCase())) continue;
      keywords.push(trimmed);
    }
  };
  for (const keyword of input.extraKeywords ?? []) {
    const trimmed = keyword.trim();
    if (trimmed) keywords.push(trimmed);
  }
  if (input.region?.trim()) keywords.push(input.region.trim());
  pushTokens(input.name);
  pushTokens(input.slug);
  if (input.category?.trim()) keywords.push(input.category.trim());

  const seen = new Set<string>();
  return keywords.filter((keyword) => {
    const key = keyword.toLowerCase();
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

const REMOTE_ICON_PATTERN = /^(?:https?:)?\/\//i;
const ROOT_RELATIVE_ICON_PATTERN = /^\/(?!\/)/;
const PICTOGRAPHIC_PATTERN = /\p{Extended_Pictographic}/u;
const LETTER_OR_NUMBER_PATTERN = /[\p{L}\p{N}]/u;

/** True for an absolute or root-relative image address (the only values rendered as images). */
export function isIconImageUrl(value: string): boolean {
  const trimmed = value.trim();
  if (!trimmed) return false;
  if (REMOTE_ICON_PATTERN.test(trimmed)) return true;
  return ROOT_RELATIVE_ICON_PATTERN.test(trimmed);
}

/**
 * True when the stored icon text can identify a pack entry. Emoji-only values (`⚡`, `🏷️`) are
 * rejected: design §1.3 keeps emoji out of the icon slot, even for data written before beta.4.
 */
export function isIconKeyword(value: string): boolean {
  const trimmed = value.trim();
  if (!trimmed) return false;
  if (PICTOGRAPHIC_PATTERN.test(trimmed)) return false;
  return LETTER_OR_NUMBER_PATTERN.test(trimmed);
}

function matchFromIconKeyword(icon: string, entries: readonly IconPackEntry[]): BlockIconResolution | null {
  if (!entries.length) return null;
  const matched = matchIconPackEntry([icon], entries);
  if (!matched) return null;
  return {
    type: 'image',
    url: matched.entry.url,
    source: 'user',
    entryName: matched.entry.name,
    packKey: matched.packKey,
    packLabel: matched.packLabel,
  };
}

function matchFromName(input: BlockIconInput, entries: readonly IconPackEntry[]): BlockIconResolution | null {
  if (!entries.length) return null;
  const keywords = blockIconKeywords(input);
  if (!keywords.length) return null;
  const matched = matchIconPackEntry(keywords, entries);
  if (!matched) return null;
  return {
    type: 'image',
    url: matched.entry.url,
    source: 'match',
    entryName: matched.entry.name,
    packKey: matched.packKey,
    packLabel: matched.packLabel,
  };
}

/**
 * Decides which icon one block shows.
 *
 * 1. `icon` is an image address → that image (user picked it).
 * 2. `icon` is a pack entry name / keyword → that entry (user picked it).
 * 3. the block's name matches a keyword in an enabled pack (Qure first, then the configured
 *    priority; the order comes from the entries handed in).
 * 4. nothing matched → the block-type placeholder, never a letter and never an emoji.
 *
 * A legacy emoji `icon` value is deliberately ignored (rule 1/2 do not apply) instead of being
 * rendered, so no screen keeps showing emoji icons after this change.
 */
export function resolveBlockIcon(input: BlockIconInput, entries: readonly IconPackEntry[]): BlockIconResolution {
  const storedIcon = input.icon?.trim() ?? '';
  if (storedIcon && isIconImageUrl(storedIcon)) {
    return { type: 'image', url: storedIcon, source: 'user' };
  }
  if (storedIcon && isIconKeyword(storedIcon)) {
    const matched = matchFromIconKeyword(storedIcon, entries);
    if (matched) return matched;
  }
  const fromName = matchFromName(input, entries);
  if (fromName) return fromName;
  return { type: 'placeholder', reason: storedIcon ? 'unmatched' : 'unspecified' };
}

/**
 * Icon-pack images are meant to be served by this project's cache proxy so the browser never
 * talks to the upstream host directly (design §1.3). The byte cache endpoint is not implemented
 * yet (reported as a back-end gap); until it exists the first failed proxy load marks the proxy
 * as unavailable for the session, and the component retries the original address so icons still
 * appear. Once the endpoint lands, the same code uses it with no further changes.
 */
export const ICON_IMAGE_PROXY_PATH = '/api/icon-packs/image';

let iconImageProxyUnavailable = false;

export function iconImageProxyUrl(url: string): string {
  return `${ICON_IMAGE_PROXY_PATH}?url=${encodeURIComponent(url)}`;
}

/** Test seam: forget the session-level probe result. */
export function resetIconImageProxyState(): void {
  iconImageProxyUnavailable = false;
}

export function markIconImageProxyUnavailable(): void {
  iconImageProxyUnavailable = true;
}

export function isIconImageProxyUnavailable(): boolean {
  return iconImageProxyUnavailable;
}

/** The image addresses to try in order for one resolved icon (proxy first, direct second). */
export function blockIconImageCandidates(url: string): string[] {
  if (!REMOTE_ICON_PATTERN.test(url.trim())) return [url];
  if (iconImageProxyUnavailable) return [url];
  return [iconImageProxyUrl(url), url];
}
