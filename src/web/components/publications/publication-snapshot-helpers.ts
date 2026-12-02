import type { PublicationWithLinks } from '../../../server/routes/publications';
import type { SnapshotSummary } from '../../../shared/schemas/snapshot';
import type { MessageKey } from '../../i18n';
import {
  formatSnapshotTimestamp,
  localizeSnapshotSummary,
  snapshotFieldLabelKey,
  snapshotReasonLabelKey,
} from '../history/history-view';

export const SNAP_VALUE_PREFIX = 'snap:';
export const LEGACY_VALUE_PREFIX = 'legacy:';

export type PublicationPinSource = Pick<PublicationWithLinks, 'templateId' | 'pinnedSnapshotId' | 'pinnedVersion'>;

export type PublicationPinPayload = {
  pinnedSnapshotId?: string | null;
  pinnedVersion?: number | null;
};

export type PublicationPinResolution =
  { ok: true; payload: PublicationPinPayload } | { ok: false; errorKey: MessageKey };

export function encodeSnapshotPinValue(snapshotId: string): string {
  return `${SNAP_VALUE_PREFIX}${snapshotId}`;
}

export function encodeLegacyPinValue(version: number): string {
  return `${LEGACY_VALUE_PREFIX}${version}`;
}

export function initialPinnedSelectValue(
  mode: 'create' | 'edit',
  initial?: Pick<PublicationWithLinks, 'pinnedSnapshotId' | 'pinnedVersion'> | null,
): string {
  if (mode !== 'edit' || !initial) return '';
  if (initial.pinnedSnapshotId) return encodeSnapshotPinValue(initial.pinnedSnapshotId);
  if (initial.pinnedVersion) return encodeLegacyPinValue(initial.pinnedVersion);
  return '';
}

export function formatSnapshotSummaryText(
  snapshot: Pick<SnapshotSummary, 'summary' | 'reason'>,
  t: (key: MessageKey) => string,
): string {
  const localized = localizeSnapshotSummary(snapshot.summary);
  if (localized.kind === 'key') return t(localized.key);
  if (localized.kind === 'changed') {
    const fields = localized.fields.map((field) => t(snapshotFieldLabelKey(field))).join('、');
    return t('history.summary.changed').replace('{count}', localized.count).replace('{fields}', fields);
  }
  if (localized.kind === 'restored') {
    return t('history.summary.restoredFrom').replace('{time}', localized.time);
  }
  if (localized.kind === 'sync') {
    return t(localized.key).replace('{name}', localized.name);
  }
  return localized.text || t(snapshotReasonLabelKey(snapshot.reason));
}

export function formatSnapshotOptionLabel(snapshot: SnapshotSummary, t: (key: MessageKey) => string): string {
  const time = formatSnapshotTimestamp(snapshot.createdAt) ?? snapshot.createdAt;
  const summary = formatSnapshotSummaryText(snapshot, t);
  const parts = [time, summary];
  if (snapshot.pinned) {
    parts.push(t('publications.snapshotPinnedTag'));
  }
  return parts.join(' · ');
}

export function resolvePublicationPinPayload(params: {
  mode: 'create' | 'edit';
  templateId: string;
  selectedValue: string;
  initial?: PublicationPinSource | null;
  availableSnapshotIds?: ReadonlySet<string> | readonly string[];
}): PublicationPinResolution {
  const templateId = params.templateId.trim();
  const val = params.selectedValue;
  const initial = params.initial;
  const hasInitialPin = Boolean(
    params.mode === 'edit' && initial && (initial.pinnedSnapshotId || initial.pinnedVersion),
  );
  const templateChanged = Boolean(params.mode === 'edit' && initial && templateId !== initial.templateId);
  const keepVal = initialPinnedSelectValue(params.mode, initial);

  if (params.mode === 'edit' && !templateChanged && keepVal && val === keepVal) {
    return { ok: true, payload: { pinnedSnapshotId: undefined, pinnedVersion: undefined } };
  }

  if (!val) {
    return {
      ok: true,
      payload: hasInitialPin
        ? { pinnedSnapshotId: null, pinnedVersion: null }
        : { pinnedSnapshotId: undefined, pinnedVersion: undefined },
    };
  }

  const availableSet = params.availableSnapshotIds
    ? params.availableSnapshotIds instanceof Set
      ? params.availableSnapshotIds
      : new Set(params.availableSnapshotIds)
    : undefined;

  if (val.startsWith(SNAP_VALUE_PREFIX)) {
    const snapId = val.slice(SNAP_VALUE_PREFIX.length).trim();
    if (!snapId) {
      return { ok: false, errorKey: 'publications.validationSnapshotInvalid' };
    }
    if (templateChanged && snapId === initial?.pinnedSnapshotId) {
      return { ok: false, errorKey: 'publications.validationSnapshotInvalid' };
    }
    if (availableSet && !availableSet.has(snapId)) {
      return { ok: false, errorKey: 'publications.validationSnapshotMissing' };
    }
    return {
      ok: true,
      payload: {
        pinnedSnapshotId: snapId,
        pinnedVersion: params.mode === 'edit' ? null : undefined,
      },
    };
  }

  return { ok: false, errorKey: 'publications.validationSnapshotInvalid' };
}
