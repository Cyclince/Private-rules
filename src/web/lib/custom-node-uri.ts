import { parseNodeSubscription, type ParsedNode } from '../../domain/nodes/parse';

export const CUSTOM_NODE_FORM_PROTOCOLS = ['ss', 'vless', 'hysteria2'] as const;
export type CustomNodeFormProtocol = (typeof CUSTOM_NODE_FORM_PROTOCOLS)[number];

export const SS_CIPHER_OPTIONS = [
  'aes-256-gcm',
  'aes-128-gcm',
  'chacha20-ietf-poly1305',
  '2022-blake3-aes-128-gcm',
  '2022-blake3-aes-256-gcm',
  '2022-blake3-chacha20-poly1305',
] as const;

export type SsNodeFormInput = {
  protocol: 'ss';
  host: string;
  port: number | string;
  cipher: string;
  password: string;
  name?: string;
};

export type VlessNodeFormInput = {
  protocol: 'vless';
  host: string;
  port: number | string;
  uuid: string;
  tls: boolean;
  serverName?: string;
  transport: 'tcp' | 'ws';
  wsPath?: string;
  name?: string;
};

export type Hysteria2NodeFormInput = {
  protocol: 'hysteria2';
  host: string;
  port: number | string;
  password: string;
  serverName?: string;
  insecure?: boolean;
  name?: string;
};

export type CustomNodeFormInput = SsNodeFormInput | VlessNodeFormInput | Hysteria2NodeFormInput;

export type CustomNodeUriValidationErrorCode =
  | 'EMPTY_URI'
  | 'MULTILINE_FORBIDDEN'
  | 'URI_TOO_LONG'
  | 'INVALID_HOST'
  | 'INVALID_PORT'
  | 'INVALID_CIPHER'
  | 'MISSING_PASSWORD'
  | 'INVALID_UUID'
  | 'INVALID_FIELD_CHARS'
  | 'PARSE_FAILED';

export type BuildCustomNodeUriResult =
  | { ok: true; uri: string; node: ParsedNode }
  | { ok: false; code: CustomNodeUriValidationErrorCode; error: string; field?: string };

export type ValidateSingleNodeUriResult =
  { ok: true; uri: string; node: ParsedNode } | { ok: false; code: CustomNodeUriValidationErrorCode; error: string };

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
// eslint-disable-next-line no-control-regex
const CONTROL_OR_NEWLINE_PATTERN = /[\x00-\x1f\x7f]/;
// eslint-disable-next-line no-control-regex
const HOST_FORBIDDEN_PATTERN = /[\x00-\x20\x7f/?#@]/;
const IPV6_CHARS_PATTERN = /^[0-9a-fA-F:.%]+$/;
const MAX_NODE_URI_LENGTH = 4096;

function hasControlOrNewline(value: string): boolean {
  return CONTROL_OR_NEWLINE_PATTERN.test(value);
}

/**
 * Validates and formats a hostname, IPv4, or IPv6 literal for URI authority placement.
 * IPv6 addresses are normalized with `[...]` brackets.
 */
export function formatHostForUri(rawHost: string): string | null {
  const trimmed = rawHost.trim();
  if (!trimmed || trimmed.length > 255) return null;
  if (hasControlOrNewline(trimmed)) return null;

  if (trimmed.startsWith('[') || trimmed.endsWith(']')) {
    if (!trimmed.startsWith('[') || !trimmed.endsWith(']')) return null;
    const inner = trimmed.slice(1, -1).trim();
    if (!inner || !inner.includes(':') || HOST_FORBIDDEN_PATTERN.test(inner) || !IPV6_CHARS_PATTERN.test(inner)) {
      return null;
    }
    return `[${inner}]`;
  }

  if (HOST_FORBIDDEN_PATTERN.test(trimmed)) return null;

  if (trimmed.includes(':')) {
    if (!IPV6_CHARS_PATTERN.test(trimmed)) return null;
    return `[${trimmed}]`;
  }

  return trimmed;
}

/**
 * Parses and validates a TCP/UDP port in the inclusive range 1..65535.
 */
export function parsePortNumber(rawPort: number | string): number | null {
  if (typeof rawPort === 'number') {
    return Number.isInteger(rawPort) && rawPort >= 1 && rawPort <= 65535 ? rawPort : null;
  }
  const trimmed = rawPort.trim();
  if (!/^\d{1,5}$/.test(trimmed)) return null;
  const num = Number(trimmed);
  return Number.isInteger(num) && num >= 1 && num <= 65535 ? num : null;
}

/**
 * Validates a single node share URI using the same pure offline parser as the backend.
 * Rejects empty strings, newlines/control characters, and multi-node payloads.
 */
export function validateSingleNodeUri(rawUri: string): ValidateSingleNodeUriResult {
  if (typeof rawUri !== 'string') {
    return { ok: false, code: 'EMPTY_URI', error: 'Node URI is required.' };
  }
  if (/[\r\n\0]/.test(rawUri)) {
    return { ok: false, code: 'MULTILINE_FORBIDDEN', error: 'Node URI must be a single line without newlines.' };
  }
  const trimmed = rawUri.trim();
  if (!trimmed) {
    return { ok: false, code: 'EMPTY_URI', error: 'Node URI is required.' };
  }
  if (trimmed.length > MAX_NODE_URI_LENGTH) {
    return { ok: false, code: 'URI_TOO_LONG', error: 'Node URI exceeds maximum length.' };
  }

  const parsed = parseNodeSubscription(trimmed, { maxEntries: 2 });
  if (parsed.report.totalEntries !== 1 || parsed.report.parsedCount !== 1 || parsed.nodes.length !== 1) {
    const firstSkip = parsed.report.skipped[0];
    return {
      ok: false,
      code: 'PARSE_FAILED',
      error: firstSkip?.message || 'Unsupported or malformed node URI.',
    };
  }

  return { ok: true, uri: trimmed, node: parsed.nodes[0] };
}

function validateOptionalName(rawName: string | undefined): { ok: true; value?: string } | { ok: false } {
  if (rawName === undefined) return { ok: true };
  if (hasControlOrNewline(rawName)) return { ok: false };
  const trimmed = rawName.trim();
  return trimmed ? { ok: true, value: trimmed.slice(0, 256) } : { ok: true };
}

function validateOptionalServerName(rawSni: string | undefined): { ok: true; value?: string } | { ok: false } {
  if (rawSni === undefined) return { ok: true };
  if (hasControlOrNewline(rawSni)) return { ok: false };
  const trimmed = rawSni.trim();
  if (!trimmed) return { ok: true };
  if (HOST_FORBIDDEN_PATTERN.test(trimmed)) return { ok: false };
  return { ok: true, value: trimmed };
}

/**
 * Builds a canonical share URI for SS, VLESS, or Hysteria2 with strict field validation
 * and `encodeURIComponent` escaping, then verifies it against `parseNodeSubscription`.
 */
export function buildCustomNodeUri(input: CustomNodeFormInput): BuildCustomNodeUriResult {
  const host = formatHostForUri(input.host);
  if (!host) {
    return { ok: false, code: 'INVALID_HOST', error: 'Invalid server host or IP address.', field: 'host' };
  }

  const port = parsePortNumber(input.port);
  if (port === null) {
    return { ok: false, code: 'INVALID_PORT', error: 'Port must be an integer between 1 and 65535.', field: 'port' };
  }

  const nameCheck = validateOptionalName(input.name);
  if (!nameCheck.ok) {
    return {
      ok: false,
      code: 'INVALID_FIELD_CHARS',
      error: 'Node name contains invalid control characters.',
      field: 'name',
    };
  }
  const fragment = nameCheck.value ? `#${encodeURIComponent(nameCheck.value)}` : '';

  let uri: string;

  if (input.protocol === 'ss') {
    if (hasControlOrNewline(input.cipher) || hasControlOrNewline(input.password)) {
      return {
        ok: false,
        code: 'MULTILINE_FORBIDDEN',
        error: 'Credentials must not contain newlines or control characters.',
        field: 'password',
      };
    }
    const cipher = input.cipher.trim();
    if (!cipher || cipher.includes(':') || /\s/.test(cipher)) {
      return { ok: false, code: 'INVALID_CIPHER', error: 'Invalid Shadowsocks cipher.', field: 'cipher' };
    }
    if (!input.password) {
      return { ok: false, code: 'MISSING_PASSWORD', error: 'Password is required.', field: 'password' };
    }
    uri = `ss://${encodeURIComponent(cipher)}:${encodeURIComponent(input.password)}@${host}:${port}${fragment}`;
  } else if (input.protocol === 'vless') {
    if (hasControlOrNewline(input.uuid)) {
      return { ok: false, code: 'INVALID_UUID', error: 'UUID contains invalid characters.', field: 'uuid' };
    }
    const uuid = input.uuid.trim();
    if (!UUID_PATTERN.test(uuid)) {
      return { ok: false, code: 'INVALID_UUID', error: 'Invalid VLESS UUID.', field: 'uuid' };
    }
    const queryParts: string[] = [
      'encryption=none',
      `security=${input.tls ? 'tls' : 'none'}`,
      `type=${input.transport}`,
    ];
    if (input.tls) {
      const sniCheck = validateOptionalServerName(input.serverName);
      if (!sniCheck.ok) {
        return { ok: false, code: 'INVALID_FIELD_CHARS', error: 'Invalid TLS server name (SNI).', field: 'serverName' };
      }
      if (sniCheck.value) {
        queryParts.push(`sni=${encodeURIComponent(sniCheck.value)}`);
      }
    }
    if (input.transport === 'ws' && input.wsPath !== undefined) {
      if (hasControlOrNewline(input.wsPath)) {
        return {
          ok: false,
          code: 'MULTILINE_FORBIDDEN',
          error: 'WebSocket path must not contain newlines or control characters.',
          field: 'wsPath',
        };
      }
      const wsPath = input.wsPath.trim();
      if (wsPath) {
        queryParts.push(`path=${encodeURIComponent(wsPath)}`);
      }
    }
    uri = `vless://${encodeURIComponent(uuid)}@${host}:${port}?${queryParts.join('&')}${fragment}`;
  } else {
    if (hasControlOrNewline(input.password)) {
      return {
        ok: false,
        code: 'MULTILINE_FORBIDDEN',
        error: 'Password must not contain newlines or control characters.',
        field: 'password',
      };
    }
    if (!input.password.trim()) {
      return { ok: false, code: 'MISSING_PASSWORD', error: 'Password is required.', field: 'password' };
    }
    const sniCheck = validateOptionalServerName(input.serverName);
    if (!sniCheck.ok) {
      return { ok: false, code: 'INVALID_FIELD_CHARS', error: 'Invalid TLS server name (SNI).', field: 'serverName' };
    }
    const queryParts: string[] = [];
    if (sniCheck.value) {
      queryParts.push(`sni=${encodeURIComponent(sniCheck.value)}`);
    }
    if (input.insecure) {
      queryParts.push('insecure=1');
    }
    const query = queryParts.length > 0 ? `?${queryParts.join('&')}` : '';
    uri = `hysteria2://${encodeURIComponent(input.password)}@${host}:${port}${query}${fragment}`;
  }

  const verified = validateSingleNodeUri(uri);
  if (!verified.ok) {
    return { ok: false, code: verified.code, error: verified.error };
  }
  return { ok: true, uri: verified.uri, node: verified.node };
}

/**
 * Converts a revealed single-node URI back into manual form fields when the URI uses
 * only the fields supported by the manual form; returns `null` otherwise so unsupported
 * parameters are never silently dropped.
 */
export function parseUriToFormInput(rawUri: string): CustomNodeFormInput | null {
  const verified = validateSingleNodeUri(rawUri);
  if (!verified.ok) return null;
  const { node } = verified;

  if (node.type === 'ss') {
    if (node.plugin || node.pluginOpts || node.udp !== undefined || node.tfo !== undefined) {
      return null;
    }
    return {
      protocol: 'ss',
      host: node.server,
      port: String(node.port),
      cipher: node.cipher,
      password: node.password,
      name: node.name,
    };
  }

  if (node.type === 'vless') {
    if (
      node.flow ||
      node.packetEncoding ||
      (node.encryption && node.encryption !== 'none') ||
      node.tls?.reality ||
      node.tls?.insecure !== undefined ||
      node.tls?.alpn ||
      node.tls?.fingerprint
    ) {
      return null;
    }
    const transportType = node.transport?.type;
    if (transportType && transportType !== 'ws') {
      return null;
    }
    if (node.transport?.type === 'ws' && (node.transport.headers || node.transport.maxEarlyData)) {
      return null;
    }
    return {
      protocol: 'vless',
      host: node.server,
      port: String(node.port),
      uuid: node.uuid,
      tls: Boolean(node.tls?.enabled),
      serverName: node.tls?.serverName ?? '',
      transport: node.transport?.type === 'ws' ? 'ws' : 'tcp',
      wsPath: node.transport?.type === 'ws' ? (node.transport.path ?? '') : '',
      name: node.name,
    };
  }

  if (node.type === 'hysteria2') {
    if (node.obfs || node.upMbps !== undefined || node.downMbps !== undefined || node.ports || node.tls?.alpn) {
      return null;
    }
    return {
      protocol: 'hysteria2',
      host: node.server,
      port: String(node.port),
      password: node.password,
      serverName: node.tls?.serverName ?? '',
      insecure: Boolean(node.tls?.insecure),
      name: node.name,
    };
  }

  return null;
}
