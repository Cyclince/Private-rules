import type { TemplateModificationItem } from '../../../application/templates/community';
import type {
  AppCard,
  CardIdentityConflict,
  CardIdentityResolution,
  ConflictResolution,
  OverlayConflict,
  RebaseDiff,
} from '../../../domain/templates';
import { ERROR_CODES, type ErrorCode } from '../../../shared/errors';
import type { TemplateOverlay, TemplateOverlayOp } from '../../../shared/schemas/template';
import type { MessageKey } from '../../i18n';
import { appendOverlayOp } from '../../lib/overlay-ops';

const SENSITIVE_QUERY_KEYS = new Set([
  'token',
  'auth',
  'key',
  'secret',
  'password',
  'access_token',
  'apikey',
  'api_key',
]);

function stableJson(value: unknown): string {
  if (value === null || typeof value !== 'object') {
    return JSON.stringify(value);
  }
  if (Array.isArray(value)) {
    return `[${value.map(stableJson).join(',')}]`;
  }
  const entries = Object.entries(value as Record<string, unknown>)
    .filter(([, v]) => v !== undefined)
    .sort(([a], [b]) => a.localeCompare(b));
  return `{${entries.map(([k, v]) => `${JSON.stringify(k)}:${stableJson(v)}`).join(',')}}`;
}

/**
 * Sanitizes an upstream repository URL for safe display as an external link.
 * Rejects non-HTTP(S) URLs, strips embedded credentials, and removes token-like query params.
 */
export function safeExternalRepoUrl(rawUrl?: string): string | null {
  if (!rawUrl) return null;
  try {
    const parsed = new URL(rawUrl.trim());
    if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
      return null;
    }
    parsed.username = '';
    parsed.password = '';
    for (const key of [...parsed.searchParams.keys()]) {
      if (SENSITIVE_QUERY_KEYS.has(key.toLowerCase())) {
        parsed.searchParams.delete(key);
      }
    }
    return parsed.toString();
  } catch {
    return null;
  }
}

/**
 * Maps a structured upstream check/sync error code into an i18n message key
 * without ever exposing raw upstream URLs or internal stack strings.
 */
export function resolveUpstreamErrorDisplay(errorCode?: string): { key: MessageKey; status?: string } {
  if (!errorCode) {
    return { key: 'templateUpstream.error.unknown' };
  }
  if (errorCode === 'UPSTREAM_PARSE_FAILED') {
    return { key: 'templateUpstream.error.parseFailed' };
  }
  if (errorCode === 'UPSTREAM_FAILED') {
    return { key: 'templateUpstream.error.fetchFailed' };
  }
  const httpMatch = /^UPSTREAM_HTTP_(\d{3})$/.exec(errorCode);
  if (httpMatch) {
    return { key: 'templateUpstream.error.httpStatus', status: httpMatch[1] };
  }
  if (Object.prototype.hasOwnProperty.call(ERROR_CODES, errorCode)) {
    return { key: `error.${errorCode as ErrorCode}` as MessageKey };
  }
  return { key: 'templateUpstream.error.unknown' };
}

/**
 * Appends a `setEmojiPrefix` overlay operation while compacting any previous
 * `setEmojiPrefix` op so `baseBody` remains untouched.
 */
export function buildEmojiPrefixOverlay(overlay: TemplateOverlay, emojiPrefix: boolean): TemplateOverlay {
  return appendOverlayOp(overlay, { op: 'setEmojiPrefix', emojiPrefix });
}

export type ModificationRevertTarget = {
  opIndex: number;
  op: TemplateOverlayOp['op'];
  targetId: string;
  rawOp: TemplateOverlayOp;
};

/**
 * Extracts the canonical target identifier from a `TemplateOverlayOp` using
 * the exact same mapping as the backend `describeOverlayOp` contract.
 */
export function extractOverlayOpTargetId(op: TemplateOverlayOp): string {
  switch (op.op) {
    case 'addCard':
    case 'removeCard':
    case 'moveCard':
    case 'setCardEnabled':
    case 'setCardOverride':
      return op.cardId;
    case 'addPool':
      return op.pool.id;
    case 'removePool':
    case 'updatePool':
      return op.poolId;
    case 'addRegionGroup':
      return op.regionGroup.id;
    case 'removeRegionGroup':
    case 'updateRegionGroup':
      return op.regionGroupId;
    case 'addSlot':
      return op.slot.id;
    case 'removeSlot':
    case 'updateSlot':
      return op.slotId;
    case 'setGroupMode':
      return 'groupMode';
    case 'setEmojiPrefix':
      return 'emojiPrefix';
    case 'setComplexity':
      return 'complexity';
    case 'setCombineMode':
      return 'combineMode';
    case 'setFinal':
      return 'final';
    case 'setRuleOutput':
      return 'ruleOutput';
    case 'setLegacyGeodata':
      return 'legacyGeodata';
    case 'setOutput':
      return 'output';
    case 'setDns':
      return 'dns';
    case 'setGeneral':
      return 'general';
    case 'setModule':
      return op.moduleId;
    case 'setPatch':
      return op.client;
    case 'setWizardMeta':
      return 'wizardMeta';
    case 'setManualCardOrder':
      return 'manualCardOrder';
    case 'setSubscriptionPreviews':
      return 'subscriptionPreviews';
  }
}

/**
 * Checks whether a single modification item from `/modifications` matches the
 * corresponding operation in `overlay` by index, op kind, and target identity.
 */
export function doesOverlayMatchModificationItem(
  item: Pick<TemplateModificationItem, 'opIndex' | 'op' | 'targetId'>,
  overlay: readonly TemplateOverlayOp[],
): boolean {
  const rawOp = overlay[item.opIndex];
  if (!rawOp) return false;
  if (rawOp.op !== item.op) return false;
  return extractOverlayOpTargetId(rawOp) === item.targetId;
}

/**
 * Checks whether the entire `/modifications` snapshot is aligned with `overlay`
 * so stale cross-query snapshots fail closed before any revert is offered.
 */
export function areModificationsInSyncWithOverlay(
  modifications: readonly Pick<TemplateModificationItem, 'opIndex' | 'op' | 'targetId'>[],
  overlay: readonly TemplateOverlayOp[],
): boolean {
  if (modifications.length !== overlay.length) return false;
  return modifications.every((item) => doesOverlayMatchModificationItem(item, overlay));
}

/**
 * Captures a fail-closed identity snapshot of a modification item before opening
 * the revert confirmation. Returns `null` if `overlay` is out of sync.
 */
export function createModificationRevertTarget(
  item: Pick<TemplateModificationItem, 'opIndex' | 'op' | 'targetId'>,
  overlay: readonly TemplateOverlayOp[],
): ModificationRevertTarget | null {
  if (!doesOverlayMatchModificationItem(item, overlay)) {
    return null;
  }
  const rawOp = overlay[item.opIndex];
  if (!rawOp) return null;
  return {
    opIndex: item.opIndex,
    op: item.op,
    targetId: item.targetId,
    rawOp,
  };
}

/**
 * Verifies that `target` still refers to the exact same operation at `opIndex`
 * in the latest `overlay` before issuing `DELETE /api/templates/:id/modifications/:opIndex`.
 */
export function verifyModificationTarget(
  latestOverlay: readonly TemplateOverlayOp[],
  target: ModificationRevertTarget,
): boolean {
  if (!target.rawOp) return false;
  const current = latestOverlay[target.opIndex];
  if (!current) return false;
  if (current.op !== target.op) return false;
  if (extractOverlayOpTargetId(current) !== target.targetId) return false;
  return stableJson(current) === stableJson(target.rawOp);
}

const KNOWN_MODIFICATION_KEYS = new Set<string>([
  'modifications.cardAdded',
  'modifications.cardRemoved',
  'modifications.cardMoved',
  'modifications.cardEnabled',
  'modifications.cardDisabled',
  'modifications.cardOverridden',
  'modifications.cardOverrideCleared',
  'modifications.poolAdded',
  'modifications.poolRemoved',
  'modifications.poolUpdated',
  'modifications.regionGroupAdded',
  'modifications.regionGroupRemoved',
  'modifications.regionGroupUpdated',
  'modifications.slotAdded',
  'modifications.slotRemoved',
  'modifications.slotUpdated',
  'modifications.groupModeSet',
  'modifications.emojiPrefixSet',
  'modifications.complexitySet',
  'modifications.combineModeSet',
  'modifications.finalSet',
  'modifications.legacyGeodataSet',
  'modifications.ruleOutputSet',
  'modifications.outputSet',
  'modifications.dnsSet',
  'modifications.generalSet',
  'modifications.generalCleared',
  'modifications.moduleEnabled',
  'modifications.moduleDisabled',
  'modifications.patchSet',
  'modifications.patchCleared',
  'modifications.wizardMetaUpdated',
  'modifications.wizardMetaCleared',
  'modifications.manualCardOrderSet',
  'modifications.subscriptionPreviewsUpdated',
  'modifications.subscriptionPreviewsCleared',
]);

function stringParam(params: Record<string, unknown>, key: string): string | undefined {
  const value = params[key];
  return typeof value === 'string' && value.trim().length > 0 ? value : undefined;
}

/** Formats a backend `TemplateModificationItem` into localized text and a human-readable target label. */
export function formatModificationItem(
  item: TemplateModificationItem,
  t: (key: MessageKey) => string,
): { title: string; targetLabel: string } {
  const params = item.params ?? {};
  const targetLabel =
    stringParam(params, 'cardName') ??
    stringParam(params, 'poolName') ??
    stringParam(params, 'name') ??
    stringParam(params, 'moduleId') ??
    stringParam(params, 'client') ??
    item.targetId;

  const key: MessageKey = KNOWN_MODIFICATION_KEYS.has(item.i18nKey)
    ? (item.i18nKey as MessageKey)
    : 'modifications.unknown';

  const stateLabel =
    params.emojiPrefix === true ? t('common.enabled') : params.emojiPrefix === false ? t('common.disabled') : '';
  const groupModeLabel =
    params.groupMode === 'fallback'
      ? t('communityPlaza.mode.fallback')
      : params.groupMode === 'select'
        ? t('communityPlaza.mode.select')
        : String(params.groupMode ?? '');

  let text = t(key);
  text = text
    .replace('{cardName}', stringParam(params, 'cardName') ?? item.targetId)
    .replace('{poolName}', stringParam(params, 'poolName') ?? item.targetId)
    .replace('{name}', stringParam(params, 'name') ?? item.targetId)
    .replace('{moduleId}', stringParam(params, 'moduleId') ?? item.targetId)
    .replace('{client}', stringParam(params, 'client') ?? item.targetId)
    .replace('{groupMode}', groupModeLabel)
    .replace('{state}', stateLabel)
    .replace('{mode}', String(params.mode ?? ''))
    .replace('{output}', String(params.output ?? ''))
    .replace('{complexity}', String(params.complexity ?? ''))
    .replace('{combineMode}', String(params.combineMode ?? ''));

  return { title: text, targetLabel };
}

export type RebaseDiffSummary = {
  addedCards: string[];
  removedCards: string[];
  modifiedCards: string[];
  reorderedCards: boolean;
  addedPools: string[];
  removedPools: string[];
  addedSlots: string[];
  removedSlots: string[];
  settingChanges: Array<'final' | 'dns' | 'groupMode' | 'complexity' | 'output' | 'modules'>;
  totalChanges: number;
};

/** Summarizes `RebaseDiff` into structured card/pool/slot/setting groups for the sync confirmation dialog. */
export function summarizeRebaseDiff(diff: RebaseDiff): RebaseDiffSummary {
  const addedPools = [...diff.addedPools, ...diff.addedRegionGroups];
  const removedPools = [...diff.removedPools, ...diff.removedRegionGroups];
  const settingChanges: RebaseDiffSummary['settingChanges'] = [];
  if (diff.groupModeChanged) settingChanges.push('groupMode');
  if (diff.finalChanged) settingChanges.push('final');
  if (diff.dnsChanged) settingChanges.push('dns');
  if (diff.modulesChanged) settingChanges.push('modules');
  if (diff.outputChanged) settingChanges.push('output');
  if (diff.complexityChanged) settingChanges.push('complexity');

  const totalChanges =
    diff.addedCards.length +
    diff.removedCards.length +
    diff.modifiedCards.length +
    (diff.reorderedCards ? 1 : 0) +
    addedPools.length +
    removedPools.length +
    diff.addedSlots.length +
    diff.removedSlots.length +
    settingChanges.length;

  return {
    addedCards: diff.addedCards,
    removedCards: diff.removedCards,
    modifiedCards: diff.modifiedCards,
    reorderedCards: diff.reorderedCards,
    addedPools,
    removedPools,
    addedSlots: diff.addedSlots,
    removedSlots: diff.removedSlots,
    settingChanges,
    totalChanges,
  };
}

export const IDENTITY_NEW_GROUP_SENTINEL = '__NEW_GROUP__';

/** Map from `importedCardId` -> `targetCardId` (`null` = keep as new group, `undefined` = undecided). */
export type IdentitySelectionState = Record<string, string | null | undefined>;

export type IdentityResolutionValidation = {
  requiredImportedIds: string[];
  missingImportedIds: string[];
  duplicateTargetIds: string[];
  isComplete: boolean;
  resolutions: CardIdentityResolution[];
};

/**
 * Validates explicit user decisions for C4 `identityConflicts`.
 * Never auto-preselects or infers targets; rejects missing decisions, non-candidate targets,
 * and duplicate non-null targets. Handles legacy/undefined `identityConflicts` gracefully.
 */
export function validateIdentitySelections(
  identityConflicts: readonly CardIdentityConflict[] | undefined,
  selections: IdentitySelectionState,
): IdentityResolutionValidation {
  if (!identityConflicts || identityConflicts.length === 0) {
    return {
      requiredImportedIds: [],
      missingImportedIds: [],
      duplicateTargetIds: [],
      isComplete: true,
      resolutions: [],
    };
  }

  const requiredImportedIds: string[] = [];
  const seenImported = new Set<string>();
  const candidateSetsByImported = new Map<string, Set<string>>();

  for (const conflict of identityConflicts) {
    for (const importedId of conflict.importedCardIds) {
      if (!seenImported.has(importedId)) {
        seenImported.add(importedId);
        requiredImportedIds.push(importedId);
      }
      let candidateSet = candidateSetsByImported.get(importedId);
      if (!candidateSet) {
        candidateSet = new Set<string>();
        candidateSetsByImported.set(importedId, candidateSet);
      }
      for (const candidateId of conflict.candidateCardIds) {
        candidateSet.add(candidateId);
      }
    }
  }

  const missingImportedIds: string[] = [];
  const resolutions: CardIdentityResolution[] = [];
  const targetCounts = new Map<string, number>();

  for (const importedId of requiredImportedIds) {
    const choice = selections[importedId];
    if (choice === undefined) {
      missingImportedIds.push(importedId);
      continue;
    }
    if (choice === null) {
      resolutions.push({ importedCardId: importedId, targetCardId: null });
      continue;
    }
    const allowedCandidates = candidateSetsByImported.get(importedId);
    if (!allowedCandidates || !allowedCandidates.has(choice)) {
      missingImportedIds.push(importedId);
      continue;
    }
    targetCounts.set(choice, (targetCounts.get(choice) ?? 0) + 1);
    resolutions.push({ importedCardId: importedId, targetCardId: choice });
  }

  const duplicateTargetIds: string[] = [];
  for (const [targetId, count] of targetCounts) {
    if (count > 1) {
      duplicateTargetIds.push(targetId);
    }
  }

  return {
    requiredImportedIds,
    missingImportedIds,
    duplicateTargetIds,
    isComplete: missingImportedIds.length === 0 && duplicateTargetIds.length === 0,
    resolutions,
  };
}

/**
 * Builds the `POST /api/templates/:id/sync-upstream` request body, preserving the
 * check-time `expectedUpdatedAt` and attaching `identityResolutions` / `resolutions`
 * only when the corresponding conflicts exist and the user made explicit decisions.
 */
export function buildSyncUpstreamPayload(input: {
  expectedUpdatedAt?: string | null;
  identityConflicts?: readonly CardIdentityConflict[];
  identitySelections: IdentitySelectionState;
  conflicts?: readonly OverlayConflict[];
  overlaySelections?: OverlaySelectionState;
}): {
  expectedUpdatedAt?: string;
  identityResolutions?: CardIdentityResolution[];
  resolutions?: ConflictResolution[];
} {
  const payload: {
    expectedUpdatedAt?: string;
    identityResolutions?: CardIdentityResolution[];
    resolutions?: ConflictResolution[];
  } = {};

  const trimmedUpdatedAt = input.expectedUpdatedAt?.trim();
  if (trimmedUpdatedAt) {
    payload.expectedUpdatedAt = trimmedUpdatedAt;
  }

  const mappedTargetIds = getIdentityMappedTargetIds(input.identityConflicts, input.identitySelections);

  if (input.identityConflicts && input.identityConflicts.length > 0) {
    const validation = validateIdentitySelections(input.identityConflicts, input.identitySelections);
    if (validation.resolutions.length > 0) {
      payload.identityResolutions = validation.resolutions;
    }
  }

  if (input.conflicts && input.conflicts.length > 0 && input.overlaySelections) {
    const overlayValidation = validateOverlayResolutions(input.conflicts, input.overlaySelections, mappedTargetIds);
    if (overlayValidation.resolutions.length > 0) {
      payload.resolutions = overlayValidation.resolutions;
    }
  }

  return payload;
}

export type OverlaySelectionState = Record<number, 'keep' | 'drop' | undefined>;

export type OverlayResolutionValidation = {
  missingOpIndices: number[];
  isComplete: boolean;
  resolutions: ConflictResolution[];
};

export type AvailableOverlayActions = {
  canKeep: boolean;
  /** True when `keep` is unlocked because an identity decision maps a new group back to `conflict.targetId`. */
  keepViaIdentityMap: boolean;
  canDrop: boolean;
  hasRetargetOnly: boolean;
};

/**
 * Returns the set of stored card IDs that the user's current `identitySelections`
 * explicitly map a newly imported group back onto.
 */
export function getIdentityMappedTargetIds(
  identityConflicts: readonly CardIdentityConflict[] | undefined,
  identitySelections: IdentitySelectionState,
): Set<string> {
  const mapped = new Set<string>();
  if (!identityConflicts || identityConflicts.length === 0) return mapped;
  const validation = validateIdentitySelections(identityConflicts, identitySelections);
  for (const res of validation.resolutions) {
    if (res.targetCardId) {
      mapped.add(res.targetCardId);
    }
  }
  return mapped;
}

/**
 * Computes which explicit actions (`keep` / `drop`) are valid for a single overlay conflict.
 * A `TARGET_MISSING` conflict normally only suggests `drop`, but if the user's identity
 * decision explicitly maps an imported group back to `conflict.targetId`, backend remap
 * turns it into `UPSTREAM_MODIFIED` (or resolves it) and accepts an explicit `keep`.
 */
export function getAvailableOverlayActions(
  conflict: OverlayConflict,
  mappedTargetIds: ReadonlySet<string>,
): AvailableOverlayActions {
  const suggestedKeep = conflict.suggestedActions.includes('keep');
  const keepViaIdentityMap =
    !suggestedKeep && conflict.reason === 'TARGET_MISSING' && mappedTargetIds.has(conflict.targetId);
  const canKeep = suggestedKeep || keepViaIdentityMap;
  const canDrop = conflict.suggestedActions.includes('drop');
  const hasRetargetOnly = !canKeep && !canDrop && conflict.suggestedActions.includes('retarget');
  return { canKeep, keepViaIdentityMap, canDrop, hasRetargetOnly };
}

/**
 * Validates explicit user decisions for `OverlayConflict` items.
 * Never auto-preselects; rejects missing decisions and invalid `keep` selections
 * (e.g. when an identity mapping to `conflict.targetId` was later removed).
 */
export function validateOverlayResolutions(
  conflicts: readonly OverlayConflict[] | undefined,
  overlaySelections: OverlaySelectionState,
  mappedTargetIds: ReadonlySet<string> = new Set(),
): OverlayResolutionValidation {
  if (!conflicts || conflicts.length === 0) {
    return {
      missingOpIndices: [],
      isComplete: true,
      resolutions: [],
    };
  }

  const missingOpIndices: number[] = [];
  const resolutions: ConflictResolution[] = [];

  for (const conflict of conflicts) {
    const actions = getAvailableOverlayActions(conflict, mappedTargetIds);
    const choice = overlaySelections[conflict.opIndex];
    if (choice === 'keep' && actions.canKeep) {
      resolutions.push({ opIndex: conflict.opIndex, action: 'keep' });
    } else if (choice === 'drop' && actions.canDrop) {
      resolutions.push({ opIndex: conflict.opIndex, action: 'drop' });
    } else {
      missingOpIndices.push(conflict.opIndex);
    }
  }

  return {
    missingOpIndices,
    isComplete: missingOpIndices.length === 0,
    resolutions,
  };
}

/**
 * Determines whether the sync confirmation button can be enabled.
 * Both `identityConflicts` and `conflicts` require explicit user decisions;
 * legacy reports without `identityConflicts` or with undecided conflicts stay blocked.
 */
export function canConfirmUpstreamSync(input: {
  readOnly: boolean;
  hasUnsavedChanges: boolean;
  isPending: boolean;
  pendingUpdate: {
    conflicts: readonly OverlayConflict[];
    hasConflicts: boolean;
    identityConflicts?: readonly CardIdentityConflict[];
  } | null;
  identityValidation: IdentityResolutionValidation;
  overlayValidation: OverlayResolutionValidation;
}): boolean {
  if (input.readOnly || input.hasUnsavedChanges || input.isPending || !input.pendingUpdate) {
    return false;
  }
  if (!input.identityValidation.isComplete) {
    return false;
  }
  if (!input.overlayValidation.isComplete) {
    return false;
  }
  const hasKnownConflicts =
    input.pendingUpdate.conflicts.length > 0 || (input.pendingUpdate.identityConflicts?.length ?? 0) > 0;
  if (input.pendingUpdate.hasConflicts && !hasKnownConflicts) {
    return false;
  }
  return true;
}

/**
 * Resolves a human-readable label and internal ID for an ambiguous imported card
 * without ever exposing query strings or source URLs.
 */
export function resolveImportedCardDisplay(
  importedCardId: string,
  conflictOriginalName: string,
  importedCards?: readonly AppCard[],
): { displayName: string; cardId: string } {
  const matched = importedCards?.find((card) => card.id === importedCardId);
  const displayName =
    matched?.name?.trim() ||
    matched?.sourceIdentity?.originalName?.trim() ||
    conflictOriginalName.trim() ||
    importedCardId;
  return { displayName, cardId: importedCardId };
}

/**
 * Resolves a human-readable label and internal ID for a candidate stored card
 * in `template.baseBody.embeddedCards`.
 */
export function resolveCandidateCardDisplay(
  candidateCardId: string,
  storedCards?: readonly AppCard[],
): { displayName: string; cardId: string } {
  const matched = storedCards?.find((card) => card.id === candidateCardId);
  const displayName = matched?.name?.trim() || matched?.sourceIdentity?.originalName?.trim() || candidateCardId;
  return { displayName, cardId: candidateCardId };
}
