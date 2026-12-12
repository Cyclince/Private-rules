import { CLIENT_CAPABILITIES } from '../../../domain/templates/capabilities';
import type { TemplateClientId } from '../../../shared/clients';
import type { Matcher, RemoteRuleBehavior, RemoteRuleFormat } from '../../../shared/schemas/card';
import type { TemplateCardRef, TemplateOverlayOp } from '../../../shared/schemas/template';
import type { MessageKey } from '../../i18n';

const GEO_NAME_RE = /^[a-z0-9_!@.-]{1,120}$/i;
const VALID_BEHAVIORS = new Set<string>(['domain', 'ipcidr', 'classical']);
const VALID_FORMATS = new Set<string>(['yaml', 'text', 'mrs']);
const MASKED = '***';

export type GeoMatcherDraft = {
  kind: 'geosite' | 'geoip';
  name: string;
  noResolve?: boolean;
};

export type RemoteMatcherDraft = {
  kind: 'remote';
  url: string;
  behavior?: string;
  format?: string;
};

export type SourceMatcherDraft = GeoMatcherDraft | RemoteMatcherDraft;

export type MatcherValidationResult = { ok: true; matcher: Matcher } | { ok: false; errorKey: MessageKey };

/**
 * Masks sensitive tokens, credentials, and query parameters in remote ruleset URLs
 * before rendering on the mind-map canvas, list view, or logs.
 */
export function maskSourceUrl(rawUrl: string): string {
  const trimmed = rawUrl.trim();
  if (!trimmed) return '';
  try {
    const parsed = new URL(trimmed);
    const maskedPath = parsed.pathname.replace(/^\/(sub|t)\/[^/]+(\/|$)/i, `/$1/${MASKED}$2`);
    if (parsed.search) {
      const maskedParams: string[] = [];
      for (const [key] of parsed.searchParams.entries()) {
        maskedParams.push(`${encodeURIComponent(key)}=${MASKED}`);
      }
      return `${parsed.origin}${maskedPath}?${maskedParams.join('&')}`;
    }
    return `${parsed.origin}${maskedPath}`;
  } catch {
    return trimmed
      .replace(/\/\/[^/@\s]+@/g, `//${MASKED}@`)
      .replace(/\/(sub|t)\/[^/\s]+/gi, `/$1/${MASKED}`)
      .replace(/\?[^\s]+$/, `?${MASKED}`);
  }
}

function parseIpv4(hostname: string): number[] | null {
  const octets = hostname.split('.');
  if (octets.length !== 4) return null;
  const parsed = octets.map((part) => (/^\d+$/.test(part) ? Number(part) : NaN));
  if (parsed.some((value) => !Number.isInteger(value) || value < 0 || value > 255)) return null;
  return parsed;
}

function isBlockedIpv4Octets(octets: number[]): boolean {
  const [a, b, c] = octets;
  return (
    a === 0 ||
    a === 10 ||
    (a === 100 && b >= 64 && b <= 127) ||
    a === 127 ||
    (a === 169 && b === 254) ||
    (a === 172 && b >= 16 && b <= 31) ||
    (a === 192 && b === 0 && c === 0) ||
    (a === 192 && b === 168) ||
    a >= 224
  );
}

function parseIpv6ToBigInt(raw: string): bigint | null {
  const address = raw
    .toLowerCase()
    .replace(/^\[|\]$/g, '')
    .split('%')[0];
  if (!address.includes(':') || (address.match(/::/g)?.length ?? 0) > 1) return null;

  let normalized = address;
  const lastColon = normalized.lastIndexOf(':');
  const tail = normalized.slice(lastColon + 1);
  if (tail.includes('.')) {
    const octets = parseIpv4(tail);
    if (!octets) return null;
    const high = ((octets[0] << 8) | octets[1]).toString(16);
    const low = ((octets[2] << 8) | octets[3]).toString(16);
    normalized = `${normalized.slice(0, lastColon + 1)}${high}:${low}`;
  }

  const [left = '', right = ''] = normalized.split('::');
  const leftParts = left ? left.split(':') : [];
  const rightParts = right ? right.split(':') : [];
  const missing = 8 - leftParts.length - rightParts.length;
  if (missing < (normalized.includes('::') ? 1 : 0)) return null;
  const parts = normalized.includes('::')
    ? [...leftParts, ...Array<string>(missing).fill('0'), ...rightParts]
    : leftParts;
  if (parts.length !== 8 || parts.some((part) => !/^[0-9a-f]{1,4}$/i.test(part))) return null;
  return parts.reduce((acc, part) => (acc << 16n) | BigInt(`0x${part}`), 0n);
}

function isBlockedIpLiteral(ip: string): boolean {
  const clean = ip
    .trim()
    .toLowerCase()
    .replace(/^\[|\]$/g, '');
  const ipv4 = parseIpv4(clean);
  if (ipv4) return isBlockedIpv4Octets(ipv4);

  const ipv6 = parseIpv6ToBigInt(clean);
  if (ipv6 === null) return false;
  if (ipv6 === 0n || ipv6 === 1n) return true;
  if (ipv6 >> 121n === 0x7en) return true;
  if (ipv6 >> 118n === 0x3fan) return true;
  if (ipv6 >> 120n === 0xffn) return true;
  if (ipv6 >> 64n === 0x0100000000000000n) return true;

  const prefix96 = ipv6 >> 32n;
  if (prefix96 === 0xffffn || prefix96 === 0x0064ff9b0000000000000000n) {
    const value = ipv6 & 0xffffffffn;
    return isBlockedIpv4Octets([
      Number((value >> 24n) & 0xffn),
      Number((value >> 16n) & 0xffn),
      Number((value >> 8n) & 0xffn),
      Number(value & 0xffn),
    ]);
  }
  return false;
}

/**
 * Browser-safe synchronous URL & SSRF validation matching server `validateRemoteSourceUrl`.
 */
export function validateRemoteMatcherUrl(
  rawUrl: string,
): { ok: true; url: string } | { ok: false; errorKey: MessageKey } {
  const input = rawUrl.trim();
  if (!input || input.length > 2048) {
    return { ok: false, errorKey: 'templates.mindMap.errUrlInvalid' };
  }
  let url: URL;
  try {
    url = new URL(input);
  } catch {
    return { ok: false, errorKey: 'templates.mindMap.errUrlInvalid' };
  }
  if (url.protocol !== 'https:' && url.protocol !== 'http:') {
    return { ok: false, errorKey: 'templates.mindMap.errUrlProtocol' };
  }
  if (url.username || url.password) {
    return { ok: false, errorKey: 'templates.mindMap.errUrlCredentials' };
  }
  const hostname = url.hostname.toLowerCase().replace(/^\[|\]$/g, '');
  if (
    !hostname ||
    hostname === 'localhost' ||
    hostname.endsWith('.localhost') ||
    hostname.endsWith('.local') ||
    hostname.endsWith('.internal') ||
    hostname === 'metadata.google.internal' ||
    hostname === 'metadata.goog' ||
    isBlockedIpLiteral(hostname)
  ) {
    return { ok: false, errorKey: 'templates.mindMap.errUrlSsrf' };
  }
  url.hash = '';
  return { ok: true, url: url.toString() };
}

/**
 * Validates a Geo or Remote matcher draft synchronously against security & format rules.
 */
export function validateSourceMatcherDraft(draft: SourceMatcherDraft): MatcherValidationResult {
  if (draft.kind !== 'remote') {
    const name = draft.name.trim();
    if (!GEO_NAME_RE.test(name)) {
      return { ok: false, errorKey: 'templates.mindMap.errGeoNameInvalid' };
    }
    if (draft.kind === 'geosite') {
      return { ok: true, matcher: { kind: 'geosite', name } };
    }
    return {
      ok: true,
      matcher: {
        kind: 'geoip',
        name,
        ...(draft.noResolve ? { noResolve: true } : {}),
      },
    };
  }

  const urlCheck = validateRemoteMatcherUrl(draft.url);
  if (!urlCheck.ok) return urlCheck;

  const format = draft.format?.trim();
  if (!format || !VALID_FORMATS.has(format)) {
    return { ok: false, errorKey: 'templates.mindMap.errRemoteFormatRequired' };
  }

  const behavior = draft.behavior?.trim();
  if (!behavior || !VALID_BEHAVIORS.has(behavior)) {
    return { ok: false, errorKey: 'templates.mindMap.errRemoteBehaviorInvalid' };
  }

  return {
    ok: true,
    matcher: {
      kind: 'remote',
      url: urlCheck.url,
      behavior: behavior as RemoteRuleBehavior,
      format: format as RemoteRuleFormat,
    },
  };
}

/**
 * Validates a Geo or Remote matcher draft against both SSRF security rules and `matcherSchema`.
 */
export async function validateAndBuildMatcher(draft: SourceMatcherDraft): Promise<MatcherValidationResult> {
  const syncResult = validateSourceMatcherDraft(draft);
  if (!syncResult.ok) return syncResult;
  const { matcherSchema } = await import('../../../shared/schemas/card');
  const parsed = matcherSchema.safeParse(syncResult.matcher);
  if (!parsed.success) {
    return { ok: false, errorKey: 'templates.mindMap.errMatcherSchema' };
  }
  return { ok: true, matcher: parsed.data };
}

export function isBinaryRemoteMatcher(matcher: Matcher): boolean {
  if (matcher.kind !== 'remote') return false;
  if (matcher.format === 'mrs') return true;
  const lowerUrl = matcher.url.toLowerCase();
  return lowerUrl.endsWith('.mrs') || lowerUrl.endsWith('.srs') || lowerUrl.endsWith('.db');
}

export type ClientGeoCapabilityNote = {
  client: TemplateClientId;
  geosite: 'native' | 'partial' | 'ruleset' | 'none';
  geoip: 'native' | 'ruleset' | 'none';
  supportedRemoteFormats: RemoteRuleFormat[];
  isQxEquivalentGeosite: boolean;
  isSingboxRuleset: boolean;
};

export function getClientGeoCapabilityNote(client: TemplateClientId): ClientGeoCapabilityNote {
  const caps = CLIENT_CAPABILITIES[client];
  return {
    client,
    geosite: caps.geosite,
    geoip: caps.geoip,
    supportedRemoteFormats: [...caps.supportedRemoteFormats],
    isQxEquivalentGeosite: client === 'quantumult-x' && caps.geoip === 'native' && caps.geosite === 'none',
    isSingboxRuleset: client === 'sing-box' && caps.geoip === 'ruleset' && caps.geosite === 'ruleset',
  };
}

/**
 * Builds a `setCardOverride` overlay operation updating only `matchers` while
 * preserving existing card overrides and leaving `baseBody` untouched.
 */
export function buildSetCardMatchersOp(
  cards: readonly TemplateCardRef[],
  cardId: string,
  nextMatchers: Matcher[],
): TemplateOverlayOp {
  const existing = cards.find((c) => c.cardId === cardId);
  return {
    op: 'setCardOverride',
    cardId,
    overrides: {
      ...(existing?.overrides ?? {}),
      matchers: nextMatchers,
    },
  };
}
