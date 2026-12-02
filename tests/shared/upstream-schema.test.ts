import { describe, expect, it } from 'vitest';
import { templateUpstreamMetaSchema } from '../../src/shared/schemas/upstream';

const valid = {
  sourceName: 'Community fixture',
  sourceUrl: 'https://rules.example/template.ini',
  format: 'acl4ssr-ini',
  contentHash: 'a'.repeat(64),
  lastSyncedAt: '2026-12-02T00:00:00.000Z',
  lastSyncStatus: 'ok',
};

describe('template upstream metadata', () => {
  it('accepts minimal metadata and normalizes whitespace', () => {
    expect(templateUpstreamMetaSchema.parse({ ...valid, sourceName: '  Community fixture  ' }).sourceName).toBe(
      'Community fixture',
    );
    expect(
      templateUpstreamMetaSchema.parse({
        sourceName: 'Local HTTP',
        sourceUrl: 'http://rules.example/a',
        format: 'mihomo-yaml',
      }),
    ).toBeDefined();
  });

  it.each([
    'file:///etc/passwd',
    'data:text/plain,hello',
    'javascript:alert(1)',
    'ftp://rules.example/a',
    'https://user:password@rules.example/a',
  ])('rejects unsupported or credential-bearing URL %s', (sourceUrl) =>
    expect(templateUpstreamMetaSchema.safeParse({ ...valid, sourceUrl }).success).toBe(false),
  );

  it('validates dates, hashes and formats without treating metadata as executable configuration', () => {
    for (const patch of [
      { lastSyncedAt: 'yesterday' },
      { contentHash: 'short' },
      { format: 'shell' },
      { sourceName: '' },
    ]) {
      expect(templateUpstreamMetaSchema.safeParse({ ...valid, ...patch }).success).toBe(false);
    }
    expect(templateUpstreamMetaSchema.safeParse({ ...valid, repoUrl: 'file:///private' }).success).toBe(false);
  });
});
