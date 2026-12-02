import { describe, expect, it } from 'vitest';
import type { TemplateModificationItem } from '../../src/application/templates/community';
import type { RebaseDiff } from '../../src/domain/templates';
import type { TemplateOverlay } from '../../src/shared/schemas/template';
import {
  areModificationsInSyncWithOverlay,
  buildEmojiPrefixOverlay,
  createModificationRevertTarget,
  doesOverlayMatchModificationItem,
  extractOverlayOpTargetId,
  formatModificationItem,
  resolveUpstreamErrorDisplay,
  safeExternalRepoUrl,
  summarizeRebaseDiff,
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
});
