import { RULE_TYPE_VALUES, type RuleType } from './schemas/rule';

/**
 * 规则类型 × 输出目标的矩阵（beta.4 W15）。
 *
 * 依据：`docs/research/rule-type-support-2026-11.md`（2026-11-28 调研）与
 * `docs/design-beta4.md` §G。每个输出目标一行，注释里是官方来源；调研表里
 * 标为「未确认」的格子一律按 `drop` 处理——宁可少写几行，也不要让客户端解析报错。
 *
 * 这张表描述的是**规则集订阅输出的策略**，不是客户端能力的绝对清单：某个客户端
 * 原生可能支持某类型，但与其它客户端共用同一个 `.yaml` 文件时仍会被丢弃（例如 Stash
 * 原生支持 USER-AGENT / URL-REGEX，而共享 `.yaml` 要照顾不支持它们的 mihomo 系）。
 * 原生支持事实保留在调研文档里；W14 的完整配置编译器如需按客户端能力输出，必须
 * 另行查能力表，不能拿这张表当作「该软件不支持」的结论。
 *
 * 三档取值：
 *   `supported`      原样输出
 *   `rewrite:<类型>` 改写成目标客户端的写法（如 Loon 的 DST-PORT → DEST-PORT）
 *   `drop`           输出时静默跳过，只写进兼容性报告
 *
 * 1.0.7 兼容：1.0.7 的格式化器对规则类型不做任何过滤（`src/lib/formatters/index.ts` 的 `list()` /
 * `yaml()` / `quantumultX()` 逐条输出 `TYPE,value`，只看 `enabled`），因此它实际输出的 10 种类型
 * （DOMAIN、DOMAIN-SUFFIX、DOMAIN-KEYWORD、IP-CIDR、SRC-IP-CIDR、IP-ASN、DST-PORT、SRC-PORT、
 * GEOSITE、GEOIP）在 1.1 里必须保持 1.0.7 的输出：能输出就输出、改写就改写、跳过就跳过。依据是
 * 1.0.7 源码与夹具 `tests/fixtures/legacy-db/expected-10-types/`（由 1.0.7 commit `5cb9012` 实际
 * 生成）。调研表建议的 `SRC-IP` / `DEST-PORT` 改写（Surge、Stash、Surfboard）与 1.0.7 实测输出冲突，
 * 按「1.0.7 输出优先」保留旧写法。只有 1.1 新增的 5 种类型（PROCESS-NAME、DOMAIN-REGEX、
 * URL-REGEX、USER-AGENT、NETWORK）按调研表的「未确认一律 drop」过滤。
 */
export type RuleTypeSupport = 'supported' | 'drop' | `rewrite:${string}`;
export type RuleTypeSupportRow = Record<RuleType, RuleTypeSupport>;

export const RULE_TYPE_SUPPORT_FORMATTER_IDS = [
  'surge',
  'surge-mac',
  'shadowrocket',
  'egern',
  'surfboard',
  'loon',
  'quantumult-x',
  'stash',
  'clash',
  'mihomo',
  'openclash',
  'clash-verge',
  'yaml',
  'yaml-classical',
  'yaml-domain',
  'yaml-ipcidr',
  'sing-box',
  'json',
  'v2ray',
  'general',
  'url',
] as const;

export type RuleTypeSupportFormatterId = (typeof RULE_TYPE_SUPPORT_FORMATTER_IDS)[number];

/**
 * 1.0.7 原样输出（`list()` / `yaml()` / `quantumultX()` / `url()`）的 10 种类型。
 *
 * 依据：1.0.7 源码 `src/lib/formatters/index.ts`——这些格式化器逐条写 `TYPE,value`，不按类型过滤；
 * 以及夹具 `tests/fixtures/legacy-db/expected-10-types/`（1.0.7 commit `5cb9012` 实际生成，
 * 2026-11-29）：`.list` / `.yaml` / `-loon.list` / `-qx.list` / `.txt` 里都有 GEOSITE、GEOIP、IP-ASN。
 */
const RULE_TYPES_PRINTED_BY_1_0_7: readonly RuleType[] = [
  'DOMAIN',
  'DOMAIN-SUFFIX',
  'DOMAIN-KEYWORD',
  'IP-CIDR',
  'SRC-IP-CIDR',
  'IP-ASN',
  'DST-PORT',
  'SRC-PORT',
  'GEOSITE',
  'GEOIP',
];

/**
 * 1.0.7 的 sing-box / `.json` 只有这 7 种映射分支（`singBoxJson()`），GEOSITE、GEOIP、IP-ASN
 * 在 1.0.7 里本来就被静默跳过，这里保持一致（1.0.7 跳过，1.1 也跳过）。
 */
const RULE_TYPES_IN_1_0_7_SING_BOX: readonly RuleType[] = [
  'DOMAIN',
  'DOMAIN-SUFFIX',
  'DOMAIN-KEYWORD',
  'IP-CIDR',
  'SRC-IP-CIDR',
  'DST-PORT',
  'SRC-PORT',
];

type RowOverrides = Partial<RuleTypeSupportRow>;

/**
 * `legacy`：1.0.7 会原样输出的 10 种类型 `supported`，其余（1.1 新增类型）默认 `drop`。
 * `legacy-sing-box`：1.0.7 的 sing-box / JSON 只写 7 种，GEOSITE / GEOIP / IP-ASN `drop`。
 * `all`：默认全部支持，再逐个覆盖成 `drop` / `rewrite`。
 */
type SupportBase = 'legacy' | 'legacy-sing-box' | 'all';

function supportRow(base: SupportBase, overrides: RowOverrides): RuleTypeSupportRow {
  const row = {} as RuleTypeSupportRow;
  for (const type of RULE_TYPE_VALUES) {
    if (base === 'all') row[type] = 'supported';
    else if (base === 'legacy') row[type] = RULE_TYPES_PRINTED_BY_1_0_7.includes(type) ? 'supported' : 'drop';
    else row[type] = RULE_TYPES_IN_1_0_7_SING_BOX.includes(type) ? 'supported' : 'drop';
  }
  return { ...row, ...overrides };
}

/**
 * Surge iOS：manual.nssurge.com/rules/process.html——「Surge iOS ignores these rules」，
 * 规则集里的无效行只被跳过并警告，因此保留 PROCESS-NAME 对 iOS 安全；
 * 规则集 URL-REGEX / USER-AGENT 官方文档有列出。IP-ASN / GEOIP 是 1.0.7 就输出的类型。
 */
const SURGE_IOS_ROW = supportRow('legacy', {
  NETWORK: 'rewrite:PROTOCOL',
  'USER-AGENT': 'supported',
  'URL-REGEX': 'supported',
  // manual.nssurge.com/rules/process.html：iOS 忽略进程规则，Mac 完整支持。
  'PROCESS-NAME': 'supported',
});

/** Surge for Mac：manual.nssurge.com/rules/process.html（与 iOS 同一行，进程规则在 Mac 上生效）。 */
const SURGE_MAC_ROW: RuleTypeSupportRow = SURGE_IOS_ROW;

/**
 * Shadowrocket 没有官方规则文档（docs/research/rule-type-support-2026-11.md）：
 * 1.0.7 原样输出的 10 种类型保持原样（它历史上一直用同一个 `list()`），1.1 新增类型
 * 按保守策略 `drop`。用户没有提供 beta.3 出问题的客户端，因此这里不做任何归因。
 */
const SHADOWROCKET_ROW = supportRow('legacy', {});

/** Egern：egernapp.com/docs/configuration/rules（文档没有进程规则）。 */
const EGERN_ROW = supportRow('legacy', {
  'DOMAIN-REGEX': 'supported',
  'URL-REGEX': 'supported',
  'USER-AGENT': 'supported',
});

/** Surfboard：getsurfboard.com/docs/profile-format/rule（Android 用包名做 PROCESS-NAME）。 */
const SURFBOARD_ROW = supportRow('legacy', {
  'PROCESS-NAME': 'supported',
  'USER-AGENT': 'supported',
  NETWORK: 'rewrite:PROTOCOL',
});

/**
 * Loon：nsloon.app/docs/Rule/。`DST-PORT → DEST-PORT` 与 `NETWORK → PROTOCOL` 的改写沿用 1.0.7
 * 的实现（1.0.7 的 `list(category, true)` 只改写 DST-PORT），夹具 `-loon.list` 可证。
 */
const LOON_ROW = supportRow('legacy', {
  'DST-PORT': 'rewrite:DEST-PORT',
  NETWORK: 'rewrite:PROTOCOL',
  'USER-AGENT': 'supported',
  'URL-REGEX': 'supported',
});

/**
 * Quantumult X：官方 sample.conf。`DOMAIN* → HOST*` 沿用 1.0.7 的实现
 * （1.0.7 的 `qxType()`），夹具 `-qx.list` 可证；1.0.7 不跳过的类型这里也不跳过。
 */
const QUANTUMULT_X_ROW = supportRow('legacy', {
  DOMAIN: 'rewrite:HOST',
  'DOMAIN-SUFFIX': 'rewrite:HOST-SUFFIX',
  'DOMAIN-KEYWORD': 'rewrite:HOST-KEYWORD',
  'USER-AGENT': 'supported',
});

/**
 * Stash / `.yaml` / `.yml` / `_Classical.yaml` 共用同一个 YAML 规则集文件，都使用 `yaml` 行。
 * 矩阵记录的是这份**共享输出**的能力交集：mihomo 系不支持 URL-REGEX / USER-AGENT
 * （wiki.metacubex.one/en/config/rules/），所以两者都丢弃；进程规则在 Surge/Stash 的 iOS
 * 版本上被忽略而不报错（manual.nssurge.com/rules/process.html、stash.wiki/rules/rule-types），
 * 因此保留，让共用的桌面客户端（Clash Verge、OpenClash 等）拿到进程规则。
 * Stash 原生是否支持这些类型见 `docs/research/rule-type-support-2026-11.md`；
 * W14 的完整配置接线必须按原生能力单独处理，不能拿这张表当「Stash 不支持」。
 */
const YAML_ROW = supportRow('legacy', {
  'DOMAIN-REGEX': 'supported',
  NETWORK: 'supported',
  // mihomo 系支持；Stash 在 iOS 上会忽略，不报错。
  'PROCESS-NAME': 'supported',
});

/**
 * sing-box：sing-box.sagernet.org/configuration/route/rule/（App Store 版无进程规则）。
 * GEOSITE / GEOIP / IP-ASN 在 1.0.7 的 `singBoxJson()` 里就没有分支，1.0.7 已经跳过它们；
 * 夹具 `-sing-box.json` 里没有这三类规则，所以这里保持 `drop`。
 */
const SING_BOX_ROW = supportRow('legacy-sing-box', {
  'DOMAIN-REGEX': 'supported',
  NETWORK: 'supported',
});

/** V2Ray：.list 由 v2rayN 等客户端手动导入；1.0.7 输出什么就继续输出什么。 */
const V2RAY_ROW = supportRow('legacy', {});

/** 通用 LIST / `.conf`：1.0.7 原样输出 10 种类型，1.1 新增类型不输出。 */
const GENERAL_ROW = supportRow('legacy', {});

export const RULE_TYPE_SUPPORT: Record<RuleTypeSupportFormatterId, RuleTypeSupportRow> = {
  surge: SURGE_IOS_ROW,
  'surge-mac': SURGE_MAC_ROW,
  shadowrocket: SHADOWROCKET_ROW,
  egern: EGERN_ROW,
  surfboard: SURFBOARD_ROW,
  loon: LOON_ROW,
  'quantumult-x': QUANTUMULT_X_ROW,
  // Stash 与 mihomo 系共用 `.yaml` 输出，必须与 `yaml` 行完全一致。
  stash: YAML_ROW,
  clash: YAML_ROW,
  mihomo: YAML_ROW,
  openclash: YAML_ROW,
  'clash-verge': YAML_ROW,
  yaml: YAML_ROW,
  'yaml-classical': YAML_ROW,
  // `.yaml` 家族里的 Domain / IP·Port 变体由 formatter 自己按 1.0.7 的硬编码筛选
  // （`domainYaml()` / `ipcidrYaml()`），不查矩阵；这两行只是为了矩阵完整性。
  'yaml-domain': YAML_ROW,
  'yaml-ipcidr': YAML_ROW,
  'sing-box': SING_BOX_ROW,
  json: SING_BOX_ROW,
  v2ray: V2RAY_ROW,
  general: GENERAL_ROW,
  // `.txt` 只输出规则值（没有类型），不参与过滤，保持 1.0.7 原样。
  url: supportRow('all', {}),
};

/** 兼容性报告里展示的格式化器顺序（与订阅中心的客户端顺序一致）。 */
export const COMPATIBILITY_REPORT_FORMATTER_IDS: readonly RuleTypeSupportFormatterId[] = [
  'surge',
  'surge-mac',
  'shadowrocket',
  'egern',
  'surfboard',
  'loon',
  'quantumult-x',
  'stash',
  'mihomo',
  'clash',
  'openclash',
  'clash-verge',
  'sing-box',
  'v2ray',
  'general',
];

/** 报告与日志里显示给用户看的客户端名称。 */
export const RULE_TYPE_SUPPORT_LABELS: Record<RuleTypeSupportFormatterId, string> = {
  surge: 'Surge',
  'surge-mac': 'Surge Mac',
  shadowrocket: 'Shadowrocket',
  egern: 'Egern',
  surfboard: 'Surfboard',
  loon: 'Loon',
  'quantumult-x': 'Quantumult X',
  stash: 'Stash',
  clash: 'Clash',
  mihomo: 'Mihomo',
  openclash: 'OpenClash',
  'clash-verge': 'Clash Verge',
  yaml: 'YAML',
  'yaml-classical': 'YAML Classical',
  'yaml-domain': 'YAML Domain',
  'yaml-ipcidr': 'YAML IP/Port',
  'sing-box': 'sing-box',
  json: 'JSON',
  v2ray: 'V2Ray',
  general: 'General',
  url: 'URL',
};

export function isRuleTypeSupportFormatterId(value: string): value is RuleTypeSupportFormatterId {
  return (RULE_TYPE_SUPPORT_FORMATTER_IDS as readonly string[]).includes(value);
}

/** 查矩阵；未知的格式化器 id 按 `drop` 处理（宁可少写，也不让客户端报错）。 */
export function ruleTypeSupport(formatterId: string, type: RuleType): RuleTypeSupport {
  if (!isRuleTypeSupportFormatterId(formatterId)) return 'drop';
  return RULE_TYPE_SUPPORT[formatterId][type] ?? 'drop';
}

export function isRuleTypeSupported(formatterId: string, type: RuleType): boolean {
  return ruleTypeSupport(formatterId, type) !== 'drop';
}

/** 返回改写后的规则类型；不需要改写时原样返回，`drop` 时返回 null。 */
export function rewrittenRuleType(formatterId: string, type: RuleType): RuleType | null {
  const support = ruleTypeSupport(formatterId, type);
  if (support === 'drop') return null;
  if (support === 'supported') return type;
  return support.slice('rewrite:'.length) as RuleType;
}

/**
 * 改写时的值规范化：`NETWORK` → `PROTOCOL` 需要大写（1.1 的 Loon 实现如此），
 * 其余改写只换类型名。
 */
export function ruleValueForType(type: string, value: string): string {
  return type === 'PROTOCOL' ? value.toUpperCase() : value;
}

export function skippedRuleReason(formatterId: string, type: RuleType): string {
  const label = isRuleTypeSupportFormatterId(formatterId) ? RULE_TYPE_SUPPORT_LABELS[formatterId] : formatterId;
  // 不写成「该软件不支持」：drop 可能来自客户端能力，也可能来自共用的文件格式。
  return `${type} skipped in ${label} subscription output (client support or shared file format)`;
}
