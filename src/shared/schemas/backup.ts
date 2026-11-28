import { z } from 'zod';
import { CATALOG_CATEGORY_VALUES, backupCardSchema, catalogCategorySchema, type BackupCard } from './card';
import {
  backupPublicationSchema,
  outputProfileSchema,
  templateClientIdSchema,
  type BackupPublication,
} from './publication';
import { backupRuleSetSchema } from './ruleset';
import { settingsPatchSchema } from './settings';
import { snapshotKindSchema, snapshotReasonSchema } from './snapshot';
import { backupTemplateSchema, type BackupTemplate } from './template';

/** Current backup format version exported by 1.1.0; version 1 remains importable. */
export const BACKUP_FORMAT_VERSION = 2 as const;

const optionalText = z.string().trim().min(1).optional();

export const backupNodePoolSchema = z.object({
  id: optionalText,
  slug: z.string().trim().min(1, '节点池标识不能为空'),
  name: z.string().trim().min(1, '节点池名称不能为空'),
  icon: z.string().nullable().optional(),
  body: z.record(z.string(), z.unknown()),
  origin: z.enum(['user']).optional(),
  createdAt: optionalText,
  updatedAt: optionalText,
});
export type BackupNodePool = z.output<typeof backupNodePoolSchema>;

export const backupBuiltinEditSchema = z.object({
  kind: z.enum(['card', 'pool', 'module', 'template']),
  key: z.string().trim().min(1, '内置改动 key 不能为空'),
  ops: z.array(z.unknown()),
  baseFingerprint: z.string(),
  baseBody: z.unknown(),
  updatedAt: optionalText,
});
export type BackupBuiltinEdit = z.output<typeof backupBuiltinEditSchema>;

export const backupSnapshotSchema = z.object({
  id: optionalText,
  kind: snapshotKindSchema,
  objectId: z.string().trim().min(1, '快照对象 ID 不能为空'),
  createdAt: z.string().trim().min(1, '快照创建时间不能为空'),
  reason: snapshotReasonSchema,
  summary: z.string().default(''),
  body: z.unknown(),
  pinned: z.boolean().default(false),
});
export type BackupSnapshot = z.output<typeof backupSnapshotSchema>;

export {
  CATALOG_CATEGORY_VALUES,
  backupCardSchema,
  backupPublicationSchema,
  backupTemplateSchema,
  catalogCategorySchema,
  outputProfileSchema,
  templateClientIdSchema,
  type BackupCard,
  type BackupPublication,
  type BackupTemplate,
};

function checkUniqueIdsAndSlugs(
  items: Array<{ id?: string; slug?: string }>,
  field: string,
  label: string,
  ctx: z.RefinementCtx,
) {
  const ids = new Set<string>();
  const slugs = new Set<string>();
  items.forEach((item, index) => {
    if (item.id) {
      if (ids.has(item.id)) {
        ctx.addIssue({
          code: 'custom',
          path: [field, index, 'id'],
          message: `${label} id 重复：${item.id}`,
        });
      }
      ids.add(item.id);
    }
    if (item.slug) {
      if (slugs.has(item.slug)) {
        ctx.addIssue({
          code: 'custom',
          path: [field, index, 'slug'],
          message: `${label} slug 重复：${item.slug}`,
        });
      }
      slugs.add(item.slug);
    }
  });
}

export const backupSchema = z
  .object({
    version: z.union([z.literal(1), z.literal(BACKUP_FORMAT_VERSION)]).optional(),
    settings: settingsPatchSchema,
    categories: z.array(backupRuleSetSchema),
    cards: z.array(backupCardSchema).optional(),
    templates: z.array(backupTemplateSchema).optional(),
    publications: z.array(backupPublicationSchema).optional(),
    nodePools: z.array(backupNodePoolSchema).optional(),
    builtinEdits: z.array(backupBuiltinEditSchema).optional(),
    snapshots: z.array(backupSnapshotSchema).optional(),
    updatedAt: z.string().optional(),
  })
  .superRefine((backup, ctx) => {
    checkUniqueIdsAndSlugs(backup.categories, 'categories', '规则集', ctx);
    if (backup.cards) checkUniqueIdsAndSlugs(backup.cards, 'cards', '应用组件', ctx);
    if (backup.templates) checkUniqueIdsAndSlugs(backup.templates, 'templates', '模板', ctx);
    if (backup.publications) checkUniqueIdsAndSlugs(backup.publications, 'publications', '发布', ctx);
    if (backup.nodePools) checkUniqueIdsAndSlugs(backup.nodePools, 'nodePools', '节点池', ctx);
  });
export type Backup = z.output<typeof backupSchema>;

/** Flattens zod issues into `path: message` strings for API responses. */
export function describeIssues(error: z.ZodError, limit = 20): string[] {
  return error.issues.slice(0, limit).map((issue) => `${issue.path.join('.') || '(root)'}: ${issue.message}`);
}
