import { describe, expect, it } from 'vitest';
import { zhCN } from '../../src/web/i18n/zh-CN';
import { zhCNPages } from '../../src/web/i18n/zh-CN.pages';
import { geoCheckErrorMessage, isPrivateTargetRejection } from '../../src/web/components/settings/geo-check-copy';

/**
 * B4-POLISH1: the geo source probe reasons are written for operators. The settings screen must
 * never show "SSRF 安全策略" — it maps the private-target rejection to plain language instead.
 */

const dictionary: Record<string, string> = { ...zhCN, ...zhCNPages };
const t = (key: 'settings.geoCheckPrivateBlocked' | 'settings.geoCheckErrorUnknown') => dictionary[key];

describe('geo address check copy (B4-POLISH1)', () => {
  it('maps every private-target rejection to the same plain sentence without SSRF', () => {
    const reasons = ['远程来源地址被 SSRF 安全策略拒绝。', '远程来源解析到内网或保留地址，已被 SSRF 安全策略拒绝。'];
    for (const reason of reasons) {
      expect(isPrivateTargetRejection(reason)).toBe(true);
      expect(geoCheckErrorMessage(reason, t)).toBe('这个地址指向本机或内网，出于安全不会去访问');
      expect(geoCheckErrorMessage(reason, t)).not.toContain('SSRF');
    }
  });

  it('keeps ordinary reasons (HTTP status, DNS failure) readable as-is', () => {
    expect(geoCheckErrorMessage('HTTP 404', t)).toBe('HTTP 404');
    expect(geoCheckErrorMessage('fetch failed', t)).toBe('fetch failed');
  });

  it('falls back to a plain sentence when the server sends no reason at all', () => {
    expect(geoCheckErrorMessage(undefined, t)).toBe('暂时打不开，原因不明');
    expect(geoCheckErrorMessage('   ', t)).toBe('暂时打不开，原因不明');
  });
});
