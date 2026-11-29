import { slugify } from '../rules/slug';

/**
 * Stable identity for pull statistics (beta.4 W3b).
 *
 * Publications use their database id. Rulesets are served from a file name, and
 * the delivery fast path (cache hit / 304) must not read the database again, so
 * a ruleset is identified by the normalized slug that appears in its link. A
 * ruleset that never changes its link keeps one counter row even after renames
 * are avoided by the existing slug rules.
 */
export function pullObjectIdForRulesetSlug(slug: string): string {
  return slugify(slug).toLowerCase();
}

export type PullObjectType = 'ruleset' | 'publication';

export function pullObjectKey(objectType: PullObjectType, objectId: string): string {
  return `${objectType}:${objectId}`;
}
