import { createRepositories } from '../../data/repositories';
import { id } from '../../domain/rules/slug';
import {
  encodeStructuredSummary,
  formatSnapshotSummary,
  planSnapshotPrune,
  type SnapshotLocale,
  type StructuredSnapshotSummary,
} from '../../domain/snapshots';
import { AppError } from '../../shared/errors';
import type { SnapshotKind, SnapshotReason, SnapshotRecord } from '../../shared/schemas/snapshot';
import type { Env } from '../../types';
import { now } from '../rulesets';

export type RecordSnapshotInput = {
  kind: SnapshotKind;
  objectId: string;
  reason: SnapshotReason;
  body: unknown;
  summary?: string | StructuredSnapshotSummary;
  createdAt?: string;
  pinned?: boolean;
  pruneNow?: Date | string | number;
  locale?: SnapshotLocale;
};

export function serializeSnapshotBody(body: unknown): string {
  return typeof body === 'string' ? body : JSON.stringify(body ?? {});
}

export function serializeSnapshotSummary(summary?: string | StructuredSnapshotSummary): string {
  if (!summary) return '';
  if (typeof summary === 'string') return summary;
  return encodeStructuredSummary(summary);
}

/**
 * Runs `planSnapshotPrune` for `(kind, objectId)` and deletes pruned rows.
 * Invoked after every snapshot write so per-object retention limits stay enforced.
 */
export async function pruneSnapshotsForObject(
  env: Env,
  kind: SnapshotKind,
  objectId: string,
  referenceNow: Date | string | number = now(),
): Promise<string[]> {
  const repos = createRepositories(env.DB);
  const [list, protectedIds] = await Promise.all([
    repos.snapshots.listForPrune(kind, objectId),
    kind === 'template' ? repos.publications.listPinnedSnapshotIds(objectId) : Promise.resolve([]),
  ]);
  const { deleteIds } = planSnapshotPrune(list, referenceNow, protectedIds);
  if (deleteIds.length > 0) {
    await repos.snapshots.deleteByIds(deleteIds);
  }
  return deleteIds;
}

export async function recordSnapshot(env: Env, input: RecordSnapshotInput): Promise<SnapshotRecord> {
  const repos = createRepositories(env.DB);
  const snapshotId = id('snap');
  const createdAt = input.createdAt ?? now();
  const bodyJson = serializeSnapshotBody(input.body);
  const summary = serializeSnapshotSummary(input.summary);
  const pinned = input.pinned ? 1 : 0;

  await repos.snapshots.insert({
    id: snapshotId,
    kind: input.kind,
    objectId: input.objectId,
    createdAt,
    reason: input.reason,
    summary,
    body: bodyJson,
    pinned,
  });

  await pruneSnapshotsForObject(env, input.kind, input.objectId, input.pruneNow ?? createdAt);

  const created = await repos.snapshots.findById(snapshotId);
  if (!created) {
    throw new AppError('INTERNAL', '写入快照后未能从数据库读取该快照记录。', {
      snapshotId,
      kind: input.kind,
      objectId: input.objectId,
    });
  }
  return {
    ...created,
    summary: formatSnapshotSummary(created.summary, input.locale ?? 'zh-CN'),
  };
}
