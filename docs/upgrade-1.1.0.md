# Private Rules 1.0.x → 1.1.0 升级指南

本指南适用于从 **1.0.0–1.0.7** 升级至 **1.1.0** 系列的 Docker Compose 与 Cloudflare Workers 部署。下方命令以目前已发布的 `1.1.0-beta.3` 为例。

升级后可继续使用原规则集订阅地址（`/rules/:file`、`/sub/:token/:file`）。切换镜像标签前，请先保存配置备份与完整数据库副本。各公测版的输出差异见对应版本说明。

> ### `1.1.0-beta.4` 候选版
>
> beta.4 尚未发布，当前 `:beta` 仍指向 beta.3。发布后从 beta.3 升级前，请自行保存 JSON 和完整数据库备份。后续 beta 升级不会生成此前 1.0.x 升级用的 `.bak-1.0.x`。
>
> 候选版增加节点池与历史快照、机场流量与到期缓存、拉取统计三组迁移。旧 10 种规则类型逐格式化器沿用 1.0.7 的行为，新增 5 种类型按客户端的输出格式处理。完整步骤与回退限制见 [beta.4 升级与回退指南](./upgrade-1.1.0-beta.4.md)。

> ### 从 `1.1.0-beta.2` 升级到 `1.1.0-beta.3`
>
> - **升级方式不变，只改镜像标签**：Docker 用户把 `image` 改为 `cyclince/private-rules:1.1.0-beta.3`（或 `:beta`）后重新拉取启动，Cloudflare Workers 用户重新构建部署即可；已有规则、订阅、模板和加密节点订阅都会保留。
> - **已有模板会自动迁移为「进阶」档**：未显式指定复杂度的 `beta.1` / `beta.2` 模板在读取与保存时会自动识别为 `进阶` 档，原有地区分组也会自动升级为「节点池」结构。
> - **配置输出会随默认质量改进而变化**：由于 `beta.3` 优化了 mihomo 的 DNS 策略（`respect-rules`、`nameserver-policy`）、默认流量嗅探、MetaCubeX `.mrs` 二进制规则集、策略组图标与辅助组隐藏等，升级后模板编译输出的内容会与 `beta.2` 有所不同（原有 `1.0.x` 分流规则订阅输出不变）。如服务器或客户端访问 GitHub 不畅，建议在后台「设置」填写 **GitHub 镜像地址**。
> - **如果还在使用 `1.1.0-beta.1`**：同样可直接拉取 `1.1.0-beta.3`（或 `:beta`）重建容器或重新部署 Workers。

---

## 升级前必读

1. **先导出一次 JSON 备份**：登录当前 1.0.x 后台 →「设置」→ 导出完整 `.json` 备份并保存到本地。
2. **了解几项行为变化**（完整内容见 [1.1.0 更新说明](./1.1.0.md)）：
   - **`SESSION_SECRET` 变为可选**：不手动设置时，1.1.0 首次启动会自动生成 32 字节加密密钥并存入数据库（供登录会话签名与配置模板节点加密共用），同时在日志中提醒备份时连同数据目录一起备份。如果想自己指定密钥，可按需添加环境变量（见下文「可选环境变量」）。
   - **`PROCESS-NAME` 输出随版本和客户端而异**。beta.3 的 Loon 和 Quantumult X 列表省略该类型，sing-box 与通用 JSON 输出 `process_name`。beta.4 候选版的默认 sing-box 与通用 JSON 也会省略该类型。其他客户端的变化见 [beta.4 候选更新说明](./release-notes-1.1.0-beta.4.md#规则访问与客户端兼容)。
   - **Loon / Quantumult X 模板默认只输出规则资源**：避免导入时覆盖客户端已有节点；完整配置为实验选项。一键导入按钮在真机核实前暂不显示，统一提供复制链接与二维码。
   - **后台接口与 Telegram 权限收紧**：`/api/*` 仅允许同源访问，Cookie 写操作需要同源校验（自动化脚本请使用 API Key）；Telegram Mini App 不再允许操作备份、API Key 与基础站点设置（服务端返回 `403`）。

---

## 一、Docker Compose（Node.js + SQLite）升级步骤

### 自动备份说明（`.bak-1.0.x`）

1.1.0 首次启动并检测到 1.0.x 数据库时，会在改动任何表结构**之前**，通过 SQLite 在线备份接口自动保存一份升级前快照：

```text
${DATABASE_PATH}.bak-1.0.x
# 默认数据卷路径：/app/data/private-rules.db.bak-1.0.x
```

如果该备份文件已存在，程序不会覆盖它。升级成功后日志会打印：

```text
[private-rules] upgraded 1.0.x database; pre-upgrade backup saved to /app/data/private-rules.db.bak-1.0.x
```

### 升级步骤（只改镜像标签）

现有的 1.0.x `docker-compose.yml` 与 `.env` **其余内容都不用改**，新增的可选环境变量都已有合理默认值。

1. **只修改 `docker-compose.yml` 中的 `image` 这一行**：
   - 公开测试版：`cyclince/private-rules:1.1.0-beta.3`（或 `cyclince/private-rules:beta`；`:latest` 仍指向 `1.0.7`）
   - 正式版推出后：`cyclince/private-rules:1.1.0`

2. **拉取镜像并重建容器**（不要使用 `docker compose down -v`，否则会删除数据卷）：

```bash
docker compose pull
docker compose up -d
```

3. **检查日志与健康状态**：

```bash
docker compose ps
docker compose logs --tail=100 private-rules
curl -s http://127.0.0.1:5173/health
```

确认 `/health` 返回 `"ok": true`、`"database": "ok"`。正式发布的镜像应报告对应版本。自行构建候选代码时，用 `docker compose images private-rules` 核对运行容器所用镜像，并记录构建时的源码提交。首次迁移旧 1.0.x 库后，检查 `.bak-1.0.x` 是否存在，并查看迁移日志。未设置 `SESSION_SECRET` 时，备份要连同数据目录一起保存，以保留库内密钥。

---

## 二、Cloudflare Workers + D1 升级步骤

Cloudflare D1 无法像本地 SQLite 一样自动复制 `.bak-1.0.x` 文件，因此**升级前务必先手动执行 `wrangler d1 export` 备份数据库**。

### 1. 导出 D1 全量 SQL 备份（必做）

在本地仓库目录（确认已登录 `wrangler`）执行：

```bash
pnpm exec wrangler d1 export private-rules-db --remote --output=./backup-1.0.x.sql
```

> 如果你的 `wrangler.toml` 修改过 `database_name`，请把命令里的 `private-rules-db` 换成实际数据库名。确认生成的 `backup-1.0.x.sql` 非空后再继续。

### 2. 同步代码并部署 1.1.0

- **Workers Builds（Fork 自动部署）**：将仓库同步到目标分支或 Tag，等待自动构建部署完成（构建命令 `pnpm build`，部署命令 `pnpm deploy`）。
- **本地 Wrangler 部署**：

```bash
pnpm install --frozen-lockfile
pnpm build
pnpm deploy
```

> 如需自行保管加密密钥，可按需在 Cloudflare Dashboard → **Settings → Variables and Secrets** 中添加 `SESSION_SECRET`（或运行 `pnpm exec wrangler secret put SESSION_SECRET`）。留空时会自动生成并保存在 D1 数据库中。

### 3. 数据库自动升级与验证

- 1.1.0 统一使用 `src/data/migrations` 目录管理数据库迁移（已在 `wrangler.toml` 中配置）。
- Worker 部署后，在**首次 HTTP 请求或 Cron 触发**时会自动识别 1.0.x 表结构并完成升级；如需手动确认，也可以执行 `pnpm db:migrate:remote`。
- 打开 `https://<你的域名>/health` 确认版本号和 `"database": "ok"`，再登录 `/admin` 检查原有规则、上游来源和订阅链接。

---

## 三、可选环境变量

以下环境变量都有默认值，**无需写进 `docker-compose.yml`**（保持与 1.0.7 一致）。如需微调，再按需加到 `docker-compose.yml` 的 `environment` 或 Cloudflare Worker 的 Variables / Secrets 中：

| 环境变量                     | 默认值                                 | 说明                                                                                                                                                                                                                          |
| ---------------------------- | -------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `SESSION_SECRET`             | 留空时自动生成并持久化                 | 会话签名与节点订阅 AES-256-GCM 加密密钥。手动设置时生产环境至少 **32 个字符**（推荐 `openssl rand -hex 32`）。**设置或更换该值会让现有登录失效，已保存的节点订阅也需要重新填写**；留空时备份请连同数据目录（或 D1）一起备份。 |
| `LOG_LEVEL`                  | `info`                                 | 日志级别：`debug` / `info` / `warn` / `error`                                                                                                                                                                                 |
| `SCHEDULER_ENABLED`          | `true`                                 | Node / Docker 是否启用内置定时同步与会话清理                                                                                                                                                                                  |
| `SCHEDULER_INTERVAL_SECONDS` | `60`                                   | 定时任务轮询间隔（秒，范围 `1`–`86400`）                                                                                                                                                                                      |
| `TELEGRAM_WEBHOOK_SECRET`    | 留空时自动生成并持久化                 | 自定义 Telegram Webhook 校验密钥                                                                                                                                                                                              |
| `DATABASE_PATH`              | `/app/data/private-rules.db`           | Node / Docker SQLite 数据库文件路径                                                                                                                                                                                           |
| `HOST` / `PORT`              | `0.0.0.0` / `5173`                     | Node / Docker 监听地址与端口                                                                                                                                                                                                  |
| `TRUST_PROXY`                | `true`（Compose）/ `false`（直接运行） | 仅在可信反向代理后设为 `true`，用于识别 `X-Forwarded-For`                                                                                                                                                                     |

---

## 四、回滚到 1.0.7

### 1. Docker Compose 回滚

1. 停止服务和其他数据库写入者。按 [SQLite 冷备份步骤](./upgrade-1.1.0-beta.4.md#一升级前备份) 将当前主文件及对应的 `-wal`、`-shm` 另存到独立目录。
2. 在隔离目录或新数据卷中恢复升级前的数据库。已有 `.bak-1.0.x` 时，可将其单独复制为 `private-rules.db`。使用手工冷备份时，主文件与其对应的 `-wal`、`-shm` 要一起恢复。确认备份可读并且文件非空后，再让服务使用这份副本。
3. 将镜像改回 `cyclince/private-rules:1.0.7`，使用恢复后的数据卷启动。确认 `/health` 的版本和数据库状态，再登录检查规则和订阅链接。

```bash
docker compose pull
docker compose up -d
curl -s http://127.0.0.1:5173/health
```

Node + SQLite 演练中，保留完整旧 `_migrations` 记录的 1.0.x 来源库能直接启动 1.0.7，但旧程序会写入数据。beta 时期新建、缺少旧迁移记录的样本库启动失败。回退优先使用升级前副本。

### 2. Cloudflare Workers + D1 回滚

1. 将升级前保留的 SQL 备份导入一个干净的 D1 数据库。下面的名称请换成实际新库名。

   ```bash
   pnpm exec wrangler d1 execute private-rules-restore --remote --file=./backup-1.0.x.sql
   ```

2. 准备对应的 1.0.7 Worker、恢复库的 `DB` 绑定及原有 Secrets。在隔离环境检查规则和订阅，再协调切换版本及绑定。

本地 Miniflare 演练中，1.0.7 Worker 能启动从 1.0.7 升级的样本库，也能启动最初在 beta 时期新建的样本库。Cloudflare 托管环境中的 SQL 恢复和绑定切换仍待验证。

只有 JSON 备份时，可在全新的 1.0.7 安装中先试导入。Node 与本地 Worker 演练中，仅含 1.0.7 支持的 10 种规则类型的备份成功恢复了样本规则及订阅输出。包含 `PROCESS-NAME` 等 1.1 新类型的备份会被旧版拒绝。模板、发布和历史快照超出 1.0.7 的导入范围。具体见 [JSON 跨版本导入限制](./upgrade-1.1.0-beta.4.md#c-json-跨版本导入的限制)。
