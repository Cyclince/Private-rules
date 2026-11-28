import type { GroupHealthCheck, GroupType } from '../../shared/schemas/card';
import type { NodePool, NodeSlot } from '../../shared/schemas/template';
import { extractEmojiFromName } from './icons';
import { DEFAULT_HEALTH_CHECK } from './model';

export type BuildProviderPoolsOptions = {
  type?: GroupType;
  test?: GroupHealthCheck;
  hidden?: boolean;
};

/**
 * Dynamically generates per-airport (`kind: 'provider'`) pools from template slots
 * at runtime instead of keeping static airport entries (design §3.2).
 */
export function buildProviderPools(slots: readonly NodeSlot[], options?: BuildProviderPoolsOptions): NodePool[] {
  return slots.map((slot): NodePool => {
    const emoji = extractEmojiFromName(slot.name);
    const name = emoji ? slot.name : `🛫 ${slot.name}`;
    const test = options?.test ?? slot.healthCheck ?? DEFAULT_HEALTH_CHECK;
    return {
      id: `pool-provider-${slot.id}`,
      name,
      icon: emoji ?? '🛫',
      sources: [slot.id],
      kind: 'provider',
      type: options?.type ?? 'url-test',
      test: { ...test },
      hidden: options?.hidden ?? true,
    };
  });
}
