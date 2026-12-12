import { describe, expect, it } from 'vitest';
import { parseNodeSubscription } from '../../src/domain/nodes/parse';
import {
  buildCustomNodeUri,
  formatHostForUri,
  parsePortNumber,
  parseUriToFormInput,
  validateSingleNodeUri,
} from '../../src/web/lib/custom-node-uri';

describe('D2 custom-node-uri pure helper', () => {
  it('formats IPv4, domain, and IPv6 hosts with brackets', () => {
    expect(formatHostForUri('edge.example.com')).toBe('edge.example.com');
    expect(formatHostForUri('198.51.100.10')).toBe('198.51.100.10');
    expect(formatHostForUri('2001:db8::1')).toBe('[2001:db8::1]');
    expect(formatHostForUri('[2001:db8::1]')).toBe('[2001:db8::1]');
    expect(formatHostForUri('bad@host.com')).toBeNull();
    expect(formatHostForUri('bad\nhost.com')).toBeNull();
    expect(formatHostForUri('[not-ipv6]')).toBeNull();
    expect(formatHostForUri('')).toBeNull();
  });

  it('validates ports in 1..65535', () => {
    expect(parsePortNumber(1)).toBe(1);
    expect(parsePortNumber('443')).toBe(443);
    expect(parsePortNumber(65535)).toBe(65535);
    expect(parsePortNumber(0)).toBeNull();
    expect(parsePortNumber(65536)).toBeNull();
    expect(parsePortNumber('443a')).toBeNull();
    expect(parsePortNumber(-1)).toBeNull();
  });

  it('builds and verifies Shadowsocks URI with IPv6 and special password characters', () => {
    const specialPassword = 'p@ss:w#rd%1/?&+= 中文';
    const built = buildCustomNodeUri({
      protocol: 'ss',
      host: '2001:db8::42',
      port: 8388,
      cipher: 'aes-256-gcm',
      password: specialPassword,
      name: 'HK-IPv6 #1',
    });

    expect(built.ok).toBe(true);
    if (!built.ok) return;

    expect(built.uri).toContain('@[2001:db8::42]:8388');
    expect(built.uri).toContain('#HK-IPv6%20%231');

    const reparsed = parseNodeSubscription(built.uri);
    expect(reparsed.report.parsedCount).toBe(1);
    expect(reparsed.nodes[0]).toMatchObject({
      type: 'ss',
      server: '2001:db8::42',
      port: 8388,
      cipher: 'aes-256-gcm',
      password: specialPassword,
      name: 'HK-IPv6 #1',
    });
  });

  it('builds and verifies VLESS URI for both tcp+tls and ws+path', () => {
    const uuid = '11111111-2222-3333-4444-555555555555';
    const wsBuilt = buildCustomNodeUri({
      protocol: 'vless',
      host: 'vless.example.com',
      port: 443,
      uuid,
      tls: true,
      serverName: 'cdn.example.com',
      transport: 'ws',
      wsPath: '/ws?ed=2048',
      name: 'JP-WS',
    });

    expect(wsBuilt.ok).toBe(true);
    if (!wsBuilt.ok) return;

    const reparsed = parseNodeSubscription(wsBuilt.uri);
    expect(reparsed.report.parsedCount).toBe(1);
    expect(reparsed.nodes[0]).toMatchObject({
      type: 'vless',
      server: 'vless.example.com',
      port: 443,
      uuid,
      tls: { enabled: true, serverName: 'cdn.example.com' },
      transport: { type: 'ws', path: '/ws?ed=2048' },
      name: 'JP-WS',
    });

    const tcpBuilt = buildCustomNodeUri({
      protocol: 'vless',
      host: 'vless-tcp.example.com',
      port: 8443,
      uuid,
      tls: false,
      transport: 'tcp',
      name: 'SG-TCP',
    });
    expect(tcpBuilt.ok).toBe(true);
    if (!tcpBuilt.ok) return;
    expect(tcpBuilt.node.type).toBe('vless');
    if (tcpBuilt.node.type === 'vless') {
      expect(tcpBuilt.node.tls).toBeUndefined();
      expect(tcpBuilt.node.transport).toBeUndefined();
    }
  });

  it('builds and verifies Hysteria2 URI with special password, SNI, and insecure flag', () => {
    const built = buildCustomNodeUri({
      protocol: 'hysteria2',
      host: '[2001:db8::99]',
      port: 443,
      password: 'hy2@pass#word:123',
      serverName: 'hy2.example.com',
      insecure: true,
      name: 'US-Hy2',
    });

    expect(built.ok).toBe(true);
    if (!built.ok) return;

    const reparsed = parseNodeSubscription(built.uri);
    expect(reparsed.report.parsedCount).toBe(1);
    expect(reparsed.nodes[0]).toMatchObject({
      type: 'hysteria2',
      server: '2001:db8::99',
      port: 443,
      password: 'hy2@pass#word:123',
      tls: { enabled: true, serverName: 'hy2.example.com', insecure: true },
      name: 'US-Hy2',
    });
  });

  it('rejects newline/control injection, invalid UUID, and multi-node paste', () => {
    const ssNewline = buildCustomNodeUri({
      protocol: 'ss',
      host: 'example.com',
      port: 8388,
      cipher: 'aes-256-gcm',
      password: 'pass\nss://injected@evil.com:443',
    });
    expect(ssNewline.ok).toBe(false);

    const vlessBadUuid = buildCustomNodeUri({
      protocol: 'vless',
      host: 'example.com',
      port: 443,
      uuid: 'not-a-uuid',
      tls: true,
      transport: 'tcp',
    });
    expect(vlessBadUuid.ok).toBe(false);

    const hy2NewlineName = buildCustomNodeUri({
      protocol: 'hysteria2',
      host: 'example.com',
      port: 443,
      password: 'secret',
      name: 'node\r\nsecond',
    });
    expect(hy2NewlineName.ok).toBe(false);

    const multiPaste = validateSingleNodeUri(
      'ss://YWVzLTI1Ni1nY206cGFzcw@a.example.com:8388#A\nss://YWVzLTI1Ni1nY206cGFzcw@b.example.com:8388#B',
    );
    expect(multiPaste.ok).toBe(false);
  });

  it('round-trips supported URIs via parseUriToFormInput and returns null when unsupported fields exist', () => {
    const built = buildCustomNodeUri({
      protocol: 'vless',
      host: '2001:db8::1',
      port: 443,
      uuid: '11111111-2222-3333-4444-555555555555',
      tls: true,
      serverName: 'sni.example.com',
      transport: 'ws',
      wsPath: '/chat',
      name: 'MyNode',
    });
    expect(built.ok).toBe(true);
    if (!built.ok) return;

    const form = parseUriToFormInput(built.uri);
    expect(form).toEqual({
      protocol: 'vless',
      host: '2001:db8::1',
      port: '443',
      uuid: '11111111-2222-3333-4444-555555555555',
      tls: true,
      serverName: 'sni.example.com',
      transport: 'ws',
      wsPath: '/chat',
      name: 'MyNode',
    });

    // Hysteria2 with obfs is not representable in the minimal manual form -> returns null
    expect(parseUriToFormInput('hysteria2://pass@example.com:443?obfs=salamander&obfs-password=abc#Obfs')).toBeNull();
  });
});
