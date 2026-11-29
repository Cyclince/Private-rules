import { TelegramRepository } from '../../../application/telegram/repository';
import type { PullClientKind } from '../../../domain/stats/client-kind';
import type { PullObjectType } from '../../../domain/stats/pull-identity';
import {
  formatByteSize,
  remainingDays,
  usagePercent,
  usedBytes,
  type SubscriptionAlertKind,
  type SubscriptionUsage,
} from '../../../domain/nodes/subscription-usage';
import type { Env } from '../../../types';

export type SubscriptionAlertNotice = {
  publicationId: string;
  slotId: string;
  label: string;
  usage: SubscriptionUsage | null;
  alerts: readonly SubscriptionAlertKind[];
  previousNodeCount?: number | null;
  nodeCount?: number | null;
  reason?: string;
  observedAt: string;
};

const DIGEST_TIME_ZONE = 'Asia/Shanghai';

function escapeHtml(value: string) {
  return value.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

function localDate(iso: string | null | undefined) {
  if (!iso) return null;
  const parsed = Date.parse(iso);
  if (!Number.isFinite(parsed)) return null;
  return new Intl.DateTimeFormat('zh-CN', {
    timeZone: DIGEST_TIME_ZONE,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(new Date(parsed));
}

function trafficLine(usage: SubscriptionUsage | null): string {
  const percent = usagePercent(usage);
  const used = formatByteSize(usedBytes(usage));
  const total = formatByteSize(usage?.totalBytes ?? null);
  if (percent === null) return used ? `流量已用 ${used}` : '流量信息不完整';
  if (used && total) return `流量已用 ${percent}%（${used} / ${total}）`;
  return `流量已用 ${percent}%`;
}

function expiryLine(usage: SubscriptionUsage | null, nowMs: number): string {
  const days = remainingDays(usage?.expireAt ?? null, nowMs);
  const date = localDate(usage?.expireAt ?? null);
  if (days === null) return '到期日未知';
  if (days <= 0) return date ? `订阅已到期（${date}）` : '订阅已到期';
  if (days <= 1) return date ? `将在 1 天内到期（${date}）` : '将在 1 天内到期';
  return date ? `将在 ${days} 天后到期（${date}）` : `将在 ${days} 天后到期`;
}

function alertLine(kind: SubscriptionAlertKind, notice: SubscriptionAlertNotice, nowMs: number): string {
  switch (kind) {
    case 'traffic80':
    case 'traffic95':
      return trafficLine(notice.usage);
    case 'expire1':
    case 'expire7':
      return expiryLine(notice.usage, nowMs);
    case 'node_drop': {
      const previous = notice.previousNodeCount ?? null;
      const next = notice.nodeCount ?? null;
      if (previous !== null && next !== null) {
        const drop = Math.round((1 - next / previous) * 100);
        return `节点数从 ${previous} 降到 ${next}（-${drop}%），机场可能换了地址`;
      }
      return '节点数明显减少，机场可能换了地址';
    }
    case 'sync_failed':
    default:
      return notice.reason ? `同步失败：${notice.reason}（机场可能换了地址）` : '同步失败，机场可能换了地址';
  }
}

function alertCategory(kind: SubscriptionAlertKind): 'traffic' | 'expiry' | 'sync' {
  if (kind === 'traffic80' || kind === 'traffic95') return 'traffic';
  if (kind === 'expire1' || kind === 'expire7') return 'expiry';
  return 'sync';
}

/** True when alerts have somewhere to go (Bot enabled + injected client). */
export function isSubscriptionAlertChannelEnabled(env: Env): boolean {
  return Boolean(env.TELEGRAM?.enabled && env.TELEGRAM_CLIENT);
}

/** Every chat that should receive airport alerts (configured chat + existing subscribers). */
export async function listSubscriptionAlertChats(env: Env): Promise<string[]> {
  if (!isSubscriptionAlertChannelEnabled(env)) return [];
  const repository = new TelegramRepository(env.DB);
  const configured = env.TELEGRAM?.notificationChatId ? [env.TELEGRAM.notificationChatId] : [];
  return [...new Set([...configured, ...(await repository.listNotificationChats(false))])];
}

/**
 * Delivers airport subscription alerts through the existing notification channel,
 * honouring each chat's mode (immediate / digest / off), per-category switches,
 * and mute state (design §C.3). Never includes the subscription URL or token.
 */
export async function dispatchSubscriptionAlerts(env: Env, notice: SubscriptionAlertNotice): Promise<void> {
  if (!isSubscriptionAlertChannelEnabled(env) || notice.alerts.length === 0) return;
  const nowMs = Date.parse(notice.observedAt);
  const effectiveNowMs = Number.isFinite(nowMs) ? nowMs : Date.now();

  const repository = new TelegramRepository(env.DB);
  const chats = await listSubscriptionAlertChats(env);
  if (chats.length === 0) return;

  await Promise.allSettled(
    chats.map(async (chatId) => {
      const preferences = await repository.getNotificationPreferences(chatId);
      if (preferences.mode === 'off') return;
      const allowed = notice.alerts.filter((kind) => {
        const category = alertCategory(kind);
        return category === 'traffic'
          ? preferences.subscriptionTraffic
          : category === 'expiry'
            ? preferences.subscriptionExpiry
            : preferences.subscriptionSync;
      });
      if (allowed.length === 0) return;
      if (preferences.mode === 'immediate') {
        const allowedRendered = allowed.map((kind) => `• ${escapeHtml(alertLine(kind, notice, effectiveNowMs))}`);
        const immediateText = [`<b>✈️ 机场订阅提醒</b>`, '', `<b>${escapeHtml(notice.label)}</b>`, ...allowedRendered]
          .join('\n')
          .slice(0, 3500);
        await env.TELEGRAM_CLIENT!.sendMessage(chatId, immediateText, {
          parseMode: 'HTML',
          disableNotification: preferences.muted,
        });
        return;
      }
      if (preferences.mode !== 'digest') return;
      const deliveredItems = allowed.map((kind) => alertLine(kind, notice, effectiveNowMs));
      await repository.enqueueNotification(
        chatId,
        JSON.stringify({ v: 2, kind: 'airport', label: notice.label, items: deliveredItems }),
        false,
      );
    }),
  );
}

const PULL_CLIENT_LABELS: Record<PullClientKind, string> = {
  mihomo: 'mihomo / Clash',
  stash: 'Stash',
  surge: 'Surge',
  loon: 'Loon',
  quantumultx: 'Quantumult X',
  shadowrocket: 'Shadowrocket',
  singbox: 'sing-box',
  browser: '浏览器',
  other: '其他客户端',
};

export function pullClientLabel(kind: PullClientKind): string {
  return PULL_CLIENT_LABELS[kind] ?? PULL_CLIENT_LABELS.other;
}

function pullObjectLabel(objectType: PullObjectType, label: string): string {
  return `${objectType === 'publication' ? '完整配置' : '规则集'}「${label}」`;
}

export type NewPullClientNotice = {
  objectType: PullObjectType;
  objectId: string;
  label: string;
  clientKind: PullClientKind;
  occurredAt: string;
};

/**
 * Reminds once per published link and client category (beta.4 §C.3, default off).
 * The de-duplication ledger is written by the caller before this runs, so a
 * category is never announced twice. Never includes a token, IP or raw UA.
 */
export async function dispatchNewClientKindAlert(env: Env, notice: NewPullClientNotice): Promise<void> {
  if (!isSubscriptionAlertChannelEnabled(env)) return;
  const chats = await listSubscriptionAlertChats(env);
  if (chats.length === 0) return;
  const repository = new TelegramRepository(env.DB);
  const objectLabel = pullObjectLabel(notice.objectType, notice.label);
  const kindLabel = pullClientLabel(notice.clientKind);
  const item = `首次被 ${kindLabel} 拉取`;
  await Promise.allSettled(
    chats.map(async (chatId) => {
      const preferences = await repository.getNotificationPreferences(chatId);
      if (preferences.mode === 'off' || !preferences.newClient) return;
      if (preferences.mode === 'immediate') {
        const text = ['<b>🔗 新的客户端拉取</b>', '', `<b>${escapeHtml(objectLabel)}</b>`, escapeHtml(item)].join('\n');
        await env.TELEGRAM_CLIENT!.sendMessage(chatId, text, {
          parseMode: 'HTML',
          disableNotification: preferences.muted,
        });
        return;
      }
      await repository.enqueueNotification(
        chatId,
        JSON.stringify({ v: 2, kind: 'pull', label: objectLabel, items: [item] }),
        false,
      );
    }),
  );
}
