import type {
  Hysteria2Node,
  NodeTlsConfig,
  NodeTransportConfig,
  ParsedNode,
  ShadowsocksNode,
  VlessNode,
} from './parse';

/**
 * Inline serialization of a stored custom node for the A-class clients
 * (mihomo / Stash / Surge), which share the Clash-family proxy map shape.
 *
 * Custom nodes are persisted as encrypted share links only, so delivery
 * re-parses the decrypted URI and rebuilds the proxy object here. Every
 * parameter is mapped explicitly: anything that cannot be represented
 * faithfully is returned as a failure reason instead of being dropped
 * silently (W-D2b).
 */
export type InlineProxyConversion = { ok: true; proxy: Record<string, unknown> } | { ok: false; reason: string };

/** Protocols of the first batch that are mapped to the mihomo/Clash shape. */
const MAPPABLE_INLINE_PROTOCOLS: ReadonlySet<string> = new Set(['ss', 'vless', 'hysteria2']);

function baseProxy(node: ParsedNode, name: string): Record<string, unknown> {
  const proxy: Record<string, unknown> = {
    name,
    type: node.type,
    server: node.server,
    port: node.port,
  };
  if (node.udp !== undefined) proxy.udp = node.udp;
  if (node.tfo !== undefined) proxy.tfo = node.tfo;
  return proxy;
}

type FieldsResult = { fields: Record<string, unknown> } | { error: string };

/**
 * Transfers the parsed TLS block onto the Clash keys. mihomo/Stash spell the
 * server name `servername`, invert `insecure` into `skip-cert-verify`, and need
 * a client fingerprint plus `reality-opts` for Reality.
 */
function tlsFields(tls: NodeTlsConfig | undefined): FieldsResult {
  if (!tls || !tls.enabled) return { fields: { tls: false } };

  const fields: Record<string, unknown> = { tls: true };
  if (tls.serverName) fields.servername = tls.serverName;
  if (tls.insecure !== undefined) fields['skip-cert-verify'] = tls.insecure;
  if (tls.alpn && tls.alpn.length > 0) fields.alpn = [...tls.alpn];

  if (tls.reality) {
    // Clash-family Reality needs an explicit uTLS fingerprint; `chrome` is the
    // safest default when the link does not carry `fp`.
    fields['client-fingerprint'] = tls.fingerprint ?? 'chrome';
    fields['reality-opts'] = {
      'public-key': tls.reality.publicKey,
      ...(tls.reality.shortId ? { 'short-id': tls.reality.shortId } : {}),
    };
  } else if (tls.fingerprint) {
    fields['client-fingerprint'] = tls.fingerprint;
  }

  return { fields };
}

/** Maps the parsed transport onto the matching Clash `network` + options. */
function transportFields(transport: NodeTransportConfig): FieldsResult {
  switch (transport.type) {
    case 'ws': {
      const opts: Record<string, unknown> = {};
      if (transport.path) opts.path = transport.path;
      if (transport.headers && Object.keys(transport.headers).length > 0) opts.headers = { ...transport.headers };
      if (transport.maxEarlyData !== undefined) opts['max-early-data'] = transport.maxEarlyData;
      if (transport.earlyDataHeaderName) opts['early-data-header-name'] = transport.earlyDataHeaderName;
      return {
        fields: { network: 'ws', ...(Object.keys(opts).length > 0 ? { 'ws-opts': opts } : {}) },
      };
    }
    case 'grpc': {
      return {
        fields: {
          network: 'grpc',
          ...(transport.serviceName ? { 'grpc-opts': { 'grpc-service-name': transport.serviceName } } : {}),
        },
      };
    }
    case 'http': {
      const opts: Record<string, unknown> = {};
      if (transport.method) opts.method = transport.method;
      if (transport.path) opts.path = [transport.path];
      const headers: Record<string, string> = { ...(transport.headers ?? {}) };
      if (transport.host && transport.host.length > 0) headers.Host = transport.host.join(',');
      if (Object.keys(headers).length > 0) opts.headers = headers;
      return {
        fields: { network: 'http', ...(Object.keys(opts).length > 0 ? { 'http-opts': opts } : {}) },
      };
    }
    case 'httpupgrade': {
      const opts: Record<string, unknown> = {};
      if (transport.path) opts.path = transport.path;
      const headers: Record<string, string> = { ...(transport.headers ?? {}) };
      if (transport.host) headers.Host = transport.host;
      if (Object.keys(headers).length > 0) opts.headers = headers;
      return {
        fields: {
          network: 'httpupgrade',
          ...(Object.keys(opts).length > 0 ? { 'http-upgrade-opts': opts } : {}),
        },
      };
    }
    default:
      return { error: `不支持的自定义节点传输层：${String((transport as { type?: string }).type ?? 'unknown')}。` };
  }
}

function conversionFailure(node: ParsedNode, reason: string): { ok: false; reason: string } {
  return { ok: false, reason: `自定义节点「${node.name}」${reason}` };
}

/** Shadowsocks. Plugin options are translated 1:1 (`obfs` / `v2ray-plugin`). */
function convertShadowsocks(node: ShadowsocksNode, name: string): InlineProxyConversion {
  const proxy = baseProxy(node, name);
  proxy.cipher = node.cipher;
  proxy.password = node.password;

  if (!node.plugin) return { ok: true, proxy };

  const plugin = node.plugin.trim().toLowerCase();
  const opts = node.pluginOpts ?? {};

  if (plugin === 'obfs' || plugin === 'obfs-local' || plugin === 'simple-obfs') {
    const rawMode = String(opts.obfs ?? opts.mode ?? 'http').toLowerCase();
    if (rawMode !== 'http' && rawMode !== 'tls') {
      return conversionFailure(node, `使用了不支持的 obfs 模式 ${rawMode}。`);
    }
    const pluginOpts: Record<string, unknown> = { mode: rawMode };
    const host = opts['obfs-host'] ?? opts.host;
    if (typeof host === 'string' && host) pluginOpts.host = host;
    proxy.plugin = 'obfs';
    proxy['plugin-opts'] = pluginOpts;
    return { ok: true, proxy };
  }

  if (plugin === 'v2ray-plugin') {
    const rawMode = String(opts.mode ?? 'websocket').toLowerCase();
    if (rawMode !== 'websocket') {
      return conversionFailure(node, `使用了不支持的 v2ray-plugin 模式 ${rawMode}。`);
    }
    const pluginOpts: Record<string, unknown> = { mode: 'websocket' };
    if (opts.tls === true || opts.tls === 'true') pluginOpts.tls = true;
    if (typeof opts.host === 'string' && opts.host) pluginOpts.host = opts.host;
    if (typeof opts.path === 'string' && opts.path) pluginOpts.path = opts.path;
    if (opts.mux === true || opts.mux === 'true') pluginOpts.mux = true;
    proxy.plugin = 'v2ray-plugin';
    proxy['plugin-opts'] = pluginOpts;
    return { ok: true, proxy };
  }

  return conversionFailure(node, `使用了不支持的 Shadowsocks 插件 ${node.plugin}。`);
}

/** VLESS. TLS (incl. Reality) and the transport block are preserved verbatim. */
function convertVless(node: VlessNode, name: string): InlineProxyConversion {
  const encryption = node.encryption?.trim();
  if (encryption && encryption.toLowerCase() !== 'none') {
    return conversionFailure(node, `使用了 mihomo 不支持的 VLESS 加密方式 ${encryption}。`);
  }

  const proxy = baseProxy(node, name);
  proxy.uuid = node.uuid;
  if (node.flow) proxy.flow = node.flow;

  const tls = tlsFields(node.tls);
  if ('error' in tls) return conversionFailure(node, tls.error);
  Object.assign(proxy, tls.fields);

  if (node.transport) {
    const transport = transportFields(node.transport);
    if ('error' in transport) return conversionFailure(node, transport.error);
    Object.assign(proxy, transport.fields);
  }

  if (node.packetEncoding) proxy['packet-encoding'] = node.packetEncoding;

  return { ok: true, proxy };
}

/** Hysteria2. QUIC-only, but TLS (SNI / insecure / ALPN), obfs and rate stay. */
function convertHysteria2(node: Hysteria2Node, name: string): InlineProxyConversion {
  const proxy = baseProxy(node, name);
  proxy.password = node.password;

  if (node.tls?.serverName) proxy.sni = node.tls.serverName;
  if (node.tls?.insecure !== undefined) proxy['skip-cert-verify'] = node.tls.insecure;
  if (node.tls?.alpn && node.tls.alpn.length > 0) proxy.alpn = [...node.tls.alpn];

  if (node.obfs) {
    const obfsType = node.obfs.type.trim().toLowerCase();
    if (obfsType !== 'salamander') {
      return conversionFailure(node, `使用了不支持的 Hysteria2 obfs 类型 ${node.obfs.type}。`);
    }
    proxy.obfs = 'salamander';
    if (node.obfs.password) proxy['obfs-password'] = node.obfs.password;
  }

  if (node.upMbps !== undefined) proxy.up = `${node.upMbps} Mbps`;
  if (node.downMbps !== undefined) proxy.down = `${node.downMbps} Mbps`;
  if (node.ports) proxy.ports = node.ports;

  return { ok: true, proxy };
}

/**
 * Converts one parsed custom node into the Clash-family proxy map used by
 * `CompiledNodeSlotBinding.kind === 'inline'`. Never throws: an unmappable node
 * yields a `reason` the caller turns into a compatibility error.
 */
export function parsedNodeToInlineProxy(node: ParsedNode, name: string): InlineProxyConversion {
  if (!MAPPABLE_INLINE_PROTOCOLS.has(node.type)) {
    return conversionFailure(node, `的协议 ${node.type} 暂不支持输出到该客户端。`);
  }
  if (!node.server || !Number.isInteger(node.port) || node.port <= 0) {
    return conversionFailure(node, '缺少有效的服务器地址或端口。');
  }

  switch (node.type) {
    case 'ss':
      return convertShadowsocks(node, name);
    case 'vless':
      return convertVless(node, name);
    case 'hysteria2':
      return convertHysteria2(node, name);
    default:
      return conversionFailure(node, `的协议 ${node.type} 暂不支持输出到该客户端。`);
  }
}
