import type { BuiltinModuleMetadataRecord, BuiltinTemplateEditable } from '../shared/schemas/builtin-edit';
import type { AppCard } from '../shared/schemas/card';
import type { NodePool, TemplateRecord } from '../shared/schemas/template';
import {
  ENHANCEMENT_MODULES,
  getDefaultModuleParams,
  type EnhancementModule,
  type ModuleCompileContext,
} from '../domain/templates/modules';
import { BUILTIN_CARDS } from './cards';
import { BUILTIN_POOL_ENTRIES, BUILTIN_POOL_PREFIX, type BuiltinPoolEntry } from './pools';
import { BUILTIN_TEMPLATES, buildComplexityStarterTemplate } from './templates';

export type BuiltinOverridesForTest = {
  pools?: readonly BuiltinPoolEntry[];
  cards?: readonly AppCard[];
  modules?: readonly EnhancementModule[];
  templates?: readonly TemplateRecord[];
};

const DEFAULT_BUILTIN_TEMPLATES: readonly TemplateRecord[] = [
  ...BUILTIN_TEMPLATES,
  buildComplexityStarterTemplate('simple'),
];

let testOverrides: BuiltinOverridesForTest | null = null;

/**
 * Replaces built-in definitions in-process for integration/domain upgrade tests.
 * Pass `null` in `afterEach` to restore defaults cleanly.
 */
export function setBuiltinOverridesForTest(next: BuiltinOverridesForTest | null): void {
  testOverrides = next;
}

export function getRegisteredBuiltinPoolEntries(): readonly BuiltinPoolEntry[] {
  return testOverrides?.pools ?? BUILTIN_POOL_ENTRIES;
}

export function getRegisteredBuiltinPoolByKey(key: string): NodePool | undefined {
  const entry = getRegisteredBuiltinPoolEntries().find((item) => item.key === key);
  return entry ? structuredClone(entry.pool) : undefined;
}

export function getRegisteredBuiltinPoolKeyById(id: string): string | undefined {
  return getRegisteredBuiltinPoolEntries().find((item) => item.pool.id === id)?.key;
}

export function buildBuiltinPoolRefFromKey(key: string): string {
  return `${BUILTIN_POOL_PREFIX}${key}`;
}

export function getRegisteredBuiltinCards(): AppCard[] {
  return structuredClone([...(testOverrides?.cards ?? BUILTIN_CARDS)]);
}

export function getRegisteredBuiltinCard(id: string): AppCard | undefined {
  const found = (testOverrides?.cards ?? BUILTIN_CARDS).find((card) => card.id === id);
  return found ? structuredClone(found) : undefined;
}

export function getRegisteredBuiltinModules(): readonly EnhancementModule[] {
  return testOverrides?.modules ?? ENHANCEMENT_MODULES;
}

export function getRegisteredBuiltinModule(id: string): EnhancementModule | undefined {
  return getRegisteredBuiltinModules().find((mod) => mod.id === id);
}

/** Extracts JSON-serializable editable metadata from a runtime `EnhancementModule`. */
export function toBuiltinModuleMetadata(mod: EnhancementModule): BuiltinModuleMetadataRecord {
  const defaultParams = getDefaultModuleParams(mod.id);
  return structuredClone({
    id: mod.id,
    name: mod.name,
    icon: mod.icon,
    group: mod.group,
    description: mod.description,
    defaultEnabled: mod.defaultEnabled,
    tierDefaults: mod.tierDefaults,
    order: mod.order,
    affects: [...mod.affects],
    ...(mod.conflictsWith ? { conflictsWith: [...mod.conflictsWith] } : {}),
    ...(mod.conflictReasons ? { conflictReasons: { ...mod.conflictReasons } } : {}),
    supportedClients: [...mod.supportedClients],
    ...(defaultParams ? { params: defaultParams } : {}),
  });
}

/** Applies edited metadata (including edited default params) back onto a runtime `EnhancementModule`. */
export function mergeModuleWithMetadata(
  mod: EnhancementModule,
  metadata: BuiltinModuleMetadataRecord,
): EnhancementModule {
  const runtimeDefaults = getDefaultModuleParams(mod.id);
  const mergedDefaults =
    runtimeDefaults || metadata.params
      ? {
          ...(runtimeDefaults ?? {}),
          ...(metadata.params ?? {}),
        }
      : undefined;
  const mergeCtx = (ctx: ModuleCompileContext): ModuleCompileContext =>
    mergedDefaults
      ? {
          ...ctx,
          params: {
            ...mergedDefaults,
            ...(ctx.params ?? {}),
          },
        }
      : ctx;

  return {
    ...mod,
    name: metadata.name,
    icon: metadata.icon,
    group: metadata.group,
    description: metadata.description,
    defaultEnabled: metadata.defaultEnabled,
    tierDefaults: { ...metadata.tierDefaults },
    order: metadata.order,
    affects: [...metadata.affects],
    conflictsWith: metadata.conflictsWith ? [...metadata.conflictsWith] : undefined,
    conflictReasons: metadata.conflictReasons ? { ...metadata.conflictReasons } : undefined,
    supportedClients: [...metadata.supportedClients],
    apply: (template, ctx) => mod.apply(template, mergeCtx(ctx)),
    ...(mod.onDisabled ? { onDisabled: (template, ctx) => mod.onDisabled!(template, mergeCtx(ctx)) } : {}),
  };
}

export function getRegisteredBuiltinTemplates(): TemplateRecord[] {
  return structuredClone([...(testOverrides?.templates ?? DEFAULT_BUILTIN_TEMPLATES)]);
}

export function getRegisteredBuiltinTemplateByKey(key: string): TemplateRecord | undefined {
  const found = (testOverrides?.templates ?? DEFAULT_BUILTIN_TEMPLATES).find((tpl) => tpl.slug === key);
  return found ? structuredClone(found) : undefined;
}

export function toEditableBuiltinTemplate(tpl: TemplateRecord): BuiltinTemplateEditable {
  return structuredClone({
    id: tpl.id,
    slug: tpl.slug,
    name: tpl.name,
    description: tpl.description ?? '',
    baseKind: 'builtin',
    baseBody: tpl.baseBody,
    overlay: tpl.overlay ?? [],
  });
}

export function applyEditableBuiltinTemplate(tpl: TemplateRecord, edited: BuiltinTemplateEditable): TemplateRecord {
  return {
    ...structuredClone(tpl),
    name: edited.name,
    description: edited.description,
    baseBody: structuredClone(edited.baseBody),
    overlay: structuredClone(edited.overlay),
  };
}
