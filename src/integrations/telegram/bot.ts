import type { TelegramClient, TelegramReplyMarkup } from '../../application/ports/telegram-client';
import { TelegramRepository, type TelegramUser } from '../../application/telegram/repository';
import { deleteSource, getSource, syncSourceById, toggleSource } from '../../application/sources';
import {
  deleteRule,
  getRulesetsSummary,
  getRulesOverview,
  listRules,
  updateCategory,
  updateRule,
} from '../../application/rulesets';
import { fetchNodeSlotNames, listPublications, type PublicationDetail } from '../../application/publications';
import { buildPublicationLinks } from '../../application/publications/links';
import { getTemplateById, listTemplates, previewTemplateById } from '../../application/templates';
import { APPS, getApp, ruleLinkForApp, templateClientForApp, type AppDefinition } from '../../shared/apps';
import { TEMPLATE_CLIENTS, isTemplateClientSupported, type TemplateClientId } from '../../shared/clients';
import { accessStateToFlags, rulesetAccessState, type RulesetAccessState } from '../../shared/ruleset-access';
import { renderQrPng } from '../../domain/qr/png';
import {
  formatByteSize,
  remainingDays,
  usagePercent,
  usedBytes,
  type SubscriptionUsage,
} from '../../domain/nodes/subscription-usage';
import { analyzeProConfig } from '../../web/components/templates/pro/pro-editor-model';
import { runProTest } from '../../domain/templates/route-sim';
import { createRepositories } from '../../data/repositories';
import { getPullLastPullMap } from '../../application/stats/pull-stats';
import type { PullClientKind } from '../../domain/stats/client-kind';
import { pullObjectIdForRulesetSlug, pullObjectKey } from '../../domain/stats/pull-identity';
import { describePullAge } from '../../shared/stats/pull-age';
import { pullClientLabel } from './services/subscription-alerts';
import { linksForCategory } from '../../lib/links';
import { retryFailedSources, syncRuleSources, type SyncResult } from '../../application/sync';
import type { Env } from '../../types';
import type { DomainRule, RuleCategory } from '../../types/domain-rules';
import type { TelegramCallbackPayload, TelegramMessagePayload, TelegramUpdate } from './types';
import { TELEGRAM_EPHEMERAL_TTL_SECONDS } from './services/message-cleanup';

const PAGE_SIZE = 5;
const LINK_PAGE_SIZE = 5;
const APP_PAGE_SIZE = 6;
const SEARCH_LIMIT = 10;

function escapeHtml(value: string) {
  return value.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

function displayName(from: { first_name?: string; last_name?: string }) {
  return [from.first_name, from.last_name].filter(Boolean).join(' ').slice(0, 120);
}

function homeKeyboard(): TelegramReplyMarkup {
  return {
    inlineKeyboard: [
      [
        { text: '🔗 发布中心', callbackData: 'ln:l:0' },
        { text: '✈️ 机场订阅', callbackData: 'ap:l:0' },
      ],
      [
        { text: '🔄 同步信息', callbackData: 'sync:m' },
        { text: '🔍 搜索规则', callbackData: 'rule:q' },
      ],
    ],
  };
}

function rulesOverviewText(data: Awaited<ReturnType<typeof getRulesOverview>>) {
  const sources = data.categories.flatMap((category) => category.sources ?? []);
  const totalRules = data.categories.reduce((sum, category) => sum + (category.ruleCount ?? 0), 0);
  const enabledRules = data.categories.reduce((sum, category) => sum + (category.enabledRuleCount ?? 0), 0);
  const upstreamSubscriptions = sources.filter((source) => (source.sourceType ?? 'url') === 'url').length;
  const geositeSources = sources.filter((source) => source.sourceType === 'geosite').length;
  const geoipSources = sources.filter((source) => source.sourceType === 'geoip').length;
  const failedSources = sources.filter((source) => source.lastStatus === 'error').length;
  const lastSync = data.lastSyncedAt
    ? escapeHtml(new Date(data.lastSyncedAt).toLocaleString('zh-CN', { timeZone: 'Asia/Shanghai', hour12: false }))
    : '暂无同步记录';
  const number = (value: number) => value.toLocaleString('zh-CN');
  return [
    '<b>📚 规则概览</b>',
    `🧾 所有规则：<b>${number(totalRules)}</b>`,
    `🗂 规则分类：<b>${number(data.categories.length)}</b>`,
    `✅ 启用规则：<b>${number(enabledRules)}</b>`,
    `⏸ 禁用规则：<b>${number(Math.max(0, totalRules - enabledRules))}</b>`,
    '',
    '<b>🌐 上游概览</b>',
    `🔗 上游来源：<b>${number(sources.length)}</b>`,
    `📡 上游订阅：<b>${number(upstreamSubscriptions)}</b>`,
    `🗺 GeoSite：<b>${number(geositeSources)}</b>`,
    `🌍 GeoIP：<b>${number(geoipSources)}</b>`,
    `⚠️ 异常来源：<b>${number(failedSources)}</b>`,
    '',
    `🕘 上次同步：${lastSync}`,
  ].join('\n');
}

function pager(prefix: string, page: number, total: number) {
  const pages = Math.max(1, Math.ceil(total / PAGE_SIZE));
  return [
    ...(page > 0 ? [{ text: '上一页', callbackData: `${prefix}:${page - 1}` } as const] : []),
    { text: `${page + 1}/${pages}`, callbackData: 'noop' } as const,
    ...(page + 1 < pages ? [{ text: '下一页', callbackData: `${prefix}:${page + 1}` } as const] : []),
  ];
}

const ACCESS_LABELS: Record<RulesetAccessState, string> = {
  public: '公开',
  private: '私密',
  blocked: '禁止访问',
};

function accessState(category: RuleCategory): RulesetAccessState {
  return rulesetAccessState(category);
}

function accessName(category: RuleCategory) {
  return ACCESS_LABELS[accessState(category)];
}

function accessBadge(category: RuleCategory) {
  return `[${accessName(category)}]`;
}

function syncSummary(results: SyncResult[]) {
  if (!results.length) return '没有需要同步的来源。';
  return results
    .map(
      (result) =>
        `${result.ok ? '✅' : '❌'} ${result.name}：${result.ok ? `${result.count} 条` : (result.error ?? '同步失败')}`,
    )
    .join('\n');
}

function safeTaskError(cause: unknown) {
  return (cause instanceof Error ? cause.message : '同步失败')
    .replace(/([?&](?:token|key|auth|signature)=)[^&\s]+/gi, '$1[redacted]')
    .replace(/(authorization|cookie|secret):?\s*[^\s]+/gi, '$1: [redacted]')
    .slice(0, 240);
}

export class TelegramBotApplication {
  private readonly repository: TelegramRepository;

  constructor(
    private readonly env: Env,
    private readonly client: TelegramClient,
  ) {
    this.repository = new TelegramRepository(env.DB);
  }

  private async reply(chatId: string, text: string, replyMarkup?: TelegramReplyMarkup) {
    return this.client.sendMessage(chatId, text, { replyMarkup, parseMode: 'HTML' });
  }

  private async replyEphemeral(chatId: string, text: string, replyMarkup?: TelegramReplyMarkup) {
    const result = await this.reply(chatId, text, replyMarkup);
    const messageId = result && typeof result === 'object' && 'message_id' in result ? Number(result.message_id) : 0;
    if (Number.isSafeInteger(messageId) && messageId > 0) {
      await this.repository.enqueueMessageDeletion(chatId, messageId, TELEGRAM_EPHEMERAL_TTL_SECONDS);
    }
    return result;
  }

  private baseUrl() {
    return (this.env.BASE_URL || this.env.TELEGRAM?.miniAppUrl || '').replace(/\/$/, '');
  }

  private async replyPhotoEphemeral(
    chatId: string,
    photo: Uint8Array,
    caption: string,
    replyMarkup?: TelegramReplyMarkup,
  ) {
    const result = await this.client.sendPhotoBytes(chatId, photo, { caption, replyMarkup, parseMode: 'HTML' });
    const messageId = result && typeof result === 'object' && 'message_id' in result ? Number(result.message_id) : 0;
    if (Number.isSafeInteger(messageId) && messageId > 0) {
      await this.repository.enqueueMessageDeletion(chatId, messageId, TELEGRAM_EPHEMERAL_TTL_SECONDS);
    }
    return result;
  }

  private async replyWithHomeImage(chatId: string, caption: string, replyMarkup: TelegramReplyMarkup) {
    const baseUrl = this.baseUrl();
    if (!baseUrl) return this.reply(chatId, caption, replyMarkup);
    return this.client.sendPhoto(chatId, `${baseUrl}/tgbot-hero.png`, { caption, replyMarkup, parseMode: 'HTML' });
  }

  private async edit(callback: TelegramCallbackPayload, text: string, replyMarkup?: TelegramReplyMarkup) {
    const message = callback.message;
    if (!message) return this.replyEphemeral(String(callback.from.id), text, replyMarkup);
    try {
      if (message.caption !== undefined || message.photo?.length) {
        return await this.client.editMessageCaption(String(message.chat.id), message.message_id, text, {
          replyMarkup,
          parseMode: 'HTML',
        });
      }
      return await this.client.editMessageText(String(message.chat.id), message.message_id, text, {
        replyMarkup,
        parseMode: 'HTML',
      });
    } catch {
      return this.replyEphemeral(String(message.chat.id), text, replyMarkup);
    }
  }

  private async authorized(update: TelegramUpdate) {
    const from = update.message?.from ?? update.callback_query?.from;
    const chat = update.message?.chat ?? update.callback_query?.message?.chat;
    if (!from || !chat || !this.env.TELEGRAM) return null;
    return this.repository.authorizeUser(this.env.TELEGRAM, {
      telegramUserId: String(from.id),
      chatId: String(chat.id),
      username: from.username,
      displayName: displayName(from),
    });
  }

  private isPrivateChat(chat: { id: number; type?: string }, fromId: number) {
    return chat.type === 'private' || (chat.id === fromId && chat.id > 0);
  }

  private parseCommand(text: string) {
    const match = text.trim().match(/^\/([a-z]+)(?:@\w+)?(?:\s+([\s\S]*))?$/i);
    return match ? { name: match[1].toLowerCase(), argument: match[2]?.trim() ?? '' } : null;
  }

  async handleUpdate(update: TelegramUpdate, correlationId: string) {
    const from = update.message?.from ?? update.callback_query?.from;
    const chat = update.message?.chat ?? update.callback_query?.message?.chat;
    if (!from || !chat) return;
    // §C.5: a token-bearing publish-center listing is only sent in the bound user's private chat.
    // Group chats (including the owner's) get a one-line refusal with no links at all.
    if (
      update.message &&
      this.parseCommand(update.message.text ?? '')?.name === 'links' &&
      !this.isPrivateChat(chat, from.id)
    ) {
      await this.replyEphemeral(String(chat.id), '发布中心包含带令牌的链接，请私聊使用。');
      return;
    }
    const user = await this.authorized(update);
    if (!user) {
      if (update.callback_query)
        await this.client.answerCallbackQuery(update.callback_query.id, {
          text: '你没有使用此 Bot 的权限。',
          showAlert: true,
        });
      else
        await this.replyEphemeral(
          String(chat.id),
          `你没有使用此 Bot 的权限。\nTelegram User ID：<code>${from.id}</code>\n请让管理员把这个 ID 填入 TELEGRAM_USER_ID 后再试。`,
        );
      return;
    }
    try {
      if (update.callback_query) await this.handleCallback(update.callback_query, user);
      else if (update.message) await this.handleMessage(update.message, user);
    } catch (cause) {
      const errorCode = correlationId.slice(-8);
      console.error(`[telegram:${correlationId}]`, cause instanceof Error ? cause.message : 'unknown error');
      await this.repository
        .audit({
          telegramUserId: user.telegramUserId,
          chatId: String(chat.id),
          action: update.callback_query ? 'callback' : 'command',
          summary: `error=${errorCode}`,
          result: 'failure',
        })
        .catch(() => undefined);
      if (update.callback_query) {
        await this.client
          .answerCallbackQuery(update.callback_query.id, { text: `操作失败（${errorCode}）`, showAlert: true })
          .catch(() => undefined);
      } else {
        await this.replyEphemeral(
          String(chat.id),
          `操作暂时失败，请稍后重试。\n错误编号：<code>${errorCode}</code>`,
        ).catch(() => undefined);
      }
    }
  }

  private async handleMessage(message: TelegramMessagePayload, user: TelegramUser) {
    const chatId = String(message.chat.id);
    const text = message.text?.trim() ?? '';
    const commandMatch = this.parseCommand(text);
    if (!commandMatch) {
      const conversation = await this.repository.getConversation<{ step?: string }>(user.telegramUserId, chatId);
      if (conversation?.kind === 'rule-search') {
        await this.repository.enqueueMessageDeletion(chatId, message.message_id, TELEGRAM_EPHEMERAL_TTL_SECONDS);
        return this.showRuleSearch(chatId, user, text);
      }
      if (conversation?.kind === 'settings-digest') {
        await this.repository.enqueueMessageDeletion(chatId, message.message_id, TELEGRAM_EPHEMERAL_TTL_SECONDS);
        await this.repository.clearConversation(user.telegramUserId, chatId);
        if (!/^([01]\d|2[0-3]):[0-5]\d$/.test(text)) {
          return this.replyEphemeral(chatId, '时间格式应为 HH:MM，例如 09:00。请重新发送 /settings 设置。');
        }
        await this.repository.saveNotificationPreferences(chatId, { digestTime: text });
        await this.repository.audit({
          telegramUserId: user.telegramUserId,
          chatId,
          action: 'settings-digest-time',
          targetType: 'telegram',
          result: 'success',
          summary: text,
        });
        return this.replyEphemeral(chatId, `汇总时间已设为 <b>${escapeHtml(text)}</b>（北京时间）。`, {
          inlineKeyboard: [[{ text: '返回设置', callbackData: 'st:v' }]],
        });
      }
      return;
    }
    await this.repository.enqueueMessageDeletion(chatId, message.message_id, TELEGRAM_EPHEMERAL_TTL_SECONDS);
    const command = commandMatch.name;
    const argument = commandMatch.argument;
    const limited = await this.repository.consumeRateLimit(
      `${user.telegramUserId}:${chatId}`,
      `command:${command}`,
      this.env.TELEGRAM!.rateLimitPerMinute,
    );
    if (!limited.allowed) return this.replyEphemeral(chatId, '操作过于频繁，请稍后再试。');
    if (command === 'start') return this.showHome(chatId, user);
    if (command === 'help') return this.showHelp(chatId, user);
    if (command === 'status') return this.showStatus(chatId);
    if (command === 'links') return this.showLinks(chatId, user, 0);
    if (command === 'airports') return this.showAirports(chatId, user, 0);
    if (command === 'route') {
      if (!argument)
        return this.replyEphemeral(
          chatId,
          '用法：<code>/route 域名或 IP</code>\n例如：<code>/route www.netflix.com</code>',
        );
      return this.showRoute(chatId, user, argument);
    }
    if (command === 'templates') return this.showTemplates(chatId, user, 0);
    if (command === 'settings') return this.showSettings(chatId, user);
    if (command === 'categories') return this.showCategories(chatId, 0, undefined, '分类已并入 /rules；这里仍可浏览。');
    if (command === 'rules') {
      if (argument) return this.showRuleSearch(chatId, user, argument);
      await this.repository.saveConversation(user.telegramUserId, chatId, 'rule-search', {}, 300);
      return this.replyEphemeral(
        chatId,
        '请输入域名、规则类型、IP、CIDR、来源或备注进行搜索。\n最多 100 个字符；发送 /cancel 取消。',
      );
    }
    if (command === 'subscriptions')
      return this.showLinks(chatId, user, 0, undefined, '订阅中心已改名为 /links；旧入口仍可使用。');
    if (command === 'sources') return this.showSources(chatId, 0);
    if (command === 'sync') return this.showSyncMenu(chatId, user);
    if (command === 'panel') return this.showPanel(chatId);
    if (command === 'cancel') {
      await this.repository.clearConversation(user.telegramUserId, chatId);
      return this.replyEphemeral(chatId, '当前维护向导已取消。', homeKeyboard());
    }
    return this.replyEphemeral(chatId, '未知命令。发送 /help 查看可用命令。');
  }

  private homeKeyboardWithPanel(): TelegramReplyMarkup {
    const keyboard = homeKeyboard();
    const base = this.baseUrl();
    if (base) keyboard.inlineKeyboard.push([{ text: '📱 打开面板', webAppUrl: `${base}/admin/subscriptions` }]);
    return keyboard;
  }

  private async showHome(chatId: string, _user: TelegramUser, callback?: TelegramCallbackPayload) {
    const [data, repos] = await Promise.all([
      getRulesOverview(this.env, 0),
      Promise.resolve(createRepositories(this.env.DB)),
    ]);
    const [templates, publications] = await Promise.all([repos.templates.listAll(), repos.publications.listAll()]);
    const text = [
      '<b>Private Rules Bot</b>',
      '✅ <b>服务运行正常</b>',
      '',
      rulesOverviewText(data),
      '',
      '<b>模板与发布</b>',
      `🧩 配置模板：<b>${templates.length}</b>`,
      `🔗 发布：<b>${publications.length}</b>`,
      '',
      '快捷入口：发布中心、机场订阅、同步信息，或直接打开手机面板。',
    ].join('\n');
    const keyboard = this.homeKeyboardWithPanel();
    return callback ? this.edit(callback, text, keyboard) : this.replyWithHomeImage(chatId, text, keyboard);
  }

  private showHelp(chatId: string, _user: TelegramUser) {
    return this.replyEphemeral(
      chatId,
      [
        '<b>Private Rules Bot 帮助</b>',
        '',
        '这是仅限已绑定用户私聊使用的私有 Bot。手机面板与 Bot 使用同一套数据。',
        '',
        '/start　首页摘要与快捷按钮',
        '/links　发布中心：复制链接、二维码',
        '/airports　机场订阅：节点数与同步',
        '/route 域名或IP　测试命中规则、策略组与节点池',
        '/templates　模板档位、输出客户端与试算',
        '/rules　浏览或搜索规则，查看公开/私密/禁止访问',
        '/sources　查看上游来源',
        '/sync　查看或执行同步',
        '/status　服务运行状态',
        '/settings　通知、汇总时间、静音与默认应用',
        '/help　本帮助',
        '',
        '旧命令 /categories、/subscriptions、/panel 仍可使用，回复中会提示新命令。',
        '改动类操作（切换规则状态、立即同步）都需要按钮二次确认，并写入审计日志。',
        '发布链接带访问令牌，只在私聊发送；临时消息会在 1 分钟后自动清理。',
      ].join('\n'),
    );
  }

  private async showStatus(chatId: string) {
    const [healthy, data, repos] = await Promise.all([
      this.env.DB.ping(),
      getRulesOverview(this.env, 0),
      Promise.resolve(createRepositories(this.env.DB)),
    ]);
    const [templates, publications] = await Promise.all([repos.templates.listAll(), repos.publications.listAll()]);
    const sources = data.categories.flatMap((category) => category.sources ?? []);
    const failed = sources.filter((source) => source.lastStatus === 'error');
    return this.replyEphemeral(
      chatId,
      `<b>服务状态</b>\n\n服务：运行正常\n数据库：${healthy ? '正常' : '不可用'}\n运行时：${this.env.RUNTIME ?? 'cloudflare'}\n分类：${data.categories.length}\n来源：${sources.length}\n失败来源：${failed.length}\n配置模板：${templates.length}\n发布：${publications.length}\n上次同步：${data.lastSyncedAt ? escapeHtml(new Date(data.lastSyncedAt).toLocaleString('zh-CN')) : '暂无'}`,
    );
  }

  private async showCategories(chatId: string, page: number, callback?: TelegramCallbackPayload, hint?: string) {
    const data = await getRulesOverview(this.env, 0);
    const safePage = Math.max(0, Math.min(page, Math.max(0, Math.ceil(data.categories.length / PAGE_SIZE) - 1)));
    const categories = data.categories.slice(safePage * PAGE_SIZE, safePage * PAGE_SIZE + PAGE_SIZE);
    const text = `<b>规则分类</b>\n\n${hint ? `${escapeHtml(hint)}\n\n` : ''}${
      categories.length
        ? categories
            .map(
              (category, index) =>
                `${safePage * PAGE_SIZE + index + 1}. <b>${escapeHtml(category.name)}</b> ${accessBadge(category)}\n${category.ruleCount ?? 0} 条规则 · ${category.enabledRuleCount ?? 0} 已启用 · ${category.sources?.length ?? 0} 个上游`,
            )
            .join('\n\n')
        : '暂无分类'
    }`;
    const keyboard: TelegramReplyMarkup = {
      inlineKeyboard: [
        ...categories.map((category) => [
          { text: `查看 ${category.name}`.slice(0, 40), callbackData: `cat:v:${category.id}` },
        ]),
        pager('cat:l', safePage, data.categories.length),
        [
          { text: '搜索规则', callbackData: 'rule:q' },
          { text: '返回首页', callbackData: 'home' },
        ],
      ],
    };
    return callback ? this.edit(callback, text, keyboard) : this.replyEphemeral(chatId, text, keyboard);
  }

  private async showAccessChooser(callback: TelegramCallbackPayload, categoryId: string) {
    const data = await getRulesetsSummary(this.env);
    const category = data.categories.find((item) => item.id === categoryId);
    if (!category) throw new Error('目标不存在');
    const current = accessState(category);
    const label = (state: RulesetAccessState) => `${state === current ? '● ' : ''}${ACCESS_LABELS[state]}`;
    return this.edit(
      callback,
      `<b>切换访问状态</b>\n\n规则集：<b>${escapeHtml(category.name)}</b>\n当前：${ACCESS_LABELS[current]}\n\n公开＝任何人可拉取；私密＝需要令牌；禁止访问＝停止发布。\n切换前会再确认一次。`,
      {
        inlineKeyboard: [
          [{ text: label('public'), callbackData: `ra:s:${category.id}:public` }],
          [{ text: label('private'), callbackData: `ra:s:${category.id}:private` }],
          [{ text: label('blocked'), callbackData: `ra:s:${category.id}:blocked` }],
          [{ text: '取消', callbackData: `cat:v:${category.id}` }],
        ],
      },
    );
  }

  private async confirmAccessChange(
    callback: TelegramCallbackPayload,
    user: TelegramUser,
    categoryId: string,
    state: RulesetAccessState,
    chatId: string,
  ) {
    const data = await getRulesetsSummary(this.env);
    const category = data.categories.find((item) => item.id === categoryId);
    if (!category) throw new Error('目标不存在');
    const nonce = await this.repository.createConfirmation({
      telegramUserId: user.telegramUserId,
      chatId,
      action: 'ruleset-access',
      targetId: `${categoryId}:${state}`,
    });
    return this.edit(
      callback,
      `<b>确认切换访问状态？</b>\n\n规则集：<b>${escapeHtml(category.name)}</b>\n${ACCESS_LABELS[accessState(category)]} → <b>${ACCESS_LABELS[state]}</b>`,
      {
        inlineKeyboard: [
          [{ text: '确认切换', callbackData: `cf:ra:${nonce}` }],
          [{ text: '取消', callbackData: `ra:c:${categoryId}` }],
        ],
      },
    );
  }

  private async showCategory(callback: TelegramCallbackPayload, categoryId: string, user: TelegramUser) {
    const data = await getRulesOverview(this.env, 0);
    const category = data.categories.find((item) => item.id === categoryId);
    if (!category) throw new Error('目标不存在');
    const keyboard: TelegramReplyMarkup = {
      inlineKeyboard: [
        [{ text: '查看自定义规则', callbackData: `rule:c:${category.id}:0` }],
        [{ text: `切换访问状态（${accessName(category)}）`.slice(0, 40), callbackData: `ra:c:${category.id}` }],
        [
          { text: '订阅信息', callbackData: `sub:v:${category.id}` },
          { text: '上游状态', callbackData: `src:c:${category.id}:0` },
        ],
        ...(this.env.TELEGRAM!.miniAppUrl
          ? [
              [
                {
                  text: '打开完整面板',
                  webAppUrl: `${this.env.TELEGRAM!.miniAppUrl}/admin/rules/${encodeURIComponent(category.id)}`,
                },
              ],
            ]
          : []),
        [{ text: '返回分类列表', callbackData: 'cat:l:0' }],
      ] as TelegramReplyMarkup['inlineKeyboard'],
    };
    return this.edit(
      callback,
      `<b>${escapeHtml(category.name)}</b>\n\n访问状态：<b>${accessName(category)}</b>\n规则：${category.ruleCount ?? 0}\n已启用：${category.enabledRuleCount ?? 0}\n自定义规则：${category.manualRuleCount ?? 0}\n上游规则：${(category.urlRuleCount ?? 0) + (category.geoRuleCount ?? 0)}\n上游来源：${category.sources?.length ?? 0}\n上次同步：${category.lastSyncedAt ? escapeHtml(new Date(category.lastSyncedAt).toLocaleString('zh-CN')) : '暂无'}`,
      keyboard,
    );
  }

  private async showRuleSearch(chatId: string, user: TelegramUser, rawQuery: string) {
    await this.repository.clearConversation(user.telegramUserId, chatId);
    const query = rawQuery.trim();
    if (!query || query.length > 100) return this.replyEphemeral(chatId, '输入格式错误：搜索内容必须为 1–100 个字符。');
    const limited = await this.repository.consumeRateLimit(`${user.telegramUserId}:${chatId}`, 'search', 10);
    if (!limited.allowed) return this.replyEphemeral(chatId, '搜索过于频繁，请稍后再试。');
    const rules = await listRules(this.env, { query, limit: SEARCH_LIMIT });
    const data = await getRulesOverview(this.env, 0);
    const categories = new Map(data.categories.map((category) => [category.id, category.name]));
    const text = `<b>搜索结果</b>\n\n找到 ${rules.length}${rules.length === SEARCH_LIMIT ? '+' : ''} 条结果\n\n${
      rules
        .map(
          (rule, index) =>
            `${index + 1}. <code>${escapeHtml(rule.type)}</code> · ${escapeHtml(rule.value)}\n分类：${escapeHtml(categories.get(rule.categoryId ?? '') ?? '未知')}\n来源：${rule.sourceId ? escapeHtml(rule.sourceName ?? '上游') : '自定义'}\n状态：${rule.enabled ? '已启用' : '已停用'}`,
        )
        .join('\n\n') || '没有匹配规则'
    }`;
    const keyboard: TelegramReplyMarkup = {
      inlineKeyboard: [
        ...rules
          .slice(0, 5)
          .map((rule) => [{ text: `查看 ${rule.value}`.slice(0, 44), callbackData: `rule:v:${rule.id}` }]),
        ...(this.env.TELEGRAM!.miniAppUrl
          ? [[{ text: '在面板中管理规则', webAppUrl: `${this.env.TELEGRAM!.miniAppUrl}/admin?view=rules` }]]
          : []),
      ],
    };
    return this.replyEphemeral(chatId, text, keyboard);
  }

  private async showCategoryRules(
    callback: TelegramCallbackPayload,
    categoryId: string,
    page: number,
    user: TelegramUser,
  ) {
    const rules = await listRules(this.env, { categoryId, source: 'manual', limit: 0 });
    const slice = rules.slice(page * PAGE_SIZE, page * PAGE_SIZE + PAGE_SIZE);
    const keyboard: TelegramReplyMarkup = {
      inlineKeyboard: [
        ...slice.map((rule) => [
          { text: `${rule.enabled ? '✅' : '⛔'} ${rule.value}`.slice(0, 44), callbackData: `rule:v:${rule.id}` },
        ]),
        pager(`rule:c:${categoryId}`, page, rules.length),
        [{ text: '返回分类', callbackData: `cat:v:${categoryId}` }],
      ],
    };
    if (this.env.TELEGRAM!.miniAppUrl)
      keyboard.inlineKeyboard.unshift([
        {
          text: '添加自定义规则',
          webAppUrl: `${this.env.TELEGRAM!.miniAppUrl}/admin?view=rules&category=${encodeURIComponent(categoryId)}`,
        },
      ]);
    return this.edit(
      callback,
      `<b>自定义规则</b>\n\n${slice.map((rule) => `<code>${escapeHtml(rule.type)}</code> · ${escapeHtml(rule.value)}\n状态：${rule.enabled ? '已启用' : '已停用'}${rule.note ? ` · ${escapeHtml(rule.note)}` : ''}`).join('\n\n') || '暂无自定义规则'}`,
      keyboard,
    );
  }

  private async showRule(callback: TelegramCallbackPayload, ruleId: string, user: TelegramUser) {
    const rule = (await listRules(this.env, { limit: 0 })).find((item) => item.id === ruleId);
    if (!rule) throw new Error('目标不存在');
    const readonly = Boolean(rule.sourceId);
    const keyboard: TelegramReplyMarkup = {
      inlineKeyboard: [
        ...(this.env.TELEGRAM!.miniAppUrl
          ? [
              [
                {
                  text: '在面板中管理',
                  webAppUrl: `${this.env.TELEGRAM!.miniAppUrl}/admin?view=rules&category=${encodeURIComponent(rule.categoryId ?? '')}`,
                },
              ],
            ]
          : []),
        [{ text: '返回分类', callbackData: `cat:v:${rule.categoryId}` }],
      ] as TelegramReplyMarkup['inlineKeyboard'],
    };
    const note = readonly ? '\n\n该规则来自上游来源，不能单独修改。\n请修改、停用或删除对应的上游来源。' : '';
    return this.edit(
      callback,
      `<b>规则详情</b>\n\n类型：<code>${escapeHtml(rule.type)}</code>\n值：<code>${escapeHtml(rule.value)}</code>\n状态：${rule.enabled ? '已启用' : '已停用'}\n来源：${readonly ? escapeHtml(rule.sourceName ?? '上游') : '自定义'}\n备注：${escapeHtml(rule.note ?? '无')}${note}`,
      keyboard,
    );
  }

  private async showSubscriptions(chatId: string, page: number, callback?: TelegramCallbackPayload) {
    const data = await getRulesOverview(this.env, 0);
    const categories = data.categories.slice(page * PAGE_SIZE, page * PAGE_SIZE + PAGE_SIZE);
    const keyboard: TelegramReplyMarkup = {
      inlineKeyboard: [
        ...categories.map((category) => [
          { text: `${category.name} · ${accessName(category)}`.slice(0, 44), callbackData: `sub:v:${category.id}` },
        ]),
        pager('sub:l', page, data.categories.length),
        [{ text: '返回首页', callbackData: 'home' }],
      ],
    };
    const text = `<b>订阅管理</b>\n\n${categories.map((category) => `${escapeHtml(category.name)}：${accessName(category)}`).join('\n') || '暂无分类'}`;
    return callback ? this.edit(callback, text, keyboard) : this.replyEphemeral(chatId, text, keyboard);
  }

  private async showSubscription(callback: TelegramCallbackPayload, categoryId: string, user: TelegramUser) {
    const data = await getRulesOverview(this.env, 0);
    const category = data.categories.find((item) => item.id === categoryId);
    if (!category) throw new Error('目标不存在');
    const requestUrl =
      this.env.BASE_URL || this.env.TELEGRAM!.webhookUrl || this.env.TELEGRAM!.miniAppUrl || 'https://invalid.local';
    const links = linksForCategory(category, data, requestUrl, this.env.RULE_TOKEN);
    const formats = [
      ['YAML', links.find((link) => link.id === 'mihomo')],
      ['LIST', links.find((link) => link.id === 'general')],
      ['TXT', links.find((link) => link.id === 'url')],
      ['JSON', links.find((link) => link.id === 'json')],
    ] as const;
    const keyboard: TelegramReplyMarkup = {
      inlineKeyboard: [
        ...formats
          .filter(([, link]) => link?.recommendedUrl)
          .map(([name, link]) => [{ text: `复制 ${name}`, copyText: link!.recommendedUrl }]),
        [{ text: '返回订阅列表', callbackData: 'sub:l:0' }],
      ] as TelegramReplyMarkup['inlineKeyboard'],
    };
    return this.edit(
      callback,
      `<b>${escapeHtml(category.name)} 订阅</b>\n\n当前策略：${accessName(category)}\n点击下方格式即可复制订阅地址。${category.tokenLinksEnabled !== false ? '\n\n⚠️ 私密链接包含访问凭据，请勿转发。' : ''}`,
      keyboard,
    );
  }

  private async showSources(chatId: string, page: number, callback?: TelegramCallbackPayload, categoryId?: string) {
    const data = await getRulesOverview(this.env, 0);
    const all = data.categories
      .flatMap((category) => (category.sources ?? []).map((source) => ({ source, category })))
      .filter((entry) => !categoryId || entry.category.id === categoryId);
    const slice = all.slice(page * PAGE_SIZE, page * PAGE_SIZE + PAGE_SIZE);
    const prefix = categoryId ? `src:c:${categoryId}` : 'src:l';
    const keyboard: TelegramReplyMarkup = {
      inlineKeyboard: [
        ...slice.map(({ source }) => [
          { text: `${source.enabled ? '✅' : '⛔'} ${source.name}`.slice(0, 44), callbackData: `src:v:${source.id}` },
        ]),
        pager(prefix, page, all.length),
        [{ text: categoryId ? '返回分类' : '返回首页', callbackData: categoryId ? `cat:v:${categoryId}` : 'home' }],
      ],
    };
    const text = `<b>上游来源</b>\n\n${slice.map(({ source, category }) => `${escapeHtml(source.name)}\n分类：${escapeHtml(category.name)} · ${source.lastCount ?? 0} 条 · ${source.lastStatus === 'error' ? '失败' : source.enabled ? '已启用' : '已停用'}`).join('\n\n') || '暂无来源'}`;
    return callback ? this.edit(callback, text, keyboard) : this.replyEphemeral(chatId, text, keyboard);
  }

  private async showSource(callback: TelegramCallbackPayload, sourceId: string, user: TelegramUser) {
    const source = await getSource(this.env, sourceId);
    if (!source) throw new Error('目标不存在');
    const data = await getRulesOverview(this.env, 0);
    const category = data.categories.find((item) => item.id === source.categoryId);
    const keyboard: TelegramReplyMarkup = {
      inlineKeyboard: [
        ...(this.env.TELEGRAM!.miniAppUrl
          ? [
              [
                {
                  text: '在面板中管理',
                  webAppUrl: `${this.env.TELEGRAM!.miniAppUrl}/admin?view=rules&category=${encodeURIComponent(source.categoryId)}`,
                },
              ],
            ]
          : []),
        [{ text: '返回来源列表', callbackData: `src:c:${source.categoryId}:0` }],
      ] as TelegramReplyMarkup['inlineKeyboard'],
    };
    return this.edit(
      callback,
      `<b>${escapeHtml(source.name)}</b>\n\n类型：${source.sourceType === 'url' ? 'Remote' : source.sourceType}\n分类：${escapeHtml(category?.name ?? '未知')}\n状态：${source.enabled ? '已启用' : '已停用'}\n同步周期：${source.syncIntervalMinutes} 分钟\n上次同步：${source.lastSyncedAt ? escapeHtml(new Date(source.lastSyncedAt).toLocaleString('zh-CN')) : '暂无'}\n规则数：${source.lastCount ?? 0}\n最近状态：${source.lastStatus === 'error' ? `失败 · ${escapeHtml(source.lastError ?? '')}` : '正常'}`,
      keyboard,
    );
  }

  private async showSyncMenu(chatId: string, user: TelegramUser, callback?: TelegramCallbackPayload) {
    const overview = await getRulesOverview(this.env, 0);
    const sources = overview.categories.flatMap((category) => category.sources ?? []);
    const failed = sources.filter((source) => source.lastStatus === 'error');
    const keyboard: TelegramReplyMarkup = {
      inlineKeyboard: [
        [{ text: '立即同步全部', callbackData: 'sync:a' }],
        ...(failed.length ? [[{ text: `重试失败来源（${failed.length}）`, callbackData: 'sync:f' }]] : []),
        [{ text: '查看上游状态', callbackData: 'src:l:0' }],
        [{ text: '返回首页', callbackData: 'home' }],
      ],
    };
    const text = `<b>同步信息</b>\n\n上游来源：${sources.length}\n失败来源：${failed.length}\n上次同步：${overview.lastSyncedAt ? escapeHtml(new Date(overview.lastSyncedAt).toLocaleString('zh-CN')) : '暂无'}\n\n可直接在 Bot 中执行手动同步，完成后会发送每个来源的最终结果。`;
    return callback ? this.edit(callback, text, keyboard) : this.replyEphemeral(chatId, text, keyboard);
  }

  private showPanel(chatId: string) {
    if (!this.env.TELEGRAM!.miniAppUrl) return this.replyEphemeral(chatId, '当前未配置 BASE_URL。');
    return this.replyEphemeral(chatId, '打开私有规则面板：', {
      inlineKeyboard: [[{ text: '规则面板', webAppUrl: `${this.env.TELEGRAM!.miniAppUrl}/admin?view=dashboard` }]],
    });
  }

  private requestBaseUrl() {
    return this.baseUrl() || this.env.TELEGRAM?.webhookUrl || this.env.TELEGRAM?.miniAppUrl || 'https://invalid.local';
  }

  private async userApp(user: TelegramUser): Promise<AppDefinition | null> {
    const preferences = await this.repository.getUserPreferences(user.telegramUserId);
    return preferences.defaultAppId ? (getApp(preferences.defaultAppId) ?? null) : null;
  }

  private async rulesetLink(category: RuleCategory, app: AppDefinition | null) {
    const data = await getRulesetsSummary(this.env);
    const links = linksForCategory(category, data, this.requestBaseUrl(), this.env.RULE_TOKEN);
    const chosen = app ? ruleLinkForApp(app, links) : (links.find((link) => link.recommendedUrl) ?? links[0] ?? null);
    return chosen?.recommendedUrl ? chosen : null;
  }

  private async publicationLink(publicationId: string, client: TemplateClientId) {
    const publications = await listPublications(this.env, { limit: 200 });
    const publication = publications.publications.find((item) => item.id === publicationId);
    if (!publication) return null;
    const links = buildPublicationLinks(publication, this.requestBaseUrl(), this.env.RULE_TOKEN);
    return links.find((link) => link.client === client && link.url) ?? null;
  }

  /** One aggregate line for `/links`: age plus client category, never a token or IP. */
  private pullLine(lastPulls: Map<string, { lastPulledAt: string; clientKind: PullClientKind }>, pullKey: string) {
    const hit = lastPulls.get(pullKey);
    if (!hit) return '还没拉取过';
    const age = describePullAge(hit.lastPulledAt, Date.now());
    const time =
      !age || age.unit === 'justNow'
        ? '刚刚'
        : age.unit === 'minutes'
          ? `${age.value} 分钟前`
          : age.unit === 'hours'
            ? `${age.value} 小时前`
            : `${age.value} 天前`;
    return `最后拉取：${time}（${pullClientLabel(hit.clientKind)}）`;
  }

  private async showLinks(
    chatId: string,
    user: TelegramUser,
    page: number,
    callback?: TelegramCallbackPayload,
    hint?: string,
  ) {
    const [app, data, publications, lastPulls] = await Promise.all([
      this.userApp(user),
      getRulesetsSummary(this.env),
      listPublications(this.env, { limit: 200 }),
      getPullLastPullMap(this.env).catch(() => new Map<string, { lastPulledAt: string; clientKind: PullClientKind }>()),
    ]);
    const entries: Array<{
      kind: 'ruleset' | 'config';
      id: string;
      client?: TemplateClientId;
      pullKey: string;
      title: string;
      detail: string;
    }> = [];
    for (const category of data.categories) {
      const link = app
        ? ruleLinkForApp(app, linksForCategory(category, data, this.requestBaseUrl(), this.env.RULE_TOKEN))
        : (linksForCategory(category, data, this.requestBaseUrl(), this.env.RULE_TOKEN).find(
            (item) => item.recommendedUrl,
          ) ?? null);
      if (!link?.recommendedUrl) continue;
      const pullKey = pullObjectKey('ruleset', pullObjectIdForRulesetSlug(category.slug || category.name));
      entries.push({
        kind: 'ruleset',
        id: category.id,
        pullKey,
        title: `规则集 · ${category.name}`,
        detail: `${accessName(category)} · ${category.ruleCount ?? 0} 条规则 · ${this.pullLine(lastPulls, pullKey)}`,
      });
    }
    for (const publication of publications.publications) {
      const links = buildPublicationLinks(publication, this.requestBaseUrl(), this.env.RULE_TOKEN).filter((link) =>
        Boolean(link.url),
      );
      const selected = app ? links.filter((link) => link.client === app.templateClientId) : links;
      for (const link of selected) {
        const pullKey = pullObjectKey('publication', publication.id);
        entries.push({
          kind: 'config',
          id: publication.id,
          client: link.client,
          pullKey,
          title: `完整配置 · ${publication.templateName} · ${link.label}`,
          detail: `${publication.access === 'token' ? '私密' : publication.access === 'public' ? '公开' : '已暂停'} · 更新于 ${publication.updatedAt ? new Date(publication.updatedAt).toLocaleString('zh-CN', { hour12: false }) : '未知'} · ${this.pullLine(lastPulls, pullKey)}`,
        });
      }
    }
    const safePage = Math.max(0, Math.min(page, Math.max(0, Math.ceil(entries.length / LINK_PAGE_SIZE) - 1)));
    const slice = entries.slice(safePage * LINK_PAGE_SIZE, safePage * LINK_PAGE_SIZE + LINK_PAGE_SIZE);
    const lines = [
      '<b>🔗 发布中心</b>',
      '',
      hint ? `${escapeHtml(hint)}\n` : '',
      `应用：<b>${app ? escapeHtml(app.name) : '未选择（显示全部）'}</b>`,
      '下面只显示按钮，不直接展示链接；点「复制链接」再以代码块发送。',
      '',
      slice.length
        ? slice
            .map(
              (entry, index) =>
                `${safePage * LINK_PAGE_SIZE + index + 1}. <b>${escapeHtml(entry.title)}</b>\n${escapeHtml(entry.detail)}`,
            )
            .join('\n\n')
        : '还没有可发布的规则集或完整配置。',
    ].filter((line) => line !== '');
    const keyboard: TelegramReplyMarkup['inlineKeyboard'] = [];
    for (const entry of slice) {
      const actionId = entry.kind === 'ruleset' ? entry.id : `${entry.id}:${entry.client}`;
      keyboard.push([
        { text: '复制链接', callbackData: `ln:c:${entry.kind === 'ruleset' ? 'r' : 'c'}:${actionId}` },
        { text: '二维码', callbackData: `ln:q:${entry.kind === 'ruleset' ? 'r' : 'c'}:${actionId}` },
      ]);
    }
    keyboard.push(...(entries.length > LINK_PAGE_SIZE ? [pager('ln:p', safePage, entries.length)] : []), [
      { text: '切换应用', callbackData: 'ln:a:0' },
      { text: '返回首页', callbackData: 'home' },
    ]);
    if (!this.baseUrl() || !this.env.RULE_TOKEN) {
      lines.push('', '提示：服务端尚未配置 BASE_URL 或 RULE_TOKEN，带令牌的链接可能无法生成。');
    }
    const text = lines.join('\n');
    return callback
      ? this.edit(callback, text, { inlineKeyboard: keyboard })
      : this.replyEphemeral(chatId, text, { inlineKeyboard: keyboard });
  }

  private async showLinkCode(chatId: string, url: string, title: string) {
    return this.replyEphemeral(chatId, `<b>${escapeHtml(title)}</b>\n\n<pre><code>${escapeHtml(url)}</code></pre>`, {
      inlineKeyboard: [[{ text: '再复制一次', copyText: url }]],
    });
  }

  private async showLinkQr(chatId: string, url: string, title: string) {
    const png = await renderQrPng(url, { scale: 8, border: 4 });
    if (!png) return this.replyEphemeral(chatId, '二维码内容为空。');
    return this.replyPhotoEphemeral(
      chatId,
      png,
      `<b>${escapeHtml(title)}</b>\n扫码导入；私密链接包含访问凭据，请勿转发。`,
    );
  }

  private async showAppChooser(
    chatId: string,
    user: TelegramUser,
    page: number,
    prefix: 'ln' | 'st',
    callback?: TelegramCallbackPayload,
  ) {
    const apps = APPS.filter((app) => app.status !== 'planned');
    const safePage = Math.max(0, Math.min(page, Math.max(0, Math.ceil(apps.length / APP_PAGE_SIZE) - 1)));
    const slice = apps.slice(safePage * APP_PAGE_SIZE, safePage * APP_PAGE_SIZE + APP_PAGE_SIZE);
    const preferences = await this.repository.getUserPreferences(user.telegramUserId);
    const keyboard: TelegramReplyMarkup['inlineKeyboard'] = [
      ...slice.map((app) => [
        {
          text: `${app.id === preferences.defaultAppId ? '● ' : ''}${app.name}`.slice(0, 40),
          callbackData: `${prefix}:sa:${app.id}`,
        },
      ]),
    ];
    if (apps.length > APP_PAGE_SIZE) keyboard.push(pager(`${prefix}:a`, safePage, apps.length));
    keyboard.push([{ text: '不限制应用', callbackData: `${prefix}:sa:none` }]);
    keyboard.push([{ text: '返回', callbackData: prefix === 'ln' ? 'ln:l:0' : 'st:v' }]);
    const text = `<b>选择默认应用</b>\n\n当前：<b>${preferences.defaultAppId ? escapeHtml(getApp(preferences.defaultAppId)?.name ?? preferences.defaultAppId) : '未选择'}</b>\n选择后，发布中心默认只显示这个应用的规则集与完整配置。`;
    return callback
      ? this.edit(callback, text, { inlineKeyboard: keyboard })
      : this.replyEphemeral(chatId, text, { inlineKeyboard: keyboard });
  }

  private statusLabel(status?: string) {
    if (status === 'ok') return '正常';
    if (status === 'error') return '失败';
    if (status === 'stale') return '使用缓存';
    return '待检查';
  }

  /** One line for the provider's traffic header; empty string when nothing was reported. */
  private usageLabel(usage?: SubscriptionUsage | null) {
    if (!usage) return '';
    const percent = usagePercent(usage);
    const used = formatByteSize(usedBytes(usage));
    const total = formatByteSize(usage.totalBytes);
    if (percent !== null && used && total) return `流量：${percent}%（${used} / ${total}）`;
    if (percent !== null) return `流量：${percent}%`;
    return used ? `流量：已用 ${used}` : '';
  }

  /** One line for the expiry date; empty string when the provider omitted it. */
  private expiryLabel(expireAt?: string | null) {
    if (!expireAt) return '';
    const days = remainingDays(expireAt, Date.now());
    if (days === null) return '';
    const date = escapeHtml(
      new Date(expireAt).toLocaleDateString('zh-CN', {
        timeZone: 'Asia/Shanghai',
        year: 'numeric',
        month: '2-digit',
        day: '2-digit',
      }),
    );
    if (days <= 0) return `到期：已到期（${date}）`;
    if (days <= 1) return `到期：1 天内（${date}）`;
    return `到期：${date}（剩 ${days} 天）`;
  }

  private async showAirports(chatId: string, user: TelegramUser, page: number, callback?: TelegramCallbackPayload) {
    const publications = await listPublications(this.env, { limit: 200 });
    const entries = publications.publications.flatMap((publication) =>
      publication.bindings.map((binding) => ({
        publicationId: publication.id,
        slotId: binding.slotId,
        label: publication.slots.find((slot) => slot.id === binding.slotId)?.name
          ? `${publication.templateName} · ${publication.slots.find((slot) => slot.id === binding.slotId)!.name}`
          : publication.templateName,
        nodeCount: binding.lastNodeCount,
        lastStatus: binding.lastStatus,
        lastFetchedAt: binding.lastFetchedAt,
        needsRebind: binding.needsRebind,
        usage: binding.usage,
      })),
    );
    const safePage = Math.max(0, Math.min(page, Math.max(0, Math.ceil(entries.length / PAGE_SIZE) - 1)));
    const slice = entries.slice(safePage * PAGE_SIZE, safePage * PAGE_SIZE + PAGE_SIZE);
    const text = `<b>✈️ 机场订阅</b>\n\n${user.displayName ? `已绑定：${escapeHtml(user.displayName)}\n\n` : ''}${
      slice.length
        ? slice
            .map((entry, index) => {
              const usageLine = this.usageLabel(entry.usage);
              const expiryLine = this.expiryLabel(entry.usage?.expireAt);
              const lines = [
                `${safePage * PAGE_SIZE + index + 1}. <b>${escapeHtml(entry.label)}</b>`,
                `节点：${entry.nodeCount ?? '未拉取'}`,
              ];
              if (usageLine) lines.push(usageLine);
              if (expiryLine) lines.push(expiryLine);
              lines.push(`状态：${entry.needsRebind ? '需要重新绑定' : this.statusLabel(entry.lastStatus)}`);
              lines.push(
                `上次同步：${entry.lastFetchedAt ? escapeHtml(new Date(entry.lastFetchedAt).toLocaleString('zh-CN', { hour12: false })) : '暂无'}`,
              );
              return lines.join('\n');
            })
            .join('\n\n')
        : '还没有绑定机场订阅。请先在手机面板的模板「节点」页添加机场地址。'
    }\n\n流量与到期日来自机场返回的数据；未提供时不显示。`;
    const keyboard: TelegramReplyMarkup['inlineKeyboard'] = slice.map((entry) => [
      { text: '立即同步', callbackData: `ap:s:${entry.publicationId}:${entry.slotId}` },
    ]);
    if (entries.length > PAGE_SIZE) keyboard.push(pager('ap:l', safePage, entries.length));
    keyboard.push([
      { text: '同步信息', callbackData: 'sync:m' },
      { text: '返回首页', callbackData: 'home' },
    ]);
    return callback
      ? this.edit(callback, text, { inlineKeyboard: keyboard })
      : this.replyEphemeral(chatId, text, { inlineKeyboard: keyboard });
  }

  private async confirmAirportSync(
    callback: TelegramCallbackPayload,
    user: TelegramUser,
    publicationId: string,
    slotId: string,
    chatId: string,
  ) {
    const publications = await listPublications(this.env, { limit: 200 });
    const publication = publications.publications.find((item) => item.id === publicationId);
    const binding = publication?.bindings.find((item) => item.slotId === slotId);
    if (!publication || !binding)
      return this.client.answerCallbackQuery(callback.id, { text: '机场订阅不存在', showAlert: true });
    const nonce = await this.repository.createConfirmation({
      telegramUserId: user.telegramUserId,
      chatId,
      action: 'sync-airport',
      targetId: `${publicationId}:${slotId}`,
    });
    return this.edit(
      callback,
      `<b>立即同步这条机场订阅？</b>\n\n模板：<b>${escapeHtml(publication.templateName)}</b>\n节点：${binding.lastNodeCount ?? '未拉取'}\n\n同步会向机场地址重新拉取节点，可能消耗流量。`,
      {
        inlineKeyboard: [
          [{ text: '确认同步', callbackData: `cf:ap:${nonce}` }],
          [{ text: '取消', callbackData: 'ap:l:0' }],
        ],
      },
    );
  }

  private async runAirportSync(user: TelegramUser, chatId: string, publicationId: string, slotId: string) {
    const limited = await this.repository.consumeRateLimit(`${user.telegramUserId}:${chatId}`, 'airport-sync', 5);
    if (!limited.allowed) return this.replyEphemeral(chatId, '同步操作过于频繁，请稍后再试。');
    await this.repository.audit({
      telegramUserId: user.telegramUserId,
      chatId,
      action: 'sync-airport',
      targetType: 'publication',
      targetId: publicationId,
      result: 'started',
      summary: slotId,
    });
    await this.replyEphemeral(chatId, '机场同步已启动，完成后会发送结果。');
    const task = (async () => {
      try {
        const result = await fetchNodeSlotNames(this.env, publicationId, slotId, { forceRefresh: true });
        await this.replyEphemeral(
          chatId,
          `<b>机场同步完成</b>\n\n节点：${result.count} 个\n${result.stale ? '注意：本次使用了缓存数据。' : ''}`,
        );
        await this.repository.audit({
          telegramUserId: user.telegramUserId,
          chatId,
          action: 'sync-airport',
          targetType: 'publication',
          targetId: publicationId,
          result: 'success',
          summary: `${slotId}: ${result.count} 个节点`,
        });
      } catch (cause) {
        const message = safeTaskError(cause);
        await this.replyEphemeral(chatId, `<b>机场同步失败</b>\n\n${escapeHtml(message)}`);
        await this.repository.audit({
          telegramUserId: user.telegramUserId,
          chatId,
          action: 'sync-airport',
          targetType: 'publication',
          targetId: publicationId,
          result: 'failure',
          summary: message,
        });
      }
    })();
    this.env.BACKGROUND_TASKS?.schedule(task);
    if (!this.env.BACKGROUND_TASKS) await task;
  }

  private async showRoute(chatId: string, user: TelegramUser, raw: string) {
    const preferences = await this.repository.getUserPreferences(user.telegramUserId);
    if (!preferences.defaultTemplateId) {
      return this.replyEphemeral(chatId, '请先在 /settings 选择默认模板，再使用 /route 测试域名走向。');
    }
    const { template } = await getTemplateById(this.env, preferences.defaultTemplateId);
    const compiled = await previewTemplateById(this.env, template.id, { client: 'mihomo' });
    const analysis = analyzeProConfig(compiled.content);
    if (!analysis.ok) return this.replyEphemeral(chatId, '当前模板生成的配置无法解析，请先在面板的模板编辑器里检查。');
    const result = runProTest(analysis.structure, raw);
    if (!result) return this.replyEphemeral(chatId, '请输入有效的域名或 IP。');
    const match = result.match;
    const uncertainTypes = [
      ...new Set(result.steps.filter((step) => step.status === 'unknown').map((step) => step.type)),
    ];
    const needsClient = result.certainty === 'conditional';
    const ruleLabel = match ? `${match.type}${match.value ? `,${match.value}` : ''}` : '未命中任何规则';
    const chain = match
      ? [
          match.target,
          ...result.route.hops.map((hop) => hop.name).filter((name, index) => !(index === 0 && name === match.target)),
        ]
      : [];
    const chainLabel = [...new Set(chain)].map((name) => `「${name}」`).join(' → ');
    const destinationNote = result.route.nodesUnknown ? '（具体节点由客户端运行时选择）' : '';
    const kindLabel = result.target.kind === 'ipv4' || result.target.kind === 'ipv6' ? 'IP' : '域名';
    const lines = [
      `<b>路由结论</b>`,
      '',
      `<code>${escapeHtml(raw)}</code>`,
      `${escapeHtml(ruleLabel)}${chainLabel ? ` → ${escapeHtml(chainLabel)}` : ''}${destinationNote}`,
      `目标类型：${kindLabel} · 基于默认模板「${escapeHtml(template.name)}」`,
    ];
    if (needsClient) {
      lines.push(
        '',
        `注意：${uncertainTypes.length ? escapeHtml(uncertainTypes.join(' / ')) : '部分规则'}依赖 GeoIP / GeoSite / 远程规则集数据，需在客户端确认。`,
      );
    } else if (!match) {
      lines.push('', '没有命中任何规则，最终由客户端的兜底策略决定。');
    }
    const keyboard: TelegramReplyMarkup['inlineKeyboard'] = [];
    if (this.baseUrl())
      keyboard.push([
        {
          text: '在面板中查看详情',
          webAppUrl: `${this.baseUrl()}/admin/templates/pro?templateId=${encodeURIComponent(template.id)}`,
        },
      ]);
    keyboard.push([{ text: '设置默认模板', callbackData: 'st:tp:0' }]);
    return this.replyEphemeral(chatId, lines.join('\n'), { inlineKeyboard: keyboard });
  }

  private tierLabel(tier?: string) {
    if (tier === 'simple') return '简易';
    if (tier === 'advanced') return '进阶';
    if (tier === 'pro') return '专业';
    return '未标注';
  }

  private async showTemplates(chatId: string, user: TelegramUser, page: number, callback?: TelegramCallbackPayload) {
    const [templates, publications] = await Promise.all([
      listTemplates(this.env, { limit: 200 }),
      listPublications(this.env, { limit: 200 }),
    ]);
    const pubsByTemplate = new Map<string, string[]>();
    for (const publication of publications.publications) {
      const current = pubsByTemplate.get(publication.templateId) ?? [];
      for (const client of publication.clients) if (!current.includes(client)) current.push(client);
      pubsByTemplate.set(publication.templateId, current);
    }
    const safePage = Math.max(0, Math.min(page, Math.max(0, Math.ceil(templates.templates.length / PAGE_SIZE) - 1)));
    const slice = templates.templates.slice(safePage * PAGE_SIZE, safePage * PAGE_SIZE + PAGE_SIZE);
    const text = `<b>🧩 配置模板</b>\n\n${
      slice.length
        ? slice
            .map((template, index) => {
              const clients = (pubsByTemplate.get(template.id) ?? []).map(
                (client) => TEMPLATE_CLIENTS[client as TemplateClientId]?.label ?? client,
              );
              return `${safePage * PAGE_SIZE + index + 1}. <b>${escapeHtml(template.name)}</b>\n档位：${this.tierLabel(template.baseBody.complexity)}\n输出客户端：${clients.length ? escapeHtml(clients.join(' / ')) : '尚未发布'}`;
            })
            .join('\n\n')
        : '还没有模板。请先在手机面板创建。'
    }\n\n「试算」只发送输出摘要，不发送完整配置正文与任何订阅地址。`;
    const keyboard: TelegramReplyMarkup['inlineKeyboard'] = slice.map((template) => [
      { text: '试算', callbackData: `tpl:x:${template.id}` },
      ...(this.baseUrl()
        ? [{ text: '打开模板', webAppUrl: `${this.baseUrl()}/admin/templates/${encodeURIComponent(template.id)}` }]
        : []),
    ]);
    if (templates.templates.length > PAGE_SIZE) keyboard.push(pager('tpl:l', safePage, templates.templates.length));
    keyboard.push([{ text: '返回首页', callbackData: 'home' }]);
    return callback
      ? this.edit(callback, text, { inlineKeyboard: keyboard })
      : this.replyEphemeral(chatId, text, { inlineKeyboard: keyboard });
  }

  private async tryTemplate(chatId: string, templateId: string) {
    const { template } = await getTemplateById(this.env, templateId);
    const publications = await listPublications(this.env, { limit: 200 });
    const publication = publications.publications.find((item) => item.templateId === templateId);
    const client = (publication?.clients[0] ?? 'mihomo') as TemplateClientId;
    if (!isTemplateClientSupported(client)) {
      return this.replyEphemeral(chatId, `模板「${escapeHtml(template.name)}」的输出客户端暂不支持试算。`);
    }
    const result = await previewTemplateById(this.env, templateId, { client });
    return this.replyEphemeral(
      chatId,
      [
        `<b>试算 · ${escapeHtml(template.name)}</b>`,
        '',
        `客户端：${escapeHtml(TEMPLATE_CLIENTS[client].label)}`,
        `规则：${result.report.stats.rules} 条${result.report.stats.skippedRules ? `（跳过 ${result.report.stats.skippedRules} 条）` : ''}`,
        `策略组：${result.report.stats.proxyGroups}`,
        `节点提供者：${result.report.stats.proxyProviders}`,
        `远程规则集：${result.report.stats.ruleProviders}`,
        `应用的模块：${result.report.stats.appliedModules.length}`,
        '',
        '只发送摘要，不发送完整配置正文与任何节点订阅地址。',
      ].join('\n'),
      { inlineKeyboard: [[{ text: '再试算一次', callbackData: `tpl:x:${templateId}` }]] },
    );
  }

  private async showSettings(chatId: string, user: TelegramUser, callback?: TelegramCallbackPayload) {
    const [preferences, userPreferences] = await Promise.all([
      this.repository.getNotificationPreferences(chatId),
      this.repository.getUserPreferences(user.telegramUserId),
    ]);
    const app = userPreferences.defaultAppId ? getApp(userPreferences.defaultAppId) : null;
    const template = userPreferences.defaultTemplateId
      ? (await listTemplates(this.env, { limit: 200 })).templates.find(
          (item) => item.id === userPreferences.defaultTemplateId,
        )
      : null;
    const mode =
      preferences.mode === 'immediate' ? '即时通知' : preferences.mode === 'digest' ? '每日汇总' : '关闭通知';
    const text = [
      '<b>⚙️ Bot 设置</b>',
      '',
      `同步失败通知：${preferences.syncFailed ? '开' : '关'}`,
      `同步完成通知：${preferences.syncCompleted ? '开' : '关'}`,
      `安全告警：${preferences.securityAlerts ? '开' : '关'}`,
      `机场流量提醒（80% / 95%）：${preferences.subscriptionTraffic ? '开' : '关'}`,
      `机场到期提醒（7 天 / 1 天）：${preferences.subscriptionExpiry ? '开' : '关'}`,
      `机场同步异常提醒：${preferences.subscriptionSync ? '开' : '关'}`,
      `新客户端拉取提醒：${preferences.newClient ? '开' : '关'}`,
      `通知方式：${mode}`,
      `汇总时间：${escapeHtml(preferences.digestTime)}（北京时间）`,
      `静音：${preferences.muted ? '开' : '关'}`,
      '',
      `默认应用：<b>${app ? escapeHtml(app.name) : '未选择'}</b>`,
      `默认模板：<b>${template ? escapeHtml(template.name) : '未选择'}</b>`,
      '',
      '默认应用用于发布中心筛选；默认模板用于 /route 域名测试。',
    ].join('\n');
    const keyboard: TelegramReplyMarkup['inlineKeyboard'] = [
      [
        { text: `同步失败 ${preferences.syncFailed ? '✅' : '⛔'}`, callbackData: 'st:f' },
        { text: `同步完成 ${preferences.syncCompleted ? '✅' : '⛔'}`, callbackData: 'st:c' },
      ],
      [
        { text: `安全告警 ${preferences.securityAlerts ? '✅' : '⛔'}`, callbackData: 'st:s' },
        { text: `通知方式：${mode}`, callbackData: 'st:m' },
      ],
      [
        { text: `流量提醒 ${preferences.subscriptionTraffic ? '✅' : '⛔'}`, callbackData: 'st:tf' },
        { text: `到期提醒 ${preferences.subscriptionExpiry ? '✅' : '⛔'}`, callbackData: 'st:te' },
        { text: `同步异常 ${preferences.subscriptionSync ? '✅' : '⛔'}`, callbackData: 'st:ty' },
        { text: `新客户端 ${preferences.newClient ? '✅' : '⛔'}`, callbackData: 'st:nc' },
      ],
      [
        { text: `静音：${preferences.muted ? '开' : '关'}`, callbackData: 'st:u' },
        { text: `汇总时间 ${preferences.digestTime}`, callbackData: 'st:d' },
      ],
      [
        { text: '选择默认应用', callbackData: 'st:a:0' },
        { text: '选择默认模板', callbackData: 'st:tp:0' },
      ],
      [{ text: '返回首页', callbackData: 'home' }],
    ];
    return callback
      ? this.edit(callback, text, { inlineKeyboard: keyboard })
      : this.replyEphemeral(chatId, text, { inlineKeyboard: keyboard });
  }

  private async showTemplateChooser(
    chatId: string,
    user: TelegramUser,
    page: number,
    callback?: TelegramCallbackPayload,
  ) {
    const [templates, preferences] = await Promise.all([
      listTemplates(this.env, { limit: 200 }),
      this.repository.getUserPreferences(user.telegramUserId),
    ]);
    const safePage = Math.max(
      0,
      Math.min(page, Math.max(0, Math.ceil(templates.templates.length / APP_PAGE_SIZE) - 1)),
    );
    const slice = templates.templates.slice(safePage * APP_PAGE_SIZE, safePage * APP_PAGE_SIZE + APP_PAGE_SIZE);
    const keyboard: TelegramReplyMarkup['inlineKeyboard'] = slice.map((template) => [
      {
        text: `${template.id === preferences.defaultTemplateId ? '● ' : ''}${template.name}`.slice(0, 40),
        callbackData: `st:st:${template.id}`,
      },
    ]);
    if (templates.templates.length > APP_PAGE_SIZE) keyboard.push(pager('st:tp', safePage, templates.templates.length));
    keyboard.push([{ text: '不绑定模板', callbackData: 'st:st:none' }]);
    keyboard.push([{ text: '返回设置', callbackData: 'st:v' }]);
    const text = `<b>选择默认模板</b>\n\n当前：<b>${preferences.defaultTemplateId ? escapeHtml(templates.templates.find((item) => item.id === preferences.defaultTemplateId)?.name ?? preferences.defaultTemplateId) : '未选择'}</b>\n/route 会用这个模板生成的配置做推演。`;
    return callback
      ? this.edit(callback, text, { inlineKeyboard: keyboard })
      : this.replyEphemeral(chatId, text, { inlineKeyboard: keyboard });
  }

  private async confirmSync(
    callback: TelegramCallbackPayload,
    user: TelegramUser,
    chatId: string,
    action: 'sync-all' | 'sync-failed',
  ) {
    const label = action === 'sync-all' ? '立即同步全部来源？' : '重试所有失败来源？';
    const nonce = await this.repository.createConfirmation({
      telegramUserId: user.telegramUserId,
      chatId,
      action: 'sync',
      targetId: action,
    });
    return this.edit(callback, `<b>${label}</b>\n\n同步会重新拉取上游规则并更新规则集，可能需要一些时间。`, {
      inlineKeyboard: [
        [{ text: '确认同步', callbackData: `cf:sy:${nonce}` }],
        [{ text: '取消', callbackData: 'sync:m' }],
      ],
    });
  }

  private async scheduleSync(user: TelegramUser, chatId: string, action: string, targetId?: string) {
    const limited = await this.repository.consumeRateLimit(`${user.telegramUserId}:${chatId}`, 'sync', 5);
    if (!limited.allowed) return this.replyEphemeral(chatId, '同步操作过于频繁，请稍后再试。');
    await this.repository.audit({
      telegramUserId: user.telegramUserId,
      chatId,
      action,
      targetType: targetId ? 'category' : 'all',
      targetId,
      result: 'started',
      summary: '同步任务已启动',
    });
    await this.replyEphemeral(chatId, '同步任务已启动。完成后会发送结果。');
    const task = (async () => {
      const started = Date.now();
      try {
        const results =
          action === 'sync-failed'
            ? await retryFailedSources(this.env)
            : action === 'sync-source' && targetId
              ? [await syncSourceById(this.env, targetId)]
              : await syncRuleSources(this.env, targetId);
        await this.replyEphemeral(
          chatId,
          `<b>同步${results.some((result) => !result.ok) ? '完成（部分失败）' : '完成'}</b>\n\n${escapeHtml(syncSummary(results))}\n\n耗时：${((Date.now() - started) / 1000).toFixed(1)} 秒`,
        );
        await this.repository.audit({
          telegramUserId: user.telegramUserId,
          chatId,
          action,
          targetId,
          result: results.every((result) => result.ok) ? 'success' : 'failure',
          summary: `${results.length} 个来源`,
        });
      } catch (cause) {
        const message = safeTaskError(cause);
        await this.replyEphemeral(chatId, `<b>同步失败</b>\n\n${escapeHtml(message)}`);
        await this.repository.audit({
          telegramUserId: user.telegramUserId,
          chatId,
          action,
          targetId,
          result: 'failure',
          summary: message,
        });
      }
    })();
    this.env.BACKGROUND_TASKS?.schedule(task);
    if (!this.env.BACKGROUND_TASKS) await task;
  }

  /**
   * Answering the callback and rendering the menu are independent, so the ack is
   * started right after authorization and awaited only when the handler is done: a
   * slow `answerCallbackQuery` no longer delays the read-only menu query that
   * follows it (design §12.1 / §13.7).
   *
   * The parallelism stops at the routing table:
   * - `precheckCallback` (rate limit, payload validation) runs *before* the ack, so a
   *   throttled or malformed tap owns exactly one `showAlert` answer instead of being
   *   answered twice, and it runs no business operation at all;
   * - inside `dispatchCallback`, one-time confirmations, writes and their audits stay
   *   sequential, so a pending ack can never let a second tap slip past the limiter or
   *   replay a confirmation.
   */
  private async handleCallback(callback: TelegramCallbackPayload, user: TelegramUser) {
    if (!(await this.precheckCallback(callback, user))) return;
    // A failed ack is cosmetic: Telegram only keeps the button spinner running, so the
    // error is swallowed. Failures of the main task still propagate to `handleUpdate`.
    // The explicit `await` keeps the Node/Worker request lifecycle closed — nothing is
    // left running in the background after this method returns.
    const acknowledged = this.client.answerCallbackQuery(callback.id).catch(() => undefined);
    try {
      await this.dispatchCallback(callback, user);
    } finally {
      await acknowledged;
    }
  }

  /**
   * Local, cheap and safety-relevant: rate limiting and payload validation happen
   * before any ack is sent, so the refusal is the only answer for that tap and no menu
   * or write is ever started for it.
   */
  private async precheckCallback(callback: TelegramCallbackPayload, user: TelegramUser) {
    const chatId = String(callback.message?.chat.id ?? callback.from.id);
    const limited = await this.repository.consumeRateLimit(
      `${user.telegramUserId}:${chatId}`,
      'callback',
      this.env.TELEGRAM!.rateLimitPerMinute,
    );
    if (!limited.allowed) {
      await this.client.answerCallbackQuery(callback.id, { text: '操作过于频繁', showAlert: true });
      return false;
    }
    const data = callback.data ?? '';
    if (!data || data.length > 64 || !/^[A-Za-z0-9:_-]+$/.test(data)) {
      await this.client.answerCallbackQuery(callback.id, { text: '无效操作', showAlert: true });
      return false;
    }
    return true;
  }

  private async dispatchCallback(callback: TelegramCallbackPayload, user: TelegramUser) {
    const chatId = String(callback.message?.chat.id ?? callback.from.id);
    const data = callback.data ?? '';
    if (data === 'noop') return;
    if (data === 'home') return this.showHome(chatId, user, callback);
    if (data === 'panel') return this.showPanel(chatId);
    if (data === 'sync:m') return this.showSyncMenu(chatId, user, callback);
    if (data === 'st:v') return this.showSettings(chatId, user, callback);
    if (data === 'st:f' || data === 'st:c' || data === 'st:s') {
      const preferences = await this.repository.getNotificationPreferences(chatId);
      const patch =
        data === 'st:f'
          ? { syncFailed: !preferences.syncFailed }
          : data === 'st:c'
            ? { syncCompleted: !preferences.syncCompleted }
            : { securityAlerts: !preferences.securityAlerts };
      await this.repository.saveNotificationPreferences(chatId, patch);
      await this.repository.audit({
        telegramUserId: user.telegramUserId,
        chatId,
        action: 'settings-notification',
        targetType: 'telegram',
        result: 'success',
        summary: Object.keys(patch)[0],
      });
      return this.showSettings(chatId, user, callback);
    }
    if (data === 'st:nc') {
      const preferences = await this.repository.getNotificationPreferences(chatId);
      const patch = { newClient: !preferences.newClient };
      await this.repository.saveNotificationPreferences(chatId, patch);
      await this.repository.audit({
        telegramUserId: user.telegramUserId,
        chatId,
        action: 'settings-notification',
        targetType: 'telegram',
        result: 'success',
        summary: 'newClient',
      });
      return this.showSettings(chatId, user, callback);
    }
    if (data === 'st:tf' || data === 'st:te' || data === 'st:ty') {
      const preferences = await this.repository.getNotificationPreferences(chatId);
      const patch =
        data === 'st:tf'
          ? { subscriptionTraffic: !preferences.subscriptionTraffic }
          : data === 'st:te'
            ? { subscriptionExpiry: !preferences.subscriptionExpiry }
            : { subscriptionSync: !preferences.subscriptionSync };
      await this.repository.saveNotificationPreferences(chatId, patch);
      await this.repository.audit({
        telegramUserId: user.telegramUserId,
        chatId,
        action: 'settings-notification',
        targetType: 'telegram',
        result: 'success',
        summary: Object.keys(patch)[0],
      });
      return this.showSettings(chatId, user, callback);
    }
    if (data === 'st:m') {
      const preferences = await this.repository.getNotificationPreferences(chatId);
      const mode = preferences.mode === 'immediate' ? 'digest' : preferences.mode === 'digest' ? 'off' : 'immediate';
      await this.repository.saveNotificationPreferences(chatId, { mode });
      await this.repository.audit({
        telegramUserId: user.telegramUserId,
        chatId,
        action: 'settings-notification-mode',
        targetType: 'telegram',
        result: 'success',
        summary: mode,
      });
      return this.showSettings(chatId, user, callback);
    }
    if (data === 'st:u') {
      const preferences = await this.repository.getNotificationPreferences(chatId);
      await this.repository.saveNotificationPreferences(chatId, { muted: !preferences.muted });
      await this.repository.audit({
        telegramUserId: user.telegramUserId,
        chatId,
        action: 'settings-mute',
        targetType: 'telegram',
        result: 'success',
        summary: preferences.muted ? 'off' : 'on',
      });
      return this.showSettings(chatId, user, callback);
    }
    if (data === 'st:d') {
      await this.repository.saveConversation(user.telegramUserId, chatId, 'settings-digest', {}, 300);
      return this.edit(
        callback,
        '<b>设置汇总时间</b>\n\n请发送 24 小时制时间，例如 <code>09:00</code>。\n发送 /cancel 取消。',
        { inlineKeyboard: [[{ text: '返回设置', callbackData: 'st:v' }]] },
      );
    }
    let match = data.match(/^st:a:(\d+)$/);
    if (match) return this.showAppChooser(chatId, user, Number(match[1]), 'st', callback);
    match = data.match(/^ln:a:(\d+)$/);
    if (match) return this.showAppChooser(chatId, user, Number(match[1]), 'ln', callback);
    match = data.match(/^(?:st|ln):sa:([A-Za-z0-9_-]+)$/);
    if (match) {
      const appId = match[1] === 'none' ? null : (getApp(match[1])?.id ?? null);
      await this.repository.saveUserPreferences(user.telegramUserId, { defaultAppId: appId });
      await this.repository.audit({
        telegramUserId: user.telegramUserId,
        chatId,
        action: 'settings-default-app',
        targetType: 'telegram',
        result: 'success',
        summary: appId ?? 'none',
      });
      return data.startsWith('ln:')
        ? this.showLinks(chatId, user, 0, callback)
        : this.showSettings(chatId, user, callback);
    }
    match = data.match(/^st:tp:(\d+)$/);
    if (match) return this.showTemplateChooser(chatId, user, Number(match[1]), callback);
    match = data.match(/^st:st:([A-Za-z0-9_-]+)$/);
    if (match) {
      const templateId = match[1] === 'none' ? null : match[1];
      await this.repository.saveUserPreferences(user.telegramUserId, { defaultTemplateId: templateId });
      await this.repository.audit({
        telegramUserId: user.telegramUserId,
        chatId,
        action: 'settings-default-template',
        targetType: 'telegram',
        result: 'success',
        summary: templateId ?? 'none',
      });
      return this.showSettings(chatId, user, callback);
    }
    match = data.match(/^ln:l:(\d+)$/);
    if (match) return this.showLinks(chatId, user, Number(match[1]), callback);
    match = data.match(/^ln:p:(\d+)$/);
    if (match) return this.showLinks(chatId, user, Number(match[1]), callback);
    match = data.match(/^ln:c:r:([A-Za-z0-9_-]+)$/);
    if (match) {
      const dataSet = await getRulesetsSummary(this.env);
      const category = dataSet.categories.find((item) => item.id === match![1]);
      if (!category) throw new Error('目标不存在');
      const link = await this.rulesetLink(category, await this.userApp(user));
      if (!link?.recommendedUrl)
        return this.replyEphemeral(chatId, '这个规则集当前没有可用链接，请检查 BASE_URL 与 RULE_TOKEN。');
      return this.showLinkCode(chatId, link.recommendedUrl, `${category.name} · 规则集链接`);
    }
    match = data.match(/^ln:q:r:([A-Za-z0-9_-]+)$/);
    if (match) {
      const dataSet = await getRulesetsSummary(this.env);
      const category = dataSet.categories.find((item) => item.id === match![1]);
      if (!category) throw new Error('目标不存在');
      const link = await this.rulesetLink(category, await this.userApp(user));
      if (!link?.recommendedUrl)
        return this.replyEphemeral(chatId, '这个规则集当前没有可用链接，请检查 BASE_URL 与 RULE_TOKEN。');
      return this.showLinkQr(chatId, link.recommendedUrl, `${category.name} · 规则集二维码`);
    }
    match = data.match(/^ln:(?:c|q):c:([A-Za-z0-9_-]+):([A-Za-z0-9_-]+)$/);
    if (match) {
      const publication = await this.publicationLink(match[1], match[2] as TemplateClientId);
      if (!publication?.url) return this.replyEphemeral(chatId, '这个发布当前没有可用链接，请检查访问方式与令牌。');
      return data.startsWith('ln:c:')
        ? this.showLinkCode(chatId, publication.url, `${publication.label} · 完整配置链接`)
        : this.showLinkQr(chatId, publication.url, `${publication.label} · 完整配置二维码`);
    }
    match = data.match(/^ap:l:(\d+)$/);
    if (match) return this.showAirports(chatId, user, Number(match[1]), callback);
    match = data.match(/^ap:s:([A-Za-z0-9_-]+):([A-Za-z0-9_-]+)$/);
    if (match) return this.confirmAirportSync(callback, user, match[1], match[2], chatId);
    match = data.match(/^tpl:l:(\d+)$/);
    if (match) return this.showTemplates(chatId, user, Number(match[1]), callback);
    match = data.match(/^tpl:x:([A-Za-z0-9_-]+)$/);
    if (match) return this.tryTemplate(chatId, match[1]);
    match = data.match(/^ra:c:([A-Za-z0-9_-]+)$/);
    if (match) return this.showAccessChooser(callback, match[1]);
    match = data.match(/^ra:s:([A-Za-z0-9_-]+):(public|private|blocked)$/);
    if (match) return this.confirmAccessChange(callback, user, match[1], match[2] as RulesetAccessState, chatId);
    match = data.match(/^cf:sy:([A-Za-z0-9_-]+)$/);
    if (match) {
      const target = await this.repository.consumeConfirmation(match[1], user.telegramUserId, chatId, 'sync');
      if (!target)
        return this.client.answerCallbackQuery(callback.id, {
          text: '操作已过期或已使用，请重新发起。',
          showAlert: true,
        });
      return this.scheduleSync(user, chatId, target);
    }
    match = data.match(/^cf:ra:([A-Za-z0-9_-]+)$/);
    if (match) {
      const target = await this.repository.consumeConfirmation(match[1], user.telegramUserId, chatId, 'ruleset-access');
      if (!target)
        return this.client.answerCallbackQuery(callback.id, {
          text: '操作已过期或已使用，请重新发起。',
          showAlert: true,
        });
      const [categoryId, state] = target.split(':') as [string, RulesetAccessState];
      const flags = accessStateToFlags(state);
      await updateCategory(this.env, categoryId, flags);
      await this.repository.audit({
        telegramUserId: user.telegramUserId,
        chatId,
        action: 'ruleset-access',
        targetType: 'category',
        targetId: categoryId,
        result: 'success',
        summary: state,
      });
      return this.showCategory(callback, categoryId, user);
    }
    match = data.match(/^cf:ap:([A-Za-z0-9_-]+)$/);
    if (match) {
      const target = await this.repository.consumeConfirmation(match[1], user.telegramUserId, chatId, 'sync-airport');
      if (!target)
        return this.client.answerCallbackQuery(callback.id, {
          text: '操作已过期或已使用，请重新发起。',
          showAlert: true,
        });
      const [publicationId, slotId] = target.split(':');
      return this.runAirportSync(user, chatId, publicationId, slotId);
    }
    if (/^(?:cat:[ts]:|rule:[td]:|sub:m:|src:[tsd]:)/.test(data)) {
      const keyboard = this.env.TELEGRAM!.miniAppUrl
        ? {
            inlineKeyboard: [
              [{ text: '打开规则面板', webAppUrl: `${this.env.TELEGRAM!.miniAppUrl}/admin?view=dashboard` }],
            ],
          }
        : undefined;
      return this.edit(callback, '这项维护操作已移至规则面板，请在面板中完成。', keyboard);
    }
    if (data === 'sync:a') return this.confirmSync(callback, user, chatId, 'sync-all');
    if (data === 'sync:f') return this.confirmSync(callback, user, chatId, 'sync-failed');
    if (data === 'rule:q') {
      await this.repository.saveConversation(user.telegramUserId, chatId, 'rule-search', {}, 300);
      return this.replyEphemeral(chatId, '请输入搜索内容；发送 /cancel 取消。');
    }
    match = data.match(/^cat:l:(\d+)$/);
    if (match) return this.showCategories(chatId, Number(match[1]), callback);
    match = data.match(/^cat:v:([A-Za-z0-9_-]+)$/);
    if (match) return this.showCategory(callback, match[1], user);
    match = data.match(/^cat:t:([A-Za-z0-9_-]+)$/);
    if (match) {
      const overview = await getRulesOverview(this.env, 0);
      const category = overview.categories.find((item) => item.id === match![1]);
      if (!category) throw new Error('目标不存在');
      await updateCategory(this.env, category.id, { enabled: category.enabled === false });
      await this.repository.audit({
        telegramUserId: user.telegramUserId,
        chatId,
        action: 'toggle-category',
        targetType: 'category',
        targetId: category.id,
        result: 'success',
        summary: category.enabled === false ? 'enabled' : 'disabled',
      });
      return this.showCategory(callback, category.id, user);
    }
    match = data.match(/^cat:s:([A-Za-z0-9_-]+)$/);
    if (match) return this.scheduleSync(user, chatId, 'sync-category', match[1]);
    match = data.match(/^rule:c:([A-Za-z0-9_-]+):(\d+)$/);
    if (match) return this.showCategoryRules(callback, match[1], Number(match[2]), user);
    match = data.match(/^rule:v:([A-Za-z0-9_-]+)$/);
    if (match) return this.showRule(callback, match[1], user);
    match = data.match(/^rule:t:([A-Za-z0-9_-]+)$/);
    if (match) {
      const rule = (await listRules(this.env, { limit: 0 })).find((item) => item.id === match![1]);
      if (!rule || rule.sourceId) throw new Error('目标不存在');
      await updateRule(this.env, rule.categoryId!, rule.id, { enabled: !rule.enabled });
      await this.repository.audit({
        telegramUserId: user.telegramUserId,
        chatId,
        action: 'toggle-rule',
        targetType: 'rule',
        targetId: rule.id,
        result: 'success',
        summary: rule.enabled ? 'disabled' : 'enabled',
      });
      return this.showRule(callback, rule.id, user);
    }
    match = data.match(/^rule:d:([A-Za-z0-9_-]+)$/);
    if (match) {
      const rule = (await listRules(this.env, { limit: 0 })).find((item) => item.id === match![1]);
      if (!rule || rule.sourceId) throw new Error('目标不存在');
      const nonce = await this.repository.createConfirmation({
        telegramUserId: user.telegramUserId,
        chatId,
        action: 'delete-rule',
        targetId: rule.id,
      });
      return this.edit(
        callback,
        `<b>确认删除自定义规则？</b>\n\n<code>${escapeHtml(rule.type)},${escapeHtml(rule.value)}</code>\n\n此操作无法撤销。`,
        {
          inlineKeyboard: [
            [
              { text: '确认删除', callbackData: `cf:rd:${nonce}` },
              { text: '取消', callbackData: `rule:v:${rule.id}` },
            ],
          ],
        },
      );
    }
    match = data.match(/^cf:rd:([A-Za-z0-9_-]+)$/);
    if (match) {
      const ruleId = await this.repository.consumeConfirmation(match[1], user.telegramUserId, chatId, 'delete-rule');
      if (!ruleId) return this.client.answerCallbackQuery(callback.id, { text: '操作已过期', showAlert: true });
      const rule = (await listRules(this.env, { limit: 0 })).find((item) => item.id === ruleId);
      if (!rule || rule.sourceId) throw new Error('目标不存在');
      await deleteRule(this.env, rule.categoryId!, rule.id);
      await this.repository.audit({
        telegramUserId: user.telegramUserId,
        chatId,
        action: 'delete-rule',
        targetType: 'rule',
        targetId: rule.id,
        result: 'success',
        summary: `${rule.type},${rule.value}`,
      });
      return this.edit(callback, '规则已删除。', {
        inlineKeyboard: [[{ text: '返回分类', callbackData: `cat:v:${rule.categoryId}` }]],
      });
    }
    match = data.match(/^sub:l:(\d+)$/);
    if (match) return this.showSubscriptions(chatId, Number(match[1]), callback);
    match = data.match(/^sub:v:([A-Za-z0-9_-]+)$/);
    if (match) return this.showSubscription(callback, match[1], user);
    match = data.match(/^sub:m:([A-Za-z0-9_-]+):([tpx])$/);
    if (match) {
      const target = `${match[1]}:${match[2]}`;
      const nonce = await this.repository.createConfirmation({
        telegramUserId: user.telegramUserId,
        chatId,
        action: 'subscription-policy',
        targetId: target,
      });
      return this.edit(
        callback,
        `<b>确认切换订阅策略？</b>\n\n目标策略：${match[2] === 't' ? '私密' : match[2] === 'p' ? '公开' : '禁用'}`,
        {
          inlineKeyboard: [
            [
              { text: '确认切换', callbackData: `cf:sp:${nonce}` },
              { text: '取消', callbackData: `sub:v:${match[1]}` },
            ],
          ],
        },
      );
    }
    match = data.match(/^cf:sp:([A-Za-z0-9_-]+)$/);
    if (match) {
      const target = await this.repository.consumeConfirmation(
        match[1],
        user.telegramUserId,
        chatId,
        'subscription-policy',
      );
      if (!target) return this.client.answerCallbackQuery(callback.id, { text: '操作已过期', showAlert: true });
      const [categoryId, mode] = target.split(':');
      await updateCategory(this.env, categoryId, { tokenLinksEnabled: mode === 't', publicLinksEnabled: mode === 'p' });
      await this.repository.audit({
        telegramUserId: user.telegramUserId,
        chatId,
        action: 'subscription-policy',
        targetType: 'category',
        targetId: categoryId,
        result: 'success',
        summary: mode,
      });
      return this.showSubscription(callback, categoryId, user);
    }
    match = data.match(/^src:l:(\d+)$/);
    if (match) return this.showSources(chatId, Number(match[1]), callback);
    match = data.match(/^src:c:([A-Za-z0-9_-]+):(\d+)$/);
    if (match) return this.showSources(chatId, Number(match[2]), callback, match[1]);
    match = data.match(/^src:v:([A-Za-z0-9_-]+)$/);
    if (match) return this.showSource(callback, match[1], user);
    match = data.match(/^src:t:([A-Za-z0-9_-]+)$/);
    if (match) {
      const source = await getSource(this.env, match[1]);
      if (!source) throw new Error('目标不存在');
      await toggleSource(this.env, source.id, !source.enabled);
      await this.repository.audit({
        telegramUserId: user.telegramUserId,
        chatId,
        action: 'toggle-source',
        targetType: 'source',
        targetId: source.id,
        result: 'success',
        summary: source.enabled ? 'disabled' : 'enabled',
      });
      return this.showSource(callback, source.id, user);
    }
    match = data.match(/^src:s:([A-Za-z0-9_-]+)$/);
    if (match) return this.scheduleSync(user, chatId, 'sync-source', match[1]);
    match = data.match(/^src:d:([A-Za-z0-9_-]+)$/);
    if (match) {
      const source = await getSource(this.env, match[1]);
      if (!source) throw new Error('目标不存在');
      const overview = await getRulesOverview(this.env, 0);
      const category = overview.categories.find((item) => item.id === source.categoryId);
      const nonce = await this.repository.createConfirmation({
        telegramUserId: user.telegramUserId,
        chatId,
        action: 'delete-source',
        targetId: source.id,
      });
      return this.edit(
        callback,
        `<b>即将删除上游来源</b>\n\n类型：${source.sourceType === 'url' ? 'Remote' : source.sourceType}\n名称：${escapeHtml(source.name)}\n分类：${escapeHtml(category?.name ?? '未知')}\n镜像规则：${source.lastCount ?? 0} 条\n\n删除后，该来源及其规则将从订阅中移除。`,
        {
          inlineKeyboard: [
            [
              { text: '确认删除', callbackData: `cf:sd:${nonce}` },
              { text: '取消', callbackData: `src:v:${source.id}` },
            ],
          ],
        },
      );
    }
    match = data.match(/^cf:sd:([A-Za-z0-9_-]+)$/);
    if (match) {
      const sourceId = await this.repository.consumeConfirmation(
        match[1],
        user.telegramUserId,
        chatId,
        'delete-source',
      );
      if (!sourceId) return this.client.answerCallbackQuery(callback.id, { text: '操作已过期', showAlert: true });
      const source = await deleteSource(this.env, sourceId);
      await this.repository.audit({
        telegramUserId: user.telegramUserId,
        chatId,
        action: 'delete-source',
        targetType: 'source',
        targetId: source.id,
        result: 'success',
        summary: source.name,
      });
      return this.edit(callback, '来源及其镜像规则已删除。', {
        inlineKeyboard: [[{ text: '返回来源列表', callbackData: `src:c:${source.categoryId}:0` }]],
      });
    }
    return this.client.answerCallbackQuery(callback.id, { text: '无效或已过期的操作', showAlert: true });
  }
}
