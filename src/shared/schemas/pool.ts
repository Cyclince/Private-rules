import { z } from 'zod';
import { groupHealthCheckSchema, groupTypeSchema } from './card';
import { nodePoolKindSchema, nodePoolSourcesSchema } from './template';

const optionalText = z
  .string()
  .nullish()
  .transform((value) => {
    const trimmed = value?.trim();
    return trimmed ? trimmed : undefined;
  })
  .optional();

const optionalNullableIcon = z
  .string()
  .max(256)
  .nullish()
  .transform((value) => {
    if (value === null) return null;
    const trimmed = value?.trim();
    return trimmed ? trimmed : undefined;
  })
  .optional();

const regionCodeSchema = z
  .string()
  .trim()
  .min(2)
  .max(8)
  .transform((code) => code.toUpperCase());

function validatePoolKindFields(
  pool: { kind: string; region?: string; members?: string[] },
  ctx: z.RefinementCtx,
): void {
  if (pool.kind === 'region' && !pool.region) {
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      path: ['region'],
      message: 'region 类型节点池必须指定地区代码 region。',
    });
  }
  if (pool.kind === 'stability' && (!pool.members || pool.members.length === 0)) {
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      path: ['members'],
      message: 'stability 类型节点池必须提供至少一个成员节点池 id（members）。',
    });
  }
}

/**
 * Stored JSON body inside `node_pools.body` (`nodePoolSchema` without `id`/`name`/`icon`).
 * Tolerates legacy/manual rows that also include `name`/`icon` inside `body`.
 */
export const nodePoolBodySchema = z
  .object({
    sources: nodePoolSourcesSchema.default('all'),
    include: z.string().min(1).optional(),
    exclude: z.string().min(1).optional(),
    region: regionCodeSchema.optional(),
    kind: nodePoolKindSchema,
    type: groupTypeSchema,
    members: z.array(z.string().trim().min(1)).min(1).optional(),
    test: groupHealthCheckSchema.optional(),
    hidden: z.boolean().default(true),
  })
  .superRefine(validatePoolKindFields);
export type NodePoolBody = z.output<typeof nodePoolBodySchema>;

export const nodePoolOriginSchema = z.enum(['user', 'builtin']);
export type NodePoolOrigin = z.output<typeof nodePoolOriginSchema>;

/** Persisted user-defined node pool record mapped from `node_pools`. */
export const nodePoolRecordSchema = nodePoolBodySchema.safeExtend({
  id: z.string().trim().min(1),
  slug: z.string().trim().min(1),
  name: z.string().trim().min(1),
  icon: optionalText,
  origin: z.literal('user').default('user'),
  createdAt: optionalText,
  updatedAt: optionalText,
});
export type NodePoolRecord = z.output<typeof nodePoolRecordSchema>;

export const createNodePoolBodySchema = z
  .object({
    name: z.string().trim().min(1, '节点池名称不能为空。').max(120),
    icon: optionalNullableIcon,
    sources: nodePoolSourcesSchema.optional().default('all'),
    include: z.string().min(1).optional(),
    exclude: z.string().min(1).optional(),
    region: regionCodeSchema.optional(),
    kind: nodePoolKindSchema,
    type: groupTypeSchema,
    members: z.array(z.string().trim().min(1)).min(1).optional(),
    test: groupHealthCheckSchema.optional(),
    hidden: z.boolean().optional().default(true),
  })
  .superRefine(validatePoolKindFields);
export type CreateNodePoolInput = z.output<typeof createNodePoolBodySchema>;

export const updateNodePoolBodySchema = z.object({
  name: z.string().trim().min(1, '节点池名称不能为空。').max(120).optional(),
  icon: optionalNullableIcon,
  sources: nodePoolSourcesSchema.optional(),
  include: z.string().min(1).nullable().optional(),
  exclude: z.string().min(1).nullable().optional(),
  region: regionCodeSchema.nullable().optional(),
  kind: nodePoolKindSchema.optional(),
  type: groupTypeSchema.optional(),
  members: z.array(z.string().trim().min(1)).min(1).nullable().optional(),
  test: groupHealthCheckSchema.nullable().optional(),
  hidden: z.boolean().optional(),
});
export type UpdateNodePoolInput = z.output<typeof updateNodePoolBodySchema>;
