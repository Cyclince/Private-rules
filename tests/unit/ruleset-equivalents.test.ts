import { describe, expect, it } from 'vitest';
import type { TemplateClientId } from '../../src/shared/clients';
import type { RemoteRuleBehavior } from '../../src/shared/schemas/card';
import {
  EquivalentRulesetInputError,
  resolveEquivalentRuleset,
  type EquivalentRulesetResolution,
  type ResolveEquivalentRulesetInput,
} from '../../src/domain/templates/ruleset-equivalents';

const ALL_CLIENTS: TemplateClientId[] = [
  'mihomo',
  'stash',
  'sing-box',
  'surge',
  'loon',
  'shadowrocket',
  'quantumult-x',
];

function resolve(
  url: string,
  behavior: RemoteRuleBehavior,
  format: ResolveEquivalentRulesetInput['format'],
  targetClient: TemplateClientId,
): EquivalentRulesetResolution {
  return resolveEquivalentRuleset({ url, behavior, format, targetClient });
}

function expectInputError(action: () => EquivalentRulesetResolution, code: EquivalentRulesetInputError['code']): void {
  try {
    action();
  } catch (error) {
    expect(error).toBeInstanceOf(EquivalentRulesetInputError);
    expect((error as EquivalentRulesetInputError).code).toBe(code);
    return;
  }
  throw new Error(`Expected EquivalentRulesetInputError(${code})`);
}

describe('URL trust boundary', () => {
  it('does not treat a fake host as raw.githubusercontent.com', () => {
    const result = resolve(
      'https://raw.githubusercontent.com.evil.test/MetaCubeX/meta-rules-dat/meta/geo/geosite/google.mrs',
      'domain',
      'mrs',
      'stash',
    );
    expect(result.kind).toBe('unsupported-binary');
    if (result.kind !== 'unsupported-binary') return;
    expect(
      result.fallbackProbeUrls.every((url) => url.startsWith('https://raw.githubusercontent.com.evil.test/')),
    ).toBe(true);
  });

  it('does not treat a path that merely contains the official repo as trusted', () => {
    const result = resolve(
      'https://mirror.example.test/raw.githubusercontent.com/MetaCubeX/meta-rules-dat/meta/geo/geosite/google.mrs',
      'domain',
      'mrs',
      'stash',
    );
    expect(result.kind).toBe('unsupported-binary');
  });

  it('does not trust a lookalike repository', () => {
    const result = resolve(
      'https://raw.githubusercontent.com/NotMetaCubeX/meta-rules-dat/meta/geo/geosite/google.mrs',
      'domain',
      'mrs',
      'stash',
    );
    expect(result.kind).toBe('unsupported-binary');
  });

  it('does not trust query-string repository disguises', () => {
    const result = resolve(
      'https://raw.githubusercontent.com/Someone/other/meta/geo/geosite/google.mrs?repo=MetaCubeX/meta-rules-dat',
      'domain',
      'mrs',
      'stash',
    );
    expect(result.kind).toBe('unsupported-binary');
    if (result.kind !== 'unsupported-binary') return;
    expect(result.fallbackProbeUrls[0]).toContain('Someone/other');
    expect(new URL(result.fallbackProbeUrls[0]).pathname).not.toContain('MetaCubeX');
  });

  it('does not let percent-encoded slashes create trusted path segments', () => {
    const result = resolve(
      'https://raw.githubusercontent.com/MetaCubeX%2Fmeta-rules-dat/meta/geo/geosite/google.mrs',
      'domain',
      'mrs',
      'stash',
    );
    expect(result.kind).toBe('unsupported-binary');
  });

  it('does not treat unknown jsDelivr mirrors as the official CDN', () => {
    const result = resolve(
      'https://fastly.jsdelivr.net/gh/MetaCubeX/meta-rules-dat@meta/geo/geosite/google.mrs',
      'domain',
      'mrs',
      'stash',
    );
    expect(result.kind).toBe('unsupported-binary');
  });

  it('recognises repository names case-insensitively while preserving file case', () => {
    const result = resolve(
      'https://raw.githubusercontent.com/metacubex/META-RULES-DAT/meta/geo/geosite/Google.MRS',
      'domain',
      'mrs',
      'mihomo',
    );
    expect(result.kind).toBe('direct');
    if (result.kind !== 'direct') return;
    expect(result.url).toBe('https://raw.githubusercontent.com/metacubex/META-RULES-DAT/meta/geo/geosite/Google.MRS');
  });

  it('rejects userinfo, non-http protocols, malformed URLs and bad percent encoding', () => {
    expectInputError(
      () =>
        resolve(
          'https://user:pass@raw.githubusercontent.com/MetaCubeX/meta-rules-dat/meta/geo/geosite/google.mrs',
          'domain',
          'mrs',
          'mihomo',
        ),
      'userinfo-not-allowed',
    );
    expectInputError(
      () =>
        resolve(
          'ftp://raw.githubusercontent.com/MetaCubeX/meta-rules-dat/meta/geo/geosite/google.mrs',
          'domain',
          'mrs',
          'mihomo',
        ),
      'unsupported-protocol',
    );
    expectInputError(() => resolve('not a url', 'domain', 'mrs', 'mihomo'), 'invalid-url');
    expectInputError(
      () =>
        resolve(
          'https://raw.githubusercontent.com/MetaCubeX/meta-rules-dat/meta/geo/geosite/%E0%A4%A.mrs',
          'domain',
          'mrs',
          'mihomo',
        ),
      'invalid-percent-encoding',
    );
  });
});

describe('MetaCubeX/meta-rules-dat mapping', () => {
  const metaSource = 'https://raw.githubusercontent.com/MetaCubeX/meta-rules-dat/meta/geo/geosite/google.mrs?mirror=1';

  it('maps the tracking meta branch to all seven clients', () => {
    const expected: Record<TemplateClientId, { kind: 'direct' | 'translate'; url: string; format?: string }> = {
      mihomo: {
        kind: 'direct',
        url: 'https://raw.githubusercontent.com/MetaCubeX/meta-rules-dat/meta/geo/geosite/google.mrs?mirror=1',
        format: 'mrs',
      },
      stash: {
        kind: 'direct',
        url: 'https://raw.githubusercontent.com/MetaCubeX/meta-rules-dat/meta/geo/geosite/google.yaml?mirror=1',
        format: 'yaml',
      },
      'sing-box': {
        kind: 'direct',
        url: 'https://raw.githubusercontent.com/MetaCubeX/meta-rules-dat/sing/geo/geosite/geosite-google.srs?mirror=1',
        format: 'srs',
      },
      surge: {
        kind: 'translate',
        url: 'https://raw.githubusercontent.com/MetaCubeX/meta-rules-dat/meta/geo/geosite/google.list?mirror=1',
      },
      loon: {
        kind: 'translate',
        url: 'https://raw.githubusercontent.com/MetaCubeX/meta-rules-dat/meta/geo/geosite/google.list?mirror=1',
      },
      shadowrocket: {
        kind: 'translate',
        url: 'https://raw.githubusercontent.com/MetaCubeX/meta-rules-dat/meta/geo/geosite/google.list?mirror=1',
      },
      'quantumult-x': {
        kind: 'translate',
        url: 'https://raw.githubusercontent.com/MetaCubeX/meta-rules-dat/meta/geo/geosite/google.list?mirror=1',
      },
    };

    for (const client of ALL_CLIENTS) {
      const result = resolve(metaSource, 'domain', 'mrs', client);
      expect(result.kind, client).toBe(expected[client].kind);
      if (result.kind === 'direct') {
        expect(result.url, client).toBe(expected[client].url);
        expect(result.format, client).toBe(expected[client].format);
        expect(result.behavior, client).toBe('domain');
      } else if (result.kind === 'translate') {
        expect(result.sourceUrl, client).toBe(expected[client].url);
        expect(result.sourceFormat, client).toBe('text');
        expect(result.sourceBehavior, client).toBe('domain');
        expect(result.targetClient, client).toBe(client);
      }
    }
  });

  it('supports jsDelivr @ref URLs and preserves the query', () => {
    const source = 'https://cdn.jsdelivr.net/gh/MetaCubeX/meta-rules-dat@meta/geo/geosite/google.mrs?mirror=1';
    const stash = resolve(source, 'domain', 'mrs', 'stash');
    expect(stash.kind).toBe('direct');
    if (stash.kind === 'direct') {
      expect(stash.url).toBe(
        'https://cdn.jsdelivr.net/gh/MetaCubeX/meta-rules-dat@meta/geo/geosite/google.yaml?mirror=1',
      );
    }

    const sing = resolve(source, 'domain', 'mrs', 'sing-box');
    expect(sing.kind).toBe('direct');
    if (sing.kind === 'direct') {
      expect(sing.url).toBe(
        'https://cdn.jsdelivr.net/gh/MetaCubeX/meta-rules-dat@sing/geo/geosite/geosite-google.srs?mirror=1',
      );
    }

    const qx = resolve(source, 'domain', 'mrs', 'quantumult-x');
    expect(qx.kind).toBe('translate');
    if (qx.kind === 'translate') {
      expect(qx.sourceUrl).toBe(
        'https://cdn.jsdelivr.net/gh/MetaCubeX/meta-rules-dat@meta/geo/geosite/google.list?mirror=1',
      );
      expect(qx.sourceFormat).toBe('text');
    }
  });

  it('keeps encoded @ names intact when crossing branches', () => {
    const result = resolve(
      'https://raw.githubusercontent.com/MetaCubeX/meta-rules-dat/meta/geo/geosite/steam%40cn.mrs',
      'domain',
      'mrs',
      'sing-box',
    );
    expect(result.kind).toBe('direct');
    if (result.kind !== 'direct') return;
    expect(result.url).toBe(
      'https://raw.githubusercontent.com/MetaCubeX/meta-rules-dat/sing/geo/geosite/geosite-steam%40cn.srs',
    );
  });

  it('maps geoip sources with ipcidr behavior', () => {
    const mihomo = resolve(
      'https://raw.githubusercontent.com/MetaCubeX/meta-rules-dat/meta/geo/geoip/cn.mrs',
      'ipcidr',
      'mrs',
      'mihomo',
    );
    expect(mihomo.kind).toBe('direct');

    const sing = resolve(
      'https://raw.githubusercontent.com/MetaCubeX/meta-rules-dat/meta/geo/geoip/cn.mrs',
      'ipcidr',
      'mrs',
      'sing-box',
    );
    expect(sing.kind).toBe('direct');
    if (sing.kind === 'direct') {
      expect(sing.url).toBe('https://raw.githubusercontent.com/MetaCubeX/meta-rules-dat/sing/geo/geoip/geoip-cn.srs');
      expect(sing.behavior).toBe('ipcidr');
    }

    const qx = resolve(
      'https://raw.githubusercontent.com/MetaCubeX/meta-rules-dat/meta/geo/geoip/cn.mrs',
      'ipcidr',
      'mrs',
      'quantumult-x',
    );
    expect(qx.kind).toBe('translate');
    if (qx.kind === 'translate') {
      expect(qx.sourceUrl).toBe('https://raw.githubusercontent.com/MetaCubeX/meta-rules-dat/meta/geo/geoip/cn.list');
      expect(qx.sourceBehavior).toBe('ipcidr');
    }
  });

  it('maps a sing-branch .srs source back to each client', () => {
    const source = 'https://raw.githubusercontent.com/MetaCubeX/meta-rules-dat/sing/geo/geosite/geosite-google.srs';

    const mihomo = resolve(source, 'domain', 'srs', 'mihomo');
    expect(mihomo.kind).toBe('direct');
    if (mihomo.kind === 'direct') {
      expect(mihomo.url).toBe('https://raw.githubusercontent.com/MetaCubeX/meta-rules-dat/meta/geo/geosite/google.mrs');
    }

    const stash = resolve(source, 'domain', 'srs', 'stash');
    expect(stash.kind).toBe('direct');
    if (stash.kind === 'direct') {
      expect(stash.url).toBe('https://raw.githubusercontent.com/MetaCubeX/meta-rules-dat/meta/geo/geosite/google.yaml');
    }

    const sing = resolve(source, 'domain', 'srs', 'sing-box');
    expect(sing.kind).toBe('direct');
    if (sing.kind === 'direct') expect(sing.url).toBe(source);

    const surge = resolve(source, 'domain', 'srs', 'surge');
    expect(surge.kind).toBe('translate');
    if (surge.kind === 'translate') {
      expect(surge.sourceUrl).toBe(
        'https://raw.githubusercontent.com/MetaCubeX/meta-rules-dat/meta/geo/geosite/google.list',
      );
      expect(surge.sourceFormat).toBe('text');
      expect(surge.mappedFrom).toBe(source);
    }
  });

  it('maps meta-branch yaml/list sources without inventing the wrong behaviour', () => {
    const yamlSource = 'https://raw.githubusercontent.com/MetaCubeX/meta-rules-dat/meta/geo/geosite/google.yaml';
    const mihomo = resolve(yamlSource, 'domain', 'yaml', 'mihomo');
    expect(mihomo.kind).toBe('direct');
    if (mihomo.kind === 'direct') {
      expect(mihomo.url).toBe('https://raw.githubusercontent.com/MetaCubeX/meta-rules-dat/meta/geo/geosite/google.mrs');
    }

    const stash = resolve(yamlSource, 'domain', 'yaml', 'stash');
    expect(stash.kind).toBe('direct');
    if (stash.kind === 'direct') expect(stash.url).toBe(yamlSource);

    const listSource = 'https://raw.githubusercontent.com/MetaCubeX/meta-rules-dat/meta/geo/geosite/google.list';
    const surge = resolve(listSource, 'domain', 'text', 'surge');
    expect(surge.kind).toBe('translate');
    if (surge.kind === 'translate') expect(surge.sourceUrl).toBe(listSource);

    const listToMihomo = resolve(listSource, 'domain', 'text', 'mihomo');
    expect(listToMihomo.kind).toBe('direct');
    if (listToMihomo.kind === 'direct') {
      expect(listToMihomo.url).toBe(
        'https://raw.githubusercontent.com/MetaCubeX/meta-rules-dat/meta/geo/geosite/google.mrs',
      );
    }
  });

  it('never rewrites a fixed commit/tag to the latest meta/sing branch', () => {
    const sha = '0123456789abcdef0123456789abcdef01234567';
    const source = `https://raw.githubusercontent.com/MetaCubeX/meta-rules-dat/${sha}/geo/geosite/google.mrs`;

    const mihomo = resolve(source, 'domain', 'mrs', 'mihomo');
    expect(mihomo.kind).toBe('direct');
    if (mihomo.kind === 'direct') expect(mihomo.url).toBe(source);

    const stash = resolve(source, 'domain', 'mrs', 'stash');
    expect(stash.kind).toBe('unsupported-binary');
    if (stash.kind === 'unsupported-binary') {
      expect(stash.url).toBe(source);
      expect(stash.fallbackProbeUrls).toEqual([
        `https://raw.githubusercontent.com/MetaCubeX/meta-rules-dat/${sha}/geo/geosite/google.yaml`,
        `https://raw.githubusercontent.com/MetaCubeX/meta-rules-dat/${sha}/geo/geosite/google.list`,
      ]);
      expect(stash.fallbackProbeUrls.some((url) => url.includes('/meta/'))).toBe(false);
      expect(stash.fallbackProbeUrls.some((url) => url.includes('/sing/'))).toBe(false);
      expect(stash.warning).toContain('未验证');
    }

    const sing = resolve(source, 'domain', 'mrs', 'sing-box');
    expect(sing.kind).toBe('unsupported-binary');
    if (sing.kind === 'unsupported-binary') {
      expect(sing.fallbackProbeUrls).toContain(
        `https://raw.githubusercontent.com/MetaCubeX/meta-rules-dat/${sha}/geo/geosite/google.list`,
      );
    }

    const yaml = resolve(
      `https://raw.githubusercontent.com/MetaCubeX/meta-rules-dat/${sha}/geo/geosite/google.yaml`,
      'domain',
      'yaml',
      'sing-box',
    );
    expect(yaml.kind).toBe('translate');
    if (yaml.kind === 'translate') {
      expect(yaml.sourceUrl).toContain(`${sha}/geo/geosite/google.yaml`);
      expect(yaml.sourceUrl).not.toContain('/meta/');
      expect(yaml.sourceUrl).not.toContain('/sing/');
    }

    const list = resolve(
      `https://raw.githubusercontent.com/MetaCubeX/meta-rules-dat/${sha}/geo/geosite/google.list`,
      'domain',
      'text',
      'mihomo',
    );
    expect(list.kind).toBe('translate');
    if (list.kind === 'translate') {
      expect(list.sourceUrl).toContain(`${sha}/geo/geosite/google.list`);
      expect(list.sourceUrl).not.toContain('/meta/');
    }
  });

  it('keeps a fixed jsDelivr version instead of switching to meta/sing', () => {
    const source = 'https://cdn.jsdelivr.net/gh/MetaCubeX/meta-rules-dat@v1.2.3/geo/geosite/google.mrs?mirror=1';
    const stash = resolve(source, 'domain', 'mrs', 'stash');
    expect(stash.kind).toBe('unsupported-binary');
    if (stash.kind !== 'unsupported-binary') return;
    expect(stash.fallbackProbeUrls).toEqual([
      'https://cdn.jsdelivr.net/gh/MetaCubeX/meta-rules-dat@v1.2.3/geo/geosite/google.yaml?mirror=1',
      'https://cdn.jsdelivr.net/gh/MetaCubeX/meta-rules-dat@v1.2.3/geo/geosite/google.list?mirror=1',
    ]);
    expect(stash.fallbackProbeUrls.some((url) => url.includes('@meta') || url.includes('@sing'))).toBe(false);
  });

  it('rejects geosite/geoip behavior reversals', () => {
    expectInputError(
      () =>
        resolve(
          'https://raw.githubusercontent.com/MetaCubeX/meta-rules-dat/meta/geo/geosite/google.mrs',
          'ipcidr',
          'mrs',
          'mihomo',
        ),
      'behavior-file-mismatch',
    );
    expectInputError(
      () =>
        resolve(
          'https://raw.githubusercontent.com/MetaCubeX/meta-rules-dat/meta/geo/geoip/cn.mrs',
          'domain',
          'mrs',
          'mihomo',
        ),
      'behavior-file-mismatch',
    );
  });
});

describe('Aethersailor/Custom_OpenClash_Rules mapping', () => {
  it('maps _Domain.mrs to the same-ref _Domain.yaml for all clients', () => {
    const source =
      'https://raw.githubusercontent.com/Aethersailor/Custom_OpenClash_Rules/main/rule/Custom_Direct_Domain.mrs?x=1';
    const yamlUrl =
      'https://raw.githubusercontent.com/Aethersailor/Custom_OpenClash_Rules/main/rule/Custom_Direct_Domain.yaml?x=1';

    const mihomo = resolve(source, 'domain', 'mrs', 'mihomo');
    expect(mihomo.kind).toBe('direct');
    if (mihomo.kind === 'direct') {
      expect(mihomo.url).toBe(source);
      expect(mihomo.format).toBe('mrs');
    }

    for (const client of ['stash', 'sing-box', 'surge', 'loon', 'shadowrocket', 'quantumult-x'] as TemplateClientId[]) {
      const result = resolve(source, 'domain', 'mrs', client);
      if (client === 'stash') {
        expect(result.kind).toBe('direct');
        if (result.kind === 'direct') {
          expect(result.url).toBe(yamlUrl);
          expect(result.format).toBe('yaml');
          expect(result.behavior).toBe('domain');
        }
      } else {
        expect(result.kind).toBe('translate');
        if (result.kind === 'translate') {
          expect(result.sourceUrl).toBe(yamlUrl);
          expect(result.sourceFormat).toBe('yaml');
          expect(result.sourceBehavior).toBe('domain');
          expect(result.sourceUrl.endsWith('Custom_Direct_Domain.yaml?x=1')).toBe(true);
          expect(result.sourceUrl.includes('/Custom_Direct.list')).toBe(false);
        }
      }
    }
  });

  it('maps _IP.mrs to the same-ref _IP.yaml and preserves ipcidr behavior', () => {
    const source =
      'https://raw.githubusercontent.com/Aethersailor/Custom_OpenClash_Rules/main/rule/Custom_Proxy_IP.mrs';
    const yamlUrl =
      'https://raw.githubusercontent.com/Aethersailor/Custom_OpenClash_Rules/main/rule/Custom_Proxy_IP.yaml';

    const stash = resolve(source, 'ipcidr', 'mrs', 'stash');
    expect(stash.kind).toBe('direct');
    if (stash.kind === 'direct') {
      expect(stash.url).toBe(yamlUrl);
      expect(stash.behavior).toBe('ipcidr');
    }

    const sing = resolve(source, 'ipcidr', 'mrs', 'sing-box');
    expect(sing.kind).toBe('translate');
    if (sing.kind === 'translate') {
      expect(sing.sourceUrl).toBe(yamlUrl);
      expect(sing.sourceBehavior).toBe('ipcidr');
    }
  });

  it('supports jsDelivr @ref Aethersailor URLs', () => {
    const source =
      'https://cdn.jsdelivr.net/gh/Aethersailor/Custom_OpenClash_Rules@main/rule/Game_Download_CDN_Domain.mrs';
    const stash = resolve(source, 'domain', 'mrs', 'stash');
    expect(stash.kind).toBe('direct');
    if (stash.kind === 'direct') {
      expect(stash.url).toBe(
        'https://cdn.jsdelivr.net/gh/Aethersailor/Custom_OpenClash_Rules@main/rule/Game_Download_CDN_Domain.yaml',
      );
    }

    const qx = resolve(source, 'domain', 'mrs', 'quantumult-x');
    expect(qx.kind).toBe('translate');
    if (qx.kind === 'translate') {
      expect(qx.sourceUrl).toBe(
        'https://cdn.jsdelivr.net/gh/Aethersailor/Custom_OpenClash_Rules@main/rule/Game_Download_CDN_Domain.yaml',
      );
    }
  });

  it('uses the same-ref YAML even when the source ref is fixed', () => {
    const sha = 'abcdef0123456789';
    const source = `https://raw.githubusercontent.com/Aethersailor/Custom_OpenClash_Rules/${sha}/rule/Custom_Direct_Domain.mrs`;
    const stash = resolve(source, 'domain', 'mrs', 'stash');
    expect(stash.kind).toBe('direct');
    if (stash.kind === 'direct') {
      expect(stash.url).toBe(
        `https://raw.githubusercontent.com/Aethersailor/Custom_OpenClash_Rules/${sha}/rule/Custom_Direct_Domain.yaml`,
      );
    }
  });

  it('keeps Classical and Custom_Port_Direct YAML behaviour explicit', () => {
    const classical =
      'https://raw.githubusercontent.com/Aethersailor/Custom_OpenClash_Rules/master/rule/Game_Classical_Domain.yaml';
    const stash = resolve(classical, 'classical', 'yaml', 'stash');
    expect(stash.kind).toBe('direct');
    if (stash.kind === 'direct') {
      expect(stash.url).toBe(classical);
      expect(stash.behavior).toBe('classical');
    }

    const qx = resolve(classical, 'classical', 'yaml', 'quantumult-x');
    expect(qx.kind).toBe('translate');
    if (qx.kind === 'translate') {
      expect(qx.sourceUrl).toBe(classical);
      expect(qx.sourceBehavior).toBe('classical');
    }

    const ports =
      'https://raw.githubusercontent.com/Aethersailor/Custom_OpenClash_Rules/master/rule/Custom_Port_Direct.yaml';
    const mihomo = resolve(ports, 'classical', 'yaml', 'mihomo');
    expect(mihomo.kind).toBe('direct');
    if (mihomo.kind === 'direct') expect(mihomo.behavior).toBe('classical');

    const list = resolve(
      'https://raw.githubusercontent.com/Aethersailor/Custom_OpenClash_Rules/master/rule/Custom_Direct.list',
      'classical',
      'text',
      'surge',
    );
    expect(list.kind).toBe('translate');
    if (list.kind === 'translate') {
      expect(list.sourceUrl.endsWith('/rule/Custom_Direct.list')).toBe(true);
      expect(list.sourceBehavior).toBe('classical');
    }
  });

  it('rejects _Domain/_IP/Classical behaviour reversals', () => {
    const base = 'https://raw.githubusercontent.com/Aethersailor/Custom_OpenClash_Rules/main/rule';
    expectInputError(
      () => resolve(`${base}/Custom_Direct_Domain.mrs`, 'ipcidr', 'mrs', 'mihomo'),
      'behavior-file-mismatch',
    );
    expectInputError(() => resolve(`${base}/Custom_Proxy_IP.mrs`, 'domain', 'mrs', 'mihomo'), 'behavior-file-mismatch');
    expectInputError(
      () => resolve(`${base}/Game_Classical_Domain.yaml`, 'domain', 'yaml', 'stash'),
      'behavior-file-mismatch',
    );
  });
});

describe('ACL4SSR/ACL4SSR mapping', () => {
  const source = 'https://raw.githubusercontent.com/ACL4SSR/ACL4SSR/master/Clash/ChinaDomain.list?raw=1';

  it('always translates .list for every client, preserving ref/path and behavior', () => {
    for (const client of ALL_CLIENTS) {
      const result = resolve(source, 'domain', 'text', client);
      expect(result.kind, client).toBe('translate');
      if (result.kind !== 'translate') continue;
      expect(result.sourceUrl, client).toBe(source);
      expect(result.sourceFormat, client).toBe('text');
      expect(result.sourceBehavior, client).toBe('domain');
      expect(result.targetClient, client).toBe(client);
      expect(result.mappedFrom, client).toBeUndefined();
    }
  });

  it('recognises the repository case-insensitively and supports jsDelivr', () => {
    const raw = resolve(
      'https://raw.githubusercontent.com/acl4ssr/ACL4SSR/master/Clash/ChinaDomain.list',
      'domain',
      'text',
      'surge',
    );
    expect(raw.kind).toBe('translate');

    const cdn = resolve(
      'https://cdn.jsdelivr.net/gh/ACL4SSR/ACL4SSR@master/Clash/ChinaDomain.list',
      'domain',
      'text',
      'mihomo',
    );
    expect(cdn.kind).toBe('translate');
    if (cdn.kind === 'translate') {
      expect(cdn.sourceUrl).toBe('https://cdn.jsdelivr.net/gh/ACL4SSR/ACL4SSR@master/Clash/ChinaDomain.list');
    }
  });

  it('rejects text/yaml format confusion', () => {
    expectInputError(() => resolve(source, 'domain', 'yaml', 'mihomo'), 'format-suffix-mismatch');
  });
});

describe('unknown sources', () => {
  it('directs unknown .mrs to mihomo and refuses to fake it for other clients', () => {
    const source = 'https://rules.example.test/lists/custom.mrs?token=abc';
    const mihomo = resolve(source, 'domain', 'mrs', 'mihomo');
    expect(mihomo.kind).toBe('direct');
    if (mihomo.kind === 'direct') {
      expect(mihomo.url).toBe(source);
      expect(mihomo.format).toBe('mrs');
    }

    for (const client of ALL_CLIENTS.filter((client) => client !== 'mihomo')) {
      const result = resolve(source, 'domain', 'mrs', client);
      expect(result.kind, client).toBe('unsupported-binary');
      if (result.kind !== 'unsupported-binary') continue;
      expect(result.url, client).toBe(source);
      expect(result.fallbackProbeUrls, client).toEqual([
        'https://rules.example.test/lists/custom.yaml?token=abc',
        'https://rules.example.test/lists/custom.list?token=abc',
      ]);
      expect(result.warning, client).toContain('未验证');
    }
  });

  it('directs unknown .srs only to sing-box and never parses it as text', () => {
    const source = 'https://rules.example.test/lists/custom.srs';
    const sing = resolve(source, 'domain', 'srs', 'sing-box');
    expect(sing.kind).toBe('direct');
    if (sing.kind === 'direct') {
      expect(sing.url).toBe(source);
      expect(sing.format).toBe('srs');
    }

    const qx = resolve(source, 'domain', 'srs', 'quantumult-x');
    expect(qx.kind).toBe('unsupported-binary');
    if (qx.kind === 'unsupported-binary') {
      expect(qx.format).toBe('srs');
      expect(qx.fallbackProbeUrls).toEqual([
        'https://rules.example.test/lists/custom.yaml',
        'https://rules.example.test/lists/custom.list',
      ]);
    }
  });

  it('directs unknown YAML to mihomo/Stash and translates it elsewhere', () => {
    const source = 'https://rules.example.test/lists/custom.yaml';
    for (const client of ['mihomo', 'stash'] as TemplateClientId[]) {
      const direct = resolve(source, 'domain', 'yaml', client);
      expect(direct.kind, client).toBe('direct');
      if (direct.kind === 'direct') {
        expect(direct.url).toBe(source);
        expect(direct.format).toBe('yaml');
        expect(direct.behavior).toBe('domain');
      }
    }
    for (const client of ['sing-box', 'surge', 'loon', 'shadowrocket', 'quantumult-x'] as TemplateClientId[]) {
      const translated = resolve(source, 'domain', 'yaml', client);
      expect(translated.kind, client).toBe('translate');
      if (translated.kind === 'translate') {
        expect(translated.sourceUrl).toBe(source);
        expect(translated.sourceFormat).toBe('yaml');
        expect(translated.sourceBehavior).toBe('domain');
      }
    }
  });

  it('preserves behavior for text/list sources and translates them everywhere', () => {
    const source = 'https://rules.example.test/lists/custom.txt';
    for (const client of ALL_CLIENTS) {
      const result = resolve(source, 'ipcidr', 'text', client);
      expect(result.kind, client).toBe('translate');
      if (result.kind !== 'translate') continue;
      expect(result.sourceUrl, client).toBe(source);
      expect(result.sourceFormat, client).toBe('text');
      expect(result.sourceBehavior, client).toBe('ipcidr');
    }
  });

  it('treats .yml as YAML', () => {
    const result = resolve('https://rules.example.test/lists/custom.yml', 'classical', 'yaml', 'stash');
    expect(result.kind).toBe('direct');
    if (result.kind === 'direct') expect(result.format).toBe('yaml');
  });

  it('rejects format/suffix and mrs/classical contradictions', () => {
    expectInputError(
      () => resolve('https://rules.example.test/lists/custom.yaml', 'domain', 'text', 'mihomo'),
      'format-suffix-mismatch',
    );
    expectInputError(
      () => resolve('https://rules.example.test/lists/custom.list', 'domain', 'yaml', 'mihomo'),
      'format-suffix-mismatch',
    );
    expectInputError(
      () => resolve('https://rules.example.test/lists/custom.srs', 'domain', 'mrs', 'sing-box'),
      'format-suffix-mismatch',
    );
    expectInputError(
      () => resolve('https://rules.example.test/lists/custom.mrs', 'classical', 'mrs', 'mihomo'),
      'format-behavior-mismatch',
    );
    expectInputError(
      () => resolve('https://rules.example.test/lists/custom.mrs', 'domain', 'text', 'mihomo'),
      'format-suffix-mismatch',
    );
  });
});
