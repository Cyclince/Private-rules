import { listEnhancementModuleMetadata, MODULE_GROUP_DEFINITIONS } from '../../domain/templates/modules/metadata';
import type { EnhancementModuleMetadata, ModuleGroupDefinition } from '../../domain/templates/modules/types';
import type { TemplateModuleBinding, TemplateRecord } from '../../shared/schemas/template';

export type ModuleTemplateUsage = {
  templateId: string;
  templateName: string;
  templateSlug: string;
  enabled: boolean;
  params?: Record<string, unknown>;
};

export type ModuleDirectoryEntry = {
  meta: EnhancementModuleMetadata;
  enabledTemplates: ModuleTemplateUsage[];
};

export type ModuleDirectoryGroup = {
  group: ModuleGroupDefinition;
  modules: ModuleDirectoryEntry[];
};

export type TemplateModuleSummary = {
  templateId: string;
  templateName: string;
  templateSlug: string;
  updatedAt?: string;
  enabledModules: Array<{
    meta: EnhancementModuleMetadata;
    params?: Record<string, unknown>;
  }>;
};

/**
 * Resolves effective module bindings for a template from its `baseBody.modules` and `overlay`
 * without pulling compiler or full overlay dependencies into the module directory route.
 */
export function resolveTemplateModules(
  template: Pick<TemplateRecord, 'baseBody' | 'overlay'>,
): TemplateModuleBinding[] {
  const byId = new Map<string, TemplateModuleBinding>();
  for (const mod of template.baseBody.modules) {
    byId.set(mod.id, { ...mod, ...(mod.params ? { params: { ...mod.params } } : {}) });
  }
  for (const op of template.overlay) {
    if (op.op !== 'setModule') continue;
    const prev = byId.get(op.moduleId);
    byId.set(op.moduleId, {
      id: op.moduleId,
      enabled: op.enabled,
      ...(op.params !== undefined ? { params: op.params } : prev?.params ? { params: prev.params } : {}),
    });
  }
  return Array.from(byId.values());
}

/**
 * Builds the module-first directory grouped by `MODULE_GROUP_DEFINITIONS`, attaching
 * which saved templates currently enable each reusable module definition.
 */
export function buildModuleDirectoryGroups(
  templates: readonly TemplateRecord[],
  resolvedModulesByTemplate?: ReadonlyMap<string, readonly TemplateModuleBinding[]>,
): ModuleDirectoryGroup[] {
  const metadata = listEnhancementModuleMetadata();
  const usageByModule = new Map<string, ModuleTemplateUsage[]>();

  for (const tpl of templates) {
    const bindings = resolvedModulesByTemplate?.get(tpl.id) ?? resolveTemplateModules(tpl);
    for (const binding of bindings) {
      if (!binding.enabled) continue;
      const list = usageByModule.get(binding.id) ?? [];
      list.push({
        templateId: tpl.id,
        templateName: tpl.name,
        templateSlug: tpl.slug,
        enabled: true,
        ...(binding.params ? { params: binding.params } : {}),
      });
      usageByModule.set(binding.id, list);
    }
  }

  return MODULE_GROUP_DEFINITIONS.slice()
    .sort((a, b) => a.order - b.order)
    .map((group) => ({
      group,
      modules: metadata
        .filter((mod) => mod.group === group.id)
        .sort((a, b) => a.order - b.order)
        .map((meta) => ({
          meta,
          enabledTemplates: usageByModule.get(meta.id) ?? [],
        })),
    }))
    .filter((section) => section.modules.length > 0);
}

/**
 * Builds the template-first summary ("按模板返回") so users can inspect enabled modules
 * per template and jump straight into that template's `modules` tab to adjust parameters.
 */
export function buildTemplateModuleSummaries(
  templates: readonly TemplateRecord[],
  resolvedModulesByTemplate?: ReadonlyMap<string, readonly TemplateModuleBinding[]>,
): TemplateModuleSummary[] {
  const metaById = new Map(listEnhancementModuleMetadata().map((m) => [m.id, m]));

  return templates.map((tpl) => {
    const bindings = resolvedModulesByTemplate?.get(tpl.id) ?? resolveTemplateModules(tpl);
    const enabledModules: TemplateModuleSummary['enabledModules'] = [];
    for (const binding of bindings) {
      if (!binding.enabled) continue;
      const meta = metaById.get(binding.id);
      if (!meta) continue;
      enabledModules.push({
        meta,
        ...(binding.params ? { params: binding.params } : {}),
      });
    }
    return {
      templateId: tpl.id,
      templateName: tpl.name,
      templateSlug: tpl.slug,
      updatedAt: tpl.updatedAt,
      enabledModules,
    };
  });
}
