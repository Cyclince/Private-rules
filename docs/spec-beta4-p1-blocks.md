# beta.4 P1 实施规格：积木、内置可编辑、时间戳快照

> 依据：`docs/design-beta4.md` W6/W7，以及 `docs/design-revision-r3-workbench.md` §4.1–4.2（均已批准）。
> 本文是给实现者看的技术规格；产品语义以设计文档为准。

## 0. 现状（beta.3）

| 对象   | 存储                                                                                                                               | 问题                                  |
| ------ | ---------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------- |
| 策略组 | `app_cards` 表（`origin`：builtin / user / fork，`forkedFrom`）+ 代码内置卡片；模板通过 `templateCardRefSchema` 引用并可带局部覆盖 | 改内置卡片只能 fork，名字叠「(副本)」 |
| 节点池 | **内联**在模板 `base_body.pools`                                                                                                   | 不能跨模板复用                        |
| 模块   | 代码内置 12 个；模板里是 `modules: [{ id, params }]` 绑定                                                                          | 可以保留                              |
| 模板   | `templates`（`base_kind`、`base_body`、`overlay` ops、`current_version`）+ `template_versions`（整数版本号）                       | 版本号外露；Overlay/Rebase 术语外露   |

## 1. 数据模型（新迁移 `0004_blocks_and_snapshots.sql`，只追加，可重入）

### 1.1 `node_pools`（新）

| 列                          | 类型        | 说明                                       |
| --------------------------- | ----------- | ------------------------------------------ |
| `id`                        | text PK     |                                            |
| `slug`                      | text unique | 内部用，随机后缀保证唯一；**不显示给用户** |
| `name`                      | text        | 允许重名                                   |
| `icon`                      | text null   | 图标包引用或 URL；null 表示自动匹配        |
| `body`                      | text(JSON)  | `nodePoolSchema` 去掉 `id` 后的内容        |
| `origin`                    | text        | `user`（内置池不入表，见 1.3）             |
| `created_at` / `updated_at` | text        |                                            |

### 1.2 模板引用节点池

`templateBodySchema` 新增可选字段 `poolRefs: string[]`，元素为 `node_pools.id` 或 `builtin:<key>`（内置池，`src/builtin/pools.ts` 的 key）。

**双写，保证可回退到 beta.3**：

- 保存模板时，除了 `poolRefs`，仍把**解析后的完整 `pools` 内联写回** `base_body.pools`。beta.3 代码只读内联 `pools`，回退后照常工作。
- beta.4 读取时以 `poolRefs` 为准；没有 `poolRefs` 的旧模板按内联 `pools` 读。

### 1.3 `builtin_edits`（新）：内置内容的「我的改动」

| 列                 | 类型            | 说明                                                             |
| ------------------ | --------------- | ---------------------------------------------------------------- |
| `kind`             | text            | `card` / `pool` / `module` / `template`                          |
| `key`              | text            | 内置对象的 key                                                   |
| `ops`              | text(JSON)      | 改动列表（见 §2）                                                |
| `base_fingerprint` | text            | 做改动时内置原版的内容哈希                                       |
| `base_body`        | text(JSON)      | 做改动时内置原版的完整内容（用于「暂不更新」时继续按旧原版解析） |
| `updated_at`       | text            |                                                                  |
| PK                 | (`kind`, `key`) |                                                                  |

内置对象的有效内容 = `apply(ops, 原版)`。没有行就是原版。**内置池不入 `node_pools` 表**，靠 `builtin_edits(kind='pool')` 表达修改。

`app_cards` 的 `fork` 机制保留，用于「复制为新策略组」。改内置卡片不再走 fork，而是写 `builtin_edits(kind='card')`。

### 1.4 `snapshots`（新）：时间戳快照

| 列           | 类型                                | 说明                                                                |
| ------------ | ----------------------------------- | ------------------------------------------------------------------- |
| `id`         | text PK                             |                                                                     |
| `kind`       | text                                | `template` / `card` / `pool` / `builtin-edit` / `settings`          |
| `object_id`  | text                                | 对象 id；`builtin-edit` 用 `<kind>:<key>`                           |
| `created_at` | text                                | **对用户显示的唯一标签**                                            |
| `reason`     | text                                | `save` / `restore` / `migrate` / `import` / `before-restore-backup` |
| `summary`    | text                                | 自动生成的白话摘要，例如「改了 3 处：香港池、TikTok、DNS」          |
| `body`       | text(JSON)                          | 该时刻对象的完整内容                                                |
| `pinned`     | integer 0/1                         | 用户「标记保留」                                                    |
| index        | (`kind`, `object_id`, `created_at`) |                                                                     |

- 迁移时把 `template_versions` 的每一行复制为 `snapshots(kind='template', reason='migrate')`，`created_at` 沿用原值。`template_versions` 表和 `templates.current_version` 列**保留不删**（回退兼容），beta.4 起只读不写。
- **保留策略**（纯函数 `planSnapshotPrune(list, now, protectedIds)`，每次写快照后执行）：最近 30 天全部保留；更早的每个自然日只留最后一个；普通（未置顶且未被发布引用）快照单对象最多保留 100 个，受保护快照（`pinned=1` 或被 `publications.pinned_snapshot_id` 引用）**额外永久保留、不占用这 100 个普通快照额度**。
- **还原**：把快照内容写回对象，并**新写一个 `reason='restore'` 的快照**，所以还原本身可撤销。

## 2. 改动（ops）的语义

沿用现有 `templateOverlayOpSchema` 的思路。卡片、池、模块各自定义少量 op：`set`（字段路径 + 值）、`add`、`remove`、`move`。要求：

1. 每个 op 都能生成一句白话描述：纯函数 `describeOp(op, base, locale)`，结果用于「我的改动」面板。
2. **逐条撤销**：删除第 i 个 op，再重新应用。
3. **恢复默认**：删除整行 `builtin_edits`（写一个快照留底）。
4. **内置原版更新**（升级后 fingerprint 变化）：
   - 没有改动行：自动跟随，无提示。
   - 有改动行：`GET` 接口返回 `upstreamChanged: true` 和原版之间的差异（复用现有 `RebaseDiff` 计算）。
     - 用户选择「采用新默认并保留我的改动」：在新原版上重放 ops。目标不存在的 op 标记为 `orphaned`（界面文案「此项已不存在」），由用户选择移除或转为自建。
     - 用户选择「暂不更新」：继续按 `builtin_edits.base_body` 解析，提示保留。
5. **界面与 API 文案中不出现** overlay、rebase、conflict、anchor、V1/V2、副本 等词（i18n 键名不受限）。

## 3. 复制与命名

- 「复制」只把名字原样带过去（用户可在弹窗里改），**不加任何后缀**；允许重名。
- 列表在重名对象旁显示「复制于 MM-DD HH:mm」（来自 `created_at`）。
- 删除 `templates.copySuffix` 的使用点（`templates.$id.tsx:217`、`templates.index.tsx:229`）。

## 4. API（Hono，均要求会话或 API Key；写操作 CSRF；Telegram 会话只读）

| 方法           | 路径                                           | 说明                                                                                     |
| -------------- | ---------------------------------------------- | ---------------------------------------------------------------------------------------- |
| GET/POST       | `/api/pools`                                   | 列表（内置 + 自建，带 `edited`、`usedBy` 引用计数）/ 新建                                |
| GET/PUT/DELETE | `/api/pools/:id`                               | 自建池的增删改；内置池 id 形如 `builtin:hk`，PUT 写 `builtin_edits`，DELETE 等于恢复默认 |
| GET            | `/api/builtin-edits/:kind/:key`                | 返回原版、改动、有效内容、白话描述、`upstreamChanged`、差异                              |
| PUT            | `/api/builtin-edits/:kind/:key`                | 整体替换 ops                                                                             |
| POST           | `/api/builtin-edits/:kind/:key/revert`         | `{ index }` 撤销单条                                                                     |
| POST           | `/api/builtin-edits/:kind/:key/adopt-upstream` | 采用新默认                                                                               |
| GET            | `/api/snapshots?kind=&objectId=`               | 时间倒序                                                                                 |
| POST           | `/api/snapshots/:id/restore`                   | 还原（会先写快照）                                                                       |
| POST           | `/api/snapshots/:id/pin`                       | `{ pinned }`                                                                             |
| GET            | `/api/snapshots/:id/diff?against=current`      | 与当前或另一快照的差异                                                                   |

现有卡片、模板接口保持兼容；内部改为写快照、改内置时写 `builtin_edits`。

## 5. 备份

- 备份格式号仍为 2。新增**可选**字段：`nodePools`、`builtinEdits`、`snapshots`（仅在导出勾选「包含历史快照」时写出）。
- 旧备份（格式 1 和 2）导入：缺这些字段时视为空。
- 恢复前自动写 `reason='before-restore-backup'` 的快照。

## 6. 迁移（0004 + 应用层一次性任务）

1. 建表。
2. 把 `template_versions` 复制为快照。
3. 对每个模板：内联 `pools` 中与内置池**完全相同**的，转为 `builtin:<key>` 引用；不同的，创建 `node_pools` 行（**同名，不加后缀**；多个模板里内容完全相同的池只建一行），写入 `poolRefs`。内联 `pools` 保留（双写）。
4. 迁移写一条 `reason='migrate'` 的快照，便于对比。
5. Node（SQLite）与 Workers（D1）同一套逻辑；D1 首次请求自动执行；必须可重入。

## 7. 必须新增的测试

- 迁移：beta.3 演练数据库 → beta.4：模板输出**字节不变**（同一份模板，迁移前后编译结果一致）；重复执行迁移无副作用；回退到 beta.3 代码后模板仍可读、输出一致。
- `planSnapshotPrune`：边界（第 30 天、同日多条、置顶、上限 100）。
- ops：`describeOp` 覆盖每种 op；撤销单条；恢复默认；原版更新后重放与 `orphaned`。
- 复制命名：不加后缀、允许重名。
- 界面文案扫描：用户可见的 zh-CN/zh-TW/en 文案里不出现 `V1`、`V2`、`副本`、`Overlay`、`Rebase`、`冲突`（扩展现有的 plain-language 扫描测试）。
- 1.0.7 黄金文件保持逐字节一致。

## 8. 拆分

| 任务       | 内容                                                                                          |
| ---------- | --------------------------------------------------------------------------------------------- |
| **P1a**    | 迁移 0004、schema、repositories、快照写入与清理、`template_versions` → 快照、备份字段         |
| **P1b**    | 节点池独立（`node_pools`、`poolRefs` 双写、迁移第 3 步）、`/api/pools`                        |
| **P1c**    | `builtin_edits` 与 ops 语义（`describeOp`、撤销、恢复默认、原版更新）及其 API；去掉「(副本)」 |
| P2（前端） | 节点池 / 策略组 / 模块页面、「我的改动」面板、历史抽屉，归入 P2                               |
