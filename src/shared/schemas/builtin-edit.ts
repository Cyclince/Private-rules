import { z } from 'zod';
import { templateClientIdSchema } from './publication';
import { templateBodySchema, templateOverlaySchema } from './template';

export const BUILTIN_EDIT_KINDS = ['card', 'pool', 'module', 'template'] as const;
export const builtinEditKindSchema = z.enum(BUILTIN_EDIT_KINDS);
export type BuiltinEditKind = z.output<typeof builtinEditKindSchema>;

export const EDITABLE_BUILTIN_KINDS = BUILTIN_EDIT_KINDS;
export type EditableBuiltinKind = BuiltinEditKind;

export const builtinModuleMetadataSchema = z.object({
  id: z.string().trim().min(1),
  name: z.string().trim().min(1),
  icon: z.string().trim().min(1),
  group: z.enum(['dns-privacy', 'accuracy', 'direct', 'runtime']),
  description: z.string().trim().min(1),
  defaultEnabled: z.boolean(),
  tierDefaults: z.object({
    simple: z.boolean(),
    advanced: z.boolean(),
    pro: z.boolean(),
  }),
  order: z.number().int().nonnegative(),
  affects: z.array(z.enum(['dns', 'rules', 'groups', 'final', 'providers', 'runtime'])).min(1),
  conflictsWith: z.array(z.string().trim().min(1)).optional(),
  conflictReasons: z.record(z.string().trim().min(1), z.string().trim().min(1)).optional(),
  supportedClients: z.array(templateClientIdSchema).min(1),
  params: z.record(z.string(), z.unknown()).optional(),
});
export type BuiltinModuleMetadataRecord = z.output<typeof builtinModuleMetadataSchema>;

export const builtinTemplateEditableSchema = z.object({
  id: z.string().trim().min(1),
  slug: z.string().trim().min(1),
  name: z.string().trim().min(1),
  description: z.string().default(''),
  baseKind: z.literal('builtin'),
  baseBody: templateBodySchema,
  overlay: templateOverlaySchema.default([]),
});
export type BuiltinTemplateEditable = z.output<typeof builtinTemplateEditableSchema>;

export const builtinEditOpSchema = z.discriminatedUnion('op', [
  z.object({
    op: z.literal('set'),
    path: z.string().trim().min(1, '字段路径不能为空。'),
    value: z.unknown(),
  }),
  z.object({
    op: z.literal('add'),
    path: z.string().trim().min(1, '字段路径不能为空。'),
    value: z.unknown(),
    index: z.number().int().nonnegative().optional(),
  }),
  z.object({
    op: z.literal('remove'),
    path: z.string().trim().min(1, '字段路径不能为空。'),
    index: z.number().int().nonnegative().optional(),
    value: z.unknown().optional(),
  }),
  z.object({
    op: z.literal('move'),
    path: z.string().trim().min(1, '字段路径不能为空。'),
    fromIndex: z.number().int().nonnegative().optional(),
    value: z.unknown().optional(),
    toIndex: z.number().int().nonnegative(),
  }),
]);
export type BuiltinEditOp = z.output<typeof builtinEditOpSchema>;

export const putBuiltinEditBodySchema = z.object({
  ops: z.array(builtinEditOpSchema),
});
export type PutBuiltinEditInput = z.output<typeof putBuiltinEditBodySchema>;

export const revertBuiltinEditBodySchema = z.object({
  index: z.number().int().nonnegative('改动索引必须为非负整数。'),
});
export type RevertBuiltinEditInput = z.output<typeof revertBuiltinEditBodySchema>;
