import { describe, expect, it } from 'vitest';
import { findRuleConflictsLinear, RuleConflictIndex } from '../../src/domain/rules/conflicts';
import { parseRuleInput } from '../../src/domain/rules/parser';
import { importRulesBodySchema } from '../../src/server/routes/schemas';
import { AppError } from '../../src/shared/errors';
import {
  createInitialWizardState,
  createSubscriptionRow,
} from '../../src/web/components/templates/wizard/wizard-state';
import { loadLocaleDictionary } from '../../src/web/i18n';
import { en } from '../../src/web/i18n/en';
import { zhCNCore } from '../../src/web/i18n/zh-CN.core';
import { ZH_TW_KEY_OVERRIDES } from '../../src/web/i18n/zh-TW.overrides';
import { ApiClientError, extractValidationMessage, formatApiError } from '../../src/web/lib/api';

describe('C4-P2B-P3 unit checks', () => {
  describe('B-01: specific validation error extraction & safety boundary', () => {
    it('attaches localized reasonCode on parseRuleInput validation failures', () => {
      let caught: unknown;
      try {
        parseRuleInput('not a valid domain!!', 'DOMAIN');
      } catch (err) {
        caught = err;
      }
      expect(caught).toBeInstanceOf(AppError);
      const appErr = caught as AppError;
      expect(appErr.code).toBe('VALIDATION_FAILED');
      expect(appErr.details).toEqual({ reasonCode: 'RULE_INVALID_DOMAIN' });
    });

    it('extracts specific VALIDATION_FAILED reasons in zh-CN and en', async () => {
      await loadLocaleDictionary('en');

      const domainErr = new ApiClientError(400, 'VALIDATION_FAILED', '域名格式不正确', {
        reasonCode: 'RULE_INVALID_DOMAIN',
      });
      expect(formatApiError(domainErr, 'zh-CN')).toBe('域名格式不正确');
      expect(formatApiError(domainErr, 'en')).toBe('Invalid domain format');

      const issuesErr = new ApiClientError(400, 'VALIDATION_FAILED', '请求参数校验失败。', {
        issues: [{ path: 'name', message: '分类名称不能为空' }],
      });
      expect(extractValidationMessage(issuesErr, 'zh-CN')).toBe('分类名称不能为空');
      expect(formatApiError(issuesErr, 'zh-CN')).toBe('分类名称不能为空');
    });

    it('redacts unsafe stack traces or URLs and falls back to generic VALIDATION_FAILED copy', async () => {
      await loadLocaleDictionary('en');

      const stackErr = new ApiClientError(400, 'VALIDATION_FAILED', 'Error: boom\n    at parseRule (src/foo.ts:10:2)');
      expect(extractValidationMessage(stackErr, 'en')).toBeNull();
      expect(formatApiError(stackErr, 'en')).toBe(en['error.VALIDATION_FAILED']);

      const urlErr = new ApiClientError(
        400,
        'VALIDATION_FAILED',
        'Failed fetching https://secret-token@example.com/sub',
      );
      expect(extractValidationMessage(urlErr, 'en')).toBeNull();
      expect(formatApiError(urlErr, 'en')).toBe(en['error.VALIDATION_FAILED']);
    });
  });

  describe('B-02: conflict reasonCode & importRulesBodySchema skipConflicts', () => {
    it('populates reasonCode across duplicate, domain, network, keyword, and port conflicts', () => {
      const existing = [
        { id: 'r1', categoryId: 'c1', categoryName: 'Cat', type: 'DOMAIN-SUFFIX' as const, value: 'example.com' },
        { id: 'r2', categoryId: 'c1', categoryName: 'Cat', type: 'IP-CIDR' as const, value: '10.0.0.0/8' },
        { id: 'r3', categoryId: 'c1', categoryName: 'Cat', type: 'DOMAIN-KEYWORD' as const, value: 'openai' },
        { id: 'r4', categoryId: 'c1', categoryName: 'Cat', type: 'DST-PORT' as const, value: '443' },
        { id: 'r5', categoryId: 'c1', categoryName: 'Cat', type: 'SRC-PORT' as const, value: '8000-8100' },
      ];
      const index = new RuleConflictIndex(existing);

      expect(index.findConflicts({ type: 'DOMAIN-SUFFIX', value: 'example.com' })[0]?.reasonCode).toBe('duplicate');
      expect(index.findConflicts({ type: 'DOMAIN', value: 'api.example.com' })[0]?.reasonCode).toBe('domain_overlap');
      expect(index.findConflicts({ type: 'IP-CIDR', value: '10.1.0.0/16' })[0]?.reasonCode).toBe('network_overlap');
      expect(index.findConflicts({ type: 'DOMAIN', value: 'chat.openai.com' })[0]?.reasonCode).toBe('keyword_overlap');
      expect(index.findConflicts({ type: 'DST-PORT', value: '443-8443' })[0]?.reasonCode).toBe('dst_port_overlap');
      expect(index.findConflicts({ type: 'SRC-PORT', value: '8080' })[0]?.reasonCode).toBe('src_port_overlap');

      expect(findRuleConflictsLinear(existing, { type: 'DOMAIN', value: 'api.example.com' })[0]?.reasonCode).toBe(
        'domain_overlap',
      );
    });

    it('defaults skipConflicts to false in importRulesBodySchema and accepts true', () => {
      expect(importRulesBodySchema.parse({ text: 'example.com', confirm: true })).toMatchObject({
        replaceConflicts: false,
        skipConflicts: false,
      });
      expect(importRulesBodySchema.parse({ text: 'example.com', confirm: true, skipConflicts: true })).toMatchObject({
        skipConflicts: true,
      });
    });
  });

  describe('C-01 & F-02: wizard default provider name & PWA install i18n', () => {
    it('supports localized default provider names in wizard state', () => {
      const zhRow = createSubscriptionRow(0);
      expect(zhRow.name).toBe('机场 1');

      const enState = createInitialWizardState({
        defaultTemplateName: en['wizard.defaultTemplateName'],
        defaultSubNamePattern: en['wizard.subDefaultName'],
      });
      expect(enState.subscriptions[0]?.name).toBe('Provider 1');

      const secondEnRow = createSubscriptionRow(1, 'sub-2', en['wizard.subDefaultName']);
      expect(secondEnRow.name).toBe('Provider 2');
    });

    it('provides zh-CN, en, and zh-TW override copy for layout.installPwa', () => {
      expect(zhCNCore['layout.installPwa']).toBe('安装 PWA 应用');
      expect(en['layout.installPwa']).toBe('Install PWA App');
      expect(ZH_TW_KEY_OVERRIDES['layout.installPwa']).toBe('安裝 PWA 應用');
    });
  });
});
