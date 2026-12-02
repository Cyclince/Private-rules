import type { CatalogCategory } from '../../shared/schemas/card';
import type { NodePool } from '../../shared/schemas/template';
import { getRegionDefinition } from '../nodes/regions';
import { recognizeGroupEmoji } from './icons-emoji';

/**
 * Default emoji prefixes keyed by built-in policy group ID (`emojiPrefix === true` mode).
 * Used when the template-level naming style switch is enabled (`r3 §1.3 / E9`).
 */
export const BUILTIN_CARD_EMOJI_MAP: Readonly<Record<string, string>> = {
  'proxy-select': '🚀',
  'auto-select': '⚡',
  'direct-select': '🎯',
  'reject-select': '🚫',
  'final-fallback': '🐟',
  'ai-services': '✨',
  'ai-cn': '🧠',
  openai: '🤖',
  claude: '🧠',
  gemini: '✨',
  copilot: '🧑‍💻',
  grok: '🤖',
  perplexity: '🔎',
  messaging: '💬',
  telegram: '✈️',
  discord: '💬',
  whatsapp: '💚',
  line: '💬',
  zoom: '📹',
  'social-media': '📣',
  twitter: '𝕏',
  'facebook-instagram': '📷',
  reddit: '👽',
  tiktok: '🎵',
  'foreign-media': '🌍',
  emby: '🎞️',
  youtube: '▶️',
  netflix: '🎬',
  'disney-plus': '🏰',
  'hbo-max': '🎬',
  'prime-video': '📺',
  'apple-tvplus': '📺',
  twitch: '🟣',
  bahamut: '📺',
  tvb: '📺',
  'bilibili-hkmt': '📺',
  spotify: '🎵',
  'apple-music': '🎵',
  'gaming-platforms': '🕹️',
  'gaming-download': '⬇️',
  steam: '🎮',
  epic: '🎮',
  playstation: '🎮',
  xbox: '🎮',
  nintendo: '🎮',
  'developer-services': '💻',
  containers: '🐳',
  github: '🐙',
  gitlab: '🦊',
  'docker-hub': '🐳',
  npm: '📦',
  huggingface: '🤗',
  scholar: '🎓',
  'google-scholar': '🎓',
  'foreign-netdisk': '☁️',
  onedrive: '☁️',
  dropbox: '📦',
  notion: '📝',
  apple: '🍎',
  icloud: '☁️',
  'apple-push': '🔔',
  microsoft: '🪟',
  google: '🔍',
  'google-fcm': '🔔',
  ecommerce: '🛒',
  cryptocurrency: '🪙',
  paypal: '💳',
  stripe: '💳',
  binance: '🪙',
  amazon: '📦',
  ebay: '🛒',
  'ad-block': '🛡️',
  'tracker-block': '🕵️',
  'lan-direct': '🏠',
  'domestic-direct': '🇨🇳',
  'domestic-cdn': '⚡',
  'custom-direct': '🧭',
  speedtest: '⏱️',
  'pt-tracker': '🧲',
  'non-standard-ports': '🔌',
  iptv: '📺',
  'foreign-domain-fallback': '🌍',
  'gfw-proxy': '🌐',
  'proxy-ip': '🧭',
  'module-privacy-tracker-block': '🕵️',
  'module-block-encrypted-dns': '🚫',
  'module-disable-quic': '🛑',
  'module-game-download-direct': '🎮',
  'module-apple-push-direct': '🍎',
  'module-domestic-apps-direct': '📱',
  'module-tunnel-direct': '🔗',
  'module-bt-direct': '🧲',
  'module-dns-leak-final': '🔒',
};

const BUILTIN_POOL_EMOJI_MAP: Readonly<Record<string, string>> = {
  'pool-all-auto': '⚡',
  'pool-all-manual': '🖐',
  'pool-trait-low-rate': '🏷️',
  'pool-trait-residential': '🏠',
  'pool-trait-dedicated': '🚄',
  'pool-trait-gaming': '🎮',
  'pool-stability-fallback': '🔁',
  'pool-stability-load-balance': '⚖️',
};

const LEADING_EMOJI_PREFIX_RE =
  /^(?:[\u{1F1E6}-\u{1F1FF}]{2}|[\u{1F300}-\u{1FAFF}]|[\u2600-\u27BF]|𝕏|\u23F1)(?:\uFE0F|\u200D[\u{1F300}-\u{1FAFF}])*\s*/u;

export function hasLeadingEmojiPrefix(name: string): boolean {
  return LEADING_EMOJI_PREFIX_RE.test(name.trim());
}

/** Strips any leading emoji glyph (or flag pair / `𝕏`) and its following separator whitespace. */
export function stripLeadingEmojiPrefix(name: string): string {
  const trimmed = name.trim();
  const stripped = trimmed.replace(LEADING_EMOJI_PREFIX_RE, '').trim();
  return stripped.length > 0 ? stripped : trimmed;
}

export function resolveBuiltinCardEmoji(
  cardId: string,
  name?: string,
  _icon?: string,
  category?: CatalogCategory,
): string | undefined {
  return BUILTIN_CARD_EMOJI_MAP[cardId] ?? recognizeGroupEmoji({ name: name ?? cardId, category }).emoji;
}

export function resolvePoolEmoji(pool: Pick<NodePool, 'id' | 'kind' | 'region' | 'name' | 'icon'>): string | undefined {
  const byId = BUILTIN_POOL_EMOJI_MAP[pool.id];
  if (byId) return byId;
  if (pool.kind === 'region' && pool.region) {
    return getRegionDefinition(pool.region)?.flag ?? '🌐';
  }
  if (pool.kind === 'provider') return '🛫';
  if (pool.kind === 'all') return '🌐';
  if (pool.kind === 'stability') return '🔁';
  if (pool.icon && hasLeadingEmojiPrefix(pool.icon)) return pool.icon.trim();
  return recognizeGroupEmoji({ name: pool.name, region: pool.region }).emoji;
}

/**
 * Formats a card's compiled group display name according to `body.emojiPrefix`:
 *  - `undefined`: returns `name` untouched (beta.3 backward compatibility)
 *  - `false`: strips leading emoji prefixes on built-in & module policy cards (preserves manual overrides)
 *  - `true`: prepends canonical emoji prefix when not already present
 */
export function formatCardDisplayName(
  cardId: string,
  name: string,
  emojiPrefix?: boolean,
  opts?: { hasNameOverride?: boolean; icon?: string; category?: CatalogCategory; rawEmoji?: string },
): string {
  if (emojiPrefix === undefined) {
    return name;
  }
  if (!emojiPrefix) {
    if (opts?.hasNameOverride) {
      return name;
    }
    const stripped = stripLeadingEmojiPrefix(name);
    if (stripped !== name.trim()) {
      return stripped;
    }
    const trimmedRaw = opts?.rawEmoji?.trim();
    if (trimmedRaw) {
      const trimmedName = name.trim();
      if (trimmedName.startsWith(trimmedRaw)) {
        const rest = trimmedName.slice(trimmedRaw.length).trim();
        if (rest.length > 0) {
          return rest;
        }
      }
    }
    return stripped;
  }
  if (hasLeadingEmojiPrefix(name)) {
    return name;
  }
  const trimmedRaw = opts?.rawEmoji?.trim();
  if (trimmedRaw) {
    if (name.trim().startsWith(trimmedRaw)) {
      return name;
    }
    return `${trimmedRaw} ${name}`;
  }
  const emoji = resolveBuiltinCardEmoji(cardId, name, opts?.icon, opts?.category);
  return emoji ? `${emoji} ${name}` : name;
}

/**
 * Formats a built-in/template node pool's compiled group display name according to `body.emojiPrefix`:
 *  - `undefined`: returns `pool.name` untouched (beta.3 backward compatibility)
 *  - `false`: strips leading emoji/flag prefixes (`🇭🇰 香港节点` -> `香港节点`)
 *  - `true`: prepends pool/flag emoji prefix when not already present
 */
export function formatPoolDisplayName(
  pool: Pick<NodePool, 'id' | 'kind' | 'region' | 'name' | 'icon'>,
  emojiPrefix?: boolean,
): string {
  if (emojiPrefix === undefined) {
    return pool.name;
  }
  if (!emojiPrefix) {
    return stripLeadingEmojiPrefix(pool.name);
  }
  if (hasLeadingEmojiPrefix(pool.name)) {
    return pool.name;
  }
  const emoji = resolvePoolEmoji(pool);
  return emoji ? `${emoji} ${pool.name}` : pool.name;
}

/** Formats the `perProviderMode` all-nodes group name (`🌐 全部节点` vs `全部节点`). */
export function formatAllNodesGroupName(emojiPrefix?: boolean): string {
  return emojiPrefix === false ? '全部节点' : '🌐 全部节点';
}
