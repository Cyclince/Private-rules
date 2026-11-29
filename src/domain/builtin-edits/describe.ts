import type { BuiltinEditOp } from '../../shared/schemas/builtin-edit';
import type { Matcher, PolicyRef } from '../../shared/schemas/card';
import type { NodePool } from '../../shared/schemas/template';
import { getModuleParamFieldLabel } from '../templates/modules';
import type { EditableBuiltinObject } from './ops';

export type BuiltinEditLocale = 'zh-CN' | 'zh-TW' | 'en';

export function getOrphanedOpLabel(locale: BuiltinEditLocale = 'zh-CN'): string {
  if (locale === 'zh-TW') return '此項已不存在';
  if (locale === 'en') return 'This item no longer exists';
  return '此项已不存在';
}

type FieldLabels = {
  zhCN: string;
  zhTW: string;
  en: string;
};

const FIELD_LABELS: Readonly<Record<string, FieldLabels>> = {
  name: { zhCN: '名称', zhTW: '名稱', en: 'name' },
  icon: { zhCN: '图标', zhTW: '圖示', en: 'icon' },
  sources: { zhCN: '节点来源', zhTW: '節點來源', en: 'node sources' },
  include: { zhCN: '包含关键词', zhTW: '包含關鍵詞', en: 'include filter' },
  exclude: { zhCN: '排除关键词', zhTW: '排除關鍵詞', en: 'exclude filter' },
  region: { zhCN: '地区', zhTW: '地區', en: 'region' },
  kind: { zhCN: '节点池类型', zhTW: '節點池類型', en: 'pool kind' },
  type: { zhCN: '选择方式', zhTW: '選擇方式', en: 'selection mode' },
  members: { zhCN: '成员池', zhTW: '成員池', en: 'member pools' },
  hidden: { zhCN: '隐藏状态', zhTW: '隱藏狀態', en: 'hidden state' },
  test: { zhCN: '测速设置', zhTW: '測速設定', en: 'health check' },
  'test.url': { zhCN: '测速地址', zhTW: '測速網址', en: 'health check URL' },
  'test.intervalSec': { zhCN: '测速间隔', zhTW: '測速間隔', en: 'health check interval' },
  'test.toleranceMs': { zhCN: '测速容差', zhTW: '測速容差', en: 'health check tolerance' },
  category: { zhCN: '分类', zhTW: '分類', en: 'category' },
  stage: { zhCN: '匹配阶段', zhTW: '匹配階段', en: 'matching stage' },
  group: { zhCN: '设置', zhTW: '設定', en: 'group settings' },
  'group.type': { zhCN: '选择方式', zhTW: '選擇方式', en: 'selection mode' },
  'group.candidates': { zhCN: '候选去向', zhTW: '候選去向', en: 'candidates' },
  'group.test': { zhCN: '测速设置', zhTW: '測速設定', en: 'health check' },
  'group.test.url': { zhCN: '测速地址', zhTW: '測速網址', en: 'health check URL' },
  'group.test.intervalSec': { zhCN: '测速间隔', zhTW: '測速間隔', en: 'health check interval' },
  'group.test.toleranceMs': { zhCN: '测速容差', zhTW: '測速容差', en: 'health check tolerance' },
  matchers: { zhCN: '规则来源', zhTW: '規則來源', en: 'rule sources' },
  description: { zhCN: '说明', zhTW: '說明', en: 'description' },
  defaultEnabled: { zhCN: '默认开启', zhTW: '預設開啟', en: 'default enabled' },
  tierDefaults: { zhCN: '各档位默认状态', zhTW: '各檔位預設狀態', en: 'tier defaults' },
  'tierDefaults.simple': { zhCN: '极简模式默认开启', zhTW: '極簡模式預設開啟', en: 'simple mode default' },
  'tierDefaults.advanced': { zhCN: '推荐模式默认开启', zhTW: '推薦模式預設開啟', en: 'advanced mode default' },
  'tierDefaults.pro': { zhCN: '专业模式默认开启', zhTW: '專業模式預設開啟', en: 'pro mode default' },
  order: { zhCN: '执行顺序', zhTW: '執行順序', en: 'execution order' },
  affects: { zhCN: '影响范围', zhTW: '影響範圍', en: 'affected areas' },
  conflictsWith: { zhCN: '互斥模块', zhTW: '互斥模組', en: 'mutually exclusive modules' },
  conflictReasons: { zhCN: '互斥原因', zhTW: '互斥原因', en: 'incompatibility notes' },
  supportedClients: { zhCN: '支持客户端', zhTW: '支援客戶端', en: 'supported clients' },
  params: { zhCN: '模块参数', zhTW: '模組參數', en: 'module parameters' },
  'baseBody.slots': { zhCN: '节点槽位', zhTW: '節點槽位', en: 'node slots' },
  'baseBody.poolRefs': { zhCN: '引用节点池', zhTW: '引用節點池', en: 'pool references' },
  'baseBody.pools': { zhCN: '节点池', zhTW: '節點池', en: 'node pools' },
  'baseBody.cards': { zhCN: '规则分组', zhTW: '規則分組', en: 'rule cards' },
  'baseBody.groupMode': { zhCN: '策略模式', zhTW: '策略模式', en: 'group mode' },
  'baseBody.complexity': { zhCN: '默认档位', zhTW: '預設檔位', en: 'complexity tier' },
  'baseBody.combineMode': { zhCN: '多机场合并方式', zhTW: '多機場合併方式', en: 'node combine mode' },
  'baseBody.final': { zhCN: '兜底去向', zhTW: '兜底去向', en: 'final target' },
  'baseBody.output': { zhCN: '输出档位', zhTW: '輸出檔位', en: 'output profile' },
  'baseBody.dns': { zhCN: 'DNS 设置', zhTW: 'DNS 設定', en: 'DNS settings' },
  'baseBody.dns.mode': { zhCN: 'DNS 模式', zhTW: 'DNS 模式', en: 'DNS mode' },
  'baseBody.dns.enable': { zhCN: 'DNS 开关', zhTW: 'DNS 開關', en: 'DNS enable' },
  'baseBody.dns.ipv6': { zhCN: 'DNS IPv6', zhTW: 'DNS IPv6', en: 'DNS IPv6' },
  'baseBody.dns.nameserver': { zhCN: '默认 DNS 服务器', zhTW: '預設 DNS 伺服器', en: 'nameservers' },
  'baseBody.dns.fallback': { zhCN: '备用 DNS 服务器', zhTW: '備用 DNS 伺服器', en: 'fallback nameservers' },
  'baseBody.dns.defaultNameserver': {
    zhCN: '引导 DNS 服务器',
    zhTW: '引導 DNS 伺服器',
    en: 'bootstrap nameservers',
  },
  'baseBody.dns.proxyServerNameserver': {
    zhCN: '代理节点解析 DNS',
    zhTW: '代理節點解析 DNS',
    en: 'proxy server nameservers',
  },
  'baseBody.dns.fakeIpFilter': { zhCN: 'Fake-IP 过滤列表', zhTW: 'Fake-IP 過濾清單', en: 'Fake-IP filter' },
  'baseBody.dns.respectRules': { zhCN: '按规则解析 DNS', zhTW: '依規則解析 DNS', en: 'DNS respect rules' },
  'baseBody.general': { zhCN: '通用设置', zhTW: '通用設定', en: 'general settings' },
  'baseBody.general.testUrl': { zhCN: '默认测速地址', zhTW: '預設測速網址', en: 'default health check URL' },
  'baseBody.general.testIntervalSec': {
    zhCN: '默认测速间隔',
    zhTW: '預設測速間隔',
    en: 'default health check interval',
  },
  'baseBody.general.ipv6': { zhCN: '通用 IPv6 开关', zhTW: '通用 IPv6 開關', en: 'general IPv6' },
  'baseBody.general.allowLan': { zhCN: '局域网共享', zhTW: '區域網路共享', en: 'allow LAN' },
  'baseBody.general.mixedPort': { zhCN: '混合代理端口', zhTW: '混合代理連接埠', en: 'mixed port' },
  'baseBody.general.logLevel': { zhCN: '日志级别', zhTW: '日誌層級', en: 'log level' },
  'baseBody.modules': { zhCN: '增强模块开关', zhTW: '增強模組開關', en: 'enhancement modules' },
  'baseBody.legacyGeodata': { zhCN: '兼容旧版地理库', zhTW: '相容舊版地理庫', en: 'legacy geodata' },
};

function isPoolLike(base: unknown): base is NodePool {
  return Boolean(base && typeof base === 'object' && 'sources' in base && !('matchers' in base));
}

function isModuleLike(base: unknown): boolean {
  return Boolean(base && typeof base === 'object' && 'tierDefaults' in base && 'supportedClients' in base);
}

function isTemplateLike(base: unknown): boolean {
  return Boolean(base && typeof base === 'object' && 'baseBody' in base && 'baseKind' in base);
}

function getFieldLabel(
  path: string,
  locale: BuiltinEditLocale,
  base?: EditableBuiltinObject | { name?: string; id?: string },
): string {
  if (path.startsWith('params.') && base && typeof (base as { id?: string }).id === 'string') {
    const paramKey = path.slice('params.'.length);
    const paramLabel = getModuleParamFieldLabel((base as { id: string }).id, paramKey, locale);
    if (paramLabel) return paramLabel;
  }
  const entry = FIELD_LABELS[path];
  if (!entry) return path;
  if (locale === 'zh-TW') return entry.zhTW;
  if (locale === 'en') return entry.en;
  return entry.zhCN;
}

function getAtPath(obj: unknown, path: string): unknown {
  let current: unknown = obj;
  for (const segment of path.split('.')) {
    if (!current || typeof current !== 'object' || Array.isArray(current)) return undefined;
    current = (current as Record<string, unknown>)[segment];
  }
  return current;
}

function formatMatcherLabel(matcher: Matcher, locale: BuiltinEditLocale): string {
  switch (matcher.kind) {
    case 'catalog':
      return matcher.entryId;
    case 'ruleset':
      return matcher.ruleSetId;
    case 'geosite':
      return `geosite:${matcher.name}`;
    case 'geoip':
      return `geoip:${matcher.name}`;
    case 'remote':
      return matcher.url;
    case 'inline':
      return locale === 'en'
        ? `${matcher.conditions.length} inline rule(s)`
        : locale === 'zh-TW'
          ? `${matcher.conditions.length} 條自訂規則`
          : `${matcher.conditions.length} 条自定规则`;
  }
}

function formatPolicyRefLabel(ref: PolicyRef): string {
  switch (ref.kind) {
    case 'builtin':
      return ref.id;
    case 'card':
      return ref.cardId;
    case 'region':
      return ref.regionGroupId;
    case 'pool':
      return ref.poolId;
    case 'slot':
      return ref.slotId;
  }
}

function formatValue(path: string, value: unknown, locale: BuiltinEditLocale): string {
  if (value === undefined || value === null) {
    return locale === 'en' ? 'empty' : '空';
  }
  if (typeof value === 'boolean') {
    if (locale === 'en') return value ? 'enabled' : 'disabled';
    if (locale === 'zh-TW') return value ? '開啟' : '關閉';
    return value ? '开启' : '关闭';
  }
  if (typeof value === 'number') {
    if (
      path === 'test.intervalSec' ||
      path === 'group.test.intervalSec' ||
      path === 'baseBody.general.testIntervalSec'
    ) {
      return locale === 'en' ? `${value}s` : `${value} 秒`;
    }
    if (path === 'test.toleranceMs' || path === 'group.test.toleranceMs') {
      return locale === 'en' ? `${value}ms` : `${value} 毫秒`;
    }
    return String(value);
  }
  if (typeof value === 'string') {
    return value;
  }
  if (Array.isArray(value)) {
    return value.map((item) => formatValue(path, item, locale)).join(', ');
  }
  if (typeof value === 'object' && 'kind' in value) {
    const obj = value as Record<string, unknown>;
    if (
      obj.kind === 'catalog' ||
      obj.kind === 'ruleset' ||
      obj.kind === 'geosite' ||
      obj.kind === 'geoip' ||
      obj.kind === 'remote' ||
      obj.kind === 'inline'
    ) {
      return formatMatcherLabel(value as Matcher, locale);
    }
    if (
      obj.kind === 'builtin' ||
      obj.kind === 'card' ||
      obj.kind === 'region' ||
      obj.kind === 'pool' ||
      obj.kind === 'slot'
    ) {
      return formatPolicyRefLabel(value as PolicyRef);
    }
  }
  if (typeof value === 'object') {
    const obj = value as Record<string, unknown>;
    if (typeof obj.cardId === 'string') {
      return obj.cardId;
    }
    if (typeof obj.name === 'string') {
      return obj.name;
    }
    if (typeof obj.id === 'string') {
      return obj.id;
    }
  }
  return JSON.stringify(value);
}

function resolveArrayTargetLabel(
  op: Extract<BuiltinEditOp, { op: 'remove' | 'move' }>,
  base: unknown,
  locale: BuiltinEditLocale,
): string {
  if (op.value !== undefined) {
    return formatValue(op.path, op.value, locale);
  }
  const idx = op.op === 'remove' ? op.index : op.fromIndex;
  if (idx !== undefined) {
    const arr = getAtPath(base, op.path);
    if (Array.isArray(arr) && idx >= 0 && idx < arr.length) {
      return formatValue(op.path, arr[idx], locale);
    }
    return locale === 'en' ? `item #${idx + 1}` : `第 ${idx + 1} 项`;
  }
  return '';
}

function formatSubject(
  base: EditableBuiltinObject | { name?: string; id?: string },
  locale: BuiltinEditLocale,
): string {
  const rawName = (base as { name?: string })?.name?.trim() || (base as { id?: string })?.id || '';
  if (locale === 'en') {
    if (isPoolLike(base)) return `"${rawName}" pool`;
    if (isModuleLike(base)) return `"${rawName}" module`;
    if (isTemplateLike(base)) return `"${rawName}" starter template`;
    return `"${rawName}"`;
  }
  if (locale === 'zh-TW') {
    if (isPoolLike(base)) return `『${rawName}』池`;
    if (isModuleLike(base)) return `『${rawName}』模組`;
    if (isTemplateLike(base)) return `『${rawName}』預設範本`;
    return `『${rawName}』`;
  }
  if (isPoolLike(base)) return `『${rawName}』池`;
  if (isModuleLike(base)) return `『${rawName}』模块`;
  if (isTemplateLike(base)) return `『${rawName}』预设模板`;
  return `『${rawName}』`;
}

/**
 * Formats a single `BuiltinEditOp` into a plain-language sentence in zh-CN, zh-TW, or en
 * without technical terms such as overlay, rebase, conflict, anchor, V1/V2, or copy suffix.
 */
export function describeOp(
  op: BuiltinEditOp,
  base: EditableBuiltinObject | { name?: string; id?: string },
  locale: BuiltinEditLocale = 'zh-CN',
): string {
  const subject = formatSubject(base, locale);
  const fieldLabel = getFieldLabel(op.path, locale, base);

  if (op.op === 'set') {
    if (op.value === undefined || op.value === null) {
      if (locale === 'en') return `Clear ${fieldLabel} of ${subject}`;
      if (locale === 'zh-TW') return `清除${subject}的${fieldLabel}`;
      return `清除${subject}的${fieldLabel}`;
    }
    const formattedVal = formatValue(op.path, op.value, locale);
    if (locale === 'en') return `Set ${fieldLabel} of ${subject} to ${formattedVal}`;
    if (locale === 'zh-TW') return `把${subject}的${fieldLabel}改為 ${formattedVal}`;
    return `把${subject}的${fieldLabel}改为 ${formattedVal}`;
  }

  if (op.op === 'add') {
    const formattedVal = formatValue(op.path, op.value, locale);
    if (locale === 'en') return `Add ${formattedVal} to ${fieldLabel} of ${subject}`;
    if (locale === 'zh-TW') return `向${subject}新增${fieldLabel} ${formattedVal}`;
    return `向${subject}添加${fieldLabel} ${formattedVal}`;
  }

  if (op.op === 'remove') {
    if (op.index === undefined && op.value === undefined) {
      if (locale === 'en') return `Clear ${fieldLabel} of ${subject}`;
      return `清除${subject}的${fieldLabel}`;
    }
    const itemLabel = resolveArrayTargetLabel(op, base, locale);
    if (locale === 'en') return `Remove ${itemLabel} from ${fieldLabel} of ${subject}`;
    if (locale === 'zh-TW') return `從${subject}移除${fieldLabel} ${itemLabel}`;
    return `从${subject}里移除${fieldLabel} ${itemLabel}`;
  }

  // move
  const itemLabel = resolveArrayTargetLabel(op, base, locale);
  const pos = op.toIndex + 1;
  if (locale === 'en') return `Move ${itemLabel} in ${fieldLabel} of ${subject} to position ${pos}`;
  if (locale === 'zh-TW') return `調整${subject}中${fieldLabel} ${itemLabel} 的順序到第 ${pos} 位`;
  return `调整${subject}中${fieldLabel} ${itemLabel} 的顺序到第 ${pos} 位`;
}

export function summarizeBuiltinEditOps(
  ops: readonly BuiltinEditOp[],
  base: EditableBuiltinObject | { name?: string; id?: string },
  locale: BuiltinEditLocale = 'zh-CN',
): string {
  if (ops.length === 0) {
    return locale === 'en' ? 'Reset to default' : locale === 'zh-TW' ? '恢復預設' : '恢复默认';
  }
  if (ops.length === 1) {
    return describeOp(ops[0], base, locale);
  }
  const first = describeOp(ops[0], base, locale);
  if (locale === 'en') {
    return `${ops.length} changes: ${first}`;
  }
  if (locale === 'zh-TW') {
    return `共 ${ops.length} 項改動：${first}`;
  }
  return `共 ${ops.length} 项改动：${first}`;
}
