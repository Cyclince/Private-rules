import { parse } from 'yaml';
import { AppError } from '../../../shared/errors';
import { validateTemplateGraph } from '../model';
import { importMihomoYaml } from './mihomo-yaml';
import { parseBuiltinPolicy, splitTopLevelCommas } from './shared';
import type { ImportedTemplateResult, ImportTemplateOptions } from './types';

/** Strict routing-only entry for new native templates. Historical imports retain their old path. */
export function importNativeMihomo(text: string, options?: ImportTemplateOptions): ImportedTemplateResult {
  if (text.length > 4000000) throw new AppError('VALIDATION_FAILED', '原生配置超过大小上限。');
  let imported: ImportedTemplateResult;
  try {
    imported = importMihomoYaml(text, { ...options, routingOnly: true });
  } catch {
    throw new AppError('VALIDATION_FAILED', '原生 YAML 无法安全读取。');
  }
  delete imported.body.clientPatches;
  delete imported.body.general;
  imported.body.dns = { mode: 'custom' };
  imported.body.manualCardOrder = true;
  for (const card of imported.cards) {
    const target = card.group.candidates[0];
    if (card.ruleOnly && !card.targetCardId && target?.kind === 'builtin') card.nativeBuiltinPolicy = target.id;
    for (const matcher of card.matchers) if (matcher.kind === 'remote') matcher.nativeClient = 'mihomo';
  }
  const matchers = imported.cards.flatMap((card) => card.matchers);
  const hasGeo = matchers.some((matcher) => matcher.kind === 'geosite' || matcher.kind === 'geoip');
  imported.body.ruleOutput = { profiles: { mihomo: hasGeo ? 'native-geo' : 'url-rulesets' } };
  if (hasGeo) imported.body.legacyGeodata = true;
  imported.report.native = {
    target: 'mihomo',
    ruleCount: imported.report.importedMatchers,
    remoteCount: matchers.filter((matcher) => matcher.kind === 'remote').length,
  };
  for (const item of imported.report.items) {
    delete item.raw;
    item.message = item.message
      .replace(/https?:\/\/[^\s「」]+/gi, '[redacted]')
      .replace(/(?:password|token|secret|uuid)\s*[=:]\s*[^\s,「」]+/gi, '[redacted]');
  }
  const block = (code: string, source: string, message: string) => {
    imported.report.items.push({ severity: 'block', code, source, message });
  };
  if (imported.report.skippedCount) block('NATIVE_UNMAPPED_ROUTES', 'rules', '原生文件含未映射的路由或依赖。');
  if (!validateTemplateGraph(imported.body, new Map(imported.cards.map((card) => [card.id, card]))).ok)
    block('NATIVE_POLICY_GRAPH', 'profile', '原生配置有循环或悬空引用。');
  const checks = [
    ...imported.cards.map((card) => card.group.test),
    ...(imported.body.pools ?? []).map((pool) => pool.test),
    ...imported.body.slots.map((slot) => slot.healthCheck),
  ];
  for (const check of checks)
    if (check?.url) {
      try {
        const url = new URL(check.url);
        if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password || url.search || url.hash)
          block('NATIVE_HEALTH_CHECK_URL', 'profile', '探测地址包含不能继承的凭据或参数。');
      } catch {
        block('NATIVE_HEALTH_CHECK_URL', 'profile', '探测地址无效。');
      }
    }
  if (imported.report.items.some((item) => item.code === 'YAML_MISSING_FINAL'))
    block('NATIVE_MISSING_FINAL', 'rules', '需要显式兜底策略。');
  try {
    const document = parse(text, { maxAliasCount: 50, logLevel: 'error' });
    const groups = new Set<string>(
      (Array.isArray(document?.['proxy-groups']) ? document['proxy-groups'] : [])
        .map((group: { name?: string }) => group?.name)
        .filter((name: unknown): name is string => typeof name === 'string'),
    );
    for (const [index, rule] of (Array.isArray(document?.rules) ? document.rules : []).entries()) {
      if (typeof rule !== 'string') continue;
      const parts = splitTopLevelCommas(rule);
      const head = parts[0].toUpperCase();
      const target =
        head === 'MATCH' || head === 'FINAL'
          ? parts[1]
          : ['AND', 'OR', 'NOT'].includes(head)
            ? parts[parts.length - 1]
            : parts[2];
      if (!target || (!groups.has(target) && !parseBuiltinPolicy(target)) || /\$\{|\{\{/.test(target)) {
        block('NATIVE_RULE_POLICY', `rules[${index}]`, '规则引用未定义策略或未填充的模板变量。');
      }
    }
  } catch {
    block('NATIVE_YAML_STRUCTURE', 'profile', '原生 YAML 超出安全解析范围。');
  }
  imported.report.items.push({
    severity: 'info',
    code: 'NATIVE_ROUTING_ONLY',
    source: 'profile',
    message: '仅导入分流结构；节点需重新绑定，脚本、证书及原始客户端补丁不继承。',
  });
  return imported;
}
