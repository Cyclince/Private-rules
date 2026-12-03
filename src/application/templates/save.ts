import { createRepositories } from '../../data/repositories';
import { id } from '../../domain/rules/slug';
import type { StructuredSnapshotSummary } from '../../domain/snapshots';
import { AppError } from '../../shared/errors';
import type { SnapshotReason } from '../../shared/schemas/snapshot';
import type { TemplateBaseKind, TemplateRecord } from '../../shared/schemas/template';
import type { Env } from '../../types';
import { pruneSnapshotsForObject, serializeSnapshotBody, serializeSnapshotSummary } from '../snapshots/record';

/**
 * Generates an ISO-8601 timestamp strictly greater than `previousUpdatedAt`,
 * even when two saves happen within the same millisecond.
 */
export function nextMonotonicTimestamp(previousUpdatedAt?: string | null): string {
  const currentMs = Date.now();
  if (!previousUpdatedAt) {
    return new Date(currentMs).toISOString();
  }
  const previousMs = Date.parse(previousUpdatedAt);
  const nextMs = Number.isFinite(previousMs) ? Math.max(currentMs, previousMs + 1) : currentMs;
  let candidate = new Date(nextMs).toISOString();
  if (candidate === previousUpdatedAt) {
    candidate = new Date(nextMs + 1).toISOString();
  }
  return candidate;
}

/**
 * Validates that the loaded template record carries a persisted `updatedAt`
 * version stamp before performing CAS writes. Never fabricates a fallback
 * timestamp when missing.
 */
export function requirePersistedUpdatedAt(existing: TemplateRecord): string {
  if (typeof existing.updatedAt !== 'string' || existing.updatedAt.trim().length === 0) {
    throw new AppError('INTERNAL', '模板缺少持久化的 updatedAt 版本戳，无法执行并发安全保存。');
  }
  return existing.updatedAt;
}

/**
 * Fast-fail CAS check against the loaded template record before entering the
 * conditional SQL batch, returning the verified persisted `updatedAt` string.
 */
export function assertTemplateExpectedUpdatedAt(existing: TemplateRecord, expectedUpdatedAt?: string): string {
  const persistedUpdatedAt = requirePersistedUpdatedAt(existing);
  if (expectedUpdatedAt !== undefined && persistedUpdatedAt !== expectedUpdatedAt) {
    throw new AppError('TEMPLATE_CONFLICT', '模板已被其他操作更新，请刷新后重试。');
  }
  return persistedUpdatedAt;
}

export type PersistTemplateSaveStateInput = {
  id: string;
  slug: string;
  name: string;
  description: string;
  baseKind: TemplateBaseKind;
  baseSourceUrl: string | null;
  upstreamMeta?: string | null;
  baseBody: string;
  overlay: string;
  updatedAt: string;
  expectedUpdatedAt: string;
  snapshotBody: unknown;
  snapshotSummary?: string | StructuredSnapshotSummary;
  snapshotReason?: SnapshotReason;
};

/**
 * Atomically updates template state with `WHERE id = ? AND updated_at = ?`
 * and inserts the corresponding snapshot only when the UPDATE matched a row.
 */
export async function persistTemplateStateWithAtomicSnapshot(
  env: Env,
  input: PersistTemplateSaveStateInput,
): Promise<{ snapshotId: string }> {
  const repos = createRepositories(env.DB);
  const snapshotId = id('snap');
  const snapshotStmt = repos.snapshots.buildConditionalTemplateInsertStatement({
    id: snapshotId,
    kind: 'template',
    objectId: input.id,
    createdAt: input.updatedAt,
    reason: input.snapshotReason ?? 'save',
    summary: serializeSnapshotSummary(input.snapshotSummary),
    body: serializeSnapshotBody(input.snapshotBody),
    pinned: 0,
    expectedTemplateUpdatedAt: input.updatedAt,
  });

  await repos.templates.saveSnapshotStateWithSnapshot(
    {
      id: input.id,
      slug: input.slug,
      name: input.name,
      description: input.description,
      baseKind: input.baseKind,
      baseSourceUrl: input.baseSourceUrl,
      ...(input.upstreamMeta !== undefined ? { upstreamMeta: input.upstreamMeta } : {}),
      baseBody: input.baseBody,
      overlay: input.overlay,
      updatedAt: input.updatedAt,
      expectedUpdatedAt: input.expectedUpdatedAt,
    },
    snapshotStmt,
  );

  await pruneSnapshotsForObject(env, 'template', input.id, input.updatedAt);
  return { snapshotId };
}
