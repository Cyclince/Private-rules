import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { DatabasePort, DatabaseStatement } from '../../src/application/ports/database';
import { SqliteDatabaseAdapter } from '../../src/infrastructure/database/sqlite/adapter';
import { migrateSqliteDatabase } from '../../src/infrastructure/database/sqlite/migrations';
import { createApp } from '../../src/server/app';
import type { Env, SubscriptionCacheStore } from '../../src/types';
import { FakeTelegramClient } from '../helpers/fake-telegram-client';

class InMemoryCacheStore implements SubscriptionCacheStore {
  readonly entries = new Map<string, { status: number; headers: Array<[string, string]>; body: string }>();

  private keyOf(request: Request | string): string {
    return typeof request === 'string' ? request : request.url;
  }

  async match(request: Request | string): Promise<Response | undefined> {
    const hit = this.entries.get(this.keyOf(request));
    if (!hit) return undefined;
    return new Response(hit.body, { status: hit.status, headers: new Headers(hit.headers) });
  }

  async put(request: Request | string, response: Response): Promise<void> {
    const body = await response.text();
    const headers: Array<[string, string]> = [];
    response.headers.forEach((value, key) => headers.push([key, value]));
    this.entries.set(this.keyOf(request), { status: response.status, headers, body });
  }

  async delete(request: Request | string): Promise<boolean> {
    return this.entries.delete(this.keyOf(request));
  }
}

/** Fixed synthetic credentials: a leak is unmistakable in any response or DB dump. */
const SS_PASSWORD = 'SS_D2B_SECRET_PASSWORD_5A2';
const VLESS_UUID = 'd2b1c2d3-4a5b-4c6d-8e7f-1a2b3c4d5e6f';
const HY2_PASSWORD = 'HY2_D2B_SECRET_PASSWORD_8E1';

const SS_URI = `ss://aes-128-gcm:${SS_PASSWORD}@node.example:443`;
const VLESS_URI = `vless://${VLESS_UUID}@node.example:443?encryption=none&security=tls&sni=node.example`;
const HY2_URI = `hy2://${HY2_PASSWORD}@node.example:8443?insecure=0`;

const SS_NAME = 'd2b ss node';
const VLESS_NAME = 'd2b vless node';
const HY2_NAME = 'd2b hy2 node';

const AIRPORT_URL = 'https://airport.example.com/sub?token=AIRPORT_D2B_SECRET_4F7';

/** A rotated link: a failed edit must leave the stored ciphertext exactly as it was. */
const ROTATED_SS_PASSWORD = 'SS_D2B_ROTATED_SECRET_9K4';
const ROTATED_SS_URI = `ss://aes-128-gcm:${ROTATED_SS_PASSWORD}@node.example:8443`;

/** Two names that do not contain each other, so a stale compiled body is unmistakable. */
const ROUND_ONE_NAME = 'd2b atomic round one';
const ROUND_TWO_NAME = 'd2b atomic round two';

/** Raw share links: these exact strings must never reach a template body, an API payload or a config. */
const RAW_URIS = [SS_URI, VLESS_URI, HY2_URI];

/**
 * Everything an administrative payload must never carry. Node parameters (server host, cipher,
 * password) legitimately appear in the *compiled* config — that is the product — but never in a
 * management API response.
 */
const API_FORBIDDEN = [...RAW_URIS, SS_PASSWORD, VLESS_UUID, HY2_PASSWORD, 'node.example', 'aes-128-gcm', AIRPORT_URL];

type CustomNodeSummary = {
  id: string;
  name: string;
  protocol: string;
  enabled: boolean;
  referencedCount: number;
  createdAt: string;
  updatedAt: string;
};

type CustomNodeBindingPayload = {
  publicationId: string;
  slotId: string;
  kind: 'custom';
  count: number;
  nodeIds: string[];
  nodes: Array<{
    nodeId: string;
    name: string;
    protocol: string;
    enabled: boolean;
    maskedUri: string;
  }>;
};

type PublicationPayload = {
  id: string;
  slug: string;
  access: string;
  updatedAt: string;
  slots: Array<{ id: string; name: string }>;
  bindings: Array<{ slotId: string; maskedUrl: string }>;
  customBindings: CustomNodeBindingPayload[];
};

type BindingRow = {
  publication_id: string;
  slot_id: string;
  node_id: string;
  position: number;
};

describe('D2b custom node slot bindings over the real API', () => {
  let directory: string;
  let database: SqliteDatabaseAdapter;
  let env: Env;
  let adminCookie = '';
  const app = createApp();

  beforeEach(async () => {
    directory = await mkdtemp(join(tmpdir(), 'private-rules-d2b-int-'));
    database = new SqliteDatabaseAdapter(join(directory, 'integration.db'));
    await migrateSqliteDatabase(database);
    env = {
      DB: database,
      ASSETS: { fetch: async () => new Response('<html></html>') },
      ADMIN_PASSWORD: 'admin-password',
      SESSION_SECRET: '0123456789abcdef0123456789abcdef',
      RULE_TOKEN: 'pub-secret-token',
      BASE_URL: 'https://rules.example.com',
      RUNTIME: 'cloudflare',
      SUBSCRIPTION_CACHE: new InMemoryCacheStore(),
      TELEGRAM_CLIENT: new FakeTelegramClient(),
      TELEGRAM: {
        enabled: true,
        botToken: '999888:test-bot-token',
        webhookSecret: 'tg-webhook-secret',
        webhookUrl: 'https://rules.example.com/api/telegram/webhook',
        miniAppUrl: 'https://rules.example.com',
        userId: '2026',
        notificationChatId: '2026',
        updateMaxAgeSeconds: 300,
        sessionTtlSeconds: 1800,
        sessionMaxLifetimeSeconds: 604800,
        rateLimitPerMinute: 30,
        syncNotificationEnabled: false,
        production: false,
      },
    };

    const login = await app.request(
      '/api/auth/login',
      {
        method: 'POST',
        headers: { 'content-type': 'application/json', origin: 'https://rules.example.com' },
        body: JSON.stringify({ password: 'admin-password' }),
      },
      env,
    );
    expect(login.status).toBe(200);
    adminCookie = login.headers.get('set-cookie')!.split(';')[0];
  });

  afterEach(async () => {
    database.close();
    await rm(directory, { recursive: true, force: true });
  });

  const adminRequest = (path: string, init: RequestInit = {}) => {
    const method = (init.method ?? 'GET').toUpperCase();
    const needsCsrf = !['GET', 'HEAD', 'OPTIONS'].includes(method);
    return app.request(
      path,
      {
        ...init,
        headers: {
          ...(needsCsrf ? { origin: 'https://rules.example.com', 'content-type': 'application/json' } : {}),
          cookie: adminCookie,
          ...(init.headers ?? {}),
        },
      },
      env,
    );
  };

  /** Administrative payloads: no share link, no credential, no node endpoint - and no airport token. */
  const expectNoSecretApi = (text: string) => {
    for (const secret of API_FORBIDDEN) {
      expect(text).not.toContain(secret);
    }
  };

  /** Compiled output: a structured config, never a share link or a subscription scheme. */
  const expectNoShareLink = (text: string) => {
    for (const uri of RAW_URIS) {
      expect(text).not.toContain(uri);
    }
    for (const scheme of ['ss://', 'vless://', 'hy2://', 'hysteria2://']) {
      expect(text).not.toContain(scheme);
    }
  };

  const createNodes = async (): Promise<CustomNodeSummary[]> => {
    const seeds = [
      { name: SS_NAME, uri: SS_URI, protocol: 'ss' },
      { name: VLESS_NAME, uri: VLESS_URI, protocol: 'vless' },
      { name: HY2_NAME, uri: HY2_URI, protocol: 'hysteria2' },
    ];
    const nodes: CustomNodeSummary[] = [];
    for (const seed of seeds) {
      const res = await adminRequest('/api/custom-nodes', {
        method: 'POST',
        body: JSON.stringify({ name: seed.name, uri: seed.uri }),
      });
      expect(res.status).toBe(201);
      const text = await res.text();
      expectNoSecretApi(text);
      const { node } = JSON.parse(text) as { node: CustomNodeSummary };
      expect(node.name).toBe(seed.name);
      expect(node.protocol).toBe(seed.protocol);
      expect(node.enabled).toBe(true);
      expect(node.referencedCount).toBe(0);
      nodes.push(node);
    }
    return nodes;
  };

  const createTemplate = async (): Promise<string> => {
    const res = await adminRequest('/api/templates', {
      method: 'POST',
      body: JSON.stringify({ name: 'd2b binding template', starterTier: 'less' }),
    });
    expect(res.status).toBe(201);
    const text = await res.text();
    expectNoSecretApi(text);
    const { template } = JSON.parse(text) as { template: { id: string } };
    expect(typeof template.id).toBe('string');
    return template.id;
  };

  const createPublication = async (
    templateId: string,
    clients: string[],
    access: string,
    slug = 'd2b-pub',
  ): Promise<PublicationPayload> => {
    const res = await adminRequest('/api/publications', {
      method: 'POST',
      body: JSON.stringify({ slug, templateId, clients, access }),
    });
    expect(res.status).toBe(201);
    const text = await res.text();
    expectNoSecretApi(text);
    const { publication } = JSON.parse(text) as { publication: PublicationPayload };
    // The starter tier ships exactly one fixed slot to bind against.
    expect(publication.slots.length).toBeGreaterThan(0);
    expect(publication.bindings).toEqual([]);
    expect(publication.customBindings).toEqual([]);
    return publication;
  };

  const bindCustomNodes = (publicationId: string, slotId: string, nodeIds: string[]) =>
    adminRequest(`/api/publications/${publicationId}/slots/${slotId}/custom-nodes`, {
      method: 'PUT',
      body: JSON.stringify({ nodeIds }),
    });

  const getPublication = async (publicationId: string): Promise<PublicationPayload> => {
    const res = await adminRequest(`/api/publications/${publicationId}`);
    expect(res.status).toBe(200);
    const text = await res.text();
    expectNoSecretApi(text);
    const { publication } = JSON.parse(text) as { publication: PublicationPayload };
    return publication;
  };

  const fetchDelivery = (slug: string, file: string) =>
    app.request(`/t/pub-secret-token/${slug}/${file}`, { headers: { 'user-agent': 'd2b-test/1.0' } }, env);

  const bindingRows = (publicationId: string) =>
    database.native
      .prepare(
        'SELECT publication_id, slot_id, node_id, position FROM custom_node_bindings WHERE publication_id = ? ORDER BY slot_id, position',
      )
      .all(publicationId) as unknown as BindingRow[];

  const publicationUpdatedAt = (publicationId: string) =>
    (
      database.native.prepare('SELECT updated_at FROM publications WHERE id = ?').get(publicationId) as
        { updated_at: string } | undefined
    )?.updated_at ?? '';

  /** Stored state of one node, read straight from SQLite (ciphertext included). */
  const storedNode = (nodeId: string) =>
    database.native
      .prepare('SELECT name, protocol, enabled, uri_enc, updated_at FROM custom_nodes WHERE id = ?')
      .get(nodeId) as unknown as {
      name: string;
      protocol: string;
      enabled: number;
      uri_enc: string;
      updated_at: string;
    };

  /**
   * Wraps the real DatabasePort so that statements containing `sqlFragment` fail.
   * `executeInBatch` is forwarded too: it is the hook the SQLite adapter drives
   * inside its transaction, so the injected failure exercises the adapter's real
   * rollback instead of a fake transaction.
   */
  const withFailingStatement = (port: DatabasePort, sqlFragment: string): DatabasePort => {
    const wrap = (statement: DatabaseStatement, sql: string): DatabaseStatement => {
      const guarded: DatabaseStatement & { executeInBatch?: () => unknown } = {
        bind: (...values: unknown[]) => wrap(statement.bind(...values), sql),
        all: <T = Record<string, unknown>>() => statement.all<T>(),
        first: <T = Record<string, unknown>>() => statement.first<T>(),
        run: <T = unknown>() => statement.run<T>(),
        executeInBatch: () => {
          if (sql.includes(sqlFragment)) {
            throw new Error('injected failure');
          }
          return (statement as unknown as { executeInBatch?: () => unknown }).executeInBatch?.();
        },
      };
      const raw = statement.raw;
      if (raw) {
        guarded.raw = <T = unknown[]>() => raw.call(statement) as unknown as Promise<T[]>;
      }
      return guarded;
    };
    return {
      prepare: (sql: string) => wrap(port.prepare(sql), sql),
      batch: <T = unknown>(statements: DatabaseStatement[]) => port.batch<T>(statements),
      ping: () => port.ping(),
    };
  };

  it('binds ss / vless / hysteria2 nodes to a fixed slot and delivers real mihomo and sing-box output', async () => {
    const nodes = await createNodes();
    const nodeIds = nodes.map((node) => node.id);
    const templateId = await createTemplate();
    const publication = await createPublication(templateId, ['mihomo', 'sing-box'], 'token');
    const slotId = publication.slots[0].id;
    const before = publicationUpdatedAt(publication.id);

    // A duplicate id is de-duplicated and the first-occurrence order defines the compiled order.
    const res = await bindCustomNodes(publication.id, slotId, [nodeIds[0], nodeIds[1], nodeIds[2], nodeIds[0]]);
    expect(res.status).toBe(200);
    const text = await res.text();
    expectNoSecretApi(text);
    const { binding } = JSON.parse(text) as { binding: CustomNodeBindingPayload };
    expect(binding.kind).toBe('custom');
    expect(binding.publicationId).toBe(publication.id);
    expect(binding.slotId).toBe(slotId);
    expect(binding.count).toBe(3);
    expect(binding.nodeIds).toEqual(nodeIds);
    expect(binding.nodes.map((node) => node.name)).toEqual([SS_NAME, VLESS_NAME, HY2_NAME]);
    expect(binding.nodes.map((node) => node.protocol)).toEqual(['ss', 'vless', 'hysteria2']);
    expect(binding.nodes.map((node) => node.enabled)).toEqual([true, true, true]);
    // Only a protocol placeholder leaves the server: never the share link or any node parameter.
    expect(binding.nodes.map((node) => node.maskedUri)).toEqual(['ss://***', 'vless://***', 'hysteria2://***']);
    expect(Object.keys(binding.nodes[0]).sort()).toEqual(['enabled', 'maskedUri', 'name', 'nodeId', 'protocol']);

    // Persistence: stable position order, and the publication stamp moved in the same write.
    const rows = bindingRows(publication.id);
    expect(rows.map((row) => row.node_id)).toEqual(nodeIds);
    expect(rows.map((row) => row.position)).toEqual([0, 1, 2]);
    for (const row of rows) {
      expect(row.publication_id).toBe(publication.id);
      expect(row.slot_id).toBe(slotId);
    }
    expect(publicationUpdatedAt(publication.id)).not.toBe(before);

    // Every referenced node now reports a reference count of exactly 1.
    const list = await adminRequest('/api/custom-nodes');
    expect(list.status).toBe(200);
    const listText = await list.text();
    expectNoSecretApi(listText);
    const { nodes: listed } = JSON.parse(listText) as { nodes: CustomNodeSummary[] };
    expect(listed).toHaveLength(3);
    for (const node of listed) {
      expect(node.referencedCount).toBe(1);
      expect(Object.keys(node).sort()).toEqual([
        'createdAt',
        'enabled',
        'id',
        'name',
        'protocol',
        'referencedCount',
        'updatedAt',
      ]);
    }

    // The template body itself never stores a node URI: only ids are persisted.
    const templateRes = await adminRequest(`/api/templates/${templateId}`);
    expect(templateRes.status).toBe(200);
    expectNoSecretApi(await templateRes.text());

    // Publication detail exposes the binding as metadata only.
    const detail = await getPublication(publication.id);
    expect(detail.customBindings).toHaveLength(1);
    expect(detail.customBindings[0].slotId).toBe(slotId);
    expect(detail.customBindings[0].count).toBe(3);
    expect(detail.bindings).toEqual([]);

    // A-class (mihomo): the three nodes are delivered as inline proxies, not as a subscription URL.
    const mihomo = await fetchDelivery(publication.slug, 'mihomo.yaml');
    expect(mihomo.status).toBe(200);
    const yaml = await mihomo.text();
    expectNoShareLink(yaml);
    expect(yaml).toContain('type: inline');
    for (const name of [SS_NAME, VLESS_NAME, HY2_NAME]) {
      expect(yaml).toContain(name);
    }
    // The decrypted node parameters survive the mapping, otherwise the config would be useless...
    expect(yaml).toContain('node.example');
    expect(yaml).toContain('aes-128-gcm');
    expect(yaml).not.toContain('airport.example.com');

    // B-class (sing-box): reuses the parsed-node snapshot delivery and never contacts upstream.
    const singbox = await fetchDelivery(publication.slug, 'singbox.json');
    expect(singbox.status).toBe(200);
    expect(singbox.headers.get('x-node-snapshot-status')).toBe('fresh');
    const singboxText = await singbox.text();
    expectNoShareLink(singboxText);
    const config = JSON.parse(singboxText) as { outbounds: Array<Record<string, unknown>> };
    expect(Array.isArray(config.outbounds)).toBe(true);
    // direct + the three custom nodes, plus any template outbounds.
    expect(config.outbounds.length).toBeGreaterThanOrEqual(4);
    expect(singboxText).toContain('node.example');
    expect(singboxText).not.toContain('airport.example.com');
  });

  it('reports an explicit diagnostic for C-class clients instead of pretending the slot is empty', async () => {
    const nodes = await createNodes();
    const templateId = await createTemplate();
    const publication = await createPublication(templateId, ['mihomo', 'loon'], 'token');
    const slotId = publication.slots[0].id;

    const res = await bindCustomNodes(publication.id, slotId, [nodes[0].id]);
    expect(res.status).toBe(200);

    const loon = await fetchDelivery(publication.slug, 'loon.conf');
    expect(loon.status).toBe(409);
    const text = await loon.text();
    expectNoSecretApi(text);
    const body = JSON.parse(text) as { ok: boolean; code: string; error: string };
    expect(body.ok).toBe(false);
    expect(body.code).toBe('CONFLICT');
    expect(body.error).toContain('暂不支持输出自定义节点');
    expect(body.error).toContain('Loon');

    // The A-class file of the very same publication still works: the diagnostic is per client.
    const mihomo = await fetchDelivery(publication.slug, 'mihomo.yaml');
    expect(mihomo.status).toBe(200);
    expect(await mihomo.text()).toContain(SS_NAME);
  });

  it('blocks deleting a referenced node, allows disabling it, and never falls back to an airport subscription', async () => {
    const nodes = await createNodes();
    const templateId = await createTemplate();
    const publication = await createPublication(templateId, ['mihomo'], 'token');
    const slotId = publication.slots[0].id;

    const bound = await bindCustomNodes(
      publication.id,
      slotId,
      nodes.map((node) => node.id),
    );
    expect(bound.status).toBe(200);

    // Deleting a referenced node is a conflict carrying the reference count.
    const removal = await adminRequest(`/api/custom-nodes/${nodes[2].id}`, { method: 'DELETE' });
    expect(removal.status).toBe(409);
    const removalText = await removal.text();
    expectNoSecretApi(removalText);
    const removalBody = JSON.parse(removalText) as {
      ok: boolean;
      code: string;
      error: string;
      details?: { referencedCount?: number };
    };
    expect(removalBody.code).toBe('CONFLICT');
    expect(removalBody.error).toContain(HY2_NAME);
    expect(removalBody.error).toContain('仍被 1 个发布槽位引用');
    expect(removalBody.details?.referencedCount).toBe(1);

    // Disabling is allowed; the compiled output then skips exactly that node.
    const disableOne = await adminRequest(`/api/custom-nodes/${nodes[2].id}`, {
      method: 'PATCH',
      body: JSON.stringify({ enabled: false }),
    });
    expect(disableOne.status).toBe(200);
    expectNoSecretApi(await disableOne.text());

    const detailAfterDisable = await getPublication(publication.id);
    const disabledNode = detailAfterDisable.customBindings[0].nodes.find((node) => node.nodeId === nodes[2].id);
    expect(disabledNode?.enabled).toBe(false);

    const partial = await fetchDelivery(publication.slug, 'mihomo.yaml');
    expect(partial.status).toBe(200);
    const partialYaml = await partial.text();
    expectNoShareLink(partialYaml);
    expect(partialYaml).toContain(SS_NAME);
    expect(partialYaml).toContain(VLESS_NAME);
    expect(partialYaml).not.toContain(HY2_NAME);
    // Nothing was silently replaced by an airport provider.
    expect(partialYaml).not.toContain('airport.example.com');

    // With every node disabled the slot is explicitly unbound: a placeholder provider, never a fallback.
    for (const node of [nodes[0], nodes[1]]) {
      const off = await adminRequest(`/api/custom-nodes/${node.id}`, {
        method: 'PATCH',
        body: JSON.stringify({ enabled: false }),
      });
      expect(off.status).toBe(200);
    }
    const empty = await fetchDelivery(publication.slug, 'mihomo.yaml');
    expect(empty.status).toBe(200);
    const emptyYaml = await empty.text();
    expect(emptyYaml).toContain('example.invalid');
    expect(emptyYaml).not.toContain('airport.example.com');
    for (const name of [SS_NAME, VLESS_NAME, HY2_NAME]) {
      expect(emptyYaml).not.toContain(name);
    }
    // The references themselves are still stored: disabling never deletes a binding.
    expect(bindingRows(publication.id)).toHaveLength(3);
  });

  it('rejects public access and invalid node ids without persisting anything', async () => {
    const nodes = await createNodes();
    const templateId = await createTemplate();

    // A brand new public publication may not bind custom nodes at all.
    const publicPublication = await createPublication(templateId, ['mihomo'], 'public', 'd2b-public');
    const publicSlotId = publicPublication.slots[0].id;
    const rejected = await bindCustomNodes(publicPublication.id, publicSlotId, [nodes[0].id]);
    expect(rejected.status).toBe(400);
    const rejectedBody = JSON.parse(await rejected.text()) as { code: string; error: string };
    expect(rejectedBody.code).toBe('VALIDATION_FAILED');
    expect(rejectedBody.error).toContain('公开访问（public）的发布禁止绑定自定义节点');
    expect(bindingRows(publicPublication.id)).toEqual([]);

    // A token publication that already owns custom nodes may not switch to public either.
    const tokenPublication = await createPublication(templateId, ['mihomo'], 'token', 'd2b-token');
    const tokenSlotId = tokenPublication.slots[0].id;
    expect((await bindCustomNodes(tokenPublication.id, tokenSlotId, [nodes[0].id])).status).toBe(200);
    const toPublic = await adminRequest(`/api/publications/${tokenPublication.id}`, {
      method: 'PATCH',
      body: JSON.stringify({ access: 'public' }),
    });
    expect(toPublic.status).toBe(400);
    const toPublicBody = JSON.parse(await toPublic.text()) as { code: string; error: string };
    expect(toPublicBody.code).toBe('VALIDATION_FAILED');
    expect(toPublicBody.error).toContain('该发布已绑定自定义节点');
    expect((await getPublication(tokenPublication.id)).access).toBe('token');

    // Every validation failure leaves the stored references untouched.
    const unknownNode = await bindCustomNodes(tokenPublication.id, tokenSlotId, ['cnode_missing_d2b']);
    expect(unknownNode.status).toBe(400);
    expect((JSON.parse(await unknownNode.text()) as { error: string }).error).toContain('不存在');

    const unknownSlot = await bindCustomNodes(tokenPublication.id, 'slot_missing_d2b', [nodes[0].id]);
    expect(unknownSlot.status).toBe(400);
    expect((JSON.parse(await unknownSlot.text()) as { error: string }).error).toBe(
      '模板中不存在节点槽位 slot_missing_d2b。',
    );

    const emptySelection = await bindCustomNodes(tokenPublication.id, tokenSlotId, []);
    expect(emptySelection.status).toBe(400);
    expect((JSON.parse(await emptySelection.text()) as { code: string }).code).toBe('VALIDATION_FAILED');

    const tooMany = await bindCustomNodes(
      tokenPublication.id,
      tokenSlotId,
      Array.from({ length: 101 }, (_unused, index) => `cnode_${index}`),
    );
    expect(tooMany.status).toBe(400);
    expect((JSON.parse(await tooMany.text()) as { code: string }).code).toBe('VALIDATION_FAILED');

    const unknownPublication = await bindCustomNodes('pub_missing_d2b', tokenSlotId, [nodes[0].id]);
    expect(unknownPublication.status).toBe(404);
    expect((JSON.parse(await unknownPublication.text()) as { code: string }).code).toBe('PUBLICATION_NOT_FOUND');

    // Only the single successful write is persisted.
    const rows = bindingRows(tokenPublication.id);
    expect(rows.map((row) => row.node_id)).toEqual([nodes[0].id]);
    expect(bindingRows(publicPublication.id)).toEqual([]);
  });

  it('keeps every slot single-kind and invalidates the cached delivery on each rebind', async () => {
    const nodes = await createNodes();
    const templateId = await createTemplate();
    const publication = await createPublication(templateId, ['mihomo'], 'token');
    const slotId = publication.slots[0].id;

    const first = await bindCustomNodes(
      publication.id,
      slotId,
      nodes.map((node) => node.id),
    );
    expect(first.status).toBe(200);
    const full = await fetchDelivery(publication.slug, 'mihomo.yaml');
    expect(full.status).toBe(200);
    const fullYaml = await full.text();
    for (const name of [SS_NAME, VLESS_NAME, HY2_NAME]) {
      expect(fullYaml).toContain(name);
    }

    // Rebinding drops the cached delivery: the removed nodes disappear from the next output.
    const second = await bindCustomNodes(publication.id, slotId, [nodes[0].id]);
    expect(second.status).toBe(200);
    const trimmed = await fetchDelivery(publication.slug, 'mihomo.yaml');
    expect(trimmed.status).toBe(200);
    const trimmedYaml = await trimmed.text();
    expect(trimmedYaml).toContain(SS_NAME);
    expect(trimmedYaml).not.toContain(VLESS_NAME);
    expect(trimmedYaml).not.toContain(HY2_NAME);
    expect(bindingRows(publication.id).map((row) => row.node_id)).toEqual([nodes[0].id]);

    // An airport binding on the same slot takes ownership and clears the custom references.
    const airport = await adminRequest(`/api/publications/${publication.id}/slots/${slotId}`, {
      method: 'PUT',
      body: JSON.stringify({ subscriptionUrl: AIRPORT_URL }),
    });
    expect(airport.status).toBe(200);
    const airportText = await airport.text();
    expect(airportText).not.toContain(AIRPORT_URL);
    const airportBody = JSON.parse(airportText) as { binding: Record<string, unknown> };
    expect(airportBody.binding).toBeTruthy();
    // The write response only carries the masked address, never the subscription token.
    expect(JSON.stringify(airportBody.binding)).not.toContain('AIRPORT_D2B_SECRET_4F7');

    expect(bindingRows(publication.id)).toEqual([]);
    const detail = await getPublication(publication.id);
    expect(detail.customBindings).toEqual([]);
    expect(detail.bindings).toHaveLength(1);
    expect(detail.bindings[0].slotId).toBe(slotId);

    const airportDelivery = await fetchDelivery(publication.slug, 'mihomo.yaml');
    expect(airportDelivery.status).toBe(200);
    const airportYaml = await airportDelivery.text();
    expect(airportYaml).toContain('airport.example.com');
    expect(airportYaml).not.toContain(SS_NAME);

    // Binding custom nodes again takes the slot back and clears the airport binding.
    const rebind = await bindCustomNodes(publication.id, slotId, [nodes[1].id]);
    expect(rebind.status).toBe(200);
    const reclaim = await getPublication(publication.id);
    expect(reclaim.bindings).toEqual([]);
    expect(reclaim.customBindings).toHaveLength(1);
    expect(reclaim.customBindings[0].nodeIds).toEqual([nodes[1].id]);
    const reclaimed = await fetchDelivery(publication.slug, 'mihomo.yaml');
    expect(reclaimed.status).toBe(200);
    const reclaimedYaml = await reclaimed.text();
    expect(reclaimedYaml).toContain(VLESS_NAME);
    expect(reclaimedYaml).not.toContain(SS_NAME);
    expect(reclaimedYaml).not.toContain('airport.example.com');

    // Deleting the custom references empties the slot again.
    const cleared = await adminRequest(`/api/publications/${publication.id}/slots/${slotId}/custom-nodes`, {
      method: 'DELETE',
    });
    expect(cleared.status).toBe(200);
    expect(JSON.parse(await cleared.text())).toEqual({
      deleted: true,
      publicationId: publication.id,
      slotId,
    });
    expect(bindingRows(publication.id)).toEqual([]);
    expect((await getPublication(publication.id)).customBindings).toEqual([]);
  });

  it('rolls the whole node edit back when the referencing publication cannot be stamped', async () => {
    const nodes = await createNodes();
    const templateId = await createTemplate();
    const publication = await createPublication(templateId, ['mihomo'], 'token');
    const slotId = publication.slots[0].id;
    expect((await bindCustomNodes(publication.id, slotId, [nodes[0].id])).status).toBe(200);

    const nodeBefore = storedNode(nodes[0].id);
    const fingerprintBefore = publicationUpdatedAt(publication.id);

    // Name, link and enable flag change in one request: all three columns plus the
    // publication fingerprint must commit together or not at all.
    env.DB = withFailingStatement(database, 'UPDATE publications');
    let status = 0;
    try {
      const res = await adminRequest(`/api/custom-nodes/${nodes[0].id}`, {
        method: 'PATCH',
        body: JSON.stringify({ name: ROUND_ONE_NAME, uri: ROTATED_SS_URI, enabled: false }),
      });
      status = res.status;
    } catch {
      status = 500;
    } finally {
      env.DB = database;
    }
    expect(status).toBeGreaterThanOrEqual(500);

    // Nothing of the half-applied edit survives: name, ciphertext, enable flag and
    // both timestamps are exactly what the binding wrote.
    expect(storedNode(nodes[0].id)).toEqual(nodeBefore);
    expect(publicationUpdatedAt(publication.id)).toBe(fingerprintBefore);

    // The API and the compiled output still describe the old, enabled node.
    const detail = await getPublication(publication.id);
    expect(detail.updatedAt).toBe(fingerprintBefore);
    expect(detail.customBindings[0].nodes[0].name).toBe(SS_NAME);
    expect(detail.customBindings[0].nodes[0].enabled).toBe(true);

    const mihomo = await fetchDelivery(publication.slug, 'mihomo.yaml');
    expect(mihomo.status).toBe(200);
    const yaml = await mihomo.text();
    expect(yaml).toContain(SS_NAME);
    expect(yaml).not.toContain(ROUND_ONE_NAME);
    expectNoShareLink(yaml);
    // The rolled-back link's credential never reaches the compiled output.
    expect(yaml).not.toContain(ROTATED_SS_PASSWORD);

    // A retry without the injected fault edits normally: the rollback left no lock or half row behind.
    const retried = await adminRequest(`/api/custom-nodes/${nodes[0].id}`, {
      method: 'PATCH',
      body: JSON.stringify({ name: ROUND_TWO_NAME }),
    });
    expect(retried.status).toBe(200);
    expectNoSecretApi(await retried.text());
    const retriedNode = storedNode(nodes[0].id);
    expect(retriedNode.name).toBe(ROUND_TWO_NAME);
    expect(retriedNode.uri_enc).toBe(nodeBefore.uri_enc);
    expect(retriedNode.enabled).toBe(1);
    expect(publicationUpdatedAt(publication.id) > fingerprintBefore).toBe(true);
  });

  it('keeps the publication fingerprint strictly increasing for two edits inside the same millisecond', async () => {
    const nodes = await createNodes();
    const templateId = await createTemplate();
    const publication = await createPublication(templateId, ['mihomo'], 'token');
    const slotId = publication.slots[0].id;
    expect((await bindCustomNodes(publication.id, slotId, [nodes[0].id])).status).toBe(200);
    const seeded = await fetchDelivery(publication.slug, 'mihomo.yaml');
    expect(seeded.status).toBe(200);
    expect(await seeded.text()).toContain(SS_NAME);

    // Only the wall clock is frozen: both edits report the very same `now()`, which
    // is exactly the case where a plain timestamp would leave the cached body keyed
    // to an unchanged fingerprint.
    const frozen = new Date();
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(frozen);
    try {
      const first = await adminRequest(`/api/custom-nodes/${nodes[0].id}`, {
        method: 'PATCH',
        body: JSON.stringify({ name: ROUND_ONE_NAME }),
      });
      expect(first.status).toBe(200);
      const firstStamp = publicationUpdatedAt(publication.id);

      const firstDelivery = await fetchDelivery(publication.slug, 'mihomo.yaml');
      expect(firstDelivery.status).toBe(200);
      const firstYaml = await firstDelivery.text();
      expect(firstYaml).toContain(ROUND_ONE_NAME);
      expect(firstYaml).not.toContain(SS_NAME);
      expectNoShareLink(firstYaml);

      const second = await adminRequest(`/api/custom-nodes/${nodes[0].id}`, {
        method: 'PATCH',
        body: JSON.stringify({ name: ROUND_TWO_NAME }),
      });
      expect(second.status).toBe(200);
      const secondStamp = publicationUpdatedAt(publication.id);

      // Same millisecond, yet the fingerprint moved forward by at least 1 ms.
      expect(Date.parse(secondStamp)).toBeGreaterThan(Date.parse(firstStamp));
      expect(Date.parse(secondStamp) - Date.parse(firstStamp)).toBeGreaterThanOrEqual(1);
      expect(Date.parse(secondStamp)).toBeGreaterThanOrEqual(frozen.getTime());

      // The next delivery is compiled from the newest node, never from the body of
      // the previous millisecond-identical edit - and still leaks no share link.
      const secondDelivery = await fetchDelivery(publication.slug, 'mihomo.yaml');
      expect(secondDelivery.status).toBe(200);
      const secondYaml = await secondDelivery.text();
      expect(secondYaml).toContain(ROUND_TWO_NAME);
      expect(secondYaml).not.toContain(ROUND_ONE_NAME);
      expect(secondYaml).not.toContain(SS_NAME);
      expectNoShareLink(secondYaml);
      expect((await getPublication(publication.id)).updatedAt).toBe(secondStamp);

      // The node row itself moved with the same two edits: one binding, still enabled.
      const stored = storedNode(nodes[0].id);
      expect(stored.name).toBe(ROUND_TWO_NAME);
      expect(stored.enabled).toBe(1);
      expect(stored.uri_enc).not.toContain(SS_PASSWORD);
      expect(bindingRows(publication.id).map((row) => row.node_id)).toEqual([nodes[0].id]);
    } finally {
      vi.useRealTimers();
    }
  });
});
