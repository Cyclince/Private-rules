import { detectNodeRegions } from '../../domain/nodes/filter';
import { getRegionDefinition } from '../../domain/nodes/regions';
import { REGION_ICON_NAMES } from './region-icon-names';

/**
 * Keywords for a pool / group icon, region code first (B4-W2a review follow-up).
 *
 * A region code is the strongest signal a node pool has, so the code's real pack entry names
 * (`REGION_ICON_NAMES`) come first: Qure and lige spell regions differently (`United_States` vs
 * `United States`), and the shared pack matcher normalizes separators, directories and serials.
 * Only then come the region definition names/code, so a pool without a code (e.g. a user pool
 * named 「日本节点」) still resolves through the same detection the compiler uses.
 *
 * Pure and dependency-light: the region tables live only in the pool/group icon path, never on
 * rule-set screens.
 */
export function regionIconKeywords(name: string, region?: string | null): string[] {
  const codes = [region?.trim()?.toUpperCase(), ...detectNodeRegions(name)].filter((code): code is string =>
    Boolean(code),
  );
  const keywords: string[] = [];
  for (const code of codes) {
    keywords.push(...(REGION_ICON_NAMES[code] ?? []));
    const definition = getRegionDefinition(code);
    if (definition) keywords.push(definition.nameEn, definition.nameZh);
    keywords.push(code);
  }
  return [...new Set(keywords)];
}
