# Private Rules 1.1.0-beta.4 升级与回退指南

本指南适用于把已有的 Private Rules 升级到 **`1.1.0-beta.4`**，覆盖三种部署方式：

- Docker Compose（Node.js + SQLite）
- 直接运行 Node.js（`pnpm start`，SQLite）
- Cloudflare Workers + D1

> 本指南里的 `1.1.0-beta.4` 镜像标签 / git tag 以**实际发布结果**为准；如果还查不到该标签，说明发布流水线尚未产出它，请继续用 `:beta`，不要用 `:latest`（它仍指向 `1.0.7`）。

来源版本可以是 `1.1.0-beta.1` / `beta.2` / `beta.3`，也可以是 `1.0.0`–`1.0.7`。从 1.0.x 直接升上来的通用背景（`.bak-1.0.x`、1.0.x 备份兼容性等）见 [1.0.x → 1.1.0 升级指南](./upgrade-1.1.0.md)，本指南只讲 beta.4 相关部分。本版改了什么见 [beta.4 更新说明](./release-notes-1.1.0-beta.4.md)。

---

## 先看这三条

1. **beta.3 → beta.4 不会自动生成备份文件。** 自动的 `.bak-1.0.x` 只在「从 1.0.x 库升级」时生成（`src/data/migrate.ts` 的 `onBeforeLegacyUpgrade` 只在那条分支上调用）。从 beta.3 升上来请先自己备份数据库（下文有命令）。
2. **迁移是单向前进的**：只会补表、补列、写数据，没有「向下」脚本。回退要靠在升级前保存的备份恢复数据库。
3. **旧地址不用改**：`/rules/:file`、`/sub/:token/:file`、`/p/:slug/:file`、`/t/:token/:slug/:file` 全部不变。

---

## 一、升级前：把备份做实

三选一或都做，建议至少做前两项。

### 1. 后台导出 JSON 备份（最简单，推荐都做）

登录后台 → **设置 → 备份与恢复 → 导出配置备份**：

- 想连历史快照一起带走，勾上「包含历史快照」（默认不勾；「标记保留」和被发布引用的历史总会包含）。
- 下载到的文件名是 `private-rules-backup-YYYY-MM-DD-HHmm.json`。
- 这个备份**不含**机场流量缓存、拉取统计和节点订阅地址，这些本来就不属于配置。

### 2. 备份数据库本体（回退时最可靠）

**Docker Compose**（先确认卷名，通常是 `<项目目录名>_private-rules-data`）：

```bash
docker compose stop private-rules
docker volume ls | grep private-rules

# 把数据库连同 -wal / -shm 一起复制到当前目录
docker run --rm \
  -v private-rules_private-rules-data:/app/data \
  -v "$PWD":/backup \
  alpine sh -c 'cp -a /app/data/private-rules.db* /backup/ 2>/dev/null || true; ls -l /backup'
```

复制出来的文件请改名带日期（例如 `private-rules.db.bak-beta3`），避免和程序自动生成的 `.bak-1.0.x` 混淆。

**直接运行 Node.js**：先停进程，再把数据库文件和它的 `-wal` / `-shm` 一起复制走：

```bash
# 假设 DATABASE_PATH=/srv/private-rules/data/private-rules.db
systemctl stop private-rules      # 或 Ctrl+C 停掉前台进程
cp -a /srv/private-rules/data/private-rules.db* /srv/private-rules/backup-beta3/
```

运行中直接 `cp` 一个正在写的 SQLite 文件可能拿到不一致的副本，所以要先停进程。

**Cloudflare Workers + D1**：D1 无法复制文件，只能导出 SQL：

```bash
pnpm exec wrangler d1 export private-rules-db --remote --output=./backup-beta3.sql
```

> 如果你的 `wrangler.toml` 改过 `database_name`，把 `private-rules-db` 换成实际名称。确认文件非空再继续。

### 3. 记下当前的版本号

```bash
curl -s https://<你的域名>/health
```

把返回里的 `version`（应为 `1.1.0-beta.3`）记下来，回退时要靠它确认版本。

---

## 二、升级会执行什么

beta.4 新增三个数据库迁移，都是「只追加、可重入」：已经执行过的会跳过（记录在 `_schema_migrations` 表），重复执行没有副作用。

| 迁移                            | 内容                                                                       |
| ------------------------------- | -------------------------------------------------------------------------- |
| `0004_blocks_and_snapshots.sql` | 节点池、内置改动、历史快照三张表；旧版本记录转成历史；发布加固定的历史字段 |
| `0005_subscription_usage.sql`   | 机场流量 / 到期缓存与提醒台账（不存订阅地址）；三个通知开关                |
| `0006_pull_stats.sql`           | 按天 / 按链接 / 按客户端类型的拉取计数（不存 IP、UA、令牌）；一个通知开关  |

`0004` 执行后还会跑一次应用层的一次性任务：把每个模板内联的节点池登记成可复用对象（与内置池相同的转成引用，其余按内容去重后建池），内联结果照旧保留，每个受影响的模板记一条「升级」历史。**模板输出不变**；这个任务对已经有节点池引用的模板会直接跳过，所以重复执行也安全。

迁移执行时机：

- **Docker / Node**：进程启动时自动执行（`src/runtimes/node.ts`）。
- **Cloudflare Workers + D1**：部署后第一次 HTTP 请求或 Cron 触发时自动执行（`src/runtimes/worker.ts` 的 `ensureDatabaseMigrated`）。

---

## 三、Docker Compose 升级步骤

1. **只在 `docker-compose.yml` 改 `image` 这一行**（其他内容都不用动）：

   ```yaml
   image: cyclince/private-rules:1.1.0-beta.4
   # 或者跟随测试通道：cyclince/private-rules:beta
   ```

   `:latest` 仍指向 `1.0.7`，不要为了升级改成 `:latest`。

2. **拉取并重建**（不要加 `-v`，否则会删掉数据卷）：

   ```bash
   docker compose pull
   docker compose up -d
   ```

3. **看日志与健康状态**：

   ```bash
   docker compose ps
   docker compose logs --tail=100 private-rules
   curl -s http://127.0.0.1:5173/health
   ```

   期望：`"ok": true`、`"database": "ok"`，`version` 与镜像标签对应的版本一致（beta.4 的版本号在打包时随 `package.json` 更新；如果这里显示的仍是 `1.1.0-beta.3`，说明镜像没换成功，先别继续）。

4. **打开后台抽查**：

   - 概览：8 张卡片是否都在（我的发布、机场订阅健康、节点分布、规则集规模、模板、待处理、快速开始、拉取动态）。
   - 配置模板 → 节点池：出现内置池列表和「我的改动」。
   - 任选一个模板 → 历史：能看到按时间排的记录，包含一条 reason 为「升级」的条目。
   - 发布中心：旧链接都在，复制出来的地址与升级前一致。
   - 客户端：随便找一个已配置的客户端刷新一次订阅，确认能正常下载（规则类型过滤会让部分客户端的文件变短，这是本版有意的变化）。

5. **没有手动设置 `SESSION_SECRET` 时**，首次启动仍会打印「已自动生成加密密钥，备份时请连同数据目录一起备份」之类的提示，照旧即可。

---

## 四、直接运行 Node.js 升级步骤

1. **停进程**（按你实际的托管方式）：

   ```bash
   systemctl stop private-rules
   ```

2. **备份数据库**（见上文「备份数据库本体」）。

3. **更新代码并构建**：

   ```bash
   cd /path/to/private-rules
   git fetch --tags
   git checkout v1.1.0-beta.4        # 或对应的发布分支/提交（tag 在发布后才有）
   pnpm install --frozen-lockfile
   pnpm build
   ```

4. **可选：先手动跑一次迁移再启动**（想在启动前看到迁移结果时用，需要设置 `DATABASE_PATH`）：

   ```bash
   DATABASE_PATH=/srv/private-rules/data/private-rules.db pnpm db:migrate:node
   ```

   输出会是 `[db:migrate:node] applied 0004_blocks_and_snapshots.sql, …` 或 `already up to date`。即使跳过这一步，启动时也会自动迁移。

5. **启动并验证**：

   ```bash
   systemctl start private-rules
   curl -s http://127.0.0.1:5173/health
   ```

   检查项与 Docker 的第 4 步相同。

---

## 五、Cloudflare Workers + D1 升级步骤

### 1. 导出 D1 备份（必做）

```bash
pnpm exec wrangler d1 export private-rules-db --remote --output=./backup-beta3.sql
```

### 2. 部署新版本

- **Workers Builds（Fork 自动部署）**：把仓库同步到目标分支或 Tag，等自动构建部署完成（构建 `pnpm build`，部署 `pnpm deploy`）。
- **本地 Wrangler 部署**：

  ```bash
  pnpm install --frozen-lockfile
  pnpm build
  pnpm deploy
  ```

环境变量与 Secrets 不需要改动；`SESSION_SECRET` 留空时继续用数据库里已持久化的那一个。

### 3. 触发迁移并验证

- 部署后打开一次站点（第一次请求会触发迁移），或手动执行：

  ```bash
  pnpm db:migrate:remote
  ```

- 访问 `https://<你的域名>/health`，确认 `"ok": true`、`"database": "ok"`、版本号正确。
- 登录 `/admin`，按 Docker 第 4 步的清单抽查。D1 上的一次性节点池任务与 Node 走同一套逻辑。

---

## 六、回退

> 回退前请先在副本上演练。beta.4 的表结构是「只加不减」，旧版本代码通常能忽略新增的表和列，但这不是已经验证过的结论（见更新说明里的「待演练确认」）。

### A. 回退到 `1.1.0-beta.3`

1. **停服务**，然后用第一节备份的数据库副本覆盖回去（Docker 用数据卷里的文件；Node 用 `DATABASE_PATH` 指向的文件；D1 用 `wrangler d1 execute --file=./backup-beta3.sql` 导入到一个干净库后切换绑定）。

   Docker 恢复示例：

   ```bash
   docker compose stop private-rules
   docker run --rm \
     -v private-rules_private-rules-data:/app/data \
     -v "$PWD":/backup \
     alpine sh -c 'cp /backup/private-rules.db.bak-beta3 /app/data/private-rules.db && rm -f /app/data/private-rules.db-wal /app/data/private-rules.db-shm'
   ```

2. **把镜像标签改回 `cyclince/private-rules:1.1.0-beta.3`**，`docker compose pull && docker compose up -d`；Workers 在 Dashboard → Deployments 里 Rollback，或本地切回 tag 后 `pnpm build && pnpm deploy`。
3. `curl /health` 确认版本回到 `1.1.0-beta.3`，登录后台确认规则、模板、发布都正常。

**回退后哪些数据还在、哪些被忽略**（按代码与迁移的实际情况；数据不会因为回退被删除）：

| 数据                               | 回退到 beta.3 后                                                             |
| ---------------------------------- | ---------------------------------------------------------------------------- |
| 规则、规则集、来源、设置           | 都在，正常读写                                                               |
| 模板内容与输出                     | 都在，输出一致（模板同时写入了内联节点池，beta.3 只读内联部分）              |
| 节点池列表、内置「我的改动」、历史 | 不显示（表还在，再升级回来还能看到）                                         |
| beta.4 期间保存的模板「版本」      | beta.3 的版本列表里看不到（beta.4 不再写 `template_versions`，该表只读保留） |
| beta.4 里固定到历史快照的发布      | 会变成跟随最新模板（beta.3 只认旧的 `pinned_version`）                       |
| 机场流量 / 到期、拉取统计          | 不显示（表还在，再升级回来继续累积；这两类数据本来也不进备份）               |
| 新增的表和列                       | 保留。「beta.3 直接在 beta.4 的库上跑」是否完全无副作用，**待演练确认**      |

### B. 回退到 `1.0.7`

1. 停服务，恢复升级到 1.1.0 之前的数据库：用当时的 `.bak-1.0.x`、或者升级前备份的 1.0.x 数据库文件 / `backup-1.0.x.sql`。
2. 镜像标签改回 `cyclince/private-rules:1.0.7`（`:latest` 也指向它）。
3. 如果手里只有 JSON 备份：必须用**升级前导出的 1.0.x 备份**，1.1 导出的备份不能导入 1.0.7。

直接从 beta.4 退到 1.0.7 的表现（不做数据库恢复、只换代码）**待演练确认**，请在一份副本上试过再用。

---

## 七、环境变量（沿用现有说明，无需改动）

beta.4 没有新增必填环境变量，也没有改名。下面这些保持原样即可：

| 环境变量                     | 默认值                                 | 说明                                                                                                                                                                                                                          |
| ---------------------------- | -------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `SESSION_SECRET`             | 留空时自动生成并持久化                 | 会话签名与节点订阅 AES-256-GCM 加密密钥。手动设置时生产环境至少 **32 个字符**（推荐 `openssl rand -hex 32`）。**设置或更换该值会让现有登录失效，已保存的节点订阅也需要重新填写**；留空时备份请连同数据目录（或 D1）一起备份。 |
| `LOG_LEVEL`                  | `info`                                 | `debug` / `info` / `warn` / `error`                                                                                                                                                                                           |
| `SCHEDULER_ENABLED`          | `true`                                 | Node / Docker 是否启用内置定时同步与会话清理                                                                                                                                                                                  |
| `SCHEDULER_INTERVAL_SECONDS` | `60`                                   | 定时任务轮询间隔（秒，`1`–`86400`）                                                                                                                                                                                           |
| `TELEGRAM_WEBHOOK_SECRET`    | 留空时自动生成并持久化                 | 自定义 Telegram Webhook 校验密钥                                                                                                                                                                                              |
| `DATABASE_PATH`              | `/app/data/private-rules.db`           | Node / Docker 的 SQLite 路径                                                                                                                                                                                                  |
| `HOST` / `PORT`              | `0.0.0.0` / `5173`                     | 监听地址与端口                                                                                                                                                                                                                |
| `TRUST_PROXY`                | `true`（Compose）/ `false`（直接运行） | 仅在可信反向代理后设为 `true`                                                                                                                                                                                                 |

---

## 八、升级后常见问题

**Q：日志里没有出现 `.bak-1.0.x`，是不是没备份？**
A：那是 1.0.x 升级专用的自动备份。从 beta.3 升上来不会生成，属于正常；请用第一节里你自己做的备份。

**Q：概览里机场卡片的流量条和到期日不见了？**
A：这两项只在机场返回 `subscription-userinfo` 响应头时显示（上传、下载、总量、到期）。机场不提供就没有，不是升级故障；同步一次机场订阅后会重新读取。

**Q：发布中心每条链接下面的「最后拉取」一直显示「还没有拉取记录」？**
A：拉取统计从本版才开始记，而且只算成功拉取（200 / 304）；客户端下次定时更新后才会出现。计数保留 30 天。

**Q：规则集文件比 beta.3 小了一截？**
A：本版按客户端能力过滤了不支持的规则类型（例如 Shadowrocket、Loon、Quantumult X、sing-box 不再收到 `PROCESS-NAME`）。这是有意的变化，详情见更新说明「有意的行为变化」第 1 条；规则集详情页会列出「订阅输出中被跳过」。

**Q：恢复备份后流量 / 拉取统计没了？**
A：这两类数据不在备份里（备份只含设置、规则、卡片、模板、发布、节点池、内置改动和可选的历史快照）。恢复后等下一次同步和客户端拉取即可重新累积。

**Q：Node 启动时报迁移失败？**
A：先看日志里的迁移名和 SQL 错误。数据库已备份的前提下，可以重试启动（迁移可重入）；仍失败请把日志贴到 issue 里，不要直接删库。
