import { ArrowRight, Info, LocateFixed } from 'lucide-react';
import { useEffect, useMemo, useState } from 'react';
import { useI18n, type MessageKey } from '../../../i18n';
import { Badge } from '../../ui/badge';
import { Button } from '../../ui/button';
import { Input } from '../../ui/input';
import type { ProStructure } from './pro-editor-model';
import {
  runProTest,
  type ProTestDns,
  type ProTestHighlight,
  type ProTestHop,
  type ProTestMissingInput,
  type ProTestResult,
  type ProTestStep,
  type ProTestStepReason,
} from '../../../../domain/templates/route-sim';

/**
 * B4-W9c: the 「测试」 tab of the professional editor (design §5.2).
 *
 * Lazily loaded the first time the tab is opened, so the simulation code and its copy never
 * reach the pro editor chunk. Input is W9a's parsed structure — this component never parses
 * YAML and never calls the backend (the server-side DoH lookup of §5.2 is explicitly out of
 * scope for this card).
 *
 * Three step cards: DNS path → rules in order (first match highlighted, skipped ones with a
 * reason) → destination. Every line and node is clickable and jumps the left pane; the path
 * is also handed to the structure diagram through `onHighlightChange`.
 */

const MAX_SKIPPED = 5;

const REASON_KEYS: Readonly<Record<ProTestStepReason, MessageKey>> = {
  'value-mismatch': 'templates.pro.test.reasonValueMismatch',
  'type-mismatch': 'templates.pro.test.reasonTypeMismatch',
  'no-resolve': 'templates.pro.test.reasonNoResolve',
  'need-input': 'templates.pro.test.reasonNeedInput',
  'need-dns': 'templates.pro.test.reasonNeedDns',
  'need-data': 'templates.pro.test.reasonNeedData',
  'logic-false': 'templates.pro.test.reasonLogicFalse',
  unsupported: 'templates.pro.test.reasonUnsupported',
};

const FIELD_KEYS: Readonly<Record<ProTestMissingInput, MessageKey>> = {
  process: 'templates.pro.test.fieldProcess',
  'dst-port': 'templates.pro.test.fieldPort',
  network: 'templates.pro.test.fieldNetwork',
  'src-port': 'templates.pro.test.fieldSrcPort',
  'src-ip': 'templates.pro.test.fieldSrcIp',
};

const HOP_KIND_KEYS: Readonly<Record<ProTestHop['kind'], MessageKey>> = {
  group: 'templates.pro.test.routeGroup',
  pool: 'templates.pro.test.routePool',
  slot: 'templates.pro.test.routeSlot',
  builtin: 'templates.pro.test.routeBuiltin',
};

type ProDomainTestProps = {
  structure: ProStructure;
  /** `true` while the left pane has YAML errors: the simulation is paused. */
  broken: boolean;
  onJumpToLine: (line: number | null) => void;
  /** Hands the resolved path to the structure diagram; `null` clears it. */
  onHighlightChange: (highlight: ProTestHighlight | null) => void;
};

export function ProDomainTest({ structure, broken, onJumpToLine, onHighlightChange }: ProDomainTestProps) {
  const { t } = useI18n();
  const [input, setInput] = useState('');
  const [processName, setProcessName] = useState('');
  const [port, setPort] = useState('');
  const [network, setNetwork] = useState('');
  const [showAllSkipped, setShowAllSkipped] = useState(false);

  const result = useMemo(() => {
    if (broken) return null;
    const dstPort = Number(port.trim());
    return runProTest(structure, input, {
      ...(processName.trim() ? { processName: processName.trim() } : {}),
      ...(Number.isInteger(dstPort) && dstPort > 0 ? { dstPort } : {}),
      ...(network ? { network } : {}),
    });
  }, [broken, structure, input, processName, port, network]);

  useEffect(() => {
    onHighlightChange(result?.highlight ?? null);
  }, [result, onHighlightChange]);

  const reasonLabel = (step: ProTestStep): string => {
    if (!step.reason) return '';
    const base = t(REASON_KEYS[step.reason]);
    return step.missing ? base.replace('{field}', t(FIELD_KEYS[step.missing])) : base;
  };

  const statusBadge = (step: ProTestStep) => {
    const variant = step.status === 'matched' ? 'success' : step.status === 'unknown' ? 'warning' : 'outline';
    const key: MessageKey =
      step.status === 'matched'
        ? 'templates.pro.test.statusMatched'
        : step.status === 'unknown'
          ? 'templates.pro.test.statusUnknown'
          : 'templates.pro.test.statusSkipped';
    return (
      <Badge variant={variant} className="shrink-0 px-1.5 py-0 text-[10px]">
        {t(key)}
      </Badge>
    );
  };

  const renderStep = (step: ProTestStep) => {
    const matched = step.status === 'matched';
    const detail =
      step.detail === 'remote' || step.detail === 'mrs'
        ? null
        : step.detail === 'missing-provider'
          ? t('templates.pro.test.detailMissingProvider')
          : step.detail === 'empty'
            ? t('templates.pro.test.detailEmptyProvider')
            : step.detail
              ? t('templates.pro.test.payloadHit').replace('{entry}', step.detail)
              : null;
    return (
      <li key={`${step.index}-${step.line}`}>
        <button
          type="button"
          data-testid={matched ? 'pro-test-match' : 'pro-test-step'}
          data-step-status={step.status}
          data-step-type={step.type}
          onClick={() => onJumpToLine(step.line)}
          className={`flex w-full cursor-pointer flex-col gap-1 rounded-[var(--radius-sm)] border px-2.5 py-1.5 text-left transition-colors ${
            matched
              ? 'border-primary bg-primary/10'
              : step.status === 'unknown'
                ? 'border-warning/60 bg-warning/5 hover:bg-warning/10'
                : 'border-border bg-surface hover:bg-surface-muted'
          }`}
        >
          <span className="flex min-w-0 flex-wrap items-center gap-1">
            {statusBadge(step)}
            <span className="truncate font-mono text-[11px] text-text">{step.raw}</span>
            <span className="ml-auto shrink-0 font-mono text-[10px] text-text-muted">
              {t('templates.pro.lineBadge').replace('{line}', String(step.line))}
            </span>
          </span>
          {!matched && step.reason ? <span className="text-[11px] text-text-muted">{reasonLabel(step)}</span> : null}
          {detail ? <span className="text-[11px] text-text-muted">{detail}</span> : null}
          {step.status === 'unknown' ? (
            <span className="flex flex-col gap-0.5 text-[11px] text-text">
              <span>{t('templates.pro.test.branchHit').replace('{target}', step.target)}</span>
              <span className="text-text-muted">{t('templates.pro.test.branchMiss')}</span>
            </span>
          ) : null}
        </button>
      </li>
    );
  };

  const dnsLines = (dns: ProTestDns): string[] => {
    const lines: string[] = [];
    if (dns.querySkipped) {
      lines.push(t('templates.pro.test.dnsIpInput'));
      return lines;
    }
    if (!dns.present) lines.push(t('templates.pro.test.dnsNoSection'));
    else if (!dns.enabled) lines.push(t('templates.pro.test.dnsDisabled'));

    if (dns.present && dns.enabled) {
      if (dns.fakeIpStatus === 'applied') lines.push(t('templates.pro.test.dnsFakeIp'));
      if (dns.fakeIpStatus === 'filtered' && dns.fakeIpFilterEntry) {
        lines.push(t('templates.pro.test.dnsFakeIpFiltered').replace('{entry}', dns.fakeIpFilterEntry));
      }
      if (dns.fakeIpStatus === 'unknown' && dns.fakeIpFilterUnknownEntry) {
        lines.push(t('templates.pro.test.dnsFakeIpUnknown').replace('{entry}', dns.fakeIpFilterUnknownEntry));
      }
      if (dns.nameserverSource === 'policy' && dns.policyKey) {
        lines.push(
          t('templates.pro.test.dnsPolicy')
            .replace('{key}', dns.policyKey)
            .replace('{servers}', dns.policyServers.join('、')),
        );
      }
      if (dns.nameserverSource === 'default' || dns.nameserverSource === 'unknown') {
        lines.push(
          dns.defaultServers.length > 0
            ? t('templates.pro.test.dnsDefault').replace('{servers}', dns.defaultServers.join('、'))
            : t('templates.pro.test.dnsNoNameserver'),
        );
      }
    }
    for (const key of dns.policyUnknownKeys) {
      lines.push(t('templates.pro.test.dnsPolicyUnknown').replace('{key}', key));
    }
    if (dns.proxyServerNameserver.length > 0) {
      lines.push(t('templates.pro.test.dnsProxyServer').replace('{servers}', dns.proxyServerNameserver.join('、')));
    }
    if (dns.respectRules) lines.push(t('templates.pro.test.dnsRespectRules'));
    return lines;
  };

  const hopLine = (hop: ProTestHop): { text: string; muted: boolean } => {
    switch (hop.selection) {
      case 'first':
        return {
          text: t('templates.pro.test.selectFirst').replace('{name}', hop.candidates[0] ?? ''),
          muted: false,
        };
      case 'speed':
        return { text: t('templates.pro.test.selectSpeed'), muted: false };
      case 'availability':
        return { text: t('templates.pro.test.selectAvailability'), muted: false };
      case 'balance':
        return { text: t('templates.pro.test.selectBalance'), muted: false };
      case 'relay':
        return { text: t('templates.pro.test.selectRelay'), muted: false };
      case 'empty':
        return { text: t('templates.pro.test.selectEmpty'), muted: false };
      case 'cycle':
        return { text: t('templates.pro.test.selectCycle'), muted: false };
      case 'missing':
        return { text: t('templates.pro.test.routeMissing'), muted: false };
      default:
        return { text: t('templates.pro.test.nodesUnknown'), muted: true };
    }
  };

  const renderRoute = (testResult: ProTestResult) => {
    if (!testResult.match) {
      return (
        <p data-testid="pro-test-route-empty" className="text-[11px] text-text-muted">
          {t('templates.pro.test.rulesNoMatch')}
        </p>
      );
    }
    return (
      <ol className="flex flex-col gap-1.5">
        {testResult.route.hops.map((hop, index) => {
          const line = hopLine(hop);
          return (
            <li key={`${hop.nodeId}-${index}`}>
              <button
                type="button"
                data-testid="pro-test-hop"
                data-hop-name={hop.name}
                data-hop-kind={hop.kind}
                onClick={() => onJumpToLine(hop.line)}
                className="flex w-full cursor-pointer flex-col gap-1 rounded-[var(--radius-sm)] border border-border bg-surface px-2.5 py-1.5 text-left transition-colors hover:bg-surface-muted"
              >
                <span className="flex min-w-0 items-center gap-1.5">
                  <Badge variant="outline" className="shrink-0 px-1.5 py-0 text-[10px]">
                    {t(HOP_KIND_KEYS[hop.kind])}
                  </Badge>
                  <span className="truncate text-xs font-medium text-text">{hop.name}</span>
                  {hop.groupType ? (
                    <span className="shrink-0 rounded-full bg-surface-muted px-1.5 py-0 font-mono text-[10px] text-text-muted">
                      {hop.groupType}
                    </span>
                  ) : null}
                </span>
                <span className={`text-[11px] ${line.muted ? 'text-text-muted' : 'text-text'}`}>{line.text}</span>
                {hop.candidates.length > 1 ? (
                  <span className="text-[11px] text-text-muted">
                    {t('templates.pro.test.candidates').replace('{names}', hop.candidates.join('、'))}
                  </span>
                ) : null}
              </button>
            </li>
          );
        })}
      </ol>
    );
  };

  const skipped = result?.skipped ?? [];
  // Everything before the match, in file order: skipped rules plus the branches that need data
  // or user input. Undecidable steps are never hidden behind 「show more」 — that is the honest part.
  const prefixSteps = (result?.steps ?? []).filter((step) => step.status !== 'matched');
  const visiblePrefix = showAllSkipped
    ? prefixSteps
    : prefixSteps.filter((step, index) => index < MAX_SKIPPED || step.status === 'unknown');
  const hiddenCount = prefixSteps.length - visiblePrefix.length;
  const unknownSteps = prefixSteps.filter((step) => step.status === 'unknown');

  return (
    <div className="flex flex-col gap-3" data-testid="pro-domain-test">
      <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
        <label className="flex min-w-0 flex-col gap-1 text-[11px] font-medium text-text-muted">
          <span>{t('templates.pro.test.inputLabel')}</span>
          <Input
            data-testid="pro-test-input"
            value={input}
            onChange={(event) => setInput(event.target.value)}
            placeholder={t('templates.pro.test.inputPlaceholder')}
            className="h-8 text-xs"
          />
        </label>
        <label className="flex min-w-0 flex-col gap-1 text-[11px] font-medium text-text-muted">
          <span>{t('templates.pro.test.processLabel')}</span>
          <Input
            data-testid="pro-test-process"
            value={processName}
            onChange={(event) => setProcessName(event.target.value)}
            placeholder={t('templates.pro.test.processPlaceholder')}
            className="h-8 text-xs"
          />
        </label>
        <label className="flex min-w-0 flex-col gap-1 text-[11px] font-medium text-text-muted">
          <span>{t('templates.pro.test.portLabel')}</span>
          <Input
            data-testid="pro-test-port"
            value={port}
            inputMode="numeric"
            onChange={(event) => setPort(event.target.value.replace(/[^\d]/g, ''))}
            placeholder={t('templates.pro.test.portPlaceholder')}
            className="h-8 text-xs"
          />
        </label>
        <label className="flex min-w-0 flex-col gap-1 text-[11px] font-medium text-text-muted">
          <span>{t('templates.pro.test.networkLabel')}</span>
          <select
            data-testid="pro-test-network"
            value={network}
            onChange={(event) => setNetwork(event.target.value)}
            className="h-8 min-w-0 rounded-[var(--radius-sm)] border border-border bg-surface px-2 text-xs text-text"
          >
            <option value="">{t('templates.pro.test.networkAny')}</option>
            <option value="tcp">tcp</option>
            <option value="udp">udp</option>
          </select>
        </label>
      </div>

      {broken ? (
        <p data-testid="pro-test-broken" className="text-[11px] text-warning">
          {t('templates.pro.test.brokenHint')}
        </p>
      ) : result === null ? (
        <p data-testid="pro-test-empty" className="text-xs text-text-muted">
          {t('templates.pro.test.emptyHint')}
        </p>
      ) : (
        <>
          <div className="flex flex-wrap items-center gap-1.5">
            <Badge
              data-testid="pro-test-certainty"
              data-certainty={result.certainty}
              variant={
                result.certainty === 'certain' ? 'success' : result.certainty === 'conditional' ? 'warning' : 'outline'
              }
              className="px-1.5 py-0 text-[10px]"
            >
              {result.certainty === 'no-match'
                ? t('templates.pro.test.noMatchBadge')
                : result.certainty === 'conditional'
                  ? t('templates.pro.test.conditionalBadge')
                  : t('templates.pro.test.certain')}
            </Badge>
            {result.certainty === 'conditional' ? (
              <span data-testid="pro-test-uncertain" className="text-[11px] text-warning">
                {t('templates.pro.test.conditional').replace('{count}', String(result.uncertain))}
              </span>
            ) : null}
          </div>

          <section
            data-testid="pro-test-dns"
            className="flex flex-col gap-1 rounded-[var(--radius-md)] border border-border bg-bg p-2.5"
          >
            <span className="flex items-center gap-1.5 text-xs font-semibold text-text">
              <Info className="h-3.5 w-3.5 text-primary" />
              {t('templates.pro.test.dnsTitle')}
            </span>
            <ul className="flex flex-col gap-0.5">
              {dnsLines(result.dns).map((line, index) => (
                <li key={`${index}-${line}`} className="text-[11px] text-text">
                  {line}
                </li>
              ))}
            </ul>
          </section>

          <section data-testid="pro-test-rules" className="flex flex-col gap-1.5">
            <span className="flex flex-wrap items-center gap-1.5 text-xs font-semibold text-text">
              <LocateFixed className="h-3.5 w-3.5 text-primary" />
              {t('templates.pro.test.rulesTitle')}
              {skipped.length > 0 ? (
                <span className="text-[11px] font-normal text-text-muted">
                  {t('templates.pro.test.rulesSkipped').replace('{count}', String(skipped.length))}
                </span>
              ) : null}
              {unknownSteps.length > 0 ? (
                <span className="text-[11px] font-normal text-warning">
                  {t('templates.pro.test.rulesUnknown').replace('{count}', String(unknownSteps.length))}
                </span>
              ) : null}
            </span>
            <ul className="flex flex-col gap-1">
              {visiblePrefix.map(renderStep)}
              {result.match ? renderStep(result.match) : null}
            </ul>
            {hiddenCount > 0 ? (
              <Button
                type="button"
                size="sm"
                variant="ghost"
                data-testid="pro-test-show-more"
                className="w-fit text-[11px]"
                onClick={() => setShowAllSkipped((value) => !value)}
              >
                {showAllSkipped
                  ? t('templates.pro.test.rulesShowLess')
                  : t('templates.pro.test.rulesShowAll').replace('{count}', String(prefixSteps.length))}
              </Button>
            ) : null}
          </section>

          <section data-testid="pro-test-route" className="flex flex-col gap-1.5">
            <span className="flex items-center gap-1.5 text-xs font-semibold text-text">
              <ArrowRight className="h-3.5 w-3.5 text-primary" />
              {t('templates.pro.test.routeTitle')}
              {result.route.terminal ? (
                <span data-testid="pro-test-terminal" className="text-[11px] font-normal text-text-muted">
                  {t('templates.pro.test.terminal').replace('{name}', result.route.terminal)}
                </span>
              ) : null}
            </span>
            {renderRoute(result)}
            {result.match ? (
              <span data-testid="pro-test-highlight-hint" className="text-[11px] text-text-muted">
                {t('templates.pro.test.highlightHint')}
              </span>
            ) : null}
          </section>
        </>
      )}

      <aside
        data-testid="pro-test-boundary"
        className="flex flex-col gap-0.5 rounded-[var(--radius-md)] border border-border bg-surface-muted px-2.5 py-2 text-[11px] text-text-muted"
      >
        <span className="font-semibold text-text">{t('templates.pro.test.boundaryTitle')}</span>
        <span>{t('templates.pro.test.boundaryStatic')}</span>
        <span>{t('templates.pro.test.boundaryData')}</span>
        <span>{t('templates.pro.test.boundaryManual')}</span>
        <span>{t('templates.pro.test.boundaryClient')}</span>
      </aside>
    </div>
  );
}
