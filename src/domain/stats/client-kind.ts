/**
 * Coarse User-Agent classification for subscription pull counters (beta.4 W3b).
 *
 * Only the resulting category is ever stored: the raw User-Agent string is
 * never persisted or logged, and no IP address is involved. The classifier is a
 * pure function so it can be unit tested without a database.
 */

export const PULL_CLIENT_KINDS = [
  'mihomo',
  'stash',
  'surge',
  'loon',
  'quantumultx',
  'shadowrocket',
  'singbox',
  'browser',
  'other',
] as const;

export type PullClientKind = (typeof PULL_CLIENT_KINDS)[number];

type Matcher = readonly [PullClientKind, RegExp];

/**
 * Order matters: specific clients first, then the Clash/mihomo family, then
 * browsers. Client apps are matched before the generic `Mozilla/` browser test
 * because some of them append a browser-like suffix.
 */
const MATCHERS: readonly Matcher[] = [
  ['shadowrocket', /shadowrocket/i],
  ['quantumultx', /quantumult/i],
  ['singbox', /sing-?box|\bsfa\b|\bsfi\b|\bsfm\b|karing|hiddify|homeproxy/i],
  ['stash', /\bstash\b/i],
  ['surge', /\bsurge\b|surfboard/i],
  ['loon', /\bloon\b/i],
  ['mihomo', /mihomo|clash|flclash/i],
  ['browser', /mozilla\/|chrome\/|safari\/|firefox\/|edg\//i],
];

export function isPullClientKind(value: unknown): value is PullClientKind {
  return typeof value === 'string' && (PULL_CLIENT_KINDS as readonly string[]).includes(value);
}

/** Maps any User-Agent (or none) to one coarse client category. */
export function classifyPullClientKind(userAgent: string | null | undefined): PullClientKind {
  const value = userAgent?.trim();
  if (!value) return 'other';
  for (const [kind, pattern] of MATCHERS) {
    if (pattern.test(value)) return kind;
  }
  return 'other';
}
