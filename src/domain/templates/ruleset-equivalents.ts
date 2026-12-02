import type { TemplateClientId } from '../../shared/clients';
import type { RemoteRuleBehavior, RemoteRuleFormat } from '../../shared/schemas/card';

/**
 * Binary and text formats this mapper can resolve.
 *
 * `srs` intentionally lives here instead of `RemoteRuleFormat`: sing-box binary
 * rule-sets are relevant to URL resolution, but the persisted remote-ruleset
 * model only stores text/yaml/mrs sources.
 */
export type EquivalentRulesetFormat = RemoteRuleFormat | 'srs';

export type TextRulesetFormat = 'yaml' | 'text';

export type EquivalentRulesetDiagnostic = {
  code: string;
  message: string;
  severity: 'info' | 'warning';
};

export type DirectEquivalentRulesetResolution = {
  kind: 'direct';
  url: string;
  format: EquivalentRulesetFormat;
  behavior: RemoteRuleBehavior;
  /** Original URL when `url` was rewritten to a sibling format. */
  mappedFrom?: string;
  note?: string;
  diagnostics: EquivalentRulesetDiagnostic[];
};

export type TranslateEquivalentRulesetResolution = {
  kind: 'translate';
  sourceUrl: string;
  sourceFormat: TextRulesetFormat;
  sourceBehavior: RemoteRuleBehavior;
  targetClient: TemplateClientId;
  /** Original URL when `sourceUrl` points at a rewritten sibling. */
  mappedFrom?: string;
  note?: string;
  diagnostics: EquivalentRulesetDiagnostic[];
};

export type UnsupportedBinaryEquivalentRulesetResolution = {
  kind: 'unsupported-binary';
  url: string;
  format: 'mrs' | 'srs';
  behavior: RemoteRuleBehavior;
  targetClient: TemplateClientId;
  /**
   * Same-directory alternatives that *may* exist. They are candidates only:
   * this module never performs network I/O and never claims they were probed.
   */
  fallbackProbeUrls: string[];
  warning: string;
  diagnostics: EquivalentRulesetDiagnostic[];
};

export type EquivalentRulesetResolution =
  | DirectEquivalentRulesetResolution
  | TranslateEquivalentRulesetResolution
  | UnsupportedBinaryEquivalentRulesetResolution;

export type ResolveEquivalentRulesetInput = {
  url: string;
  behavior: RemoteRuleBehavior;
  format: EquivalentRulesetFormat;
  targetClient: TemplateClientId;
};

export type EquivalentRulesetInputErrorCode =
  | 'invalid-url'
  | 'unsupported-protocol'
  | 'userinfo-not-allowed'
  | 'invalid-percent-encoding'
  | 'format-suffix-mismatch'
  | 'format-behavior-mismatch'
  | 'behavior-file-mismatch';

/** Explicit rejection for malformed or contradictory input; nothing is silently reused. */
export class EquivalentRulesetInputError extends Error {
  readonly code: EquivalentRulesetInputErrorCode;

  constructor(code: EquivalentRulesetInputErrorCode, message: string) {
    super(message);
    this.name = 'EquivalentRulesetInputError';
    this.code = code;
  }
}

type GithubStyle = 'raw' | 'jsdelivr';

type ParsedLocation = {
  url: URL;
  canonicalUrl: string;
  style: GithubStyle | null;
  owner?: string;
  repo?: string;
  ref?: string | null;
  /** Decoded path segments after the GitHub owner/repo/ref prefix. */
  fileSegments?: string[];
  /** All decoded pathname segments (without the leading slash). */
  segments: string[];
  buildGithubUrl?: (ref: string | null, fileSegments: string[]) => string;
};

const SUFFIX_FORMATS: Readonly<Record<string, EquivalentRulesetFormat>> = {
  mrs: 'mrs',
  srs: 'srs',
  yaml: 'yaml',
  yml: 'yaml',
  list: 'text',
  txt: 'text',
};

const TRACKING_BRANCHES = new Set(['meta', 'sing']);

function info(code: string, message: string): EquivalentRulesetDiagnostic {
  return { code, message, severity: 'info' };
}

function warning(code: string, message: string): EquivalentRulesetDiagnostic {
  return { code, message, severity: 'warning' };
}

function fail(code: EquivalentRulesetInputErrorCode, message: string): never {
  throw new EquivalentRulesetInputError(code, message);
}

function extensionOf(fileName: string): string {
  const dot = fileName.lastIndexOf('.');
  return dot < 0 ? '' : fileName.slice(dot + 1).toLowerCase();
}

function formatFromSuffix(suffix: string): EquivalentRulesetFormat | null {
  return SUFFIX_FORMATS[suffix] ?? null;
}

function formatFromSegments(segments: string[]): EquivalentRulesetFormat | null {
  const last = segments[segments.length - 1];
  if (!last) return null;
  return formatFromSuffix(extensionOf(last));
}

function decodeSegment(raw: string): string {
  try {
    return decodeURIComponent(raw);
  } catch {
    return fail('invalid-percent-encoding', 'URL 路径包含无效的百分号编码。');
  }
}

function normalizeRef(ref: string): string | null {
  const decoded = decodeSegment(ref);
  return decoded.length > 0 ? decoded : null;
}

function splitPath(pathname: string): string[] | null {
  if (!pathname.startsWith('/')) return null;
  return pathname.slice(1).split('/');
}

function createGithubUrlBuilder(
  base: URL,
  style: GithubStyle,
  owner: string,
  repo: string,
): (ref: string | null, fileSegments: string[]) => string {
  return (ref, fileSegments) => {
    const next = new URL(base.toString());
    if (style === 'raw') {
      const segments = [owner, repo];
      if (ref !== null) segments.push(ref);
      segments.push(...fileSegments);
      next.pathname = `/${segments.map((segment) => encodeURIComponent(segment)).join('/')}`;
      return next.toString();
    }
    const repoRef = ref === null ? encodeURIComponent(repo) : `${encodeURIComponent(repo)}@${encodeURIComponent(ref)}`;
    const segments = [
      'gh',
      encodeURIComponent(owner),
      repoRef,
      ...fileSegments.map((segment) => encodeURIComponent(segment)),
    ];
    next.pathname = `/${segments.join('/')}`;
    return next.toString();
  };
}

function parseLocation(rawUrl: string): ParsedLocation {
  const trimmed = rawUrl.trim();
  if (!trimmed) fail('invalid-url', '规则集 URL 不能为空。');

  let url: URL;
  try {
    url = new URL(trimmed);
  } catch {
    return fail('invalid-url', `无法解析规则集 URL：${rawUrl}`);
  }

  if (url.protocol !== 'http:' && url.protocol !== 'https:') {
    fail('unsupported-protocol', `仅支持 http/https 规则集 URL，收到 ${url.protocol}`);
  }
  if (url.username || url.password) {
    fail('userinfo-not-allowed', '规则集 URL 不能包含用户名或密码。');
  }

  const rawSegments = splitPath(url.pathname);
  if (!rawSegments) {
    fail('invalid-url', `规则集 URL 路径无效：${rawUrl}`);
  }
  const segments = rawSegments.map(decodeSegment);
  const canonicalUrl = url.toString();

  if (url.hostname === 'raw.githubusercontent.com' && segments.length >= 4) {
    const [owner, repo, rawRef, ...fileSegments] = segments;
    if (owner && repo && rawRef && fileSegments.length > 0 && fileSegments.every(Boolean)) {
      return {
        url,
        canonicalUrl,
        style: 'raw',
        owner,
        repo,
        ref: rawRef,
        fileSegments,
        segments,
        buildGithubUrl: createGithubUrlBuilder(url, 'raw', owner, repo),
      };
    }
  }

  if (url.hostname === 'cdn.jsdelivr.net' && rawSegments[0] === 'gh' && rawSegments.length >= 4) {
    const owner = decodeSegment(rawSegments[1] ?? '');
    const repoRefRaw = rawSegments[2] ?? '';
    const at = repoRefRaw.lastIndexOf('@');
    const repo = decodeSegment(at >= 0 ? repoRefRaw.slice(0, at) : repoRefRaw);
    const ref = at >= 0 ? normalizeRef(repoRefRaw.slice(at + 1)) : null;
    const fileSegments = rawSegments.slice(3).map(decodeSegment);
    if (owner && repo && fileSegments.length > 0 && fileSegments.every(Boolean)) {
      return {
        url,
        canonicalUrl,
        style: 'jsdelivr',
        owner,
        repo,
        ref,
        fileSegments,
        segments,
        buildGithubUrl: createGithubUrlBuilder(url, 'jsdelivr', owner, repo),
      };
    }
  }

  return { url, canonicalUrl, style: null, segments };
}

function equalsIgnoreCase(a: string | undefined, b: string): boolean {
  return a !== undefined && a.toLowerCase() === b.toLowerCase();
}

function isRepo(location: ParsedLocation, owner: string, repo: string): boolean {
  return (
    location.style !== null &&
    location.owner !== undefined &&
    location.repo !== undefined &&
    equalsIgnoreCase(location.owner, owner) &&
    equalsIgnoreCase(location.repo, repo) &&
    typeof location.buildGithubUrl === 'function'
  );
}

function assertDeclaredFormat(actual: EquivalentRulesetFormat, declared: EquivalentRulesetFormat): void {
  if (actual !== declared) {
    fail('format-suffix-mismatch', `URL 后缀对应 ${actual}，但输入 format=${declared}；拒绝静默改变格式。`);
  }
}

function assertBehavior(actual: RemoteRuleBehavior, expected: RemoteRuleBehavior, sourceLabel: string): void {
  if (actual !== expected) {
    fail(
      'behavior-file-mismatch',
      `${sourceLabel} 的规则行为应为 ${expected}，但输入 behavior=${actual}；拒绝反转域名/IP 行为。`,
    );
  }
}

function assertMihomoMrsBehavior(format: EquivalentRulesetFormat, behavior: RemoteRuleBehavior): void {
  if (format === 'mrs' && behavior === 'classical') {
    fail('format-behavior-mismatch', 'mihomo .mrs 仅支持 domain / ipcidr 行为，classical 会造成内容失真。');
  }
}

function mappedFrom(targetUrl: string, sourceUrl: string): string | undefined {
  return targetUrl === sourceUrl ? undefined : sourceUrl;
}

function unsupportedBinary(input: {
  url: string;
  format: 'mrs' | 'srs';
  behavior: RemoteRuleBehavior;
  targetClient: TemplateClientId;
  fallbackProbeUrls: string[];
  warning: string;
  diagnostics: EquivalentRulesetDiagnostic[];
}): UnsupportedBinaryEquivalentRulesetResolution {
  return {
    kind: 'unsupported-binary',
    url: input.url,
    format: input.format,
    behavior: input.behavior,
    targetClient: input.targetClient,
    fallbackProbeUrls: [...new Set(input.fallbackProbeUrls)],
    warning: input.warning,
    diagnostics: input.diagnostics,
  };
}

function fallbackUrlForExtension(url: URL, extension: string): string {
  const next = new URL(url.toString());
  const path = next.pathname;
  const slash = path.lastIndexOf('/');
  const fileName = path.slice(slash + 1);
  if (/\.[^./]+$/i.test(fileName)) {
    next.pathname = `${path.slice(0, slash + 1)}${fileName.replace(/\.[^./]+$/i, `.${extension}`)}`;
  } else {
    next.pathname = `${path}.${extension}`;
  }
  return next.toString();
}

function genericFallbackProbeUrls(url: URL): string[] {
  return [fallbackUrlForExtension(url, 'yaml'), fallbackUrlForExtension(url, 'list')];
}

function unsupportedBinaryWarning(format: 'mrs' | 'srs', targetClient: TemplateClientId, fixedRef: boolean): string {
  const clientLabel = targetClient;
  const binary = format === 'mrs' ? 'mihomo 二进制 .mrs' : 'sing-box 二进制 .srs';
  const reason = fixedRef
    ? '固定 commit/tag 下无法证明同 ref 兄弟文件存在，因此不自动改写分支或杜撰等价地址'
    : '非对应客户端无法直接解析该二进制格式';
  return `源规则集为 ${binary}；${clientLabel} ${reason}。fallbackProbeUrls 仅为同目录待探测候选，未验证存在，不应视为可直接使用的等价输出。`;
}

type GenericOptions = {
  fallbackProbeUrls?: string[];
  fixedRef?: boolean;
  diagnostics?: EquivalentRulesetDiagnostic[];
};

function resolveGeneric(
  location: ParsedLocation,
  input: ResolveEquivalentRulesetInput,
  format: EquivalentRulesetFormat,
  options: GenericOptions = {},
): EquivalentRulesetResolution {
  assertMihomoMrsBehavior(format, input.behavior);
  const sourceUrl = location.canonicalUrl;
  const diagnostics = options.diagnostics ?? [info('source-url-preserved', '源 URL 保持不变；未发起网络探测。')];

  if (format === 'mrs') {
    if (input.targetClient === 'mihomo') {
      return {
        kind: 'direct',
        url: sourceUrl,
        format: 'mrs',
        behavior: input.behavior,
        note: 'mihomo 原生支持该 .mrs 规则集。',
        diagnostics,
      };
    }
    return unsupportedBinary({
      url: sourceUrl,
      format: 'mrs',
      behavior: input.behavior,
      targetClient: input.targetClient,
      fallbackProbeUrls: options.fallbackProbeUrls ?? genericFallbackProbeUrls(location.url),
      warning: unsupportedBinaryWarning('mrs', input.targetClient, options.fixedRef === true),
      diagnostics: [...diagnostics, warning('fallback-candidates-unverified', '候选 URL 未探测，不能当作可用输出。')],
    });
  }

  if (format === 'srs') {
    if (input.targetClient === 'sing-box') {
      return {
        kind: 'direct',
        url: sourceUrl,
        format: 'srs',
        behavior: input.behavior,
        note: 'sing-box 原生支持该二进制 .srs 规则集。',
        diagnostics,
      };
    }
    return unsupportedBinary({
      url: sourceUrl,
      format: 'srs',
      behavior: input.behavior,
      targetClient: input.targetClient,
      fallbackProbeUrls: options.fallbackProbeUrls ?? genericFallbackProbeUrls(location.url),
      warning: unsupportedBinaryWarning('srs', input.targetClient, options.fixedRef === true),
      diagnostics: [...diagnostics, warning('fallback-candidates-unverified', '候选 URL 未探测，不能当作可用输出。')],
    });
  }

  if (format === 'yaml') {
    if (input.targetClient === 'mihomo' || input.targetClient === 'stash') {
      return {
        kind: 'direct',
        url: sourceUrl,
        format: 'yaml',
        behavior: input.behavior,
        note: `${input.targetClient} 原生支持 YAML ruleset。`,
        diagnostics,
      };
    }
    return {
      kind: 'translate',
      sourceUrl,
      sourceFormat: 'yaml',
      sourceBehavior: input.behavior,
      targetClient: input.targetClient,
      note: `${input.targetClient} 不支持该 YAML 规则集，需按目标客户端语法转译。`,
      diagnostics: [...diagnostics, info('translation-required', '仅给出转译输入，未读取或转译正文。')],
    };
  }

  return {
    kind: 'translate',
    sourceUrl,
    sourceFormat: 'text',
    sourceBehavior: input.behavior,
    targetClient: input.targetClient,
    note: `${input.targetClient} 需要按目标客户端语法清洗/转换该文本规则集，不能假定源 .list 语法兼容。`,
    diagnostics: [...diagnostics, info('translation-required', '仅给出转译输入，未读取或转译正文。')],
  };
}

type MetaSource = {
  kind: 'geosite' | 'geoip';
  name: string;
  format: EquivalentRulesetFormat;
  extension: string;
  branch: 'meta' | 'sing' | 'fixed';
  trackingBranch: boolean;
  branchMismatch: boolean;
};

function parseMetaSource(location: ParsedLocation): MetaSource | null {
  if (!isRepo(location, 'MetaCubeX', 'meta-rules-dat')) return null;
  const fileSegments = location.fileSegments;
  if (!fileSegments || fileSegments.length !== 3) return null;
  const [root, kindSegment, fileName] = fileSegments;
  if (root !== 'geo' || (kindSegment !== 'geosite' && kindSegment !== 'geoip') || !fileName) return null;

  const extension = extensionOf(fileName);
  const format = formatFromSuffix(extension);
  if (!format) return null;

  const ref = location.ref ?? null;
  const branch = ref === 'meta' ? 'meta' : ref === 'sing' ? 'sing' : 'fixed';
  const branchMismatch = (branch === 'meta' && format === 'srs') || (branch === 'sing' && format !== 'srs');
  const base = fileName.slice(0, fileName.length - extension.length - 1);
  const prefix = `${kindSegment}-`;
  const name = format === 'srs' && base.startsWith(prefix) ? base.slice(prefix.length) : base;

  return {
    kind: kindSegment,
    name,
    format,
    extension,
    branch,
    trackingBranch: branch !== 'fixed' && !branchMismatch,
    branchMismatch,
  };
}

function resolveMeta(
  location: ParsedLocation,
  input: ResolveEquivalentRulesetInput,
  source: MetaSource,
): EquivalentRulesetResolution {
  const expectedBehavior: RemoteRuleBehavior = source.kind === 'geosite' ? 'domain' : 'ipcidr';
  assertBehavior(input.behavior, expectedBehavior, `MetaCubeX ${source.kind}`);
  assertDeclaredFormat(source.format, input.format);
  assertMihomoMrsBehavior(source.format, input.behavior);

  const build = location.buildGithubUrl;
  if (!build) return fail('invalid-url', '无法构造 MetaCubeX 兄弟格式 URL。');

  const diagnostics: EquivalentRulesetDiagnostic[] = [];
  if (source.branchMismatch) {
    diagnostics.push(
      warning(
        'branch-format-mismatch',
        `MetaCubeX ${source.branch} 分支与 ${source.format} 后缀不匹配，按固定源处理，不跨分支改写。`,
      ),
    );
  }

  if (source.trackingBranch) {
    diagnostics.push(
      info('tracking-branch-mapping', '使用已知 meta/sing 跟踪分支的兄弟格式路径改写；未在本次调用中探测 URL。'),
    );
    const sourceUrl = location.canonicalUrl;
    const file = (extension: string): string[] => ['geo', source.kind, `${source.name}.${extension}`];
    const sibling = (ref: 'meta' | 'sing', extension: string): string => build(ref, file(extension));
    const singFile = (): string[] => ['geo', source.kind, `${source.kind}-${source.name}.srs`];
    const sameFormat = (branch: 'meta' | 'sing', format: EquivalentRulesetFormat): boolean =>
      source.branch === branch && source.format === format;

    if (input.targetClient === 'mihomo') {
      const url = sameFormat('meta', 'mrs') ? sourceUrl : sibling('meta', 'mrs');
      return {
        kind: 'direct',
        url,
        format: 'mrs',
        behavior: expectedBehavior,
        mappedFrom: mappedFrom(url, sourceUrl),
        note: `MetaCubeX 跟踪分支映射：mihomo 使用 meta 分支 .mrs。`,
        diagnostics,
      };
    }
    if (input.targetClient === 'stash') {
      const url = sameFormat('meta', 'yaml') ? sourceUrl : sibling('meta', 'yaml');
      return {
        kind: 'direct',
        url,
        format: 'yaml',
        behavior: expectedBehavior,
        mappedFrom: mappedFrom(url, sourceUrl),
        note: 'MetaCubeX 跟踪分支映射：Stash 使用 meta 分支同 ref 的 .yaml。',
        diagnostics,
      };
    }
    if (input.targetClient === 'sing-box') {
      const url = sameFormat('sing', 'srs') ? sourceUrl : build('sing', singFile());
      return {
        kind: 'direct',
        url,
        format: 'srs',
        behavior: expectedBehavior,
        mappedFrom: mappedFrom(url, sourceUrl),
        note: `MetaCubeX 跟踪分支映射：sing-box 使用 sing 分支 ${source.kind}-<name>.srs。`,
        diagnostics,
      };
    }
    const sourceUrlForTranslate = sameFormat('meta', 'text') ? sourceUrl : sibling('meta', 'list');
    return {
      kind: 'translate',
      sourceUrl: sourceUrlForTranslate,
      sourceFormat: 'text',
      sourceBehavior: expectedBehavior,
      targetClient: input.targetClient,
      mappedFrom: mappedFrom(sourceUrlForTranslate, sourceUrl),
      note: 'MetaCubeX 跟踪分支映射：其余客户端以 meta 分支 .list 为转译源，避免把 .mrs/.srs 当文本解析。',
      diagnostics: [...diagnostics, info('translation-required', '仅给出转译输入，未读取或转译正文。')],
    };
  }

  // Fixed commit/tag: never switch to the latest meta/sing branch.
  diagnostics.push(info('fixed-ref-preserved', '固定 commit/tag 保持同一 ref；不改为 meta/sing 最新分支。'));
  const sourceUrl = location.canonicalUrl;
  const fixedCandidates = (): string[] => {
    const ref = location.ref ?? null;
    return [
      build(ref, ['geo', source.kind, `${source.name}.yaml`]),
      build(ref, ['geo', source.kind, `${source.name}.list`]),
    ];
  };

  if (source.format === 'mrs') {
    if (input.targetClient === 'mihomo') {
      return {
        kind: 'direct',
        url: sourceUrl,
        format: 'mrs',
        behavior: expectedBehavior,
        note: '固定 ref 的 mihomo .mrs 直接保留，不改写分支。',
        diagnostics,
      };
    }
    return unsupportedBinary({
      url: sourceUrl,
      format: 'mrs',
      behavior: expectedBehavior,
      targetClient: input.targetClient,
      fallbackProbeUrls: fixedCandidates(),
      warning: unsupportedBinaryWarning('mrs', input.targetClient, true),
      diagnostics: [
        ...diagnostics,
        warning('fallback-candidates-unverified', '固定 ref 兄弟文件是候选，未探测存在性。'),
      ],
    });
  }

  if (source.format === 'srs') {
    if (input.targetClient === 'sing-box') {
      return {
        kind: 'direct',
        url: sourceUrl,
        format: 'srs',
        behavior: expectedBehavior,
        note: '固定 ref 的 sing-box .srs 直接保留，不改写分支。',
        diagnostics,
      };
    }
    return unsupportedBinary({
      url: sourceUrl,
      format: 'srs',
      behavior: expectedBehavior,
      targetClient: input.targetClient,
      fallbackProbeUrls: fixedCandidates(),
      warning: unsupportedBinaryWarning('srs', input.targetClient, true),
      diagnostics: [
        ...diagnostics,
        warning('fallback-candidates-unverified', '固定 ref 兄弟文件是候选，未探测存在性。'),
      ],
    });
  }

  if (source.format === 'yaml') {
    if (input.targetClient === 'mihomo' || input.targetClient === 'stash') {
      return {
        kind: 'direct',
        url: sourceUrl,
        format: 'yaml',
        behavior: expectedBehavior,
        note: `固定 ref 的 YAML 规则集直接交给 ${input.targetClient}，不改写分支。`,
        diagnostics,
      };
    }
    return {
      kind: 'translate',
      sourceUrl,
      sourceFormat: 'yaml',
      sourceBehavior: expectedBehavior,
      targetClient: input.targetClient,
      note: '固定 ref 的 YAML 规则集仅按原 ref 转译，不切换到 meta/sing 最新分支。',
      diagnostics: [...diagnostics, info('translation-required', '仅给出转译输入，未读取或转译正文。')],
    };
  }

  return {
    kind: 'translate',
    sourceUrl,
    sourceFormat: 'text',
    sourceBehavior: expectedBehavior,
    targetClient: input.targetClient,
    note: '固定 ref 的 .list 规则集仅按原 ref 转译，不切换到 meta/sing 最新分支。',
    diagnostics: [...diagnostics, info('translation-required', '仅给出转译输入，未读取或转译正文。')],
  };
}

type AetherSource = {
  stem: string;
  extension: string;
  format: EquivalentRulesetFormat;
  expectedBehavior?: RemoteRuleBehavior;
};

function parseAetherSource(location: ParsedLocation): AetherSource | null {
  if (!isRepo(location, 'Aethersailor', 'Custom_OpenClash_Rules')) return null;
  const fileSegments = location.fileSegments;
  if (!fileSegments || fileSegments.length !== 2 || fileSegments[0] !== 'rule') return null;
  const fileName = fileSegments[1];
  if (!fileName) return null;
  const extension = extensionOf(fileName);
  const format = formatFromSuffix(extension);
  if (!format) return null;
  const stem = fileName.slice(0, fileName.length - extension.length - 1);

  if (format === 'mrs') {
    const expectedBehavior = stem.endsWith('_Domain') ? 'domain' : stem.endsWith('_IP') ? 'ipcidr' : undefined;
    return { stem, extension, format, expectedBehavior };
  }

  if (format === 'yaml') {
    const isClassical = stem === 'Custom_Port_Direct' || stem.includes('_Classical') || stem.startsWith('Classical');
    const expectedBehavior = isClassical
      ? 'classical'
      : stem.endsWith('_Domain')
        ? 'domain'
        : stem.endsWith('_IP')
          ? 'ipcidr'
          : undefined;
    return { stem, extension, format, expectedBehavior };
  }

  // `.list` deliberately gets no inferred behavior: aggregate lists may mix IP,
  // port and other rules, so the caller-declared behavior is preserved.
  return { stem, extension, format };
}

function resolveAether(
  location: ParsedLocation,
  input: ResolveEquivalentRulesetInput,
  source: AetherSource,
): EquivalentRulesetResolution {
  assertDeclaredFormat(source.format, input.format);
  if (source.expectedBehavior) {
    assertBehavior(input.behavior, source.expectedBehavior, `Aethersailor rule/${source.stem}.${source.extension}`);
  }
  assertMihomoMrsBehavior(source.format, input.behavior);

  const sourceUrl = location.canonicalUrl;
  const diagnostics: EquivalentRulesetDiagnostic[] = [
    info('aethersailor-same-ref', 'Aethersailor 兄弟文件保持同一 ref；未发起网络探测。'),
  ];
  const build = location.buildGithubUrl;
  if (!build) return fail('invalid-url', '无法构造 Aethersailor 兄弟格式 URL。');

  if (source.format === 'mrs' && source.expectedBehavior) {
    const yamlUrl = build(location.ref ?? null, ['rule', `${source.stem}.yaml`]);
    if (input.targetClient === 'mihomo') {
      return {
        kind: 'direct',
        url: sourceUrl,
        format: 'mrs',
        behavior: source.expectedBehavior,
        note: 'mihomo 保留 Aethersailor 原始 .mrs。',
        diagnostics,
      };
    }
    if (input.targetClient === 'stash') {
      return {
        kind: 'direct',
        url: yamlUrl,
        format: 'yaml',
        behavior: source.expectedBehavior,
        mappedFrom: mappedFrom(yamlUrl, sourceUrl),
        note: `Stash 使用同 ref 的 ${source.stem}.yaml，确保与 _Domain/_IP 行为一致。`,
        diagnostics,
      };
    }
    return {
      kind: 'translate',
      sourceUrl: yamlUrl,
      sourceFormat: 'yaml',
      sourceBehavior: source.expectedBehavior,
      targetClient: input.targetClient,
      mappedFrom: mappedFrom(yamlUrl, sourceUrl),
      note: `其余客户端以同 ref 的 ${source.stem}.yaml 为转译源；不使用 <Stem>.list 替代，避免混入 IP/端口规则。`,
      diagnostics: [...diagnostics, info('translation-required', '仅给出转译输入，未读取或转译正文。')],
    };
  }

  if (source.format === 'yaml') {
    if (input.targetClient === 'mihomo' || input.targetClient === 'stash') {
      return {
        kind: 'direct',
        url: sourceUrl,
        format: 'yaml',
        behavior: input.behavior,
        note: `${input.targetClient} 可原生使用该 YAML 规则集。`,
        diagnostics,
      };
    }
    return {
      kind: 'translate',
      sourceUrl,
      sourceFormat: 'yaml',
      sourceBehavior: input.behavior,
      targetClient: input.targetClient,
      note: `${input.targetClient} 需把同 ref YAML 按目标客户端语法转译。`,
      diagnostics: [...diagnostics, info('translation-required', '仅给出转译输入，未读取或转译正文。')],
    };
  }

  if (source.format === 'text') {
    return {
      kind: 'translate',
      sourceUrl,
      sourceFormat: 'text',
      sourceBehavior: input.behavior,
      targetClient: input.targetClient,
      note: 'Aethersailor .list 保留原行为并交给目标客户端清洗/转换，不扩大或缩减内容。',
      diagnostics: [...diagnostics, info('translation-required', '仅给出转译输入，未读取或转译正文。')],
    };
  }

  // Unrecognised .mrs in a known repository: keep mihomo direct, never invent a
  // behaviour-specific .yaml for other clients.
  return resolveGeneric(location, input, source.format, {
    fixedRef: !TRACKING_BRANCHES.has(location.ref ?? ''),
    diagnostics,
  });
}

function resolveAcl4ssr(
  location: ParsedLocation,
  input: ResolveEquivalentRulesetInput,
): EquivalentRulesetResolution | null {
  if (!isRepo(location, 'ACL4SSR', 'ACL4SSR')) return null;
  const last = location.segments[location.segments.length - 1];
  if (!last) return null;
  const extension = extensionOf(last);
  if (extension !== 'list' && extension !== 'txt') return null;

  assertDeclaredFormat('text', input.format);
  return {
    kind: 'translate',
    sourceUrl: location.canonicalUrl,
    sourceFormat: 'text',
    sourceBehavior: input.behavior,
    targetClient: input.targetClient,
    note: 'ACL4SSR .list 统一走转译清洗；即使目标支持 text，也不忽略实际列表语法差异。',
    diagnostics: [
      info('acl4ssr-list-translate', '保留原 ref/path；未读取或转译正文。'),
      info('translation-required', '仅给出转译输入，未读取或转译正文。'),
    ],
  };
}

/**
 * Resolves a remote ruleset URL to a known sibling format, a translation input,
 * or an explicit unsupported-binary result.
 *
 * This is a pure, zero-network mapping: it never proves that a candidate URL
 * exists. Fixed commits/tags keep their ref; only known tracking branches
 * (`meta`/`sing`) may be remapped between sibling branches.
 */
export function resolveEquivalentRuleset(input: ResolveEquivalentRulesetInput): EquivalentRulesetResolution {
  const location = parseLocation(input.url);

  const metaSource = parseMetaSource(location);
  if (metaSource) return resolveMeta(location, input, metaSource);

  const aetherSource = parseAetherSource(location);
  if (aetherSource) return resolveAether(location, input, aetherSource);

  const aclResolution = resolveAcl4ssr(location, input);
  if (aclResolution) return aclResolution;

  const suffixFormat = formatFromSegments(location.segments);
  if (suffixFormat) assertDeclaredFormat(suffixFormat, input.format);

  return resolveGeneric(location, input, suffixFormat ?? input.format);
}
