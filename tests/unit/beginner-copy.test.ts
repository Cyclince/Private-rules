import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { zhCN } from '../../src/web/i18n/zh-CN';
import { zhCNApps } from '../../src/web/i18n/zh-CN.apps';

const NORMAL_FILES = [
  'src/web/routes/index.tsx',
  'src/web/routes/rules.index.tsx',
  'src/web/routes/rules.$id.tsx',
  'src/web/components/rulesets/RuleCategoryDialog.tsx',
  'src/web/components/rulesets/RuleFormDialog.tsx',
  'src/web/components/rulesets/SourceFormDialog.tsx',
  'src/web/components/rulesets/rule-library-helpers.ts',
  'src/domain/rules/friendly.ts',
  'src/web/routes/subscriptions.index.tsx',
  'src/web/routes/subscriptions.$id.tsx',
  'src/web/components/subscriptions/subscription-helpers.ts',
  'src/web/components/subscriptions/SubscriptionExample.tsx',
  'src/web/routes/templates.index.tsx',
  'src/web/routes/templates.new.tsx',
  'src/web/routes/templates.$id.tsx',
  'src/web/components/templates/QuickCreateWizard.tsx',
  'src/web/components/templates/WizardDoneLinks.tsx',
  'src/web/components/templates/wizard/WizardProgress.tsx',
  'src/web/components/templates/wizard/WizardStepApps.tsx',
  'src/web/components/templates/wizard/WizardStepSubscriptions.tsx',
  'src/web/components/templates/wizard/WizardStepComplexity.tsx',
  'src/web/components/templates/wizard/WizardStepPolicyGroups.tsx',
  'src/web/components/templates/wizard/WizardStepMyRules.tsx',
  'src/web/components/templates/wizard/WizardStepNodePools.tsx',
  'src/web/components/templates/wizard/WizardStepModules.tsx',
  'src/web/components/templates/wizard/WizardStepSummary.tsx',
  'src/web/components/templates/TemplateSimpleRoutingTab.tsx',
  'src/web/components/templates/TemplateSimpleNodesTab.tsx',
  'src/web/components/templates/TemplateSimpleOutputTab.tsx',
  'src/web/components/templates/TemplateModulesTab.tsx',
  'src/web/components/templates/TemplateTierSwitch.tsx',
  'src/web/components/templates/detail/TemplateDetailTabs.tsx',
  'src/web/routes/templates.pools.index.tsx',
  'src/web/routes/templates.pools.$id.tsx',
  'src/web/components/pools/pool-view.ts',
  'src/web/components/pools/pool-filter-summary.ts',
  'src/web/components/pools/PoolForm.tsx',
  'src/web/components/pools/PoolCreateDialog.tsx',
  'src/web/components/builtin-edits/BuiltinEditsPanel.tsx',
  'src/web/components/history/HistoryDrawer.tsx',
  'src/web/components/history/history-view.ts',
  'src/web/components/templates/AddClientDialog.tsx',
  'src/web/routes/templates.groups.tsx',
  'src/web/components/cards/card-edits.ts',
  'src/web/components/cards/CardDetailSheet.tsx',
  'src/web/components/cards/CardFormDialog.tsx',
  'src/web/components/apps/AppPicker.tsx',
  'src/web/components/apps/AppIcon.tsx',
  'src/web/routes/welcome.tsx',
  'src/web/components/onboarding/FirstRunChoice.tsx',
  'src/web/components/settings/ExperienceModeCard.tsx',
  // B4-W9a: the pro two-pane editor is an advanced-only screen. It is scanned like every other
  // normal file; only its own `templates.pro.` prefix is exempted below.
  'src/web/components/templates/pro/TemplateProEditor.tsx',
  'src/web/components/templates/pro/ProYamlEditor.tsx',
  'src/web/components/templates/pro/ProStructureDiagram.tsx',
  // B4-W9c: the domain test tab, same advanced-only exemption (`templates.pro.` prefix).
  'src/web/components/templates/pro/ProDomainTest.tsx',
];
const NORMAL_PREFIXES = [
  'dashboard.',
  'common.',
  'error.',
  'rules.',
  'rulesets.',
  'sources.',
  'ruleLibrary.',
  'ruleDialog.',
  'ruleDetail.',
  'subscriptions.',
  'links.',
  'templates.',
  'wizard.',
  'templateDetail.',
  'pools.',
  'history.',
  'builtinEdits.',
  'import.',
  'ruleType.',
  'ruleTypeDesc.',
  'ruleInline.',
  'cards.',
  'catalog.',
  'taxonomy.',
  'apps.',
  'welcome.',
  'experience.',
];

// Explicit exceptions for advanced editing and original syntax / type-guide examples.
// The policy-group editor vocabulary stays whitelisted; advanced-only components are deliberately
// not in NORMAL_FILES. "策略组" itself is a user-facing term (design revision r2 §4.1).
const ALLOWED_TECHNICAL_PREFIXES = [
  'subscriptions.examplePolicyHint', // Localized guidance within the configuration example, not ordinary copy.
  // "其他格式（高级）" fold (design R2): group/format vocabulary lives behind one collapsed section.
  'subscriptions.group',
  'subscriptions.format',
  'subscriptions.otherFormatsTitle', // The fold's own label is the required "其他格式（高级）" wording.
  'cards.', // Policy-group editor vocabulary (matcher kinds, rule syntax placeholders).
  'catalog.', // Community scene/rule library examples.
  'templates.editor',
  // B4-W9a 专业编辑 (`/templates/pro`) is an advanced-only screen whose whole job is raw
  // mihomo YAML: the left pane is literally the user's YAML text, and the 「问题」 tab explains
  // YAML syntax errors ("第 42 行缩进不一致"). So "YAML" / "语法" / "格式" must be allowed there
  // and nowhere else — hence the trailing dot, which keeps `templates.listProEntryBtn` scanned.
  'templates.pro.',
  'templates.probe',
  'templates.version',
  'templates.rebase',
  'templates.outputFull',
  'templates.outputMinimal',
  'templateDetail.advanced',
  'import.textarea',
  'ruleTypeDesc.',
];
// "策略组" is intentionally allowed: it is the user-visible name of a policy group (r2 §4.1).
// "发布" stays in FORBIDDEN because it used to be compiler jargon; beta.4 W4 promotes it to the
// user-visible name of the publish center (「订阅中心」→「发布中心」), so that single word is
// stripped before the check below. Nothing else in FORBIDDEN is loosened.
const FORBIDDEN = /槽位|组件|发布|full|minimal|Fork|overlay|DOMAIN-|IP-CIDR|no-resolve|内核|语法|格式|YAML|LIST|JSON/i;
const ALLOWED_USER_VISIBLE_TERMS = [/发布/g];

function withoutAllowedTerms(value: string): string {
  return ALLOWED_USER_VISIBLE_TERMS.reduce((text, pattern) => text.replace(pattern, ''), value);
}

function allowed(key: string) {
  return ALLOWED_TECHNICAL_PREFIXES.some((prefix) => key.startsWith(prefix));
}

function violations(entries: Array<[string, string]>) {
  return entries.filter(([key, value]) => !allowed(key) && FORBIDDEN.test(withoutAllowedTerms(value)));
}

const dictionary: Record<string, string> = { ...zhCN, ...zhCNApps };

async function usedKeys() {
  const keys = new Set<string>();
  for (const path of NORMAL_FILES) {
    const source = await readFile(resolve(path), 'utf8');
    // Include labelKey/titleKey metadata as well as direct t() calls.
    for (const match of source.matchAll(/['"]([\w.-]+)['"]/g)) {
      if (NORMAL_PREFIXES.some((prefix) => match[1].startsWith(prefix))) keys.add(match[1]);
    }
    // Expand dynamic i18n key families such as `wizard.scenario.${id}`.
    for (const match of source.matchAll(/`([\w.-]+)\$\{/g)) {
      if (NORMAL_PREFIXES.some((prefix) => match[1].startsWith(prefix))) {
        for (const key of Object.keys(dictionary)) if (key.startsWith(match[1])) keys.add(key);
      }
    }
  }
  // API errors may be translated dynamically on every ordinary page.
  for (const key of Object.keys(dictionary)) if (key.startsWith('error.')) keys.add(key);
  // Software-catalog guidance is rendered through dynamic keys (`app.howToKey`), so scan the whole family.
  for (const key of Object.keys(dictionary)) if (key.startsWith('apps.')) keys.add(key);
  return [...keys];
}

describe('F7 ordinary-page Chinese copy', () => {
  it('scans keys used by rules, subscriptions, template list/wizard and ordinary detail tabs', async () => {
    const keys = await usedKeys();
    expect(keys.length).toBeGreaterThan(200);
    expect(keys.filter((key) => !(key in dictionary))).toEqual([]);
    expect(violations(keys.map((key) => [key, dictionary[key]]))).toEqual([]);
  });

  it('rejects every forbidden term instead of silently broadening the whitelist', () => {
    for (const term of [
      '槽位',
      '组件',
      'full',
      'minimal',
      'Fork',
      'overlay',
      'DOMAIN-SUFFIX',
      'IP-CIDR',
      'no-resolve',
      '内核',
      '语法',
      '格式',
      'YAML',
      'LIST',
      'JSON',
    ]) {
      expect(violations([['wizard.step1Desc', term]])).toHaveLength(1);
    }
    // 「发布」 is the approved publish-center name (beta.4 W4), so it passes on its own...
    expect(violations([['wizard.step1Desc', '发布']])).toEqual([]);
    expect(violations([['templateDetail.outputDesc', '发布到策略组']])).toEqual([]);
    // ...but every other forbidden word is still rejected in the same string.
    expect(violations([['wizard.step1Desc', '发布 YAML 规则']])).toHaveLength(1);
    expect(violations([['wizard.step1Desc', '发布组件']])).toHaveLength(1);
    expect(violations([['subscriptions.exampleTitle', '策略组']])).toEqual([]);
    expect(violations([['cards.subtitle', '策略组 = 一类网站走哪条线路']])).toEqual([]);
    expect(violations([['subscriptions.examplePolicyHint', '把 PROXY 换成策略组名称']])).toEqual([]);
    // Only the advanced "other formats" fold may use format vocabulary.
    expect(violations([['subscriptions.format.yaml-classical.desc', '原生 YAML 规则']])).toEqual([]);
    expect(violations([['subscriptions.appLinkHint', '复制这条地址，粘贴到软件里即可']])).toEqual([]);
    expect(violations([['subscriptions.appLinkHint', '复制这条 YAML 地址']])).toHaveLength(1);
    // Deleting a publication now legitimately says 「发布」; a bad word next to it still fails.
    expect(violations([['templates.deleteConfirmBody', '发布配置']])).toEqual([]);
    expect(violations([['templates.deleteConfirmBody', '发布配置 overlay']])).toHaveLength(1);
    expect(
      violations([
        ['templates.editorSlotsTitle', '节点槽位'],
        ['ruleTypeDesc.IP-CIDR', 'IP-CIDR 原文'],
      ]),
    ).toEqual([]);
    // The pro editor may talk about YAML syntax; ordinary template copy still may not.
    expect(violations([['templates.pro.pastePlaceholder', '在这里粘贴 mihomo 配置（YAML）…']])).toEqual([]);
    expect(violations([['templates.pro.syntax.badIndent', '第 42 行缩进不一致']])).toEqual([]);
    expect(violations([['templates.listProEntryBtn', '专业编辑 YAML']])).toHaveLength(1);
  });
});
