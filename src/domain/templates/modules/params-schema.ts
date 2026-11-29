import type { z } from 'zod';

export type ModuleParamFieldType = 'string' | 'boolean' | 'enum' | 'string[]' | 'boolean | string[]';

export type ModuleParamFieldDescriptor = {
  field: string;
  type: ModuleParamFieldType;
  enumValues?: readonly string[];
  defaultValue: unknown;
  description: string;
  labels: {
    zhCN: string;
    zhTW: string;
    en: string;
  };
};

/**
 * Declarative UI / validation descriptor catalog for all configurable parameters on
 * built-in enhancement modules (Phase 4 §4 & §5).
 */
export const MODULE_PARAM_DESCRIPTORS: Readonly<Record<string, readonly ModuleParamFieldDescriptor[]>> = {
  'privacy-tracker-block': [
    {
      field: 'action',
      type: 'enum',
      enumValues: ['REJECT', 'REJECT-DROP'],
      defaultValue: 'REJECT',
      description: '命中隐私跟踪域名时的拦截动作（REJECT 立即拒接 / REJECT-DROP 静默丢包）。',
      labels: { zhCN: '拦截动作', zhTW: '攔截動作', en: 'reject action' },
    },
    {
      field: 'extraDomains',
      type: 'string[]',
      defaultValue: [],
      description: '额外追加拦截的域名后缀列表。',
      labels: { zhCN: '附加拦截域名', zhTW: '附加攔截網域', en: 'extra domains' },
    },
    {
      field: 'extraIps',
      type: 'string[]',
      defaultValue: [],
      description: '额外追加拦截的 IP / CIDR 列表。',
      labels: { zhCN: '附加拦截 IP', zhTW: '附加攔截 IP', en: 'extra IPs' },
    },
  ],
  'block-encrypted-dns': [
    {
      field: 'action',
      type: 'enum',
      enumValues: ['REJECT', 'REJECT-DROP'],
      defaultValue: 'REJECT-DROP',
      description: '阻断应用自带加密 DNS 时的动作（REJECT-DROP 静默丢包 / REJECT 立即拒接）。',
      labels: { zhCN: '阻断动作', zhTW: '阻斷動作', en: 'block action' },
    },
    {
      field: 'extraDomains',
      type: 'string[]',
      defaultValue: [],
      description: '额外阻断的 DoH / DoT 域名列表。',
      labels: { zhCN: '附加阻断域名', zhTW: '附加阻斷網域', en: 'extra domains' },
    },
    {
      field: 'extraIps',
      type: 'string[]',
      defaultValue: [],
      description: '额外阻断的公共 DNS IP / CIDR 列表。',
      labels: { zhCN: '附加阻断 IP', zhTW: '附加阻斷 IP', en: 'extra IPs' },
    },
  ],
  sniffer: [],
  'disable-quic': [
    {
      field: 'action',
      type: 'enum',
      enumValues: ['REJECT', 'REJECT-DROP'],
      defaultValue: 'REJECT',
      description: '拦截 UDP 443 QUIC 流量时的动作。',
      labels: { zhCN: '拦截动作', zhTW: '攔截動作', en: 'reject action' },
    },
  ],
  'game-download-direct': [
    {
      field: 'includeSteam',
      type: 'boolean',
      defaultValue: true,
      description: '启用 Steam 游戏下载 CDN 直连规则。',
      labels: { zhCN: '包含 Steam 下载直连', zhTW: '包含 Steam 下載直連', en: 'include Steam CDN' },
    },
    {
      field: 'includeEpic',
      type: 'boolean',
      defaultValue: true,
      description: '启用 Epic Games 下载域名直连规则。',
      labels: { zhCN: '包含 Epic 下载直连', zhTW: '包含 Epic 下載直連', en: 'include Epic downloads' },
    },
    {
      field: 'includeBlizzard',
      type: 'boolean',
      defaultValue: true,
      description: '启用战网 / 暴雪游戏下载域名直连规则。',
      labels: { zhCN: '包含战网下载直连', zhTW: '包含戰網下載直連', en: 'include Blizzard downloads' },
    },
  ],
  'apple-push-direct': [
    {
      field: 'includePortRule',
      type: 'boolean',
      defaultValue: false,
      description: '额外按目标端口 5223 放行 Apple APNs 推送长连接。',
      labels: { zhCN: '包含 5223 推送端口直连', zhTW: '包含 5223 推播連接埠直連', en: 'include APNs port 5223' },
    },
    {
      field: 'extraDomains',
      type: 'string[]',
      defaultValue: [],
      description: '额外直连的 Apple 推送域名列表。',
      labels: { zhCN: '附加推送域名', zhTW: '附加推播網域', en: 'extra push domains' },
    },
  ],
  'domestic-apps-direct': [
    {
      field: 'includeWechat',
      type: 'boolean',
      defaultValue: true,
      description: '强制微信相关域名直连。',
      labels: { zhCN: '包含微信直连', zhTW: '包含微信直連', en: 'include WeChat' },
    },
    {
      field: 'includeAlipay',
      type: 'boolean',
      defaultValue: true,
      description: '强制支付宝相关域名直连。',
      labels: { zhCN: '包含支付宝直连', zhTW: '包含支付寶直連', en: 'include Alipay' },
    },
    {
      field: 'includeBanks',
      type: 'boolean',
      defaultValue: true,
      description: '强制国内主要银行与银联域名直连。',
      labels: { zhCN: '包含银行直连', zhTW: '包含銀行直連', en: 'include domestic banks' },
    },
    {
      field: 'extraDomains',
      type: 'string[]',
      defaultValue: [],
      description: '额外直连的国内常用域名列表。',
      labels: { zhCN: '附加国内直连域名', zhTW: '附加國內直連網域', en: 'extra domestic domains' },
    },
  ],
  'tunnel-direct': [
    {
      field: 'includeTailscale',
      type: 'boolean',
      defaultValue: true,
      description: '包含 Tailscale 组网域名与 CGNAT 网段直连。',
      labels: { zhCN: '包含 Tailscale 直连', zhTW: '包含 Tailscale 直連', en: 'include Tailscale' },
    },
    {
      field: 'includeCloudflareTunnel',
      type: 'boolean',
      defaultValue: true,
      description: '包含 Cloudflare Tunnel / WARP 相关域名与端口直连。',
      labels: {
        zhCN: '包含 Cloudflare Tunnel 直连',
        zhTW: '包含 Cloudflare Tunnel 直連',
        en: 'include Cloudflare Tunnel',
      },
    },
    {
      field: 'includeZeroTier',
      type: 'boolean',
      defaultValue: true,
      description: '包含 ZeroTier 组网域名与默认端口直连。',
      labels: { zhCN: '包含 ZeroTier 直连', zhTW: '包含 ZeroTier 直連', en: 'include ZeroTier' },
    },
  ],
  'bt-direct': [
    {
      field: 'includeProcessNames',
      type: 'boolean',
      defaultValue: true,
      description: '按下载器进程名（qBittorrent / Transmission / Aria2 等）直连。',
      labels: { zhCN: '按下载进程直连', zhTW: '依下載程序直連', en: 'match download processes' },
    },
    {
      field: 'includeDefaultPorts',
      type: 'boolean',
      defaultValue: true,
      description: '放行 BT 常见监听与 DHT 端口直连。',
      labels: { zhCN: '按 BT 默认端口直连', zhTW: '依 BT 預設連接埠直連', en: 'match default BT ports' },
    },
    {
      field: 'extraDomains',
      type: 'string[]',
      defaultValue: [],
      description: '额外直连的 Tracker 或 PT 域名列表。',
      labels: { zhCN: '附加 Tracker 域名', zhTW: '附加 Tracker 網域', en: 'extra tracker domains' },
    },
  ],
  'dns-leak-guard': [
    {
      field: 'finalGroupName',
      type: 'string',
      defaultValue: '🔒 防泄漏兜底',
      description: '防泄漏专用兜底代理组名称（不含 DIRECT 候选）。',
      labels: { zhCN: '兜底组名称', zhTW: '兜底組名稱', en: 'fallback group name' },
    },
    {
      field: 'emptyFallback',
      type: 'enum',
      enumValues: ['REJECT', 'REJECT-DROP'],
      defaultValue: 'REJECT-DROP',
      description: '当可用代理组为空时的最终阻断方式。',
      labels: { zhCN: '空组回退动作', zhTW: '空組回退動作', en: 'empty fallback action' },
    },
    {
      field: 'proxyNameservers',
      type: 'string[]',
      defaultValue: ['https://1.1.1.1/dns-query', 'https://dns.google/dns-query'],
      description: '代理侧默认使用的远程加密 DoH 服务器列表。',
      labels: { zhCN: '代理加密 DNS 列表', zhTW: '代理加密 DNS 清單', en: 'proxy DoH nameservers' },
    },
  ],
  'ip-no-resolve': [],
  'tun-mode': [
    {
      field: 'stack',
      type: 'enum',
      enumValues: ['mixed', 'gvisor', 'system'],
      defaultValue: 'mixed',
      description: 'TUN 内核协议栈模式（mixed 兼顾性能与兼容 / gvisor 用户态 / system 系统态）。',
      labels: { zhCN: '协议栈', zhTW: '協定堆疊', en: 'TUN stack' },
    },
    {
      field: 'autoRoute',
      type: 'boolean',
      defaultValue: true,
      description: '自动接管系统全局路由表。',
      labels: { zhCN: '自动路由', zhTW: '自動路由', en: 'auto-route' },
    },
    {
      field: 'autoDetectInterface',
      type: 'boolean',
      defaultValue: true,
      description: '自动检测默认出站网卡，避免路由回环。',
      labels: { zhCN: '自动识别网卡', zhTW: '自動識別網卡', en: 'auto-detect interface' },
    },
    {
      field: 'dnsHijack',
      type: 'boolean | string[]',
      defaultValue: ['any:53'],
      description: 'DNS 劫持监听地址列表（如 ["any:53"]，设为 false 可禁用劫持）。',
      labels: { zhCN: 'DNS 劫持', zhTW: 'DNS 劫持', en: 'DNS hijack' },
    },
  ],
};

export function getModuleParamDescriptors(moduleId: string): readonly ModuleParamFieldDescriptor[] {
  return MODULE_PARAM_DESCRIPTORS[moduleId] ?? [];
}

export function getDefaultModuleParams(moduleId: string): Record<string, unknown> | undefined {
  const fields = MODULE_PARAM_DESCRIPTORS[moduleId];
  if (!fields || fields.length === 0) return undefined;
  const result: Record<string, unknown> = {};
  for (const item of fields) {
    result[item.field] = Array.isArray(item.defaultValue) ? [...item.defaultValue] : item.defaultValue;
  }
  return result;
}

export function getModuleParamFieldLabel(
  moduleId: string,
  fieldKey: string,
  locale: 'zh-CN' | 'zh-TW' | 'en',
): string | undefined {
  const fields = MODULE_PARAM_DESCRIPTORS[moduleId];
  const entry = fields?.find((f) => f.field === fieldKey);
  if (!entry) return undefined;
  if (locale === 'zh-TW') return entry.labels.zhTW;
  if (locale === 'en') return entry.labels.en;
  return entry.labels.zhCN;
}

const FORBIDDEN_PARAM_KEYS = new Set(['__proto__', 'constructor', 'prototype']);

function isPlainParamObject(value: unknown): value is Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const proto = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
}

export function validateModuleParamsValue(
  moduleId: string,
  params: unknown,
  zodSchema?: z.ZodType<Record<string, unknown>>,
): { ok: true } | { ok: false; message: string } {
  if (params === undefined) return { ok: true };
  if (!isPlainParamObject(params)) {
    return { ok: false, message: '模块参数必须是普通键值对象。' };
  }
  const descriptors = getModuleParamDescriptors(moduleId);
  const allowedFields = new Set(descriptors.map((d) => d.field));
  const record = params;
  for (const key of Reflect.ownKeys(record)) {
    if (typeof key !== 'string' || FORBIDDEN_PARAM_KEYS.has(key) || !allowedFields.has(key)) {
      return { ok: false, message: `模块「${moduleId}」不支持参数「${String(key)}」。` };
    }
  }
  if (!zodSchema) {
    if (Object.keys(record).length > 0) {
      return { ok: false, message: `模块「${moduleId}」不包含可编辑参数。` };
    }
    return { ok: true };
  }
  const parsed = zodSchema.safeParse(record);
  if (!parsed.success) {
    const issue = parsed.error.issues[0];
    return {
      ok: false,
      message: issue ? `模块参数「${issue.path.join('.') || 'params'}」无效：${issue.message}` : '模块参数格式无效。',
    };
  }
  return { ok: true };
}
