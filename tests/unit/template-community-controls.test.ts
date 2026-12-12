import { describe, expect, it } from 'vitest';
import type { TemplateModificationItem } from '../../src/application/templates/community';
import type { AppCard, CardIdentityConflict, OverlayConflict, RebaseDiff } from '../../src/domain/templates';
import type { TemplateOverlay } from '../../src/shared/schemas/template';
import {
  areModificationsInSyncWithOverlay,
  buildEmojiPrefixOverlay,
  buildSyncUpstreamPayload,
  canConfirmUpstreamSync,
  createModificationRevertTarget,
  doesOverlayMatchModificationItem,
  extractOverlayOpTargetId,
  formatModificationItem,
  getAvailableOverlayActions,
  getIdentityMappedTargetIds,
  resolveCandidateCardDisplay,
  resolveImportedCardDisplay,
  resolveUpstreamErrorDisplay,
  safeExternalRepoUrl,
  summarizeRebaseDiff,
  validateIdentitySelections,
  validateOverlayResolutions,
  verifyModificationTarget,
} from '../../src/web/components/templates/template-community-helpers';
import { en } from '../../src/web/i18n/en';
import type { MessageKey } from '../../src/web/i18n/zh-CN';

const tEn = (key: MessageKey): string => en[key] ?? key;

describe('template-community-helpers (C3b1)', () => {
  describe('safeExternalRepoUrl', () => {
    it('accepts clean https/http URLs and strips credentials or token query params', () => {
      expect(safeExternalRepoUrl('https://github.com/ACL4SSR/ACL4SSR')).toBe('https://github.com/ACL4SSR/ACL4SSR');
      expect(safeExternalRepoUrl('https://user:secret@github.com/org/repo?token=ghp_123&tab=readme')).toBe(
        'https://github.com/org/repo?tab=readme',
      );
      expect(safeExternalRepoUrl('javascript:alert(1)')).toBeNull();
      expect(safeExternalRepoUrl('not-a-url')).toBeNull();
      expect(safeExternalRepoUrl(undefined)).toBeNull();
    });
  });

  describe('resolveUpstreamErrorDisplay', () => {
    it('maps structured error codes to i18n keys without exposing URLs', () => {
      expect(resolveUpstreamErrorDisplay('UPSTREAM_FAILED')).toEqual({
        key: 'templateUpstream.error.fetchFailed',
      });
      expect(resolveUpstreamErrorDisplay('UPSTREAM_PARSE_FAILED')).toEqual({
        key: 'templateUpstream.error.parseFailed',
      });
      expect(resolveUpstreamErrorDisplay('UPSTREAM_HTTP_404')).toEqual({
        key: 'templateUpstream.error.httpStatus',
        status: '404',
      });
      expect(resolveUpstreamErrorDisplay('RATE_LIMITED')).toEqual({
        key: 'error.RATE_LIMITED',
      });
      expect(resolveUpstreamErrorDisplay('SOMETHING_ELSE')).toEqual({
        key: 'templateUpstream.error.unknown',
      });
    });
  });

  describe('buildEmojiPrefixOverlay', () => {
    it('appends setEmojiPrefix and compacts prior setEmojiPrefix ops without mutating input', () => {
      const initial: TemplateOverlay = [
        { op: 'setCardEnabled', cardId: 'tpl:ai', enabled: false },
        { op: 'setEmojiPrefix', emojiPrefix: true },
      ];
      const next = buildEmojiPrefixOverlay(initial, false);

      expect(initial).toHaveLength(2);
      expect(initial[1]).toEqual({ op: 'setEmojiPrefix', emojiPrefix: true });
      expect(next).toEqual([
        { op: 'setCardEnabled', cardId: 'tpl:ai', enabled: false },
        { op: 'setEmojiPrefix', emojiPrefix: false },
      ]);
    });
  });

  describe('modification identity verification', () => {
    it('detects index shift or op mismatch before DELETE', () => {
      const overlay: TemplateOverlay = [
        { op: 'setCardEnabled', cardId: 'tpl:games', enabled: false },
        { op: 'setEmojiPrefix', emojiPrefix: false },
      ];
      const target = createModificationRevertTarget(
        { opIndex: 1, op: 'setEmojiPrefix', targetId: 'emojiPrefix' },
        overlay,
      );

      expect(verifyModificationTarget(overlay, target)).toBe(true);

      // Simulate another tab removing index 0 so index 1 is now gone
      const shiftedOverlay: TemplateOverlay = [{ op: 'setEmojiPrefix', emojiPrefix: false }];
      expect(verifyModificationTarget(shiftedOverlay, target)).toBe(false);

      // Simulate index 1 replaced by a different card op
      const replacedOverlay: TemplateOverlay = [
        { op: 'setCardEnabled', cardId: 'tpl:games', enabled: false },
        { op: 'setCardEnabled', cardId: 'tpl:ai', enabled: false },
      ];
      expect(verifyModificationTarget(replacedOverlay, target)).toBe(false);
    });

    it('fails closed when /modifications targetId disagrees with detail overlay[opIndex] (reproduced bug)', () => {
      const overlay: TemplateOverlay = [{ op: 'setCardEnabled', cardId: 'B', enabled: false }];
      const staleModItem = { opIndex: 0, op: 'setCardEnabled' as const, targetId: 'A' };

      expect(doesOverlayMatchModificationItem(staleModItem, overlay)).toBe(false);
      expect(areModificationsInSyncWithOverlay([staleModItem], overlay)).toBe(false);
      expect(createModificationRevertTarget(staleModItem, overlay)).toBeNull();

      // Even if a target for A was captured earlier, verifying against B's overlay must return false
      const capturedA = createModificationRevertTarget(staleModItem, [
        { op: 'setCardEnabled', cardId: 'A', enabled: false },
      ]);
      expect(capturedA).not.toBeNull();
      expect(verifyModificationTarget(overlay, capturedA!)).toBe(false);
    });

    it('extracts canonical targetId across card, pool, slot, module, client, and scalar ops', () => {
      expect(extractOverlayOpTargetId({ op: 'setCardEnabled', cardId: 'c1', enabled: true })).toBe('c1');
      expect(extractOverlayOpTargetId({ op: 'removePool', poolId: 'p1' })).toBe('p1');
      expect(extractOverlayOpTargetId({ op: 'removeSlot', slotId: 's1' })).toBe('s1');
      expect(extractOverlayOpTargetId({ op: 'setModule', moduleId: 'm1', enabled: true })).toBe('m1');
      expect(extractOverlayOpTargetId({ op: 'setPatch', client: 'mihomo', patch: 'x' })).toBe('mihomo');
      expect(extractOverlayOpTargetId({ op: 'setEmojiPrefix', emojiPrefix: true })).toBe('emojiPrefix');
    });
  });

  describe('formatModificationItem', () => {
    it('renders human-readable target name and i18n description', () => {
      const item: TemplateModificationItem = {
        opIndex: 0,
        op: 'setCardEnabled',
        kind: 'card',
        targetId: 'tpl:streaming',
        i18nKey: 'modifications.cardDisabled',
        params: { cardId: 'tpl:streaming', cardName: 'Streaming Media', enabled: false },
      };
      const formatted = formatModificationItem(item, tEn);
      expect(formatted.targetLabel).toBe('Streaming Media');
      expect(formatted.title).toBe('Disabled policy group "Streaming Media"');
    });
  });

  describe('summarizeRebaseDiff', () => {
    it('summarizes added/removed/modified cards, pools, slots, and global settings', () => {
      const diff: RebaseDiff = {
        addedCards: ['tpl:deepseek'],
        removedCards: ['tpl:legacy'],
        reorderedCards: true,
        modifiedCards: ['tpl:ai'],
        addedRegionGroups: ['rg-tw'],
        removedRegionGroups: [],
        addedPools: ['pool-sg'],
        removedPools: ['pool-old'],
        addedSlots: ['slot-2'],
        removedSlots: [],
        finalChanged: true,
        dnsChanged: false,
        groupModeChanged: false,
        complexityChanged: false,
        outputChanged: false,
        modulesChanged: true,
      };

      const summary = summarizeRebaseDiff(diff);
      expect(summary.addedCards).toEqual(['tpl:deepseek']);
      expect(summary.removedCards).toEqual(['tpl:legacy']);
      expect(summary.modifiedCards).toEqual(['tpl:ai']);
      expect(summary.addedPools).toEqual(['pool-sg', 'rg-tw']);
      expect(summary.removedPools).toEqual(['pool-old']);
      expect(summary.addedSlots).toEqual(['slot-2']);
      expect(summary.settingChanges).toEqual(['final', 'modules']);
      expect(summary.totalChanges).toBe(10);
    });
  });

  describe('C4 identity conflict helpers', () => {
    const conflicts: CardIdentityConflict[] = [
      {
        reason: 'ambiguous-duplicate-name',
        originalName: '🚀 节点选择',
        importedCardIds: ['imp-1', 'imp-2'],
        candidateCardIds: ['stored-a', 'stored-b'],
      },
    ];

    const emptyOverlayValidation = validateOverlayResolutions([], {});

    it('blocks submission when any importedCardId is missing a selection', () => {
      const validation = validateIdentitySelections(conflicts, { 'imp-1': 'stored-a' });
      expect(validation.isComplete).toBe(false);
      expect(validation.missingImportedIds).toEqual(['imp-2']);
      expect(validation.duplicateTargetIds).toEqual([]);
      expect(
        canConfirmUpstreamSync({
          readOnly: false,
          hasUnsavedChanges: false,
          isPending: false,
          pendingUpdate: { conflicts: [], hasConflicts: true, identityConflicts: conflicts },
          identityValidation: validation,
          overlayValidation: emptyOverlayValidation,
        }),
      ).toBe(false);
    });

    it('blocks submission when two imported groups target the same stored card', () => {
      const validation = validateIdentitySelections(conflicts, {
        'imp-1': 'stored-a',
        'imp-2': 'stored-a',
      });
      expect(validation.isComplete).toBe(false);
      expect(validation.missingImportedIds).toEqual([]);
      expect(validation.duplicateTargetIds).toEqual(['stored-a']);
      expect(
        canConfirmUpstreamSync({
          readOnly: false,
          hasUnsavedChanges: false,
          isPending: false,
          pendingUpdate: { conflicts: [], hasConflicts: true, identityConflicts: conflicts },
          identityValidation: validation,
          overlayValidation: emptyOverlayValidation,
        }),
      ).toBe(false);
    });

    it('allows submission when all importedCardIds have distinct targets or null (new group), preserving check-time expectedUpdatedAt', () => {
      const validation = validateIdentitySelections(conflicts, {
        'imp-1': 'stored-a',
        'imp-2': null,
      });
      expect(validation.isComplete).toBe(true);
      expect(validation.resolutions).toEqual([
        { importedCardId: 'imp-1', targetCardId: 'stored-a' },
        { importedCardId: 'imp-2', targetCardId: null },
      ]);

      expect(
        canConfirmUpstreamSync({
          readOnly: false,
          hasUnsavedChanges: false,
          isPending: false,
          pendingUpdate: { conflicts: [], hasConflicts: true, identityConflicts: conflicts },
          identityValidation: validation,
          overlayValidation: emptyOverlayValidation,
        }),
      ).toBe(true);

      const payload = buildSyncUpstreamPayload({
        expectedUpdatedAt: '2026-12-01T10:00:00.000Z',
        identityConflicts: conflicts,
        identitySelections: { 'imp-1': 'stored-a', 'imp-2': null },
      });
      expect(payload).toEqual({
        expectedUpdatedAt: '2026-12-01T10:00:00.000Z',
        identityResolutions: [
          { importedCardId: 'imp-1', targetCardId: 'stored-a' },
          { importedCardId: 'imp-2', targetCardId: null },
        ],
      });

      // Multiple groups kept as new (null) are allowed without duplicate error
      const allNewValidation = validateIdentitySelections(conflicts, {
        'imp-1': null,
        'imp-2': null,
      });
      expect(allNewValidation.isComplete).toBe(true);
      expect(allNewValidation.duplicateTargetIds).toEqual([]);
    });

    it('keeps sync blocked when overlay conflicts remain undecided even after identity conflicts are resolved', () => {
      const validation = validateIdentitySelections(conflicts, {
        'imp-1': 'stored-a',
        'imp-2': 'stored-b',
      });
      const targetMissingConflict: OverlayConflict = {
        opIndex: 0,
        op: { op: 'setCardEnabled', cardId: 'stored-a', enabled: false },
        reason: 'TARGET_MISSING',
        targetId: 'stored-a',
        message: 'missing',
        suggestedActions: ['drop'],
      };
      const undecidedOverlay = validateOverlayResolutions([targetMissingConflict], {});
      expect(validation.isComplete).toBe(true);
      expect(undecidedOverlay.isComplete).toBe(false);
      expect(
        canConfirmUpstreamSync({
          readOnly: false,
          hasUnsavedChanges: false,
          isPending: false,
          pendingUpdate: {
            conflicts: [targetMissingConflict],
            hasConflicts: true,
            identityConflicts: conflicts,
          },
          identityValidation: validation,
          overlayValidation: undecidedOverlay,
        }),
      ).toBe(false);
    });

    it('unlocks mapped keep for TARGET_MISSING when identity maps back to conflict.targetId and submits both resolutions', () => {
      const renameConflict: CardIdentityConflict[] = [
        {
          reason: 'ambiguous-rename',
          originalName: 'AI 服务',
          importedCardIds: ['imp-ai-renamed'],
          candidateCardIds: ['stored-ai'],
        },
      ];
      const overlayConflict: OverlayConflict = {
        opIndex: 0,
        op: { op: 'setCardEnabled', cardId: 'stored-ai', enabled: false },
        reason: 'TARGET_MISSING',
        targetId: 'stored-ai',
        message: '策略组 stored-ai 在上游未匹配',
        suggestedActions: ['drop'],
      };

      // Without identity mapping, keep is not available
      expect(getAvailableOverlayActions(overlayConflict, new Set())).toEqual({
        canKeep: false,
        keepViaIdentityMap: false,
        canDrop: true,
        hasRetargetOnly: false,
      });
      expect(validateOverlayResolutions([overlayConflict], { 0: 'keep' }, new Set()).isComplete).toBe(false);

      // With identity mapping back to stored-ai, keep (mapped) is unlocked
      const identitySelections = { 'imp-ai-renamed': 'stored-ai' };
      const mappedTargets = getIdentityMappedTargetIds(renameConflict, identitySelections);
      expect(getAvailableOverlayActions(overlayConflict, mappedTargets)).toEqual({
        canKeep: true,
        keepViaIdentityMap: true,
        canDrop: true,
        hasRetargetOnly: false,
      });

      const identityValidation = validateIdentitySelections(renameConflict, identitySelections);
      const overlayValidation = validateOverlayResolutions([overlayConflict], { 0: 'keep' }, mappedTargets);
      expect(overlayValidation.isComplete).toBe(true);
      expect(
        canConfirmUpstreamSync({
          readOnly: false,
          hasUnsavedChanges: false,
          isPending: false,
          pendingUpdate: {
            conflicts: [overlayConflict],
            hasConflicts: true,
            identityConflicts: renameConflict,
          },
          identityValidation,
          overlayValidation,
        }),
      ).toBe(true);

      expect(
        buildSyncUpstreamPayload({
          expectedUpdatedAt: '2026-12-01T10:05:00.000Z',
          identityConflicts: renameConflict,
          identitySelections,
          conflicts: [overlayConflict],
          overlaySelections: { 0: 'keep' },
        }),
      ).toEqual({
        expectedUpdatedAt: '2026-12-01T10:05:00.000Z',
        identityResolutions: [{ importedCardId: 'imp-ai-renamed', targetCardId: 'stored-ai' }],
        resolutions: [{ opIndex: 0, action: 'keep' }],
      });

      // If identity selection switches to null ("new group"), keep is no longer valid
      const unmappedTargets = getIdentityMappedTargetIds(renameConflict, { 'imp-ai-renamed': null });
      expect(validateOverlayResolutions([overlayConflict], { 0: 'keep' }, unmappedTargets).isComplete).toBe(false);
    });

    it('handles legacy check-upstream reports without identityConflicts field', () => {
      const validation = validateIdentitySelections(undefined, {});
      expect(validation.isComplete).toBe(true);
      expect(validation.resolutions).toEqual([]);

      const payload = buildSyncUpstreamPayload({
        expectedUpdatedAt: '2026-12-01T10:00:00.000Z',
        identityConflicts: undefined,
        identitySelections: {},
      });
      expect(payload).toEqual({ expectedUpdatedAt: '2026-12-01T10:00:00.000Z' });
      expect(payload).not.toHaveProperty('identityResolutions');

      expect(
        canConfirmUpstreamSync({
          readOnly: false,
          hasUnsavedChanges: false,
          isPending: false,
          pendingUpdate: { conflicts: [], hasConflicts: false },
          identityValidation: validation,
          overlayValidation: emptyOverlayValidation,
        }),
      ).toBe(true);

      expect(
        canConfirmUpstreamSync({
          readOnly: false,
          hasUnsavedChanges: false,
          isPending: false,
          pendingUpdate: { conflicts: [], hasConflicts: true },
          identityValidation: validation,
          overlayValidation: emptyOverlayValidation,
        }),
      ).toBe(false);
    });

    it('formats imported and candidate card labels using name and internal ID without exposing URLs', () => {
      const cards: AppCard[] = [
        {
          id: 'stored-a',
          name: '🚀 节点选择 (本地)',
          category: 'base',
          stage: 'app',
          type: 'select',
          origin: 'user',
          group: { candidates: [{ kind: 'builtin', id: 'DIRECT' }] },
          matchers: [],
        },
      ];
      expect(resolveImportedCardDisplay('imp-1', '🚀 节点选择', cards)).toEqual({
        displayName: '🚀 节点选择',
        cardId: 'imp-1',
      });
      expect(resolveCandidateCardDisplay('stored-a', cards)).toEqual({
        displayName: '🚀 节点选择 (本地)',
        cardId: 'stored-a',
      });
    });
  });
});
