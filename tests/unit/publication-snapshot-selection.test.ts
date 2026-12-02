import { describe, expect, it } from 'vitest';
import { encodeStructuredSummary, formatSnapshotSummary } from '../../src/domain/snapshots/summary';
import type { SnapshotSummary } from '../../src/shared/schemas/snapshot';
import {
  encodeLegacyPinValue,
  encodeSnapshotPinValue,
  formatSnapshotOptionLabel,
  initialPinnedSelectValue,
  resolvePublicationPinPayload,
} from '../../src/web/components/publications/publication-snapshot-helpers';
import type { MessageKey } from '../../src/web/i18n';
import { zhCNPages } from '../../src/web/i18n/zh-CN.pages';

const t = (key: MessageKey) => (zhCNPages as Record<string, string>)[key] ?? key;

describe('AGY-C4-D03 publication snapshot selection helpers', () => {
  it('computes initial select values for create, snapshot pin, legacy numeric pin, and live', () => {
    expect(initialPinnedSelectValue('create', null)).toBe('');
    expect(initialPinnedSelectValue('create', { pinnedSnapshotId: 'snap-1', pinnedVersion: 2 })).toBe('');
    expect(initialPinnedSelectValue('edit', { pinnedSnapshotId: 'snap-1', pinnedVersion: undefined })).toBe(
      'snap:snap-1',
    );
    expect(initialPinnedSelectValue('edit', { pinnedSnapshotId: undefined, pinnedVersion: 3 })).toBe('legacy:3');
    expect(initialPinnedSelectValue('edit', { pinnedSnapshotId: undefined, pinnedVersion: undefined })).toBe('');
  });

  it('formats snapshot labels with timestamp, localized summary, and pinned badge without internal version numbers', () => {
    const pinnedSnap: SnapshotSummary = {
      id: 'snap-1',
      kind: 'template',
      objectId: 'tpl-1',
      createdAt: '2026-12-03T06:30:00.000Z',
      reason: 'save',
      summary: '初始创建',
      pinned: true,
    };
    const label = formatSnapshotOptionLabel(pinnedSnap, t);
    expect(label).toContain('初始创建');
    expect(label).toContain('已固定');
    expect(label).not.toMatch(/\bv\d+\b/i);

    const structuredSummary = formatSnapshotSummary(
      encodeStructuredSummary({ key: 'changedFields', fields: ['final'] }),
      'zh-CN',
    );
    const unpinnedSnap: SnapshotSummary = {
      id: 'snap-2',
      kind: 'template',
      objectId: 'tpl-1',
      createdAt: '2026-12-03T07:00:00.000Z',
      reason: 'save',
      summary: structuredSummary,
      pinned: false,
    };
    const label2 = formatSnapshotOptionLabel(unpinnedSnap, t);
    expect(label2).toContain(t('history.field.final'));
    expect(label2).not.toContain('已固定');
  });

  it('produces create payloads with pinnedSnapshotId only (no pinnedVersion) or live', () => {
    expect(
      resolvePublicationPinPayload({
        mode: 'create',
        templateId: 'tpl-1',
        selectedValue: encodeSnapshotPinValue('snap-1'),
        availableSnapshotIds: ['snap-1', 'snap-2'],
      }),
    ).toEqual({ ok: true, payload: { pinnedSnapshotId: 'snap-1', pinnedVersion: undefined } });

    expect(
      resolvePublicationPinPayload({
        mode: 'create',
        templateId: 'tpl-1',
        selectedValue: '',
        availableSnapshotIds: ['snap-1'],
      }),
    ).toEqual({ ok: true, payload: { pinnedSnapshotId: undefined, pinnedVersion: undefined } });
  });

  it('rejects missing or deleted newly-selected snapshot instead of silently falling back to live', () => {
    expect(
      resolvePublicationPinPayload({
        mode: 'create',
        templateId: 't',
        selectedValue: 'snap:deleted-after-selection',
        availableSnapshotIds: [],
      }),
    ).toEqual({ ok: false, errorKey: 'publications.validationSnapshotMissing' });

    expect(
      resolvePublicationPinPayload({
        mode: 'edit',
        templateId: 't',
        selectedValue: 'snap:deleted-after-selection',
        initial: { templateId: 't', pinnedSnapshotId: 'snap-old', pinnedVersion: undefined },
        availableSnapshotIds: ['snap-old'],
      }),
    ).toEqual({ ok: false, errorKey: 'publications.validationSnapshotMissing' });
  });

  it('preserves existing snapshot or legacy numeric pin in edit mode even when snapshot list is unavailable', () => {
    expect(
      resolvePublicationPinPayload({
        mode: 'edit',
        templateId: 'tpl-1',
        selectedValue: encodeSnapshotPinValue('snap-pruned'),
        initial: { templateId: 'tpl-1', pinnedSnapshotId: 'snap-pruned', pinnedVersion: undefined },
        availableSnapshotIds: undefined,
      }),
    ).toEqual({ ok: true, payload: { pinnedSnapshotId: undefined, pinnedVersion: undefined } });

    expect(
      resolvePublicationPinPayload({
        mode: 'edit',
        templateId: 'tpl-1',
        selectedValue: encodeSnapshotPinValue('snap-pruned'),
        initial: { templateId: 'tpl-1', pinnedSnapshotId: 'snap-pruned', pinnedVersion: undefined },
        availableSnapshotIds: ['snap-other'],
      }),
    ).toEqual({ ok: true, payload: { pinnedSnapshotId: undefined, pinnedVersion: undefined } });

    expect(
      resolvePublicationPinPayload({
        mode: 'edit',
        templateId: 'tpl-1',
        selectedValue: encodeLegacyPinValue(1),
        initial: { templateId: 'tpl-1', pinnedSnapshotId: undefined, pinnedVersion: 1 },
        availableSnapshotIds: ['snap-1'],
      }),
    ).toEqual({ ok: true, payload: { pinnedSnapshotId: undefined, pinnedVersion: undefined } });
  });

  it('clears legacy pinnedVersion when switching to a snapshot and explicitly nulls both fields when cancelling pin', () => {
    expect(
      resolvePublicationPinPayload({
        mode: 'edit',
        templateId: 'tpl-1',
        selectedValue: encodeSnapshotPinValue('snap-2'),
        initial: { templateId: 'tpl-1', pinnedSnapshotId: undefined, pinnedVersion: 1 },
        availableSnapshotIds: ['snap-2'],
      }),
    ).toEqual({ ok: true, payload: { pinnedSnapshotId: 'snap-2', pinnedVersion: null } });

    expect(
      resolvePublicationPinPayload({
        mode: 'edit',
        templateId: 'tpl-1',
        selectedValue: '',
        initial: { templateId: 'tpl-1', pinnedSnapshotId: 'snap-1', pinnedVersion: undefined },
        availableSnapshotIds: ['snap-1'],
      }),
    ).toEqual({ ok: true, payload: { pinnedSnapshotId: null, pinnedVersion: null } });

    expect(
      resolvePublicationPinPayload({
        mode: 'edit',
        templateId: 'tpl-1',
        selectedValue: '',
        initial: { templateId: 'tpl-1', pinnedSnapshotId: undefined, pinnedVersion: 2 },
        availableSnapshotIds: [],
      }),
    ).toEqual({ ok: true, payload: { pinnedSnapshotId: null, pinnedVersion: null } });
  });

  it('rejects stale cross-template pins when switching templates and allows valid new-template snapshots', () => {
    expect(
      resolvePublicationPinPayload({
        mode: 'edit',
        templateId: 'tpl-2',
        selectedValue: encodeSnapshotPinValue('snap-from-tpl-1'),
        initial: { templateId: 'tpl-1', pinnedSnapshotId: 'snap-from-tpl-1', pinnedVersion: undefined },
        availableSnapshotIds: ['snap-from-tpl-2'],
      }),
    ).toEqual({ ok: false, errorKey: 'publications.validationSnapshotInvalid' });

    expect(
      resolvePublicationPinPayload({
        mode: 'edit',
        templateId: 'tpl-2',
        selectedValue: encodeLegacyPinValue(1),
        initial: { templateId: 'tpl-1', pinnedSnapshotId: undefined, pinnedVersion: 1 },
        availableSnapshotIds: ['snap-from-tpl-2'],
      }),
    ).toEqual({ ok: false, errorKey: 'publications.validationSnapshotInvalid' });

    expect(
      resolvePublicationPinPayload({
        mode: 'edit',
        templateId: 'tpl-2',
        selectedValue: encodeSnapshotPinValue('snap-from-tpl-2'),
        initial: { templateId: 'tpl-1', pinnedSnapshotId: 'snap-from-tpl-1', pinnedVersion: undefined },
        availableSnapshotIds: ['snap-from-tpl-2'],
      }),
    ).toEqual({ ok: true, payload: { pinnedSnapshotId: 'snap-from-tpl-2', pinnedVersion: null } });
  });
});
