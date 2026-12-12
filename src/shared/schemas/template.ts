import { z } from 'zod';
import { TEMPLATE_IMPORT_FORMATS } from '../template-import-formats';
import { appCardOverrideSchema, appCardSchema, groupHealthCheckSchema, groupTypeSchema, policyRefSchema } from './card';
import { outputProfileSchema, templateClientIdSchema } from './publication';
import {
  COMPLEXITY_TIERS,
  complexityTierSchema,
  nodeCombineModeSchema,
  quickCreatePreviewSummarySchema,
  templateWizardMetaSchema,
  type ComplexityTier,
} from './quick-create';
import { templateUpstreamMetaSchema, type TemplateUpstreamMeta } from './upstream';

/** Origins supported for template `base_kind` (design §8.3). */
export const TEMPLATE_BASE_KIND_VALUES = ['blank', ...TEMPLATE_IMPORT_FORMATS, 'builtin'] as const;
export const templateBaseKindSchema = z.enum(TEMPLATE_BASE_KIND_VALUES);
export type TemplateBaseKind = z.infer<typeof templateBaseKindSchema>;

/** Template-level business group mode toggle (design §10.4). */
export const TEMPLATE_GROUP_MODE_VALUES = ['select', 'fallback'] as const;
export const templateGroupModeSchema = z.enum(TEMPLATE_GROUP_MODE_VALUES);
export type TemplateGroupMode = z.infer<typeof templateGroupModeSchema>;

/** DNS configuration profile modes (design §10.2). */
export const DNS_MODE_VALUES = ['fake-ip', 'redir-host', 'custom'] as const;
export const dnsModeSchema = z.enum(DNS_MODE_VALUES);
export type DnsMode = z.infer<typeof dnsModeSchema>;

export const LOG_LEVEL_VALUES = ['silent', 'error', 'warning', 'info', 'debug'] as const;
export const logLevelSchema = z.enum(LOG_LEVEL_VALUES);
export type LogLevel = z.infer<typeof logLevelSchema>;

/** Three template complexity tiers (design §2, D12): simple / advanced / pro. */
export { COMPLEXITY_TIERS, complexityTierSchema, type ComplexityTier };

/** Node pool classification kinds (design §3.2). */
export const NODE_POOL_KINDS = ['region', 'provider', 'trait', 'all', 'stability'] as const;
export const nodePoolKindSchema = z.enum(NODE_POOL_KINDS);
export type NodePoolKind = z.infer<typeof nodePoolKindSchema>;

/** Slot source scope for a node pool (`'all'` slots or explicit `slotId` list). */
export const nodePoolSourcesSchema = z.union([z.literal('all'), z.array(z.string().trim().min(1)).min(1)]);
export type NodePoolSources = z.output<typeof nodePoolSourcesSchema>;

const optionalText = z
  .string()
  .nullish()
  .transform((value) => value ?? undefined)
  .optional();

/** Node slot declaration inside a template; subscription URLs live only in publications (design §10.2, §11.1). */
export const nodeSlotSchema = z.object({
  id: z.string().trim().min(1),
  name: z.string().trim().min(1),
  excludeInfo: z.boolean().default(true),
  udp: z.boolean().optional(),
  healthCheck: groupHealthCheckSchema.optional(),
});
export type NodeSlot = z.output<typeof nodeSlotSchema>;

/** Generic node pool declaration inside a template body (design §3). */
export const nodePoolSchema = z
  .object({
    id: z.string().trim().min(1),
    name: z.string().trim().min(1),
    icon: optionalText,
    sources: nodePoolSourcesSchema,
    include: z.string().min(1).optional(),
    exclude: z.string().min(1).optional(),
    region: z
      .string()
      .trim()
      .min(2)
      .max(8)
      .transform((code) => code.toUpperCase())
      .optional(),
    kind: nodePoolKindSchema,
    type: groupTypeSchema,
    members: z.array(z.string().trim().min(1)).min(1).optional(),
    test: groupHealthCheckSchema.optional(),
    hidden: z.boolean().default(true),
  })
  .superRefine((pool, ctx) => {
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
  });
export type NodePool = z.output<typeof nodePoolSchema>;

/** Legacy region-based node group backed by the built-in region dictionary (design §10.11). */
export const regionGroupSchema = z.object({
  id: z.string().trim().min(1),
  name: z.string().trim().min(1),
  region: z
    .string()
    .trim()
    .min(2)
    .max(8)
    .transform((code) => code.toUpperCase()),
  type: groupTypeSchema,
  extraInclude: z.string().min(1).optional(),
  extraExclude: z.string().min(1).optional(),
  test: groupHealthCheckSchema.optional(),
  slotId: z.string().trim().min(1).optional(),
  hidden: z.boolean().optional(),
});
export type RegionGroup = z.output<typeof regionGroupSchema>;

/** Ordered card reference inside a template (order determines rule priority). */
export const templateCardRefSchema = z.object({
  cardId: z.string().trim().min(1),
  enabled: z.boolean(),
  overrides: appCardOverrideSchema.optional(),
});
export type TemplateCardRef = z.output<typeof templateCardRefSchema>;

/** DNS profile attached to a template (omitted when output profile is `minimal`). */
export const dnsProfileSchema = z.object({
  mode: dnsModeSchema,
  enable: z.boolean().optional(),
  ipv6: z.boolean().optional(),
  nameserver: z.array(z.string().trim().min(1)).optional(),
  fallback: z.array(z.string().trim().min(1)).optional(),
  defaultNameserver: z.array(z.string().trim().min(1)).optional(),
  proxyServerNameserver: z.array(z.string().trim().min(1)).optional(),
  nameserverPolicy: z
    .record(z.string().trim().min(1), z.union([z.string().trim().min(1), z.array(z.string().trim().min(1))]))
    .optional(),
  fakeIpFilter: z.array(z.string().trim().min(1)).optional(),
  respectRules: z.boolean().optional(),
  custom: z.record(z.string(), z.unknown()).optional(),
});
export type DnsProfile = z.output<typeof dnsProfileSchema>;

/** Optional client runtime defaults (omitted when output profile is `minimal`). */
export const generalSettingsSchema = z.object({
  testUrl: z.string().trim().url().optional(),
  testIntervalSec: z.number().int().positive().max(86_400).optional(),
  ipv6: z.boolean().optional(),
  skipProxy: z.array(z.string().trim().min(1)).optional(),
  allowLan: z.boolean().optional(),
  mixedPort: z.number().int().min(1).max(65_535).optional(),
  logLevel: logLevelSchema.optional(),
  singboxResolveStrategy: z.enum(['prefer_ipv4', 'prefer_ipv6', 'ipv4_only', 'ipv6_only']).optional(),
  singboxResolveBeforeCardId: z.string().trim().min(1).optional(),
});
export type GeneralSettings = z.output<typeof generalSettingsSchema>;

/** Enhancement module activation entry on a template (design §10.12). */
export const templateModuleBindingSchema = z.object({
  id: z.string().trim().min(1),
  enabled: z.boolean(),
  params: z.record(z.string(), z.unknown()).optional(),
});
export type TemplateModuleBinding = z.output<typeof templateModuleBindingSchema>;

/** Raw client-specific patches keyed by client id. */
export const clientPatchesSchema = z.partialRecord(templateClientIdSchema, z.string());
export type ClientPatches = z.output<typeof clientPatchesSchema>;

/** Source formats supported by the external-template importers (C4). */
export const TEMPLATE_IMPORT_ORIGIN_FORMATS = TEMPLATE_IMPORT_FORMATS;
export const templateImportOriginFormatSchema = z.enum(TEMPLATE_IMPORT_ORIGIN_FORMATS);
export type TemplateImportOriginFormat = z.infer<typeof templateImportOriginFormatSchema>;

/**
 * Optional provenance summary for templates imported from an external source (C4).
 * `sourceKey` is a stable identity (catalog id or hash of the credential-stripped
 * canonical URL) kept separate from the source version (`upstreamMeta.contentHash`);
 * raw URLs and credentials are never copied here.
 */
export const templateImportOriginSchema = z.object({
  sourceKey: z.string().trim().min(1),
  name: z.string().trim().min(1),
  format: templateImportOriginFormatSchema,
  familyId: z.string().trim().min(1).optional(),
  variantId: z.string().trim().min(1).optional(),
  revision: z
    .string()
    .regex(/^[a-f0-9]{40}$/)
    .optional(),
  contentHash: z
    .string()
    .regex(/^[a-f0-9]{64}$/)
    .optional(),
  sourceClass: z.enum(['geo', 'remote', 'mixed', 'local', 'unknown']).optional(),
});
export type TemplateImportOrigin = z.output<typeof templateImportOriginSchema>;

export const ruleOutputProfileSchema = z.enum(['native-geo', 'url-rulesets']);
export const templateRuleOutputSchema = z.object({
  profiles: z.partialRecord(templateClientIdSchema, ruleOutputProfileSchema),
  urlOverrides: z
    .array(z.object({ cardId: z.string().trim().min(1), overrides: appCardOverrideSchema }))
    .max(100)
    .optional(),
  urlCardOrder: z.array(z.string().trim().min(1)).max(300).optional(),
});
export type TemplateRuleOutput = z.output<typeof templateRuleOutputSchema>;

/** Complete intermediate structure of a template body (design §10.2, beta.3 §2/§3). */
export const templateBodySchema = z.object({
  slots: z.array(nodeSlotSchema),
  /** Ordered pool references (`node_pools.id` or `builtin:<key>`, beta.4 P1b). */
  poolRefs: z.array(z.string().trim().min(1)).optional(),
  /** Maps `poolRefs` entries whose template-local `pool.id` differs from the referenced object ID. */
  poolLocalIds: z.record(z.string().trim().min(1), z.string().trim().min(1)).optional(),
  /** Generic node pool definitions (design §3). Preferred over legacy `regionGroups`. */
  pools: z.array(nodePoolSchema).optional(),
  /** Legacy region-based node groups retained for backward read compatibility. */
  regionGroups: z.array(regionGroupSchema).optional(),
  /** Ordered card references in this template. */
  cards: z.array(templateCardRefSchema),
  /** Template-local card definitions embedded directly in this template body (design §4.2). */
  embeddedCards: z.array(appCardSchema).optional(),
  /** True once the user manually reorders cards (suppresses §A.1 auto-sorting). */
  manualCardOrder: z.boolean().optional(),
  /** External import provenance summary for non-community imports (C4). */
  importOrigin: templateImportOriginSchema.optional(),
  /** Policy group catalog edition: `'legacy'` pins beta.3/1.0.x definitions even if emojiPrefix toggles; `'v2'` selects the G2 catalog. */
  cardLibrary: z.enum(['legacy', 'v2']).optional(),
  /** Template-level naming style switch: prepends emoji prefixes when `true`; defaults to `false` on new templates. */
  emojiPrefix: z.boolean().optional(),
  groupMode: templateGroupModeSchema,
  /** Template complexity tier (`simple` | `advanced` | `pro`, design §2). */
  complexity: complexityTierSchema.optional(),
  /** Multi-airport node combination mode (`merge` default, or `perProvider` for visible per-airport groups). */
  combineMode: nodeCombineModeSchema.optional(),
  final: policyRefSchema,
  output: outputProfileSchema,
  dns: dnsProfileSchema,
  general: generalSettingsSchema.optional(),
  modules: z.array(templateModuleBindingSchema),
  clientPatches: clientPatchesSchema.optional(),
  wizardMeta: templateWizardMetaSchema.optional(),
  /** Cached airport subscription preview summaries for non-wizard templates (stored in overlay when edited). */
  subscriptionPreviews: z.record(z.string(), quickCreatePreviewSummarySchema).optional(),
  /** When true, mihomo emits legacy GEOSITE/GEOIP rules instead of MetaCubeX `.mrs` rule-providers. */
  legacyGeodata: z.boolean().optional(),
  ruleOutput: templateRuleOutputSchema.optional(),
});
export type TemplateBody = z.output<typeof templateBodySchema>;

const nodePoolPatchSchema = z.object({
  name: z.string().trim().min(1).optional(),
  icon: z.string().trim().min(1).nullable().optional(),
  sources: nodePoolSourcesSchema.optional(),
  include: z.string().min(1).nullable().optional(),
  exclude: z.string().min(1).nullable().optional(),
  region: z
    .string()
    .trim()
    .min(2)
    .max(8)
    .transform((code) => code.toUpperCase())
    .nullable()
    .optional(),
  kind: nodePoolKindSchema.optional(),
  type: groupTypeSchema.optional(),
  members: z.array(z.string().trim().min(1)).min(1).nullable().optional(),
  test: groupHealthCheckSchema.nullable().optional(),
  hidden: z.boolean().optional(),
});
export type NodePoolPatch = z.output<typeof nodePoolPatchSchema>;

const regionGroupPatchSchema = z.object({
  name: z.string().trim().min(1).optional(),
  region: z
    .string()
    .trim()
    .min(2)
    .max(8)
    .transform((code) => code.toUpperCase())
    .optional(),
  type: groupTypeSchema.optional(),
  extraInclude: z.string().min(1).nullable().optional(),
  extraExclude: z.string().min(1).nullable().optional(),
  test: groupHealthCheckSchema.nullable().optional(),
  slotId: z.string().trim().min(1).nullable().optional(),
  hidden: z.boolean().nullable().optional(),
});

const nodeSlotPatchSchema = z.object({
  name: z.string().trim().min(1).optional(),
  excludeInfo: z.boolean().optional(),
  udp: z.boolean().nullable().optional(),
  healthCheck: groupHealthCheckSchema.nullable().optional(),
});

/** Deterministic user modification operations replayed on top of `baseBody` (design §10.3). */
export const templateOverlayOpSchema = z
  .discriminatedUnion('op', [
    z.object({
      op: z.literal('addCard'),
      cardId: z.string().trim().min(1),
      enabled: z.boolean().optional(),
      afterCardId: z.string().trim().min(1).nullable().optional(),
      beforeCardId: z.string().trim().min(1).nullable().optional(),
      overrides: appCardOverrideSchema.optional(),
      embeddedCard: appCardSchema.optional(),
    }),
    z.object({
      op: z.literal('removeCard'),
      cardId: z.string().trim().min(1),
    }),
    z.object({
      op: z.literal('moveCard'),
      cardId: z.string().trim().min(1),
      toIndex: z.number().int().nonnegative().optional(),
      afterCardId: z.string().trim().min(1).nullable().optional(),
      beforeCardId: z.string().trim().min(1).nullable().optional(),
    }),
    z.object({
      op: z.literal('setCardEnabled'),
      cardId: z.string().trim().min(1),
      enabled: z.boolean(),
    }),
    z.object({
      op: z.literal('setCardOverride'),
      cardId: z.string().trim().min(1),
      overrides: appCardOverrideSchema.nullable(),
    }),
    z.object({
      op: z.literal('addRegionGroup'),
      regionGroup: regionGroupSchema,
    }),
    z.object({
      op: z.literal('removeRegionGroup'),
      regionGroupId: z.string().trim().min(1),
    }),
    z.object({
      op: z.literal('updateRegionGroup'),
      regionGroupId: z.string().trim().min(1),
      patch: regionGroupPatchSchema,
    }),
    z.object({
      op: z.literal('addPool'),
      pool: nodePoolSchema,
    }),
    z.object({
      op: z.literal('removePool'),
      poolId: z.string().trim().min(1),
    }),
    z.object({
      op: z.literal('updatePool'),
      poolId: z.string().trim().min(1),
      patch: nodePoolPatchSchema,
    }),
    z.object({
      op: z.literal('setComplexity'),
      complexity: complexityTierSchema,
    }),
    z.object({
      op: z.literal('addSlot'),
      slot: nodeSlotSchema,
    }),
    z.object({
      op: z.literal('removeSlot'),
      slotId: z.string().trim().min(1),
    }),
    z.object({
      op: z.literal('updateSlot'),
      slotId: z.string().trim().min(1),
      patch: nodeSlotPatchSchema,
    }),
    z.object({
      op: z.literal('setGroupMode'),
      groupMode: templateGroupModeSchema,
    }),
    z.object({
      op: z.literal('setFinal'),
      final: policyRefSchema,
    }),
    z.object({
      op: z.literal('setOutput'),
      output: outputProfileSchema,
    }),
    z.object({
      op: z.literal('setDns'),
      dns: dnsProfileSchema,
    }),
    z.object({
      op: z.literal('setGeneral'),
      general: generalSettingsSchema.nullable(),
    }),
    z.object({
      op: z.literal('setModule'),
      moduleId: z.string().trim().min(1),
      enabled: z.boolean(),
      params: z.record(z.string(), z.unknown()).optional(),
    }),
    z.object({
      op: z.literal('setPatch'),
      client: templateClientIdSchema,
      patch: z.string().nullable(),
    }),
    z.object({
      op: z.literal('setRuleOutput'),
      ruleOutput: templateRuleOutputSchema.nullable(),
    }),
    z.object({
      op: z.literal('setLegacyGeodata'),
      legacyGeodata: z.boolean(),
    }),
    z.object({
      op: z.literal('setCombineMode'),
      combineMode: nodeCombineModeSchema,
    }),
    z.object({
      op: z.literal('setEmojiPrefix'),
      emojiPrefix: z.boolean(),
    }),
    z.object({
      op: z.literal('setWizardMeta'),
      wizardMeta: templateWizardMetaSchema.nullable(),
    }),
    z.object({
      op: z.literal('setManualCardOrder'),
      manualCardOrder: z.boolean(),
    }),
    z.object({
      op: z.literal('setSubscriptionPreviews'),
      subscriptionPreviews: z.record(z.string(), quickCreatePreviewSummarySchema).nullable(),
    }),
  ])
  .superRefine((op, ctx) => {
    if (op.op === 'addCard' && op.embeddedCard && op.embeddedCard.id !== op.cardId) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['embeddedCard', 'id'],
        message: 'embeddedCard.id 必须与 cardId 一致。',
      });
    }
  });
export type TemplateOverlayOp = z.output<typeof templateOverlayOpSchema>;

export const templateOverlaySchema = z.array(templateOverlayOpSchema);
export type TemplateOverlay = z.output<typeof templateOverlaySchema>;

export { templateUpstreamMetaSchema, type TemplateUpstreamMeta };

/** Complete template record aligned with `templates` table (design §8.3). */
export const templateSchema = z.object({
  id: z.string().trim().min(1),
  slug: z.string().trim().min(1),
  name: z.string().trim().min(1),
  description: z.string().default(''),
  baseKind: templateBaseKindSchema,
  baseSourceUrl: optionalText,
  upstreamMeta: templateUpstreamMetaSchema
    .nullish()
    .transform((value) => value ?? undefined)
    .optional(),
  baseBody: templateBodySchema,
  overlay: templateOverlaySchema.default([]),
  currentVersion: z.number().int().positive().default(1),
  createdAt: optionalText,
  updatedAt: optionalText,
});
export type TemplateRecord = z.output<typeof templateSchema>;

/**
 * Backup template base body schema: validates known fields strictly when present
 * while allowing sparse draft/legacy snapshots written before M4.1.
 */
export const backupTemplateBodySchema = z
  .object({
    slots: z.array(nodeSlotSchema).optional(),
    poolRefs: z.array(z.string().trim().min(1)).optional(),
    poolLocalIds: z.record(z.string().trim().min(1), z.string().trim().min(1)).optional(),
    pools: z.array(nodePoolSchema).optional(),
    regionGroups: z.array(regionGroupSchema).optional(),
    cards: z.array(templateCardRefSchema).optional(),
    embeddedCards: z.array(appCardSchema).optional(),
    manualCardOrder: z.boolean().optional(),
    importOrigin: templateImportOriginSchema.optional(),
    cardLibrary: z.enum(['legacy', 'v2']).optional(),
    emojiPrefix: z.boolean().optional(),
    groupMode: templateGroupModeSchema.optional(),
    complexity: complexityTierSchema.optional(),
    combineMode: nodeCombineModeSchema.optional(),
    final: policyRefSchema.optional(),
    output: outputProfileSchema.optional(),
    dns: dnsProfileSchema.optional(),
    general: generalSettingsSchema.optional(),
    modules: z.array(templateModuleBindingSchema).optional(),
    clientPatches: clientPatchesSchema.optional(),
    subscriptionPreviews: z.record(z.string(), quickCreatePreviewSummarySchema).optional(),
    legacyGeodata: z.boolean().optional(),
    ruleOutput: templateRuleOutputSchema.optional(),
  })
  .catchall(z.unknown());
export type BackupTemplateBody = z.output<typeof backupTemplateBodySchema>;

/** Template snapshot in a version-2 backup: current state only, no version history (design §4.1). */
export const backupTemplateSchema = z.object({
  id: optionalText,
  slug: z.string().trim().min(1),
  name: z.string().trim().min(1),
  description: optionalText,
  baseKind: templateBaseKindSchema,
  baseSourceUrl: optionalText,
  baseBody: backupTemplateBodySchema,
  overlay: templateOverlaySchema.nullish().transform((value) => value ?? []),
  output: outputProfileSchema.nullish().transform((value) => value ?? undefined),
  createdAt: optionalText,
  updatedAt: optionalText,
});
export type BackupTemplate = z.output<typeof backupTemplateSchema>;
