import { z } from 'zod';

export const SNAPSHOT_KINDS = ['template', 'card', 'pool', 'builtin-edit', 'settings'] as const;
export const snapshotKindSchema = z.enum(SNAPSHOT_KINDS);
export type SnapshotKind = z.output<typeof snapshotKindSchema>;

export const SNAPSHOT_REASONS = ['save', 'restore', 'migrate', 'import', 'before-restore-backup'] as const;
export const snapshotReasonSchema = z.enum(SNAPSHOT_REASONS);
export type SnapshotReason = z.output<typeof snapshotReasonSchema>;

export const snapshotSummarySchema = z.object({
  id: z.string().trim().min(1),
  kind: snapshotKindSchema,
  objectId: z.string().trim().min(1),
  createdAt: z.string().trim().min(1),
  reason: snapshotReasonSchema,
  summary: z.string(),
  pinned: z.boolean(),
});
export type SnapshotSummary = z.output<typeof snapshotSummarySchema>;

export const snapshotRecordSchema = snapshotSummarySchema.extend({
  body: z.unknown(),
});
export type SnapshotRecord = z.output<typeof snapshotRecordSchema>;
