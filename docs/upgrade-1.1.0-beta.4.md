# Private Rules 1.1.0-beta.4 升级与回退指南（候选草案）

适用于 Docker Compose / Node.js + SQLite，以及 Cloudflare Workers + D1；来源版本可以是 1.0.x 或较早的 1.1.0 beta。

> **beta.4 尚未发布。** 下方标签和步骤供发布后使用；当前 `:beta` 仍是 beta.3，拉取它不会得到本地 beta.4 候选实现。`:latest` 仍是 1.0.7。发布前还需整合 G2、完成验证并更新版本号。
>
> 功能与兼容性边界见 [候选更新说明](./release-notes-1.1.0-beta.4.md)，1.0.x 背景见 [通用升级指南](./upgrade-1.1.0.md)。

## 先看这三条

1. **升级前先备份。** Node / Docker 仅在识别到旧 1.0.x 数据库升级时自动生成 `.bak-1.0.x`，从 beta 数据库继续升级不会新生成这个文件。D1 不生成文件备份。
2. **回退优先恢复升级前数据库。** Node 上能否直接启动 1.0.7 取决于数据库来源和旧迁移记录。Worker 使用自己的数据库初始化逻辑，演练结果见第六节。
3. **订阅地址不变，输出可能按兼容性规则变化。** 原规则集和发布链接无需重填；新增规则类型的过滤、内置来源变化等见更新说明。

## 一、升级前备份

建议同时保存 JSON 配置备份与完整数据库副本，并记录当前版本、镜像标签 / 镜像 ID 或源码 commit。备份包含敏感配置，妥善限制访问，不提交仓库、不放公共目录。

### JSON 配置备份

在当前版本的设置中导出备份。较早版本没有「包含历史快照」选项，按其现有导出方式操作。

beta.4 候选实现中：

- 勾选「包含历史快照」会导出全部可导出的历史。
- 不勾选时仅强制携带被发布引用的模板快照；仅被「标记保留」的其他快照不保证导出。保留标记只控制自动清理，不代表进入最小备份。
- 不包含节点订阅地址、机场流量缓存和拉取统计。JSON 不能替代完整数据库备份，跨版本导入也不能保存所有历史语义。

### Docker：停止服务后保存完整 SQLite 文件组

确认实际卷名和数据库文件名。下面假设卷为 `private-rules_private-rules-data`，数据库为 `private-rules.db`。把日期目录换成一个**尚不存在**的目录；创建失败就停止，不复用已有备份目录。

```bash
# 先确认卷名，不要把示例名称直接当作实际名称
docker volume ls
docker compose stop private-rules

# 以下命令逐条确认成功后再继续
mkdir -m 700 ./backup-before-beta4-YYYYMMDD

docker run --rm \
  -v private-rules_private-rules-data:/app/data:ro \
  -v "$PWD/backup-before-beta4-YYYYMMDD":/backup \
  alpine sh -eu -c '
    test -s /app/data/private-rules.db
    cp -p /app/data/private-rules.db /backup/
    for suffix in -wal -shm .bak-1.0.x; do
      source="/app/data/private-rules.db$suffix"
      if test -f "$source"; then cp -p "$source" /backup/; fi
    done
    test -s /backup/private-rules.db
    ls -l /backup
  '
```

不要用 `|| true` 隐藏复制失败。保留数据库与可能存在的 `-wal` / `-shm` **原文件名及配套关系**；不要只改主文件名、却漏掉 sidecar。自动生成的 `.bak-1.0.x` 是 SQLite backup API 生成的独立快照，与这组手工冷备份分开保留。备份完成前不要启动写入该库的服务。

### Node：同样先停服务

假设 `DATABASE_PATH=/srv/private-rules/data/private-rules.db`，按实际路径调整：

```bash
systemctl stop private-rules

# 在停止写入的前提下执行；目录必须是新的
sh -eu -c '
  mkdir -m 700 /srv/private-rules/backup-before-beta4-YYYYMMDD
  source=/srv/private-rules/data/private-rules.db
  destination=/srv/private-rules/backup-before-beta4-YYYYMMDD
  test -s "$source"
  cp -p "$source" "$destination/"
  for suffix in -wal -shm .bak-1.0.x; do
    if test -f "$source$suffix"; then cp -p "$source$suffix" "$destination/"; fi
  done
  test -s "$destination/private-rules.db"
'
```

运行中直接复制正在写入的 SQLite 文件可能得到不一致副本；如果用其他进程管理器，请先通过它停止该服务及其他数据库写入者。

### Cloudflare Workers + D1

D1 无法生成本地 `.bak-1.0.x`；升级前导出 SQL，并另外保留部署配置和原有 Secrets：

```bash
pnpm exec wrangler d1 export private-rules-db --remote --output=./backup-before-beta4.sql
```

数据库名称以实际配置为准；不要覆盖已有备份，确认导出成功且文件非空。恢复时使用干净数据库，不把整份 SQL 叠加到已迁移的库上。云端备份 / 恢复不在本次离线 Node 演练的验证范围内。

## 二、候选版本的迁移内容

| 迁移                            | 内容                                                                 |
| ------------------------------- | -------------------------------------------------------------------- |
| `0004_blocks_and_snapshots.sql` | 节点池、内置改动、历史快照，回填旧模板版本及合法发布固定关系         |
| 0004 后的应用层迁移             | 登记模板内联节点池，保留内联内容及局部标识，为受影响模板添加迁移历史 |
| `0005_subscription_usage.sql`   | 机场流量 / 到期缓存、提醒台账和通知开关                              |
| `0006_pull_stats.sql`           | 拉取计数、客户端类别记录及通知开关，不记录 IP、原始 UA、令牌         |

Node 在启动时自动执行；Worker 在首次请求或定时触发时执行。已有迁移记录的步骤会跳过，可重复启动；没有向下迁移。内联池双写有助于兼容旧读取，但不保证跨版本编译输出全部不变。

## 三、Docker Compose 升级（发布后）

1. 完成备份，保留现有数据卷和加密密钥配置。只修改镜像标签，其他现有 Compose 配置通常无需变化：

   ```yaml
   image: cyclince/private-rules:1.1.0-beta.4
   ```

   如果旧部署在 `.env` 中设置过显式 `SESSION_SECRET`，必须保留原值，并确保 Compose 把它转发进容器（本版示例 `docker-compose.yml` 已包含 `SESSION_SECRET: ${SESSION_SECRET:-}`）。不要重新生成或更换该密钥，否则已保存的加密节点绑定将无法解密。旧部署从未使用显式密钥时，不设置即可。

2. 拉取并重建，不删除数据卷（不要执行 `docker compose down -v`）：

   ```bash
   docker compose pull
   docker compose up -d
   docker compose ps
   docker compose logs --tail=100 private-rules
   curl -s http://127.0.0.1:5173/health
   ```

3. 确认健康结果 `ok: true`、`database: ok`，且没有迁移错误。**正式发布后**版本号应匹配发布说明；当前未发布开发构建仍标为 beta.3，不能单凭该字段判断代码有没有更新。

   如需确认运行容器实际使用的镜像，可在 Compose 目录查看镜像 ID（不是把 `compose ps` 当作 digest）：

   ```bash
   docker compose images private-rules
   ```

   本地源码构建另记录 `git rev-parse HEAD`。当前启动日志没有保证打印构建 commit，不要寻找不存在的字段。

4. 登录后台，抽查原规则集、排序和访问标记、模板节点池、已有历史、发布链接；选择一个实际客户端刷新订阅。只对受迁移影响的模板预期新增迁移历史，不要求每个模板都有同一条记录。

本版示例 Compose 会转发可选的 `SESSION_SECRET`：显式值原样传入容器；未设置或留空时继续使用库内持久密钥，只有需要首次生成时才会出现生成提醒。

## 四、Node.js 升级（发布后）

停服务并完成冷备份后，使用已发布 tag：

```bash
cd /path/to/private-rules
git fetch --tags
git checkout v1.1.0-beta.4
pnpm install --frozen-lockfile
pnpm build
```

可选：启动前手动执行迁移（路径按实际配置）：

```bash
DATABASE_PATH=/srv/private-rules/data/private-rules.db pnpm db:migrate:node
```

迁移失败时停止，不继续启动或删库。跳过手动步骤也会在启动时自动迁移。恢复服务后按 Docker 的健康和界面清单检查：

```bash
systemctl start private-rules
curl -s http://127.0.0.1:5173/health
```

## 五、Cloudflare Workers + D1 升级（发布后）

先导出 D1，再同步到实际发布的 tag / commit。Workers Builds 可按原配置构建部署；本地方式为：

```bash
pnpm install --frozen-lockfile
pnpm build
pnpm deploy
```

首次请求或定时触发会运行自动迁移。手动 `pnpm db:migrate:remote` 是另外一条迁移路径，涉及真实远程库，务必先备份；它不等同于已验证本轮完整 Worker 升级流程。

访问 `/health` 并核对部署版本，在 Dashboard 的 Deployments 中确认实际部署，再检查规则、模板和发布。保持原来的环境变量、Secrets 与数据库绑定，不要随意更换 `SESSION_SECRET`。

**验证状态**：已用 Miniflare 启动 1.0.7、beta.3 和 beta.4 候选版实际 Worker 构建，验证了首请求迁移、重启、回退及 JSON 导入。Cloudflare 托管环境中的远程 SQL 导出、恢复和绑定切换仍待验证。

## 六、回退

**先保留升级前备份，再考虑回退。** 请勿覆盖唯一现用数据库或唯一备份。Node 演练结论仅覆盖构造的样本；下列推荐恢复方式不能省掉停服务、保留现状和密钥配置这几步。

### A. 回到 beta.3：推荐恢复升级前副本

1. 停止服务及其他写入者；按第一节的方法，把现在的 beta.4 数据库完整文件组另存到新的 `backup-before-rollback-YYYYMMDD` 目录。
2. 确认升级前备份存在、可读且非空。恢复主数据库及**该份备份自己的**同名 `-wal` / `-shm`；不能保留当前库的 sidecar 混用，也不能只复制备份主文件后丢弃它的 WAL。建议先在隔离目录或新数据卷演练恢复，再切换服务使用它。保持原文件权限和数据库路径配置。
3. Docker 镜像改回 `cyclince/private-rules:1.1.0-beta.3`，然后拉取、启动；Node 切回对应代码重新构建。不要删除保存 beta.4 状态的副本。
4. 检查健康、规则、模板、固定发布和加密节点订阅。JSON 备份不含订阅地址，不能替代这一数据库恢复过程。

Workers 回退时，先把升级前 SQL 导入干净的 D1 库，准备对应旧代码和原 Secrets，再协调切换版本与绑定。本地演练通过复制升级前持久化目录恢复了原订阅和发布输出。远程 SQL 恢复和绑定切换仍需单独验证。

**只换 beta.3 代码的样本结果**：Node 和本地 Worker 均可打开同一个已升级库，新表保留。发布按旧 `template_versions` 读取，因此输出回到旧模板内容，头部时间戳可能变化。beta.4 新建模板等状态仍待验证。恢复升级前副本可同时回到旧版代码和旧版数据。

### B. 回到 1.0.7：区分 Node 和 Worker

离线 Node 演练发现：

- **来自 1.0.x 且保留完整 `_migrations` 记录**的库，直接换旧代码能启动，但有重建旧表等副作用。即使中间经过 beta.3，这一来源也不等于 beta 新库。
- **beta 时期新建且缺少完整旧迁移记录**的库，直接运行 1.0.7 会报 `duplicate column name: public_links_enabled`。失败前已创建旧迁移表并写入一条记录，因此不要用唯一现用库尝试。

在 Miniflare 中，1.0.7 Worker 能打开从 1.0.7 升级的样本库，也能打开 beta 时期新建的样本库。Worker 初始化不使用 Node 的 `_migrations` 账本。云端回退仍优先恢复升级前 SQL 到干净库。

推荐路径：

1. 停服务，完整另存当前状态。
2. 有 1.0.x 升级前数据库副本时，按上节的完整文件组规则恢复；有自动 `.bak-1.0.x` 时，它是独立快照，可以在隔离目录复制为数据库主文件验证，**不要搭配现用库的 WAL / SHM**。确认后再切换服务。
3. 使用 1.0.7 代码或 `cyclince/private-rules:1.0.7` 镜像，检查旧规则与订阅。D1 对应恢复升级前 SQL 到干净库并协调旧代码 / 绑定，仍需单独演练。
4. **没有 1.0.x 数据库副本也不是要求找一个不存在的 `.bak-1.0.x`**：可在全新 1.0.7 安装中，先演练导入有效的、仅含旧类型的 JSON 配置备份，限制如下。

### C. JSON 跨版本导入的限制

| 导入目标          | Node + SQLite 样本结果                                                                                                                                     |
| ----------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------- |
| beta.3            | 导入成功，但独立节点池、内置改动、历史快照不会导入。只按备份时当前模板重建一条版本；样本所有发布，包括原固定发布，都变成该当前模板内容，旧历史固定语义丢失 |
| 1.0.7：仅旧类型   | 可恢复规则和设置；模板、发布、节点池、内置改动、历史及固定关系不导入                                                                                       |
| 1.0.7：含新增类型 | HTTP 400 拒绝并列出类型；演练空库保持未导入状态。优先使用升级前有效备份，不能把新类型随意改名伪装成旧类型                                                  |

1.0.7 接受的 10 类型为 `DOMAIN`、`DOMAIN-SUFFIX`、`DOMAIN-KEYWORD`、`IP-CIDR`、`SRC-IP-CIDR`、`IP-ASN`、`DST-PORT`、`SRC-PORT`、`GEOSITE`、`GEOIP`。1.1 新增的 `PROCESS-NAME`、`DOMAIN-REGEX`、`URL-REGEX`、`USER-AGENT`、`NETWORK` 不被其备份校验接受。

1.0.7 没有 `/api/backup/validate`，通过其设置页面或 `PUT /api/data` 导入；请用临时空安装验证，不直接覆盖唯一在用库。类型满足条件不代表任意损坏或不符合旧格式的 JSON 都能导入。

## 七、环境与常见问题

- **密钥**：未显式设置 `SESSION_SECRET` 时复用数据库中的自动密钥。显式生产密钥仍须至少 32 字符，升级 / 回退保持原值；更换密钥会影响登录和节点订阅解密。Docker 升级时确认该变量仍被转发进容器（示例 compose 已包含 `SESSION_SECRET: ${SESSION_SECRET:-}`）。
- **没有 `.bak-1.0.x`**：beta 新库 / 后续 beta 升级不生成，D1 也不生成；使用自己保存的数据库或 SQL 副本。
- **文件变短**：候选 beta.4 仅对新增 5 类型按客户端过滤；旧 10 类型按各自 1.0.7 格式化行为保留，不是每种类型都对所有客户端输出。请查看兼容性报告并做真机验证。
- **没有流量 / 到期**：机场需要返回 `subscription-userinfo`，否则不会显示；它不是客户端实时流量统计。
- **没有最后拉取**：统计从本版开始积累，仅计 200 / 304，保留 30 天。
- **迁移失败**：保持备份，记录迁移名和脱敏后的错误信息，不直接删库，也不把反复重试当作修复。

Node 和本地 Worker 样本均已验证升级、回退、JSON 导入和重复启动。两个运行时各自比对的 90 个旧版样本响应均无差异。样本使用手工规则，上游来源换代另行验证。G2 整合后需重跑，云端 D1 和真机验收仍待完成。
