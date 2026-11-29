import { describe, expect, it } from 'vitest';
import { fileNameForClient, formatters, resolveFile, rulesetCompatibilityReport } from '../../../src/domain/formatters';
import {
  COMPATIBILITY_REPORT_FORMATTER_IDS,
  RULE_TYPE_SUPPORT,
  RULE_TYPE_SUPPORT_FORMATTER_IDS,
  ruleTypeSupport,
  rewrittenRuleType,
  type RuleTypeSupport,
} from '../../../src/shared/rule-type-support';
import { RULE_TYPE_VALUES } from '../../../src/shared/schemas/rule';
import type { ClientId, DomainRule, RuleCategory, RulesData } from '../../../src/types/domain-rules';

const at = '2026-11-27T00:00:00.000Z';

function rule(id: string, type: DomainRule['type'], value: string): DomainRule {
  return { id, type, value, enabled: true, createdAt: at, updatedAt: at };
}

/** One rule of every stored type (1.1 stores 15 types; `IP-CIDR6` is input-only). */
const ALL_TYPES_CATEGORY: RuleCategory = {
  id: 'cat-all',
  name: 'All Types',
  slug: 'all-types',
  updatedAt: at,
  rules: [
    rule('t1', 'DOMAIN', 'exact.example.com'),
    rule('t2', 'DOMAIN-SUFFIX', 'suffix.example.com'),
    rule('t3', 'DOMAIN-KEYWORD', 'keyword'),
    rule('t4', 'DOMAIN-REGEX', '^ad\\..*\\.example$'),
    rule('t5', 'IP-CIDR', '203.0.113.0/24'),
    rule('t6', 'SRC-IP-CIDR', '192.168.1.0/24'),
    rule('t7', 'IP-ASN', '15169'),
    rule('t8', 'DST-PORT', '443'),
    rule('t9', 'SRC-PORT', '41641'),
    rule('t10', 'GEOSITE', 'geosite:private'),
    rule('t11', 'GEOIP', 'geoip:cn'),
    rule('t12', 'PROCESS-NAME', 'Telegram.exe'),
    rule('t13', 'USER-AGENT', 'MyBot/1.0'),
    rule('t14', 'URL-REGEX', '^https://ads\\.example/'),
    rule('t15', 'NETWORK', 'udp'),
  ],
};

const DATA = {
  version: 1,
  settings: { policyName: 'PROXY', baseUrl: '' },
  categories: [ALL_TYPES_CATEGORY],
  updatedAt: at,
} as unknown as RulesData;

/** Types whose value or type name must never reach the output for this formatter. */
function expectationOf(support: RuleTypeSupport): { dropped: boolean; rewrittenType?: string } {
  if (support === 'drop') return { dropped: true };
  if (support === 'supported') return { dropped: false };
  return { dropped: false, rewrittenType: support.slice('rewrite:'.length) };
}

const LIST_FORMATTER_IDS = [
  'general',
  'surge',
  'surge-mac',
  'shadowrocket',
  'egern',
  'surfboard',
  'loon',
  'quantumult-x',
  'v2ray',
] as const;

const YAML_FORMATTER_IDS = ['yaml', 'yaml-classical', 'clash', 'mihomo', 'openclash', 'clash-verge', 'stash'] as const;

describe('rule type support matrix', () => {
  it('defines every rule type for every formatter id', () => {
    for (const formatterId of RULE_TYPE_SUPPORT_FORMATTER_IDS) {
      const row = RULE_TYPE_SUPPORT[formatterId];
      expect(row, formatterId).toBeTruthy();
      for (const type of RULE_TYPE_VALUES) {
        expect(row[type], `${formatterId} × ${type}`).toMatch(/^(supported|drop|rewrite:.+)$/);
      }
    }
  });

  it('covers every registered formatter', () => {
    for (const formatter of Object.values(formatters)) {
      expect(RULE_TYPE_SUPPORT_FORMATTER_IDS).toContain(formatter.id);
    }
  });

  it('keeps the ten 1.0.7 rule types, and skips them only where 1.0.7 already skipped them', () => {
    // Expectations are written out on purpose, not derived from the matrix under test.
    // 1.0.7 printed all ten types everywhere except sing-box / JSON, whose `singBoxJson()`
    // had no branch for GEOSITE / GEOIP / IP-ASN. Evidence (real 1.0.7 output, commit
    // 5cb9012): tests/fixtures/legacy-db/expected-10-types/.
    const legacyTypes = [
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
    ] as const;
    const SING_BOX_MISSING = ['GEOSITE', 'GEOIP', 'IP-ASN'];
    const REWRITES: Partial<Record<string, Record<string, string>>> = {
      'quantumult-x': { DOMAIN: 'HOST', 'DOMAIN-SUFFIX': 'HOST-SUFFIX', 'DOMAIN-KEYWORD': 'HOST-KEYWORD' },
      loon: { 'DST-PORT': 'DEST-PORT' },
    };

    for (const formatterId of RULE_TYPE_SUPPORT_FORMATTER_IDS) {
      for (const type of legacyTypes) {
        const support = ruleTypeSupport(formatterId, type);
        const label = `${formatterId} × ${type}`;
        if (formatterId === 'sing-box' || formatterId === 'json') {
          expect(support, label).toBe(SING_BOX_MISSING.includes(type) ? 'drop' : 'supported');
          continue;
        }
        const rewritten = REWRITES[formatterId]?.[type];
        expect(support, label).toBe(rewritten ? `rewrite:${rewritten}` : 'supported');
      }
    }
  });

  it('treats unknown formatter ids as unsupported', () => {
    expect(ruleTypeSupport('not-a-client', 'DOMAIN')).toBe('drop');
    expect(rewrittenRuleType('not-a-client', 'DOMAIN')).toBeNull();
  });
});

describe('per-client rule-set output', () => {
  it.each(LIST_FORMATTER_IDS)('drops only unsupported types and rewrites the rest (%s)', (formatterId) => {
    const formatter = formatters[formatterId];
    const result = formatter.formatWithReport!(ALL_TYPES_CATEGORY, DATA);
    for (const rule of ALL_TYPES_CATEGORY.rules) {
      const { dropped, rewrittenType } = expectationOf(ruleTypeSupport(formatterId, rule.type));
      if (dropped) {
        expect(result.body).not.toContain(rule.value);
        expect(result.skipped).toEqual(
          expect.arrayContaining([expect.objectContaining({ type: rule.type, value: rule.value })]),
        );
        continue;
      }
      const outputValue = rewrittenType === 'PROTOCOL' ? rule.value.toUpperCase() : rule.value;
      expect(result.body).toContain(outputValue);
      expect(result.body).toContain(`${rewrittenType ?? rule.type},`);
      // Dropped rules are skipped silently: no comment lines mentioning them.
      expect(result.body).not.toContain(`# skipped`);
    }
  });

  it.each(YAML_FORMATTER_IDS)('drops only unsupported types and rewrites the rest (%s)', (formatterId) => {
    const formatter = formatters[formatterId];
    const result = formatter.formatWithReport!(ALL_TYPES_CATEGORY, DATA);
    for (const rule of ALL_TYPES_CATEGORY.rules) {
      const { dropped } = expectationOf(ruleTypeSupport(formatterId, rule.type));
      if (dropped) {
        expect(result.body).not.toContain(rule.value);
        expect(result.skipped).toEqual(
          expect.arrayContaining([expect.objectContaining({ type: rule.type, value: rule.value })]),
        );
      } else {
        expect(result.body).toContain(rule.value);
      }
    }
  });

  it('maps sing-box JSON fields and reports what it cannot express', () => {
    const result = formatters['sing-box'].formatWithReport!(ALL_TYPES_CATEGORY, DATA);
    const body = JSON.parse(result.body) as { rules: Array<Record<string, unknown>> };
    const flat = Object.assign({}, ...body.rules);
    expect(flat).toMatchObject({
      domain: ['exact.example.com'],
      domain_suffix: ['suffix.example.com'],
      domain_regex: ['^ad\\..*\\.example$'],
      ip_cidr: ['203.0.113.0/24'],
      source_ip_cidr: ['192.168.1.0/24'],
      port: [443],
      source_port: [41641],
      network: ['udp'],
    });
    expect(flat.process_name).toBeUndefined();
    const skippedTypes = result.skipped.map((item) => item.type);
    expect(skippedTypes).toEqual(
      expect.arrayContaining(['PROCESS-NAME', 'USER-AGENT', 'URL-REGEX', 'IP-ASN', 'GEOSITE', 'GEOIP']),
    );
  });

  it('rewrites Loon ports/protocols and Quantumult X hosts', () => {
    const loon = formatters.loon.formatWithReport!(ALL_TYPES_CATEGORY, DATA).body;
    expect(loon).toContain('DEST-PORT,443');
    expect(loon).toContain('PROTOCOL,UDP');
    expect(loon).not.toContain('DST-PORT,');

    const qx = formatters['quantumult-x'].formatWithReport!(ALL_TYPES_CATEGORY, DATA).body;
    expect(qx).toContain('HOST,exact.example.com,PROXY');
    expect(qx).toContain('HOST-SUFFIX,suffix.example.com,PROXY');
    expect(qx).toContain('HOST-KEYWORD,keyword,PROXY');
  });
});

describe('process rules and subscription files', () => {
  // Surge / Stash ignore process rules on iOS instead of erroring, so `-surge.list` and `.yaml`
  // can safely keep them for desktop users.
  const PROCESS_RULE_SAFE_FILES = ['-surge.list', '.yaml', '-surfboard.list'] as const;

  it.each(PROCESS_RULE_SAFE_FILES)('%s keeps PROCESS-NAME', (suffix) => {
    const resolved = resolveFile(DATA, `all-types${suffix}`);
    expect(resolved, suffix).toBeTruthy();
    expect(resolved!.body).toContain('PROCESS-NAME,Telegram.exe');
  });

  const PROCESS_RULE_DROPPED_FILES = [
    '-shadowrocket.list',
    '-egern.list',
    '-loon.list',
    '-qx.list',
    '-v2ray.list',
    '.list',
    '-sing-box.json',
    '.json',
  ] as const;

  it.each(PROCESS_RULE_DROPPED_FILES)('%s never contains PROCESS-NAME', (suffix) => {
    const resolved = resolveFile(DATA, `all-types${suffix}`);
    expect(resolved, suffix).toBeTruthy();
    expect(resolved!.body).not.toContain('PROCESS-NAME');
    expect(resolved!.body).not.toContain('Telegram.exe');
  });

  it('keeps GEOIP in the downloaded -surfboard.list (W15 final regression)', () => {
    // Expectations are written out on purpose, not derived from the matrix under test.
    const fileName = fileNameForClient(ALL_TYPES_CATEGORY, 'surfboard');
    expect(fileName).toBe('all-types-surfboard.list');
    const resolved = resolveFile(DATA, fileName)!;
    expect(resolved.formatter.id).toBe('surfboard');
    expect(resolved.body).toContain('GEOIP,geoip:cn');
    expect(resolved.skipped.map((item) => item.type)).not.toContain('GEOIP');
  });
});

describe('ruleset compatibility report', () => {
  it('summarizes per-client skipped rules for the ruleset detail page', () => {
    const report = rulesetCompatibilityReport(ALL_TYPES_CATEGORY);
    const byFormatter = new Map(report.map((entry) => [entry.formatterId, entry]));

    // GEOSITE is a 1.0.7 type, so Surge keeps it (1.0.7 printed it); only 1.1-only DOMAIN-REGEX is skipped.
    expect(
      byFormatter
        .get('surge')
        ?.skipped.map((item) => item.type)
        .sort(),
    ).toEqual(['DOMAIN-REGEX']);
    expect(byFormatter.get('surge')?.skipped.map((item) => item.type)).not.toContain('PROCESS-NAME');
    // sing-box keeps the 1.0.7 behaviour: GEOIP / GEOSITE / IP-ASN were never mapped by 1.0.7 either.
    expect(
      byFormatter
        .get('sing-box')
        ?.skipped.map((item) => item.type)
        .sort(),
    ).toEqual(['GEOIP', 'GEOSITE', 'IP-ASN', 'PROCESS-NAME', 'URL-REGEX', 'USER-AGENT']);
    expect(byFormatter.get('surge')?.label).toBe('Surge');
    expect(byFormatter.get('shadowrocket')?.skippedCount).toBe(byFormatter.get('shadowrocket')!.skipped.length);
    // Stash shares the `.yaml` output with the mihomo family, so its report lists the same skips.
    expect(
      byFormatter
        .get('stash')
        ?.skipped.map((item) => item.type)
        .sort(),
    ).toEqual(['URL-REGEX', 'USER-AGENT']);
    expect(byFormatter.get('url')).toBeUndefined();
  });

  it('drops USER-AGENT and URL-REGEX from the shared .yaml and reports them for Stash', () => {
    // Expectations are written out on purpose: they must not be derived from the matrix under test.
    const fileName = fileNameForClient(ALL_TYPES_CATEGORY, 'stash');
    expect(fileName).toBe('all-types.yaml');
    const resolved = resolveFile(DATA, fileName)!;
    expect(resolved.skipped.map((item) => item.type).sort()).toEqual(['URL-REGEX', 'USER-AGENT']);
    expect(resolved.body).toContain('PROCESS-NAME,Telegram.exe');
    expect(resolved.body).not.toContain('USER-AGENT,MyBot/1.0');
    expect(resolved.body).not.toContain('URL-REGEX,^https://ads\\.example/');

    const report = rulesetCompatibilityReport(ALL_TYPES_CATEGORY, { formatterIds: ['stash'] });
    expect(report).toHaveLength(1);
    expect(report[0].skipped.map((item) => `${item.type},${item.value}`).sort()).toEqual([
      'URL-REGEX,^https://ads\\.example/',
      'USER-AGENT,MyBot/1.0',
    ]);
  });

  it('reports USER-AGENT for Stash when it is the only rule (W15-fix2 regression)', () => {
    // The defect: Stash's link is the shared `.yaml`, which drops USER-AGENT, but the report
    // used to consult a separate Stash row that kept it and therefore returned an empty list.
    const category: RuleCategory = {
      ...ALL_TYPES_CATEGORY,
      slug: 'ua-only',
      rules: [rule('ua', 'USER-AGENT', 'TestAgent/*')],
    };
    const data = { ...DATA, categories: [category] } as RulesData;
    const fileName = fileNameForClient(category, 'stash');
    expect(fileName).toBe('ua-only.yaml');

    const resolved = resolveFile(data, fileName)!;
    expect(resolved.skipped.map((item) => item.type)).toEqual(['USER-AGENT']);
    expect(resolved.body).not.toContain('USER-AGENT,TestAgent/*');

    const report = rulesetCompatibilityReport(category, { formatterIds: ['stash'] });
    expect(report).toHaveLength(1);
    expect(report[0].skipped.map((item) => `${item.type},${item.value}`)).toEqual(['USER-AGENT,TestAgent/*']);
    // Shared-format drops are described as skipped output, never as "this client cannot do it".
    expect(report[0].skipped[0].reason).toBe(
      'USER-AGENT skipped in Stash subscription output (client support or shared file format)',
    );
    expect(report[0].skipped[0].reason).not.toContain('does not support');
  });

  it('matches the report to the skipped rows of every link users actually download', () => {
    const normalize = (rows: ReadonlyArray<{ type: string; value: string }>) =>
      rows.map((row) => `${row.type},${row.value}`).sort();

    for (const formatterId of COMPATIBILITY_REPORT_FORMATTER_IDS) {
      const fileName = fileNameForClient(ALL_TYPES_CATEGORY, formatterId as ClientId);
      const resolved = resolveFile(DATA, fileName);
      expect(resolved, formatterId).toBeTruthy();
      const reportEntry = rulesetCompatibilityReport(ALL_TYPES_CATEGORY, {
        formatterIds: [formatterId],
      })[0];
      expect(normalize(resolved!.skipped), `${formatterId} (${fileName})`).toEqual(
        normalize(reportEntry?.skipped ?? []),
      );
    }
  });

  it('does not report 1.0.7 types as skipped for clients that always printed them (B4-W15-fix3)', () => {
    // The defect: a 1.0.x ruleset holding only GEOSITE / GEOIP / IP-ASN suddenly showed
    // them as skipped for every `.list` client, although 1.0.7 printed them.
    const category: RuleCategory = {
      ...ALL_TYPES_CATEGORY,
      slug: 'legacy-only',
      rules: [
        rule('l1', 'GEOSITE', 'cn'),
        rule('l2', 'GEOIP', 'cn'),
        rule('l3', 'IP-ASN', '13335'),
        rule('l4', 'DOMAIN', 'legacy.example'),
      ],
    };
    const report = rulesetCompatibilityReport(category);
    // Only sing-box never mapped these three types in 1.0.7 (its own output skipped them too).
    expect(report.map((entry) => entry.formatterId)).toEqual(['sing-box']);
    expect(report[0].skipped.map((item) => `${item.type},${item.value}`)).toEqual([
      'GEOSITE,cn',
      'GEOIP,cn',
      'IP-ASN,13335',
    ]);
  });

  it('caps detailed rows while keeping the full count', () => {
    const [entry] = rulesetCompatibilityReport(ALL_TYPES_CATEGORY, { formatterIds: ['shadowrocket'], limit: 2 });
    expect(entry.skippedCount).toBeGreaterThan(2);
    expect(entry.skipped).toHaveLength(2);
  });

  it('ignores disabled rules', () => {
    const category: RuleCategory = {
      ...ALL_TYPES_CATEGORY,
      rules: ALL_TYPES_CATEGORY.rules.map((item) =>
        item.type === 'PROCESS-NAME' ? { ...item, enabled: false } : item,
      ),
    };
    const report = rulesetCompatibilityReport(category, { formatterIds: ['shadowrocket'] });
    expect(report.flatMap((item) => item.skipped.map((row) => row.type))).not.toContain('PROCESS-NAME');
  });
});
