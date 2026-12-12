import type { AppCard, CardSourceIdentity, PolicyRef } from '../../../shared/schemas/card';
import type { TemplateBody, TemplateImportOrigin } from '../../../shared/schemas/template';
import { fnv1aHex } from './shared';
import type { ImportSourceFormat } from './types';

/**
 * C4 — external policy group identity.
 *
 * External templates carry their own private strategy groups. They stay private (stored in
 * baseBody.embeddedCards, never the global app_cards library) while their ids stay stable
 * across re-imports, upstream syncs and card reorders, so template overlays/snapshots never
 * silently repoint at a different group.
 *
 * Everything in this module is pure and deterministic: no network, no IO, no randomness.
 */

/** Query parameters that carry credentials/secrets and must never become part of an identity key. */
const CREDENTIAL_QUERY_PARAMS = new Set<string>([
  'token',
  'access_token',
  'accesstoken',
  'refresh_token',
  'auth',
  'authorization',
  'apikey',
  'api_key',
  'api-key',
  'key',
  'password',
  'passwd',
  'pwd',
  'secret',
  'signature',
  'sig',
  'credential',
  'credentials',
  'sub',
  'subtoken',
  'sub_token',
]);

/**
 * Canonicalizes a source URL into a credential-free identity string: scheme/host lower-cased,
 * userinfo dropped, default ports removed, fragment dropped, repeated slashes collapsed,
 * query parameters sorted with credential-like ones removed. Returns undefined for empty or
 * non-HTTP(S) input.
 */
export function canonicalizeSourceUrl(rawUrl: string): string | undefined {
  const trimmed = rawUrl.trim();
  if (!trimmed) return undefined;
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    return undefined;
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return undefined;

  const host = parsed.hostname.toLowerCase();
  const isDefaultPort =
    (parsed.protocol === 'http:' && parsed.port === '80') || (parsed.protocol === 'https:' && parsed.port === '443');
  const port = parsed.port && !isDefaultPort ? ':' + parsed.port : '';
  const path = parsed.pathname.replace(/\/{2,}/g, '/') || '/';
  const params = [...parsed.searchParams.entries()]
    .filter(([name]) => !CREDENTIAL_QUERY_PARAMS.has(name.trim().toLowerCase()))
    .map(([name, value]) => [name.trim().toLowerCase(), value] as const)
    .sort((a, b) => (a[0] === b[0] ? a[1].localeCompare(b[1]) : a[0].localeCompare(b[0])))
    .map(([name, value]) => encodeURIComponent(name) + '=' + encodeURIComponent(value));

  return parsed.protocol + '//' + host + port + path + (params.length > 0 ? '?' + params.join('&') : '');
}

/**
 * Builds a stable source identity key:
 * - an explicit stable source id (community catalog id) wins, prefixed with "src:";
 * - otherwise a double FNV-1a digest of the credential-stripped canonical URL, prefixed with "url:".
 * Content hashes are deliberately NOT used: the source version stays separate from the identity.
 */
export function computeImportSourceKey(input: { sourceId?: string; sourceUrl?: string }): string | undefined {
  const explicitId = input.sourceId?.trim();
  if (explicitId) {
    return explicitId.startsWith('src:') ? explicitId : 'src:' + explicitId;
  }
  const canonical = input.sourceUrl ? canonicalizeSourceUrl(input.sourceUrl) : undefined;
  if (!canonical) return undefined;
  return 'url:' + fnv1aHex(canonical) + fnv1aHex('c4:' + canonical);
}

/** Builds the optional templateBody.importOrigin provenance summary (never holds raw URLs). */
export function buildImportOrigin(input: {
  sourceKey?: string;
  name?: string;
  format: ImportSourceFormat;
}): TemplateImportOrigin | undefined {
  const sourceKey = input.sourceKey?.trim();
  const name = input.name?.trim();
  if (!sourceKey || !name) return undefined;
  return { sourceKey, name, format: input.format };
}

/**
 * Resolves the source identity of an already persisted template, so sync/check/rebase can align
 * newly parsed groups against the ones currently stored. Community templates use their
 * upstreamMeta (catalog id first, then the credential-stripped source URL); templates without any
 * upstream metadata fall back to their own template id so alignment stays scoped.
 */
export function resolveTemplateSourceKey(template: {
  id: string;
  baseSourceUrl?: string | null;
  upstreamMeta?: { catalogId?: string; sourceUrl?: string } | null;
}): string {
  if (template.upstreamMeta?.catalogId) {
    const byCatalog = computeImportSourceKey({ sourceId: template.upstreamMeta.catalogId });
    if (byCatalog) return byCatalog;
  }
  if (template.upstreamMeta?.sourceUrl) {
    const byUpstream = computeImportSourceKey({ sourceUrl: template.upstreamMeta.sourceUrl });
    if (byUpstream) return byUpstream;
  }
  if (template.baseSourceUrl) {
    const byBase = computeImportSourceKey({ sourceUrl: template.baseSourceUrl });
    if (byBase) return byBase;
  }
  return 'tpl:' + template.id;
}

/**
 * Stamps imported cards with their source identity (pure; returns new card objects).
 * nativeId is only attached when the source format really exposes one.
 */
export function stampCardSourceIdentity(
  cards: readonly AppCard[],
  options: { sourceKey: string; nativeIds?: Readonly<Record<string, string>> },
): AppCard[] {
  const sourceKey = options.sourceKey?.trim();
  if (!sourceKey) return cards.map((card) => ({ ...card }));
  return cards.map((card) => {
    const nativeId = options.nativeIds?.[card.id]?.trim();
    // Keep the emoji-decorated display name so two source groups that only differ by their
    // leading emoji stay distinguishable during name alignment.
    const originalName = card.rawEmoji ? `${card.rawEmoji} ${card.name}` : card.name;
    const sourceIdentity: CardSourceIdentity = {
      sourceKey,
      originalName,
      ...(nativeId ? { nativeId } : {}),
    };
    return { ...card, sourceIdentity };
  });
}

function normalizeIdentityName(name: string): string {
  return name.normalize('NFKC').replace(/\s+/g, ' ').trim().toLowerCase();
}

export type CardIdentityConflictReason = 'ambiguous-native-id' | 'ambiguous-duplicate-name' | 'ambiguous-rename';

/** One unresolved identity ambiguity; the caller must surface it instead of guessing a mapping. */
export type CardIdentityConflict = {
  reason: CardIdentityConflictReason;
  /** Original (source) group name involved in the ambiguity. */
  originalName: string;
  /** Ids of the newly imported cards that could not be aligned. */
  importedCardIds: string[];
  /** Ids of the currently stored cards that were plausible targets. */
  candidateCardIds: string[];
};

export type CardIdentityAlignment = {
  /** Newly imported card id -> already stored card id (only unambiguous one-to-one mappings). */
  mapping: Record<string, string>;
  /** Ambiguities that must be reported, never silently resolved. */
  conflicts: CardIdentityConflict[];
  /** Imported card ids with no evidence of a stored counterpart (genuinely new groups). */
  unmatched: string[];
  matchedCount: number;
};

function pushIndex<K>(index: Map<K, AppCard[]>, key: K, card: AppCard): void {
  const list = index.get(key);
  if (list) {
    list.push(card);
  } else {
    index.set(key, [card]);
  }
}

/**
 * Aligns the template's currently stored embeddedCards with a freshly imported card list.
 *
 * Rules (deterministic, single pass):
 * 1. A native id is consulted first and always wins: it is the source's own group identity and is
 *    never pre-empted by a local id that was merely derived from a name.
 * 2. Without a native id the name-derived local id is conclusive (unchanged upstream); otherwise
 *    only a unique originalName inside the same source scope is reused.
 * 3. Duplicate names, a native id claimed twice (stored or newly imported), a rename without
 *    conclusive evidence, and two new groups that would land on one id are reported as
 *    ambiguities; nothing is repointed in that case.
 *
 * The order of the imported cards never influences the result: only identity data is consulted.
 */
export function alignImportedCards(input: {
  previous: readonly AppCard[];
  next: readonly AppCard[];
  sourceKey?: string;
}): CardIdentityAlignment {
  const conflicts: CardIdentityConflict[] = [];
  const unmatched: string[] = [];
  /**
   * Imported card id -> stored card id it is aligned with. Self-maps are intentionally kept: they
   * occupy their target and therefore take part in the one-to-one check further down.
   */
  const aligned = new Map<string, string>();
  const previous = input.previous ?? [];
  const next = input.next ?? [];

  if (previous.length === 0 || next.length === 0) {
    return {
      mapping: {},
      conflicts,
      unmatched: next.map((card) => card.id),
      matchedCount: 0,
    };
  }

  const sourceKey = input.sourceKey?.trim();
  // Legacy (pre-C4) bodies have no sourceIdentity. They are still matched by name, but only
  // inside their own template, whose embeddedCards were passed in.
  const scoped = previous.filter(
    (card) => !sourceKey || !card.sourceIdentity || card.sourceIdentity.sourceKey === sourceKey,
  );

  const byNativeId = new Map<string, AppCard[]>();
  const byName = new Map<string, AppCard[]>();
  for (const card of scoped) {
    const nativeId = card.sourceIdentity?.nativeId?.trim();
    if (nativeId) pushIndex(byNativeId, nativeId, card);
    pushIndex(byName, normalizeIdentityName(card.sourceIdentity?.originalName ?? card.name), card);
  }

  const storedIds = new Set(scoped.map((card) => card.id));

  // A native id claimed by more than one new group carries no evidence at all.
  const nativeIdsInNext = new Map<string, string[]>();
  for (const card of next) {
    const nativeId = card.sourceIdentity?.nativeId?.trim();
    if (!nativeId) continue;
    const ids = nativeIdsInNext.get(nativeId);
    if (ids) {
      ids.push(card.id);
    } else {
      nativeIdsInNext.set(nativeId, [card.id]);
    }
  }
  const reportedNativeIds = new Set<string>();

  for (const card of next) {
    const originalName = card.sourceIdentity?.originalName ?? card.name;
    const nativeId = card.sourceIdentity?.nativeId?.trim();

    if (nativeId) {
      const claimants = nativeIdsInNext.get(nativeId) ?? [];
      if (claimants.length > 1) {
        if (!reportedNativeIds.has(nativeId)) {
          reportedNativeIds.add(nativeId);
          conflicts.push({
            reason: 'ambiguous-native-id',
            originalName,
            importedCardIds: claimants,
            candidateCardIds: (byNativeId.get(nativeId) ?? []).map((item) => item.id),
          });
        }
        continue;
      }

      const nativeMatches = byNativeId.get(nativeId) ?? [];
      if (nativeMatches.length === 1) {
        // The native id is the only conclusive evidence for a renamed group, so it wins even when
        // the new local id happens to equal another stored group's id.
        aligned.set(card.id, nativeMatches[0].id);
        continue;
      }
      if (nativeMatches.length > 1) {
        conflicts.push({
          reason: 'ambiguous-native-id',
          originalName,
          importedCardIds: [card.id],
          candidateCardIds: nativeMatches.map((item) => item.id),
        });
        continue;
      }
      // The stored body never had this native id, so the group really is new: a stored group with
      // the same name must not be repointed at it.
      unmatched.push(card.id);
      continue;
    }

    // Without a native id the name-derived id stays conclusive (this is what keeps a reordered or
    // otherwise unchanged upstream conflict-free) — but only after the native id branch above.
    if (storedIds.has(card.id)) {
      aligned.set(card.id, card.id);
      continue;
    }

    const nameMatches = byName.get(normalizeIdentityName(originalName)) ?? [];
    if (nameMatches.length === 1) {
      aligned.set(card.id, nameMatches[0].id);
      continue;
    }
    if (nameMatches.length > 1) {
      conflicts.push({
        reason: 'ambiguous-duplicate-name',
        originalName,
        importedCardIds: [card.id],
        candidateCardIds: nameMatches.map((item) => item.id),
      });
      continue;
    }
    unmatched.push(card.id);
  }

  // Enforce one-to-one over the *resulting* ids: a self-map and a rename that both end up on the
  // same id would otherwise make the remap pass drop one group without anybody noticing.
  const finalIdOf = new Map<string, string>();
  for (const card of next) {
    finalIdOf.set(card.id, aligned.get(card.id) ?? card.id);
  }
  const claimantsByFinalId = new Map<string, string[]>();
  for (const [importedCardId, finalId] of finalIdOf) {
    const list = claimantsByFinalId.get(finalId);
    if (list) {
      list.push(importedCardId);
    } else {
      claimantsByFinalId.set(finalId, [importedCardId]);
    }
  }
  for (const [finalId, importedCardIds] of claimantsByFinalId) {
    if (importedCardIds.length <= 1) continue;
    const firstCard = next.find((card) => card.id === importedCardIds[0]);
    const originalName = firstCard?.sourceIdentity?.originalName ?? firstCard?.name ?? finalId;
    conflicts.push({ reason: 'ambiguous-rename', originalName, importedCardIds, candidateCardIds: [finalId] });
    for (const importedCardId of importedCardIds) {
      aligned.delete(importedCardId);
    }
  }

  // A stored group that no longer exists upstream plus a new group the source gives no native id
  // for can only be a rename when there is some evidence — there is none, so say so instead of
  // guessing. A pure append (nothing vanished) never blocks.
  const survivingFinalIds = new Set(finalIdOf.values());
  const vanished = scoped.filter((card) => !survivingFinalIds.has(card.id));
  const renameSuspects = next.filter(
    (card) => !aligned.has(card.id) && !card.sourceIdentity?.nativeId?.trim() && unmatched.includes(card.id),
  );
  if (vanished.length > 0 && renameSuspects.length > 0) {
    conflicts.push({
      reason: 'ambiguous-rename',
      originalName: renameSuspects[0].sourceIdentity?.originalName ?? renameSuspects[0].name,
      importedCardIds: renameSuspects.map((card) => card.id),
      candidateCardIds: vanished.map((card) => card.id),
    });
  }

  const result: Record<string, string> = {};
  for (const [from, to] of aligned) {
    if (from === to) continue;
    result[from] = to;
  }

  return { mapping: result, conflicts, unmatched, matchedCount: Object.keys(result).length };
}

function remapPolicyRef(ref: PolicyRef, effective: ReadonlyMap<string, string>): PolicyRef {
  if (ref.kind !== 'card') return ref;
  const target = effective.get(ref.cardId);
  return target ? { ...ref, cardId: target } : ref;
}

/**
 * Rewrites every card reference in the body with one deterministic mapping pass: cards[].cardId,
 * card group candidates, ruleOnly.targetCardId, parent, final and pool members. Ids without a
 * mapping stay untouched.
 *
 * Nothing is ever dropped: when the mapping would collapse two distinct cards onto one id the pass
 * refuses to touch the body at all. Such a collision has to be surfaced as an alignment conflict
 * (see `alignImportedCards`) and block the import instead of silently deleting a group.
 */
export function remapTemplateBodyCardIds(body: TemplateBody, mapping: Readonly<Record<string, string>>): TemplateBody {
  const effective = new Map<string, string>();
  for (const [from, to] of Object.entries(mapping)) {
    if (from && to && from !== to) effective.set(from, to);
  }
  if (effective.size === 0) return body;

  const next = structuredClone(body);

  const collisions = new Set<string>();
  const claim = (resultId: string, originalId: string, origins: Map<string, string>): void => {
    const owner = origins.get(resultId);
    if (owner !== undefined && owner !== originalId) {
      collisions.add(resultId);
      return;
    }
    origins.set(resultId, originalId);
  };

  const refOrigins = new Map<string, string>();
  next.cards = next.cards.map((ref) => {
    const cardId = effective.get(ref.cardId) ?? ref.cardId;
    claim(cardId, ref.cardId, refOrigins);
    return cardId === ref.cardId ? ref : { ...ref, cardId };
  });

  if (next.embeddedCards) {
    const cardOrigins = new Map<string, string>();
    next.embeddedCards = next.embeddedCards.map((card) => {
      const id = effective.get(card.id) ?? card.id;
      claim(id, card.id, cardOrigins);
      const targetCardId = card.targetCardId ? (effective.get(card.targetCardId) ?? card.targetCardId) : undefined;
      const parent = card.parent ? (effective.get(card.parent) ?? card.parent) : undefined;
      return {
        ...card,
        id,
        group: {
          ...card.group,
          candidates: card.group.candidates.map((candidate) => remapPolicyRef(candidate, effective)),
          ...(card.group.surgeIncludedGroupIds
            ? { surgeIncludedGroupIds: card.group.surgeIncludedGroupIds.map((id) => effective.get(id) ?? id) }
            : {}),
        },
        ...(card.targetCardId !== undefined ? { targetCardId } : {}),
        ...(card.parent !== undefined ? { parent } : {}),
      };
    });
  }

  if (next.final) {
    next.final = remapPolicyRef(next.final, effective);
  }
  if (next.general?.singboxResolveBeforeCardId) {
    next.general.singboxResolveBeforeCardId =
      effective.get(next.general.singboxResolveBeforeCardId) ?? next.general.singboxResolveBeforeCardId;
  }

  if (next.pools) {
    next.pools = next.pools.map((pool) =>
      pool.members ? { ...pool, members: pool.members.map((member) => effective.get(member) ?? member) } : pool,
    );
  }

  // Refuse the whole pass rather than deleting a group: the caller must report the collision.
  if (collisions.size > 0) return body;

  return next;
}

/**
 * Aligns a freshly parsed body against the template's stored body and applies the unambiguous
 * mapping in a single pass. Unresolved ambiguities are returned so callers can surface them
 * through the existing conflict flow instead of silently repointing references.
 */
export function alignImportedCardIdentities(input: {
  previousBody: TemplateBody;
  nextBody: TemplateBody;
  sourceKey?: string;
}): { body: TemplateBody; alignment: CardIdentityAlignment } {
  const previous = input.previousBody.embeddedCards ?? [];
  const next = input.nextBody.embeddedCards ?? [];
  const previousById = new Map(previous.map((card) => [card.id, card]));
  const usedIds = new Set([...previous, ...next].map((card) => card.id));
  const collisions: Record<string, string> = {};
  for (const card of next) {
    const stored = previousById.get(card.id);
    if (!stored) continue;
    const sameNativeId =
      card.sourceIdentity?.nativeId && card.sourceIdentity.nativeId === stored.sourceIdentity?.nativeId;
    const beforeName = stored.sourceIdentity?.originalName ?? stored.name;
    const afterName = card.sourceIdentity?.originalName ?? card.name;
    if (sameNativeId || normalizeIdentityName(beforeName) === normalizeIdentityName(afterName)) continue;
    // Name-derived ASCII slugs can collide after a non-ASCII rename (AI → AI 专用).
    // Give the candidate its own identity before asking the user to confirm the mapping.
    const prefix = `${card.id}-import-${fnv1aHex(afterName)}`;
    let fresh = prefix;
    for (let suffix = 2; usedIds.has(fresh); suffix++) fresh = `${prefix}-${suffix}`;
    usedIds.add(fresh);
    collisions[card.id] = fresh;
  }
  const candidate = remapTemplateBodyCardIds(input.nextBody, collisions);
  const alignment = alignImportedCards({ previous, next: candidate.embeddedCards ?? [], sourceKey: input.sourceKey });
  return { body: remapTemplateBodyCardIds(candidate, alignment.mapping), alignment };
}

// ---------------------------------------------------------------------------
// C4 — explicit user decisions for unresolved group identities
// ---------------------------------------------------------------------------

/**
 * One explicit decision for an imported group whose identity the alignment could not settle.
 * `targetCardId: null` means "treat it as a genuinely new group" (its own id is kept).
 */
export type CardIdentityResolution = {
  importedCardId: string;
  targetCardId: string | null;
};

export type CardIdentityResolutionErrorReason =
  | 'unknown-imported-card-id'
  | 'duplicate-imported-card-id'
  | 'unknown-target'
  | 'target-outside-scope'
  | 'target-not-candidate'
  | 'duplicate-target'
  | 'target-id-collision';

/** A refused decision. Only reason + id are reported so nothing from the source is echoed back. */
export type CardIdentityResolutionError = {
  reason: CardIdentityResolutionErrorReason;
  importedCardId: string;
};

export type CardIdentityResolutionOutcome =
  | { ok: false; errors: CardIdentityResolutionError[] }
  | {
      ok: true;
      /** Imported card id -> stored card id, only for explicit non-null decisions. */
      mapping: Record<string, string>;
      /** Conflicts that still involve at least one undecided imported group. */
      conflicts: CardIdentityConflict[];
      /** Every imported card id the caller decided on, including "new group" decisions. */
      resolvedImportedIds: string[];
    };

/**
 * Applies explicit user decisions on top of an existing alignment, without ever guessing.
 *
 * Nothing is inferred from names or ids here: a decision is accepted only for an imported group
 * that takes part in a *current* conflict, a target must be a stored card of the same source scope
 * and one of the candidates that conflict listed, every imported group may be decided once, no two
 * groups may be aimed at one target, and the whole set has to stay collision-free against the ids
 * the unambiguous alignment already produced. Anything else is reported back instead of applied.
 */
export function resolveCardIdentityResolutions(input: {
  conflicts: readonly CardIdentityConflict[];
  resolutions?: readonly CardIdentityResolution[] | null;
  /** `template.baseBody.embeddedCards` — the stored groups a decision may point at. */
  storedCards: readonly AppCard[];
  /** Embedded card ids of the aligned candidate body, after every unambiguous mapping. */
  bodyCardIds: readonly string[];
  /** Identity scope of the template being synced. */
  sourceKey?: string;
}): CardIdentityResolutionOutcome {
  const conflicts = input.conflicts ?? [];
  const resolutions = input.resolutions ?? [];
  const sourceKey = input.sourceKey?.trim();

  /** Imported card id -> conflicts it takes part in. */
  const conflictsByImportedId = new Map<string, CardIdentityConflict[]>();
  for (const conflict of conflicts) {
    for (const importedCardId of conflict.importedCardIds) {
      const list = conflictsByImportedId.get(importedCardId);
      if (list) {
        list.push(conflict);
      } else {
        conflictsByImportedId.set(importedCardId, [conflict]);
      }
    }
  }

  if (conflicts.length === 0) {
    // Nothing to confirm. Decisions offered for an already settled template are refused, so a stale
    // client cannot pretend it approved an ambiguity that no longer exists.
    if (resolutions.length === 0) {
      return { ok: true, mapping: {}, conflicts: [], resolvedImportedIds: [] };
    }
    return {
      ok: false,
      errors: resolutions.map((resolution) => ({
        reason: 'unknown-imported-card-id' as const,
        importedCardId: typeof resolution.importedCardId === 'string' ? resolution.importedCardId.trim() : '',
      })),
    };
  }

  const storedById = new Map<string, AppCard[]>();
  for (const card of input.storedCards ?? []) {
    const list = storedById.get(card.id);
    if (list) {
      list.push(card);
    } else {
      storedById.set(card.id, [card]);
    }
  }

  const errors: CardIdentityResolutionError[] = [];
  /** Imported card id -> stored target id, or null for "new group". */
  const decided = new Map<string, string | null>();
  const targetOwners = new Map<string, string>();

  for (const resolution of resolutions) {
    const importedCardId = typeof resolution.importedCardId === 'string' ? resolution.importedCardId.trim() : '';
    const involved = conflictsByImportedId.get(importedCardId);
    if (!involved) {
      errors.push({ reason: 'unknown-imported-card-id', importedCardId });
      continue;
    }
    if (decided.has(importedCardId)) {
      errors.push({ reason: 'duplicate-imported-card-id', importedCardId });
      continue;
    }

    const rawTarget = resolution.targetCardId;
    const targetCardId = typeof rawTarget === 'string' ? rawTarget.trim() : '';
    if (!targetCardId) {
      // Explicitly kept as a new group; the collision check below still has to accept it.
      decided.set(importedCardId, null);
      continue;
    }

    const stored = storedById.get(targetCardId) ?? [];
    if (stored.length === 0) {
      errors.push({ reason: 'unknown-target', importedCardId });
      continue;
    }
    if (sourceKey && stored.some((card) => card.sourceIdentity && card.sourceIdentity.sourceKey !== sourceKey)) {
      errors.push({ reason: 'target-outside-scope', importedCardId });
      continue;
    }
    const candidates = new Set(involved.flatMap((conflict) => conflict.candidateCardIds));
    if (!candidates.has(targetCardId)) {
      errors.push({ reason: 'target-not-candidate', importedCardId });
      continue;
    }
    const owner = targetOwners.get(targetCardId);
    if (owner !== undefined && owner !== importedCardId) {
      errors.push({ reason: 'duplicate-target', importedCardId });
      continue;
    }
    targetOwners.set(targetCardId, importedCardId);
    decided.set(importedCardId, targetCardId);
  }

  // The decisions must not make two groups land on one id once the unambiguous mapping has run.
  const idCounts = new Map<string, number>();
  const claim = (cardId: string, delta: number): void => {
    const next = (idCounts.get(cardId) ?? 0) + delta;
    if (next <= 0) {
      idCounts.delete(cardId);
    } else {
      idCounts.set(cardId, next);
    }
  };
  for (const bodyCardId of input.bodyCardIds ?? []) {
    claim(bodyCardId, 1);
  }
  for (const [importedCardId, targetCardId] of decided) {
    if (!targetCardId || targetCardId === importedCardId) continue;
    claim(importedCardId, -1);
    claim(targetCardId, 1);
  }
  for (const [importedCardId, targetCardId] of decided) {
    if (!targetCardId || targetCardId === importedCardId) continue;
    if ((idCounts.get(targetCardId) ?? 0) > 1) {
      errors.push({ reason: 'target-id-collision', importedCardId });
    }
  }

  if (errors.length > 0) return { ok: false, errors };

  const mapping: Record<string, string> = {};
  for (const [importedCardId, targetCardId] of decided) {
    if (targetCardId && targetCardId !== importedCardId) {
      mapping[importedCardId] = targetCardId;
    }
  }

  return {
    ok: true,
    mapping,
    conflicts: conflicts.filter((conflict) => conflict.importedCardIds.some((id) => !decided.has(id))),
    resolvedImportedIds: [...decided.keys()],
  };
}
