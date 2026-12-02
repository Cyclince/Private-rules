# 1.1.0-beta.4 配置模板重塑设计：社区模板优先、渐进式二改与跨客户端统一

> 状态：**已批准（2026-12-02，K1–K7 均按推荐）**
> 基线：`release/1.1.0` @ `9e26d42`（beta.4 已暂停发布，本方案直接合入 beta.4 迭代成型）
> 关系：修订 `docs/design-beta4.md` 中的模板入口（W8）与编辑流程，保留已建成的积木体系（节点池、策略组库、模块）、发布中心、专业双栏编辑器、图标包与 Telegram Bot，并整合 `.tasks/acceptance/ANALYSIS.md` 第一轮实机验收的全部 24 项问题。

---

## 1. 为什么重塑配置模板

第一轮实机体验后，我们发现当前 beta.4 的模板设计存在两个根本错位：

1. **把用户切成了两个极端。** 首屏让用户二选一「新手 / 老手」，模板入口主推我们自己从零拼装的三档入门模板，把「导入外部模板」放在次级弹窗里。但现实里最庞大的用户群处在中间地带：
   - 先用机场标配或热门社区模板（ACL4SSR、Aethersailor 等）跑起来；
   - 懂一点分流概念，会关掉不用的分组、把个别服务切到指定地区、或者把自己手动整理的自定义规则插进去；
   - 只有少数人从空白开始手写完整配置。
2. **没有把项目的核心差异化摆到台前。** 社区模板多以 subconverter INI 或 mihomo YAML 形式维护，而不同代理客户端的规则集格式、策略组语法、节点接入方式彼此割裂（`.mrs` 只在 mihomo 能跑、YAML `payload:` 放不进 QX/Loon、`GEOSITE` 在 Surge/Loon/QX 没有原生支持）。用户换一个设备或客户端，往往得重新找一套配置，自己维护的自定义规则也跟着分散。

**重塑后的核心定位：**

> **积极拥抱成熟社区模板，不再重复造轮子；以社区模板为底座，叠加用户的渐进式二改与自建规则，并一次编译到全平台客户端，获得一致的分流体验。**

三大核心价值：
1. **社区模板开箱即用**：按热度、复杂度、模式挑一套成熟社区模板（或粘贴任意自定义 URL），填上机场订阅即可使用。
2. **二改不惧上游更新**：社区模板作为「上游底座（Base）」，用户的开关、调优、自建规则插入全部保存在「我的二改（Overlay）」层；上游更新时一键同步并重放二改，解决手工魔改社区配置最大的维护痛点。
3. **一份配置，多端一致**：无论是社区模板里的 `.mrs` / `GEOSITE` / `.yaml` 规则集，还是用户在「规则」模块里自己手写的分流规则，统一经跨端编译与转译引擎输出到 mihomo、Stash、sing-box、Surge、Loon、Quantumult X、Shadowrocket，同时继续严守三类客户端的节点接入边界（不破坏 QX / Loon 客户端自有节点订阅）。

---

## 2. 渐进式四层使用路径（取代「新手 / 老手」二选一）

取消首次访问 `/welcome` 的强制身份二选一弹窗。用户直接进入工作台，按自身需要自然逐层深入，随时可以停在任意一层：

| 层级 | 用户心智 | 在界面上做什么 | 底层机制 |
| --- | --- | --- | --- |
| **L0 · 直接用** | “给我一套口碑好的配置，填订阅就能跑” | 在模板广场按热度/档位选一个社区模板 → 绑定机场订阅 → 选客户端 → 复制多端链接 | 拉取上游并解析为 `baseBody`，`overlay = []`，直接走发布中心 |
| **L1 · 轻度开关** | “这个模板挺好，但我不用 TikTok 和游戏组，也不想要名字里的 Emoji” | 一键开关某个策略组、开关地区池、切换分组模式（手动 / 故障转移）、开关 Emoji 前缀 | 记录为 `setCardEnabled` / `setGroupMode` / `setEmojiPrefix` 等 Overlay 操作 |
| **L2 · 插入规则与局部二改** | “把我自己写的公司内网规则放最前面直连，再把 Claude 单独拆出来走美国” | 一键把「规则」模块的自建规则集插到任意优先级位置；改单个分组默认去向；从策略组库补充社区模板没有的细分分组 | 记录为 `addCard`（指向自建规则集或全局策略组）/ `patchCard` / `moveCard` |
| **L3 · 专业编辑** | “我要直接看 YAML、调 DNS、写客户端专属补丁” | 切到双栏 YAML 编辑器 + 结构图 + 域名测试 + 客户端补丁 | 保留 beta.4 已有专业工作台，并与底层数据保持一致 |

**既有自研三档模板的去向：**
- 原先内置的三档自研预设不再占据创建首屏，降级收进模板广场的「官方极简起点（不依赖外部仓库）」分组，供完全离线或想从零搭积木的用户选用。
- 已经创建的老模板（`baseKind = 'builtin'` / `'blank'`）数据格式完全兼容，不需要迁移重写。

---

## 3. 社区模板目录与开源许可合规

### 3.1 核心合规原则：只内嵌目录，不内嵌正文

1. **仓库零拷贝**：本仓库（`src/builtin/community-catalog.ts`）**绝不存放任何第三方社区模板的正文内容**，只维护结构化的元数据目录：
   - 标识与归属：`id`、`sourceRepo`、`author`、`license`、`homepageUrl`、`attributionText`
   - 分类与呈现：`name`、`summary`、`tier`（`minimal` / `lite` / `standard` / `full` / `specialized`）、`groupModeHint`（`select` / `fallback`）、`approxGroupCount`、`approxRuleCount`、`tags`、`popularityRank`
   - 拉取源：`format`（`acl4ssr-ini` | `mihomo-yaml`）、`sourceUrl`、`mirrorUrls`（如 jsDelivr / GitHub Raw）
2. **运行时按需拉取**：只有当用户在自己的实例上主动选择某个社区模板时，才由用户的实例在运行时从上游 URL 拉取正文（自动套用设置里的 GitHub 镜像加速），解析并缓存到用户本地数据库。
3. **显式署名**：符合 CC-BY-SA-4.0 / GPL-3.0 的归属要求——在模板广场卡片、模板详情页头部、以及所有编译输出文件的头部注释中，明确标注上游项目名、仓库链接与开源许可证。
4. **无许可证仓库不进内置目录**：对于 GitHub 上没有声明开源许可证的仓库（如 Semporia、qichiyuhub、liandu2024、KOP-XIAO 等），**不收录进官方内置目录**；用户如需使用，可通过「粘贴自定义 URL 导入」自行拉取。

### 3.2 首批内置社区模板目录（按热度与档位）

以下信息均已于 2026-12-01 核对 GitHub 仓库元数据与文件清单：

| 社区来源 | 热度 | 许可证 | 格式 | 首批收录档位 | 适用人群 |
| --- | --- | --- | --- | --- | --- |
| **ACL4SSR/ACL4SSR** | 7.0k ★ | CC-BY-SA-4.0 | subconverter INI | `Online_Mini`（精简）、`Online`（标准）、`Online_Full`（全分组）、`Online_Full_MultiMode`（含自动/故障转移/负载均衡）、`Online_Full_AdblockPlus`（加强去广告）、`BackCN`（海外回国） | 最经典、认知度最高的老牌分流体系 |
| **Aethersailor/Custom_OpenClash_Rules** | 6.9k ★ | CC-BY-SA-4.0 | subconverter INI（主）+ mihomo YAML（辅） | 极简 GFW、轻量 Lite、标准 Standard、完整 Full（各含标准手动版与 Fallback 故障转移版） | 现代防泄露、GeoSite 优先、支持 AI / 流媒体精细分流 |
| **666OS/YYDS** | 0.8k ★ | GPL-3.0 | mihomo YAML | Mini、Lite、Pro（中文版） | 原生 mihomo 轻量到完整配置 |
| **HenryChiao/MIHOMO_YAMLS** | 3.1k ★ | AGPL-3.0 | mihomo YAML | 通用配置（General_Config）链接目录项 | 仅作外部目录索引，界面与输出显著标注 AGPL-3.0 来源 |
| **任意外部链接（自定义上游）** | — | 用户自担 | INI / YAML | 用户粘贴任意 GitHub Raw / jsDelivr / 机场托管 URL | 小众社区模板、自建 GitHub 仓库、机场标配魔改 |

> **说明（与既有记忆约定的一致性）**：前期约定过“不复制 Aethersailor / HenryChiao 内容”。本方案延续该底线——仓库内仅存目录元数据，正文不入库、不再分发，运行时由用户自托管实例直拉上游并完整署名。
> **第二期预留**：`Repcz/Tool`（1.2k ★，MIT，提供 Loon / QX / Stash / Shadowrocket 原生配置）待第二期补齐 Surge/Loon/QX 原生导入器后接入。

---

## 4. 核心架构升级（针对现有代码短板的精准改造）

核查现有 `release/1.1.0` 代码后，项目已经具备 `acl4ssr-ini` / `mihomo-yaml` 导入器、`overlay.ts` 重放与冲突引擎、7 客户端编译器。但要真正跑通“社区模板 + 渐进式二改 + 上游同步”，有 **5 个现有代码的真实短板**必须先解决：

### 4.1 彻底打通 Base 与 Overlay 分离（修复 simple-view 抹平二改）

- **现状问题**：`src/application/templates/simple-view.ts:853-854` 在每次保存时都会把修改后的结果直接覆盖 `baseBody`，并把 `overlay` 清空为 `'[]'`。只要用户在界面上关了一个分组，底层与上游的差异追踪就被彻底抹掉，后续无法跟随上游更新。
- **改造方案**：
  1. 区分两类模板的写入策略：
     - **追踪上游的模板**（`upstreamMeta != null` 或 `baseKind` 为 `acl4ssr-ini` / `mihomo-yaml` 且带 `baseSourceUrl`）：`baseBody` 在普通编辑中**只读**，只能通过「同步上游（rebase）」更新；一切界面编辑统一转为 `TemplateOverlayOp[]` 写入 `overlay`。
     - **用户自建空白/本地模板**（无上游）：继续可直接更新 `baseBody`。
  2. 新增纯函数 `computeOverlayFromBodies(baseBody, targetBody)`（或基于操作意图生成原子 Op 并做规约合并，如对同一 `cardId` 多次 `setCardEnabled` 自动折叠为最新一条，恢复原值时自动消除该 Op），确保 `overlay` 列表简短、无冗余、可逐条解释。
  3. 扩充 `TemplateOverlayOp`（`src/shared/schemas/template.ts`），补全 L1/L2 所需操作：
     - 已有：`addCard`、`removeCard`、`moveCard`、`setCardEnabled`、`patchCard`、`addPool`、`removePool`、`patchPool`、`setGroupMode`、`setFinal`、`setDns`、`setOutput`、`setModules` 等；
     - 补齐：`setEmojiPrefix`、`insertRuleset`（或在 `addCard` 上标记关联自建规则集 `ruleSetId` 与锚点 `beforeCardId` / `afterCardId`）。
  4. 新增「我的二改」查看与单条撤销能力：每条 Op 渲染为白话摘要（如“已停用『🎮 游戏平台』”、“在『🤖 AI 服务』之前插入自建规则『公司内网』”），支持逐条撤销或一键重置回当前上游底座。

### 4.2 模板内嵌策略组隔离（消除全局 `app_cards` 污染 + 修复 Rebase 丢卡）

- **现状问题**：
  1. `importTemplate`（`src/application/templates/index.ts:832`）把导入模板中的每个策略组都写成全局 `app_cards` 记录（`origin: 'user'`）。导两套社区模板就会往用户的「策略组库」塞进 80–100 个杂乱卡片。
  2. `rebaseTemplate`（`src/application/templates/index.ts:946`）重新运行导入器后只取了 `imported.body`，丢弃了 `imported.cards`。一旦上游新增一个策略组（例如新加了 `DeepSeek`），rebase 后它不会写入 `app_cards`，直接变成 `missingCardIds`！
- **改造方案**：
  1. 在 `TemplateBody`（`src/shared/schemas/template.ts`）新增可选字段 `embeddedCards?: AppCard[]`，存放该模板上游解析出来的自带策略组，ID 使用稳定前缀 `tpl:`（或确定性 slug）避免与内置策略组库撞车。
  2. 导入社区模板时，模板自带策略组直接保存在 `baseBody.embeddedCards` 中，**不再写入全局 `app_cards` 表**；全局 `app_cards` 只保留内置策略组库和用户自己创建/收藏的通用策略组。
  3. `resolveTemplateCards(body, globalCards)`（`src/domain/templates/model.ts`）同时查 `body.embeddedCards` 与 `globalCards`（合并构建查找表；模板级 `ref.overrides` 照常生效）。
  4. 这样做带来三个顺带收益：
     - **Rebase 天然原子一致**：替换 `baseBody` 时，上游新增/修改/删除的策略组自动随 `baseBody.embeddedCards` 更新，彻底消灭 `missingCardIds` 隐患；
     - **快照回滚与备份零残留**：时间戳快照存的是完整 `TemplateBody`，回滚不会留下孤儿卡片；
     - **删除模板干净无残留**：删模板不需要清理全局策略组表。

### 4.3 真实社区模板导入器深度强化（INI & YAML）

我们用真实的 `Aethersailor/Custom_Clash.ini`、`Custom_Clash.yaml`、`ACL4SSR_Online_Full.ini` 对照现有导入器代码，发现并必须修复以下 **6 个具体缺陷**：

| # | 现状缺陷（已定位到代码） | 真实模板触发案例 | 修复方案 |
| --- | --- | --- | --- |
| 1 | `acl4ssr-ini.ts:223` 只对 `url-test`/`fallback`/`load-balance` 剥离末尾测速 URL，`select` 组未剥离 | `Aethersailor`: `custom_proxy_group=🎯 全球直连\`select\`[]DIRECT\`https://www.gstatic.com/generate_204` 会把 URL 误当成节点过滤正则 | 对 `select` 组同样识别并剥离尾随的 `http(s)://` 测速 URL 及可选间隔参数 |
| 2 | `acl4ssr-ini.ts:510` 遇到非连续同名目标组时，创建可见的 `xxx（分段规则）` 策略组 | `Aethersailor` 中 `🎯 全球直连` 在顶部、中部、底部出现 3 次，会产生 2 个多余策略组，污染客户端面板 | `AppCard` 新增 `ruleOnly?: boolean` 与 `targetCardId?: string`：编译规则区时按原位置输出规则指向主组，**不输出重复策略组**；UI 中显示为「分段规则」锚点而非独立策略组 |
| 3 | 社区地区正则含 PCRE 负向回顾（lookbehind） | `Aethersailor` 日本组：`(?<!尼\|-)日`；Go RE2（mihomo / sing-box）不支持 lookbehind，会导致正则报错或匹配异常 | 导入地区组时通过 `regex-dialect.ts` 检测 RE2 不兼容语法：已识别为标准地区（HK/TW/JP/SG/US/KR 等）时，默认改用项目内置跨引擎安全地区正则（保留原始正则作参考并报 info 提示）；自定义正则含 lookbehind 时报明确诊断并尽量做等价改写 |
| 4 | `acl4ssr-ini.ts:620` 仍产出旧版 `regionGroups` 而非 beta.4 `pools` | 导入后节点页与策略组页的池结构不统一 | 导入器直接产出标准 `pools`（`region` / `all` / `trait` 池），`mihomo-yaml.ts` 同理 |
| 5 | `mihomo-yaml.ts` 会把规则中引用的不存在策略组静默合成为占位组（验收问题 **C-07**） | 专业编辑器把规则目标改错为 `MissingGroup` 后 lint 零报错、域名测试把它当真实组 | 保留 `unresolvedTargets` 供 `lint/references.ts` 报**错误**（定位到具体行），域名测试遇到不存在的组时明确提示“该策略组未定义，客户端会拒绝加载” |
| 6 | 导入模板未识别 Emoji 前缀，导致 `emojiPrefix` 开关对社区模板无效（验收问题 **C-10**） | ACL4SSR / Aethersailor 组名默认带 Emoji，用户无法一键开关 | 导入时剥离并记录组名前导 Emoji 到元信息，自动设置初始 `emojiPrefix: true`；关闭开关时按去 Emoji 名称编译，打开时恢复原 Emoji 前缀 |

**回归保障**：把真实社区模板的典型结构（以合成/精简 fixture 形式，不拷贝受限仓库原文件，遵守许可边界）纳入 `tests/unit/importers/` 回归套件，覆盖全部 6 种边界。

### 4.4 上游检查与智能 Rebase 流程

1. **手动触发优先，绝不静默覆盖**：用户点「检查上游更新」→ 服务端带 `If-None-Match`（ETag）拉取上游 → 与已存 `upstreamHash` 对比。
2. **有更新时的三步向导**：
   - **看变更**：清晰列出上游新增了哪些分组、删了哪些分组、改了哪些规则源；
   - **看冲突**：自动在新 `baseBody` 上试跑用户的 `overlay`。无冲突直接显示「你的 N 处二改全部无损兼容」；有冲突（如上游删除了你改过默认去向的分组）逐条提供「保留我的改动 / 放弃改动 / 改指到另一个分组」；
   - **确认应用**：写入新 `baseBody` + 解析后的 `overlay`，并自动存一条时间戳快照（`reason: 'upstream-sync'`），随时可一键回滚到更新前。
3. **可选更新提醒**：支持每日/手动批量检查所有追踪上游的模板，在模板卡片上显示「上游有更新」角标（不自动修改线上发布）。

### 4.5 自建规则与社区模板的无缝联动

用户最在意的场景之一是：“在「规则」页自己维护的自定义规则，怎么插进社区模板并跨客户端生效？”

- **在模板页直接插入**：点击「+ 插入我的规则集」→ 选择「规则」页已有的规则集 → 选择走哪个策略（直连 / 手动选择 / 拦截 / 任意已有策略组 / 新建独立策略组）→ 选择插入位置：
  - 快捷档位：**最前面（最高优先级，覆盖社区模板）** / **应用分流之前** / **兜底规则之前**；
  - 精确锚点：插在任意指定策略组卡片之前或之后。
- **底层表示**：在 `overlay` 里写入一条指向该 `ruleSetId` 的 `ruleOnly` 卡片（若复用已有目标组）或独立策略组卡片（若单独建组），编译时由 `planner.ts` 自动按目标客户端拆成原生规则集（Domain / Classical / IP 行为拆分，过滤目标端不支持的规则类型，W15 能力自动生效）。
- **权限联动**：发布时若模板引用了设为「禁止访问」的规则集，给出清晰提示；引用「私密」规则集且发布设为「公开」时提示需改用令牌链接或内联。

---

## 5. 跨客户端规则一致性引擎（核心卖点落地方案）

社区模板（尤其是 Aethersailor 与 ACL4SSR）要同时在 7 个客户端上跑出一致的分流效果，关键在于消除规则集格式与 GeoSite 的断层。

### 5.1 社区模板跨端断层全景

| 社区模板里的规则写法 | mihomo | Stash | sing-box | Surge / Loon / Shadowrocket | Quantumult X |
| --- | --- | --- | --- | --- | --- |
| `clash-domain: .../*.mrs`（Aethersailor 核心写法） | 原生支持 | ❌ 不支持 `.mrs` | ❌ 不支持 `.mrs` | ❌ 不支持 `.mrs` | ❌ 不支持 `.mrs` |
| `clash-classic: .../*.yaml`（`payload:` YAML） | 原生支持 | 原生支持 | ❌ 不支持 YAML | ❌ 不支持 YAML | ❌ 不支持 YAML |
| `[]GEOSITE,<name>` | 原生 / `.mrs` | 仅部分支持 | 需 `.srs` 规则集 | ❌ 无原生 GEOSITE | ❌ 无原生 GEOSITE |
| `[]GEOIP,<name>` | 原生 / `.mrs` | 原生 | 需 `.srs` 规则集 | 原生（部分非国家代码受限） | 仅国家代码原生 |
| `.list`（ACL4SSR 经典列表） | 需转 YAML/text | 原生/转换 | 需转 JSON rule-set | 大部分可直接用 | ❌ 语法不同（`HOST-SUFFIX` 等） |
| 用户自建 `ruleset` | 行为拆分托管 | 行为拆分托管 | JSON rule-set 托管 | 按端转写 `.list` 托管 | 按端转写 QX `.list` 托管 |

### 5.2 三层跨端兼容与转译机制

为了让所有客户端“拿到就能直接跑、分流一致”，编译器与服务端配合实行 **3 层解析策略**（优先级从高到低）：

#### 第一层：已知高频仓库的「兄弟格式」直连映射（零服务端流量、最快）

在 `src/domain/templates/ruleset-equivalents.ts` 中维护确定性的 URL 规则映射表（纯路径改写，不拷贝规则内容）：

1. **MetaCubeX `meta-rules-dat`**：
   - `mihomo`：`meta/geo/geosite/<name>.mrs`、`meta/geo/geoip/<name>.mrs`
   - `sing-box`：`sing/geo/geosite/geosite-<name>.srs`、`sing/geo/geoip/geoip-<name>.srs`
   - `Stash`：`meta/geo/geosite/<name>.yaml`、`meta/geo/geoip/<name>.yaml`
   - `Surge / Loon / Shadowrocket`：`meta/geo/geosite/<name>.list`（经校验格式兼容）或走第二层转译
   - `Quantumult X`：走第二层按需转译（自动完成 `DOMAIN-SUFFIX → HOST-SUFFIX`、`IP-CIDR6 → IP6-CIDR`、剔除 `PROCESS-NAME`）
2. **Aethersailor `Custom_OpenClash_Rules`（已核实其 `rule/` 目录结构）**：
   - 其所有 `.mrs` 规则均配有同源 `.yaml` 与 `.list`（例如 `Custom_Direct_Domain.mrs` ↔ `Custom_Direct_Domain.yaml` ↔ `Custom_Direct.list`；`Game_Download_CDN_Domain.mrs` ↔ `Game_Download_CDN_Domain.yaml` ↔ `Game_Download_CDN.list`）。
   - `mihomo` 直接保留 `.mrs`；`Stash` 自动切到兄弟 `.yaml`；`Surge / Loon / Shadowrocket / QX / sing-box` 自动以兄弟 `.yaml` / `.list` 为源进入第二层转译。
3. **ACL4SSR `ACL4SSR`**：
   - 源本身就是 `.list`，`Surge / Loon / Shadowrocket` 经轻量清洗（剔除注释/不支持类型）可用；`mihomo / Stash / sing-box / QX` 走第二层转译为各自原生格式。

> 所有 GitHub Raw / jsDelivr 链接在输出前继续统一走设置里的「GitHub 镜像加速」规则。

#### 第二层：服务端受控「规则集跨端转译托管」端点（万能兜底，彻底修 C-03）

新增两个受保护的托管输出路由，彻底消灭“Loon/QX 必须用户手动去同步 GeoSite 才有内容”的糟糕体验（验收问题 **C-03**）：

1. **GeoSite 自动按需托管**：`/rules/geosite-<name>-<client>.list`（及 sing-box JSON 变体）
   - 若用户已在「规则」页同步了对应 `geosite-<name>`，优先复用已有缓存；
   - 若用户未手动同步，服务端自动按需拉取 MetaCubeX `meta-rules-dat` 的 `.list`（走 `safeFetch` + GitHub 镜像），按目标客户端语法转译并写入 `remote_ruleset_cache`（默认 TTL 12 小时，支持 ETag / `If-None-Match`）。
2. **远端规则集转译托管**：`/sub/remote/<hash>/<client-format>`
   - 用于把社区模板里的 `.yaml`（`payload:`）或 `.list` 实时转译为：
     - `qx`（Quantumult X `HOST / HOST-SUFFIX / HOST-KEYWORD / IP-CIDR / IP6-CIDR`）
     - `loon` / `surge` / `shadowrocket`（标准 `.list`，剔除不支持的规则类型）
     - `sing-box`（headless rule-set JSON v2/v3 格式，含 `domain` / `domain_suffix` / `domain_keyword` / `ip_cidr`）
     - `clash-domain` / `clash-ipcidr` / `clash-classical`（Stash / mihomo YAML）
   - **防开放代理安全机制**：端点只服务**当前实例已发布模板所引用且登记在白名单（或带服务端 HMAC 签名）中的 URL**，拒绝任意外部 URL 传入，杜绝 SSRF 与带宽滥用；响应体硬上限 5 MB，拉取超时 15 秒；缓存未命中失败时若存在过期缓存则回退 stale 缓存并返回 `X-Cache: STALE`。

#### 第三层：未知二进制 `.mrs` 降级与透明诊断

对于来自小众仓库、既不在兄弟映射表中又无法在服务端解析的纯 `.mrs` URL：
- 导入时可尝试探测同目录 `.yaml` / `.list`（仅在用户触发导入检测时发一次 `HEAD`）；
- 若仍无文本替代，在**多客户端一致性报告**中对非 mihomo 客户端明确标记为「警告：该规则集仅提供 mihomo 二进制格式 `.mrs`，在 `<客户端>` 中已跳过」，并给出“替换为等效文本 URL”的一键入口。

### 5.3 节点接入三类边界（严守既有方案）

- **A 类（mihomo / Stash / Surge）**：模板只声明节点槽位与过滤器，发布时绑定机场订阅 URL，输出 `proxy-providers` / `policy-path`。
- **B 类（sing-box）**：服务端执行基础订阅解析，将节点快照内嵌到 `outbounds` 并按池过滤组装 `selector` / `urltest`。
- **C 类（Quantumult X / Loon / Shadowrocket）**：客户端自行管理节点订阅，配置不覆盖客户端节点；策略组通过正则筛选客户端已有节点；QX 默认安全输出规则片段，保留可选「实验性完整配置」开关与醒目警告。

### 5.4 多客户端一致性面板

在模板详情页的「预览与发布」区，提供横向对比矩阵：
- 展示 7 个客户端对当前模板的**规则覆盖率**（例如：`mihomo 100%`、`Stash 100%`、`sing-box 98%`、`Surge 97%`、`Loon 96%`、`Shadowrocket 95%`、`Quantumult X 91%`）；
- 点击任意客户端即可展开「差异明细」：列出哪些规则集走了兄弟格式映射、哪些走了服务端转译托管、哪些规则类型（如 `PROCESS-NAME`、`AND/OR/NOT` 逻辑规则）因客户端能力限制被降级或跳过。

---

## 6. 界面与交互改版方案

### 6.1 导航与首屏简化

- 保留 5 项主导航：`概览 / 规则 / 发布 / 模板 / 设置`。
- 移除 `/welcome` 强制「新手 / 老手」二选一页面（旧链接直接重定向到 `/`）。
- 概览页在未创建任何模板时，呈现一张主引导卡：**「选一套社区模板，3 步生成全平台配置」**，次级入口为「导入本地 INI/YAML」和「先去管理分流规则」。

### 6.2 模板广场与 3 步极简创建向导（`/templates/new`）

**第一步：选起点（模板广场）**
- 顶部筛选条：
  - 来源：`全部` / `Aethersailor` / `ACL4SSR` / `666OS` / `HenryChiao` / `粘贴 URL 或上传文件` / `官方极简起点`
  - 复杂度：`极简` / `轻量` / `标准` / `完整`
  - 分组模式：`手动选择` / `故障转移`
- 每张社区模板卡片清晰展示：
  - 名称与热度标签（如「推荐」「经典」）
  - 来源作者 + 开源协议徽章（CC-BY-SA-4.0 / GPL-3.0 / AGPL-3.0）
  - 约 N 个策略组 · 约 M 条规则源 · 一句话定位
  - 「预览结构」与「选用此模板」
- 选「粘贴 URL 或上传文件」：支持粘贴任意 subconverter INI 或 mihomo YAML 链接（勾选「追踪上游更新」），或直接拖入本地文件。

**第二步：绑定订阅与选客户端（支持跳过）**
- 勾选你在用的客户端（支持多选，按内核家族清晰分组，标注 A/B/C 类节点接入提示）。
- 选填 1 个或多个机场订阅链接：
  - **修复 D-01 / D-02**：保存绑定前做 URL 协议/格式与私网地址校验，提供「试拉取检测」按钮，直接返回节点数与识别到的地区分布，而非把私网/网页地址一律标成「绑定成功」。
- **修复 C-02**：向导步骤状态持久化到 `sessionStorage`（按草稿 key 保存，完成后清理），刷新浏览器不丢失已选模板、订阅名与客户端列表。

**第三步：立即可用 + 引导二改**
- 展示按所选客户端生成好的发布链接（一键复制 + 二维码 + 一键导入按钮）和多端覆盖率摘要。
- 显著按钮：「微调这个模板（开关分组 / 插入我的规则）→」，自然引导进入 L1/L2。

### 6.3 模板详情页：渐进式工作台（`/templates/$id`）

**顶部上下文栏**
- 左侧：模板名称（可原地重命名）、上游来源徽章（如 `来自 Aethersailor 标准版 · CC-BY-SA-4.0` + 上次同步时间 + `[检查更新]`）。
- 右侧：
  - **`我的二改 (N)` 按钮**：打开侧边抽屉，逐条列出当前在社区底座上做的所有 Overlay 修改，支持单条撤销、全部还原上游。
  - **快捷开关**：分组模式（`手动` / `故障转移`）、**Emoji 前缀开关（修复 C-10）**。
  - **历史快照**（打开时间戳快照抽屉，补全模块具体增删对比，修复 **C-06**）与 **切换专业双栏编辑器**。
  - **防误操作**：保存/新建快照按钮提交中禁用防重复提交（修复 **G-02**），请求携带 `expectedUpdatedAt` 防多标签页静默覆盖（修复 **G-01**）。

**四个主标签页**

1. **分流规则（L1 + L2 主战场）**
   - 顶部操作栏：
     - 主按钮：**`+ 插入我的自建规则`**（从「规则」页选择规则集、选目标策略、选插入位置）；
     - 次按钮：`+ 从策略组库补充分组`（从既有 L1/L2/L3 策略组库挑一个细分分组加入，例如单独拆出 Claude / Steam / Emby）；
     - 搜索过滤 + 仅看已启用 / 仅看我改过的。
   - 策略组列表（按真实分流优先级展示）：
     - 每行提供：**启用开关（L1）**、图标、名称、规则源数量徽章、**默认去向快捷下拉（L2）**、展开详情（查看包含的规则集/GeoSite、修改候选列表顺序、查看分段规则位置）；
     - 用户插入的自建规则集带有醒目的「我的规则」徽章，支持拖拽调序或快捷置顶；
     - 非连续分段规则在对应位置以轻量行「`🎯 全球直连` 的附加规则段（3 项）」呈现，不再伪装成独立策略组。
2. **节点与地区池**
   - 展示社区模板自动识别出的地区池与节点槽位，支持一键启用/停用地区池、查看跨端正则兼容性提示、增删自定义节点池（删除被引用的池时在首个确认框直接列出引用模板，修复 **C-08**）。
3. **增强模块与 DNS**
   - 保留现有模块开关与 DNS 配置（修改仍记入 Overlay），修复高级模式下按钮布局重叠（**C-09**）。
4. **预览、测试与发布**
   - 7 客户端实时编译预览 + **多客户端一致性对照表**；
   - **域名测试**（修复 **C-04**：端口未知采用三值逻辑，不再把所有域名误判为非标端口直连）；
   - **静态检查**（修复 **C-05**：按真实输出规则顺序检查分层，内置/热门社区模板开箱零误报分层警告；修复 **C-07**：缺失策略组报错误并定位行号）；
   - 一键跳转或创建发布（修复 **D-03**：发布表单读取时间戳快照列表，支持首次即固定历史快照）。

---

## 7. 数据模型与 API 变更

### 7.1 数据库迁移（最小增量，保持 1.0.7 / beta.3 无损升级）

新增迁移文件 `src/data/migrations/0007_community_templates_and_cache.sql`（同步注册到 `src/data/migrations/index.ts` 与 `src/data/schema.ts`）：

1. **`templates` 表新增 1 列**：
   - `upstream_meta TEXT`（可空 JSON）：
     ```ts
     type TemplateUpstreamMeta = {
       catalogId?: string;          // 命中内置社区目录时的 ID，自定义 URL 导入为空
       sourceName: string;          // 展示名，如 "Aethersailor · 标准版"
       author?: string;             // 如 "Aethersailor"
       repoUrl?: string;            // 仓库主页
       license?: string;            // SPDX 或说明，如 "CC-BY-SA-4.0"
       format: 'acl4ssr-ini' | 'mihomo-yaml';
       sourceUrl: string;           // 原始上游 URL
       etag?: string;
       contentHash?: string;        // 上次同步时的原文 SHA-256
       lastCheckedAt?: string;
       lastSyncedAt?: string;
       lastSyncStatus?: 'ok' | 'up-to-date' | 'error';
       lastSyncErrorCode?: string;  // 存错误码而非写死中文，前端按 i18n 渲染
       hasUpdate?: boolean;
     };
     ```
2. **`remote_ruleset_cache` 新表**（用于跨端规则转译托管与 GeoSite 按需托管；不进备份导出）：
   ```sql
   CREATE TABLE IF NOT EXISTS remote_ruleset_cache (
     url_hash TEXT PRIMARY KEY,
     url TEXT NOT NULL,
     raw_content TEXT,
     format TEXT NOT NULL,           -- 'list' | 'yaml' | 'text'
     etag TEXT,
     content_hash TEXT,
     last_fetched_at TEXT,
     last_success_at TEXT,
     expires_at TEXT,
     last_status TEXT NOT NULL DEFAULT 'pending',
     last_error_code TEXT,
     byte_size INTEGER NOT NULL DEFAULT 0
   );
   CREATE INDEX IF NOT EXISTS idx_remote_ruleset_cache_expires ON remote_ruleset_cache(expires_at);
   ```
3. **`category_sources` 与 `icon_pack_cache` 新增 `last_success_at TEXT`**：
   - 解决 ACC-NET 中发现的风险：拉取失败时保留上次成功时间，界面清晰区分「上次成功于 … / 最近尝试失败（原因）」；错误存结构化错误码或可翻译 key，不再硬编码中文（修复 **B-03 / F-03**）。

### 7.2 Schema 扩展（全向后兼容）

- `src/shared/schemas/card.ts`：`AppCard` 新增可选字段 `ruleOnly?: boolean`、`targetCardId?: string`、`rawEmoji?: string`。
- `src/shared/schemas/template.ts`：
  - `TemplateBody` 新增可选字段 `embeddedCards?: AppCard[]`；
  - `TemplateOverlayOp` 新增 `setEmojiPrefix`；
  - `TemplateRecord` 新增可选 `upstreamMeta?: TemplateUpstreamMeta | null`。

### 7.3 API 变更清单

| 方法与路径 | 用途 | 关键行为 |
| --- | --- | --- |
| `GET /api/community-templates` | 获取内置社区模板目录 | 支持 `?source=&tier=&mode=` 筛选，返回元数据（不含正文） |
| `POST /api/community-templates/preview` | 拉取并试解析指定 `catalogId` 或 `url` | 走 `safeFetch` + 镜像重写，返回结构摘要、策略组清单、兼容性报告，不落库 |
| `POST /api/templates/from-community` | 从社区目录项或外部 URL 创建模板 | 拉取、解析写入 `baseBody`（含 `embeddedCards`）与 `upstreamMeta`，可选一步创建发布与节点绑定 |
| `POST /api/templates/:id/check-upstream` | 检查上游是否有更新 | 带 `If-None-Match` 检查，更新 `lastCheckedAt` / `hasUpdate`，返回结构化变更预览与 Overlay 冲突探测 |
| `POST /api/templates/:id/sync-upstream` | 应用上游更新（Rebase） | 接收可选 `resolutions`，原子更新 `baseBody` + `embeddedCards` + `overlay` + 记录时间戳快照 |
| `GET /api/templates/:id/modifications` | 获取当前「我的二改」白话清单 | 基于 `overlay` 生成结构化摘要（i18n key + 参数） |
| `DELETE /api/templates/:id/modifications/:opIndex` | 撤销单条二改 | 重放验证通过后保存并记快照 |
| `PUT /api/templates/:id`（增强） | 保存模板 | 新增可选 `expectedUpdatedAt`，不匹配时返回 `409 TEMPLATE_CONFLICT`（修复 **G-01**） |
| `GET /sub/remote/:hash/:clientFormat` | 跨端规则集转译托管 | 仅放行已发布模板引用的白名单 URL（HMAC 或 DB 校验），输出对应客户端原生规则集，带 `ETag` 与缓存 |
| `GET /rules/geosite-:name-:client.list`（增强） | GeoSite 托管端点 | 本地无自建规则集时自动按需拉取 MetaCubeX `.list` 并缓存转译（修复 **C-03**） |

---

## 8. 第一轮实机验收（24 项问题）全量收口对照

本方案不再单独发一版修修补补的 beta.4，而是把 `.tasks/acceptance/ANALYSIS.md` 的全部 24 项问题与社区模板重塑统一收口进 beta.4：

| 分组 | 问题编号 | 处理方式与归属阶段 |
| --- | --- | --- |
| **P0 网络阻断** | **NET-01** | 已由 pi 在 `private-rules-pi` 完成主体修复（默认放行 `198.18.0.0/15` fake-ip）；**C0** 审核补齐 `last_success_at` 与错误码后合入 |
| **P1 配置模板核心** | **C-04**（域名测试无端口误判）、**C-05**（默认模板 25 条分层误报）、**C-07**（缺失策略组不报错）、**C-10**（无 Emoji 开关）、**C-03**（Loon/QX 缺内联站点规则）、**C-02**（向导刷新丢进度） | 全部融入 **C1 / C2 / C3 / C4** 同步解决 |
| **P1 平台可靠性** | **D-03**（发布表单读旧表无法选快照）、**G-01**（多标签静默覆盖）、**D-01/D-02**（绑定私网/网页不校验）、**B-03/F-03**（同步与图标包失败态失真）、**B-04**（删除规则集停在原页无撤销） | 归入 **C0 / C4** 由 pi 在独立 worktree 修复 |
| **P2 体验打磨** | **C-06**（历史对比模块无明细）、**C-08**（删被引用节点池不提前提示）、**C-09**（高级模式按钮重叠）、**G-02**（双击保存两条快照）、**B-01**（规则校验通用错误）、**B-02**（批量导入不能跳过冲突） | 归入 **C4** 统一清扫 |
| **P3 多语言与细节** | **C-01 / F-01 / F-02 / B-02 / C-06** 混用语言、**G-03** 窄屏标题重复 | 归入 **C4** 多语言清扫卡 |
| **发布项** | **E-01**（版本号仍 beta.3） | **C5** 发布 beta.4 时升版本号为 `1.1.0-beta.4` |

---

## 9. 安全、性能与双运行时约束

1. **SSRF 边界清晰**：
   - `198.18.0.0/15`（RFC 2544，SoftRouter / OpenClash / mihomo fake-ip 网段）默认放行（可通过设置关闭）；
   - 环回地址（`127.0.0.0/8`、`::1`）、私有网段（`10/8`、`172.16/12`、`192.168/16`、`fc00::/7`）、链路本地（`169.254/16`、`fe80::/10`）、云元数据地址继续严格拦截。
2. **禁止开放代理**：
   - `/sub/remote/:hash/:clientFormat` 必须校验该 URL 确实出现在至少一个已启用发布对应的模板中（或携带服务端私钥签发的有效签名），拒绝未登记 URL；
   - 限制单文件最大 5 MB、最多重定向 3 次、单次编译并发拉取上限 6，避免慢上游拖垮请求。
3. **Workers + D1 / Node + SQLite 双运行时一致**：
   - 所有导入器、转译器、兄弟格式映射均为纯 TypeScript，不依赖 Node 文件系统或原生二进制；
   - D1 写操作继续使用 `batch` 保持原子性；
   - `remote_ruleset_cache` 设置总条目与 TTL 上限（默认 12h 过期，最多保留 500 条 LRU 淘汰），控制 D1/SQLite 体积。

---

## 10. 分期实施与并行派工计划

> **协作合规提醒**：按 `antigravity-tos-rules` 约束，Gemini 任务卡由用户在**官方原生 `agy`（单账号直连，不走 magpie 网关）**中运行，Claude 只负责写卡、代码审查和全量门禁验收；pi 任务卡由 Claude 在独立 worktree `private-rules-pi` 直接派工、监控与合入。每张小卡开启新会话。

| 阶段 | 目标 | 负责路线 | 关键交付与验收标准 |
| --- | --- | --- | --- |
| **C0 · 先决合入** | 收口 ACC-NET | Claude 审核 pi 已有改动 + pi 小修 | 198.18/15 放行 + `last_success_at` + 结构化错误码 + 图标包刷新测试通过 |
| **C1 · 底座与导入器** | 社区目录 + `embeddedCards` + Base/Overlay 真正分离 + 导入器 6 项修复 | **Gemini**（核心领域逻辑，拆为 C1a 导入器与目录 / C1b Base-Overlay 与 Rebase 两张小卡） | 真实结构 fixture 通过单测；`simple-view` 编辑不再清空 `overlay`；`rebaseTemplate` 新增卡片不丢失；C-07 修复 |
| **C2 · 跨端一致性引擎** | 兄弟格式映射 + `remote_ruleset_cache` + 白名单转译端点 + GeoSite 自动托管 | **pi**（可与 C1b 并行，文件隔离） | Aethersailor `.mrs` 与 `GEOSITE` 编译到 7 客户端全部有效；Loon/QX 无需手动同步即可拿完整规则（C-03 修复）；反开放代理安全测试通过 |
| **C3 · 渐进式前端工作台** | 模板广场 + 3 步持久化向导 + L1/L2 分流编辑页 + 「我的二改」抽屉 + 上游更新对比 + 多端一致性面板 | **Gemini**（拆为 C3a 模板广场与向导 / C3b 详情页与二改抽屉） | 取消 `/welcome` 强制二选一；向导刷新不丢（C-02）；Emoji 开关上线（C-10）；一键插入自建规则集可用 |
| **C4 · 一轮验收余项清扫** | C-04 / C-05（域名测试与分层检查）+ D-03 / G-01 / D-01-02 / B-04 + P2 6 项 + P3 多语言 | **pi**（拆为 2–3 张独立清扫卡，与 C3 并行） | 24 项验收问题全部归零；三档/社区模板默认零分层误报警告 |
| **C5 · 二轮实机验收与 beta.4 发布** | 真实环境复测 + 演练 + 发布 | Codex / 人工复测 + Claude 发布门禁 | 真实机场订阅 + Aethersailor & ACL4SSR 跨端输出通过 `mihomo -t` / `sing-box check` + Loon/QX 实机导入确认 → 升版 `1.1.0-beta.4` → tag / push / Docker `:beta`（`:latest` 维持 `1.0.7`） |

---

## 11. 待你审计拍板的决策清单

请你审阅以下 7 项关键决策，回复同意或提出调整意见，确认后我即按 C0 → C1/C2 拆卡推进：

| 编号 | 决策点 | 推荐方案 | 备选方案 |
| --- | --- | --- | --- |
| **K1** | 社区目录首批收录范围 | 收录 **ACL4SSR**（CC-BY-SA）、**Aethersailor**（CC-BY-SA）、**666OS/YYDS**（GPL-3.0）、**HenryChiao**（AGPL-3.0 链接索引）；无许可证仓库不进内置目录，仅支持用户粘贴 URL 导入 | 再精简，仅收录 ACL4SSR + Aethersailor 两家 |
| **K2** | 社区模板自带策略组的存储方式 | 存在模板 `baseBody.embeddedCards` 中，与全局「策略组库」完全隔离，Rebase 与快照天然原子一致 | 写入全局 `app_cards` 表并增加 `template_id` 外键列 |
| **K3** | 既有「新手 / 老手」首屏与自研三档预设的去向 | 取消 `/welcome` 强制二选一；原有三档预设收进模板广场的「官方极简起点」折叠区，老数据完全兼容 | 保留 `/welcome` 欢迎页，但把选项改为“从社区模板开始 / 导入现有配置 / 管理分流规则” |
| **K4** | 非 mihomo 客户端遇到 `.mrs` 的处理 | 已知仓库走兄弟 `.yaml`/`.list`/`.srs` 映射 → 服务端白名单转译托管；未知纯 `.mrs` 尝试探测同目录文本版，失败则在一致性报告标警告 | 不做服务端转译，只做兄弟 URL 映射，不兼容的一律提示跳过 |
| **K5** | 上游模板更新策略 | 默认**手动点击检查更新**，展示结构化 Diff 与二改冲突，用户确认后应用并自动存快照；支持开启“检测到更新时仅显示角标提醒” | 支持按周期自动静默 Rebase（风险：上游变动可能无预警影响线上设备） |
| **K6** | 原生 QX / Loon 社区配置（如 Repcz/Tool）导入 | 放至下一期；本期专注把 subconverter INI + mihomo YAML 导入后稳定编译到 7 端 | 本期同步开发 Loon/QX 原生导入器（会显著拉长 beta.4 周期） |
| **K7** | C0 先决动作 | 审核设计的同时，先由我审核并合入 pi 在 `private-rules-pi` 已经写好的 `ACC-NET`（解决 fake-ip 下所有远程拉取失败），为后续社区模板拉取扫清障碍 | 等全部设计敲定并重新开分支后再统一处理 |
