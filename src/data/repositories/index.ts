import type { DatabasePort } from '../../application/ports/database';
import { createDrizzle, type AppDatabase } from '../db';
import { ApiKeysRepository } from './api-keys';
import { BuiltinEditsRepository } from './builtin-edits';
import { CardsRepository } from './cards';
import { CatalogRepository } from './catalog';
import { CustomNodeBindingsRepository } from './custom-node-bindings';
import { CustomNodesRepository } from './custom-nodes';
import { IconPacksRepository } from './icon-packs';
import { NodeBindingsRepository } from './node-bindings';
import { NodePoolsRepository } from './node-pools';
import { NodeSnapshotsRepository } from './node-snapshots';
import { PublicationsRepository } from './publications';
import { PullStatsRepository } from './pull-stats';
import { RateLimitsRepository } from './rate-limits';
import { RemoteRulesetCacheRepository } from './remote-ruleset-cache';
import { RulesRepository } from './rules';
import { RuleSetsRepository } from './rulesets';
import { SessionsRepository } from './sessions';
import { SettingsRepository } from './settings';
import { SnapshotsRepository } from './snapshots';
import { SourcesRepository } from './sources';
import { SubscriptionUsageRepository } from './subscription-usage';
import { TemplatesRepository } from './templates';

export type Repositories = {
  db: AppDatabase;
  rulesets: RuleSetsRepository;
  rules: RulesRepository;
  sources: SourcesRepository;
  settings: SettingsRepository;
  sessions: SessionsRepository;
  apiKeys: ApiKeysRepository;
  rateLimits: RateLimitsRepository;
  iconPacks: IconPacksRepository;
  remoteRulesetCache: RemoteRulesetCacheRepository;
  catalog: CatalogRepository;
  cards: CardsRepository;
  templates: TemplatesRepository;
  snapshots: SnapshotsRepository;
  publications: PublicationsRepository;
  nodePools: NodePoolsRepository;
  customNodes: CustomNodesRepository;
  customNodeBindings: CustomNodeBindingsRepository;
  builtinEdits: BuiltinEditsRepository;
  nodeBindings: NodeBindingsRepository;
  nodeSnapshots: NodeSnapshotsRepository;
  subscriptionUsage: SubscriptionUsageRepository;
  pullStats: PullStatsRepository;
};

export function createRepositories(database: DatabasePort): Repositories {
  const db = createDrizzle(database);
  return {
    db,
    rulesets: new RuleSetsRepository(db),
    rules: new RulesRepository(db, database),
    sources: new SourcesRepository(db, database),
    settings: new SettingsRepository(db),
    sessions: new SessionsRepository(db, database),
    apiKeys: new ApiKeysRepository(db),
    rateLimits: new RateLimitsRepository(db),
    iconPacks: new IconPacksRepository(db),
    remoteRulesetCache: new RemoteRulesetCacheRepository(db),
    catalog: new CatalogRepository(db, database),
    cards: new CardsRepository(db),
    templates: new TemplatesRepository(db, database),
    snapshots: new SnapshotsRepository(db, database),
    publications: new PublicationsRepository(db, database),
    nodePools: new NodePoolsRepository(db, database),
    customNodes: new CustomNodesRepository(db, database),
    customNodeBindings: new CustomNodeBindingsRepository(db, database),
    builtinEdits: new BuiltinEditsRepository(db, database),
    nodeBindings: new NodeBindingsRepository(db, database),
    nodeSnapshots: new NodeSnapshotsRepository(db, database),
    subscriptionUsage: new SubscriptionUsageRepository(db, database),
    pullStats: new PullStatsRepository(database),
  };
}

export * from './api-keys';
export * from './builtin-edits';
export * from './cards';
export * from './catalog';
export * from './custom-node-bindings';
export * from './custom-nodes';
export * from './icon-packs';
export * from './node-bindings';
export * from './node-pools';
export * from './node-snapshots';
export * from './publications';
export * from './pull-stats';
export * from './rate-limits';
export * from './remote-ruleset-cache';
export * from './rules';
export * from './rulesets';
export * from './sessions';
export * from './settings';
export * from './snapshots';
export * from './sources';
export * from './subscription-usage';
export * from './templates';
