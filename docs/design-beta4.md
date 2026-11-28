# 1.1.0-beta.4 总设计（大版本）

> 状态：**已批准（2026-11-28，F1–F7 均按推荐）**。基线：1.1.0-beta.3（`01e810d`，已发布）。
> beta.4 合并以下内容为**一个版本**：
>
> - `docs/design-revision-r3-workbench.md`（r3.1）的全部内容（原计划拆成 beta.4/5/6，现合并）；
> - 本文新增的 **§A 内置策略组库 v2**（替代 `docs/policy-groups-catalog.md` 草案，即 D14）；
> - 本文新增的 **§B 规则来源调研与迁移**；
> - 本文新增的 **§C Telegram Bot 更新**。
>
> 细节以 r3.1 为准的章节，本文只列要点并注明出处。

---

## 0. beta.4 范围一览

| 块                   | 内容                                                                                                 | 详细设计                                                       |
| -------------------- | ---------------------------------------------------------------------------------------------------- | -------------------------------------------------------------- |
| W1 应用              | 两级分类（内核家族 → 平台），官方图标本地化，新增 9 个应用                                           | r3.1 §1.1–1.2；调研见 `docs/research/client-survey-2026-11.md` |
| W2 图标              | 节点池、策略组、模块、规则集统一用外部图标包（Qure → lige → 扩展），可逐项覆盖，不用 emoji、不用字母 | r3.1 §1.3                                                      |
| W3 总览              | 8 张卡片的概括页                                                                                     | r3.1 §2                                                        |
| W4 发布中心          | 订阅中心更名为发布中心，作为唯一出口                                                                 | r3.1 §3                                                        |
| W5 规则页            | 公开 / 私密 / 禁止访问三态、新排布、**修复搜索跳变**                                                 | r3.1 §3.5                                                      |
| W6 积木化            | 节点池、策略组、模块成为一等对象；模板是积木的组合                                                   | r3.1 §4.1                                                      |
| W7 改动与历史        | 内置内容直接编辑、「我的改动」、时间戳快照、名字不带版本                                             | r3.1 §4.2                                                      |
| W8 入场              | 首次使用询问新手 / 老手；三档入场模板                                                                | r3.1 §4.3 + 本文 §A.4                                          |
| W9 专业模式          | 双栏编辑器、结构图、域名测试、导入拆积木                                                             | r3.1 §5.0–5.3                                                  |
| W10 设置             | 备份去掉「(v2)」，地理数据来源                                                                       | r3.1 §5.5                                                      |
| **W11 策略组库 v2**  | 三层粒度：合并类 → 细分站点 → 社区补充                                                               | **本文 §A**                                                    |
| **W12 规则来源**     | 内置来源换代（blackmatrix7 已归档）                                                                  | **本文 §B**                                                    |
| **W13 Telegram Bot** | 跟上 1.1 的模板、发布、机场订阅                                                                      | **本文 §C**                                                    |
| W14 其他客户端       | 原 T2/T3：档位、池、模块编译到 Stash、sing-box、Surge、Loon、QX、Shadowrocket                        | 对照官方文档逐项核实                                           |
| **W15 规则类型兼容** | 分流规则输出按客户端过滤不支持的规则类型（beta.3 用户报告）                                          | **本文 §G**                                                    |

---

## A. 内置策略组库 v2

### A.1 调研结论

**1. GeoSite 已经提供了「合并类」和「细分站点」两种粒度。**

v2fly/domain-list-community（MIT）共有 1558 个列表，其中 121 个是 `category-*` 合并类，其余基本是单站点（`openai`、`netflix`、`github`…）。MetaCubeX/meta-rules-dat（GPL-3.0）把它们编译成 mihomo 的 `.mrs`、`.yaml` 和**纯文本 `.list`**，sing 分支另有 `.srs`。

与本项目相关的合并类（节选）：

| 领域       | 合并类                                                                    | 对应的细分站点（举例）                                                    |
| ---------- | ------------------------------------------------------------------------- | ------------------------------------------------------------------------- |
| AI         | `category-ai-!cn`、`category-ai-chat-!cn`、`category-ai-cn`               | `openai`、`anthropic`、`google-gemini`、`xai`、`perplexity`               |
| 通讯       | `category-communication`、`category-voip`                                 | `telegram`、`discord`、`whatsapp`、`line`、`zoom`                         |
| 社交       | `category-social-media-!cn`                                               | `twitter`、`facebook`、`instagram`、`reddit`                              |
| 流媒体     | `category-media`、`category-entertainment`、`category-emby`               | `youtube`、`netflix`、`disney`、`hbo`、`primevideo`、`spotify`、`bahamut` |
| 游戏       | `category-games`、`category-games-cn`、`category-game-platforms-download` | `steam`、`epicgames`、`playstation`、`nintendo`                           |
| 开发       | `category-dev`、`category-container`                                      | `github`、`docker`、`gitlab`、`npmjs`                                     |
| 学术       | `category-scholar-!cn`                                                    | —                                                                         |
| 网盘与办公 | `category-netdisk-!cn`                                                    | `onedrive`、`dropbox`、`notion`                                           |
| 电商与金融 | `category-ecommerce`、`category-finance`、`category-cryptocurrency`       | `paypal`、`amazon`                                                        |
| 下载       | `category-pt`、`category-public-tracker`                                  | —                                                                         |
| 隐私       | `category-ads-all`、`category-telemetry`                                  | —                                                                         |
| 其他       | `category-speedtest`、`category-ntp`、`category-doh`                      | —                                                                         |
| 国内       | `cn`、`category-games@cn`、`category-cdn-cn`                              | `apple@cn`、`microsoft@cn`                                                |

**2. Aethersailor/Custom_OpenClash_Rules 的分档方案**（CC-BY-SA-4.0，6.9k★，OpenClash dev 版内置）。我读了它 4 个档位的 ini，统计如下（只引用结构事实，不复制文件内容）：

| 档位     | 策略组数 | 规则条目数 | 结构特点                                                                                                                                                                                                                                 |
| -------- | -------- | ---------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 极简 GFW | 3        | 5          | 手动选择 / 自动选择 / 直连；只代理 GFW 列表，其余直连                                                                                                                                                                                    |
| 轻量     | 19       | 24         | 只有大块：Google、Apple、微软、游戏、Steam、GitHub、测速，加 6 个地区节点组                                                                                                                                                              |
| 标准     | 35       | 45         | 加入 AI、通讯、社交、TikTok、YouTube、Netflix、Disney+、HBO、Prime、AppleTV+、Emby、Spotify、巴哈姆特、国外媒体、国外电商                                                                                                                |
| 重度     | 63       | 63         | AI 拆成 ChatGPT / Copilot / Claude / Gemini / Grok / 国外AI / 国内AI；通讯拆出 Telegram / Discord / Zoom / Talkatone；另加开发者、容器、学术、新闻、加密货币、PayPal、OneDrive、PT、国外域名；地区组扩到 12 个，另有家宽节点、低倍率节点 |

另外每个档位都有「故障转移版」：主要业务组从 `select` 改为 `fallback`。作者特别提醒：`fallback` 只检测连通性，**判断不了是否能解锁流媒体或 AI**。

它的**规则顺序**值得照搬这个思路（不照搬内容）：

1. 私有网段，以及自定义直连、自定义代理例外
2. 国内游戏、游戏下载 CDN 直连，PT / Tracker 直连
3. **细分站点在前**（Telegram、OpenAI、Netflix…）
4. **合并类在后**（`category-ai-!cn`、`category-media`…）
5. `gfw` 兜底
6. GEOIP 段（telegram、twitter、google、netflix…，带 `no-resolve`）
7. `geolocation-!cn`
8. `cn` 与 `GEOIP,cn`
9. 非标准端口
10. FINAL

**3. 社区规则的现状**（2026-11-28 查询）：

| 仓库                                      | 许可证       | 状态                              | 用途                                                         |
| ----------------------------------------- | ------------ | --------------------------------- | ------------------------------------------------------------ |
| v2fly/domain-list-community               | MIT          | 活跃                              | GeoSite 的源头                                               |
| MetaCubeX/meta-rules-dat                  | GPL-3.0      | 活跃                              | mrs / srs / list / yaml 成品，**本项目默认**                 |
| Loyalsoldier/v2ray-rules-dat、clash-rules | GPL-3.0      | 活跃                              | 增强版 GeoSite / GeoIP                                       |
| DustinWin/ruleset_geodata                 | GPL-3.0      | 活跃                              | mihomo / sing-box 规则集                                     |
| ACL4SSR/ACL4SSR                           | CC-BY-SA-4.0 | 活跃                              | 老牌 ini 与 list                                             |
| SukkaW/Surge                              | AGPL-3.0     | 活跃                              | Surge 系高质量规则                                           |
| Accademia/Additional_Rule_For_Clash       | MIT          | 活跃（2026-05 后少更新）          | 补充规则                                                     |
| **blackmatrix7/ios_rule_script**          | GPL-2.0      | **已归档**（最后推送 2026-10-27） | **本项目内置目录 `src/builtin/catalog.ts` 当前引用了 35 处** |

**许可原则**：本项目**只引用这些仓库的 URL 或 GeoSite 名称**，由客户端或本项目服务端在运行时拉取。不把它们的内容拷进本仓库。CC-BY-SA 与 GPL 的内容在发布页注明来源。

### A.2 策略组的三层粒度

每个内置策略组都标明自己属于哪一层：

| 层              | 含义                     | 例子                                                                | 规则来源                                     |
| --------------- | ------------------------ | ------------------------------------------------------------------- | -------------------------------------------- |
| **L1 合并类**   | 一个组覆盖一整个领域     | 「AI 服务」=`category-ai-!cn`；「国外媒体」=`category-media`        | GeoSite `category-*`                         |
| **L2 细分站点** | 一个组只管一个网站或品牌 | 「ChatGPT」=`openai`；「Claude」=`anthropic`；「Netflix」=`netflix` | GeoSite 单站点                               |
| **L3 社区补充** | GeoSite 没有或不够准的   | 游戏下载 CDN、非标端口、IPTV、加密 DNS                              | 用户指定的社区规则 URL，或本项目的自建规则集 |

**同时启用 L1 与 L2 时**，例如「AI 服务」和「ChatGPT」都开：

- 编译器自动把 L2 排在 L1 之前，保证 ChatGPT 的流量先命中自己的组。
- 界面显示「ChatGPT 从 AI 服务中拆出」的提示。
- 新增静态检查：如果 L2 排在 L1 后面（用户在专业模式手动调了顺序），在「问题」里报「此组被 AI 服务完全遮蔽」。

**每个策略组的字段**：名称、图标（图标包匹配，可覆盖）、层级、领域分类（沿用 15 类）、规则来源列表（GeoSite 名、IP 规则、社区 URL）、默认去向（可选节点池或 DIRECT/REJECT）、推荐节点池（例如 Netflix 推荐「美国池」）、默认组类型（select 或 fallback）、适用档位，以及一段白话说明。

### A.3 内置清单的规模

清单按领域列出，每个领域先给 L1，再给 L2：

| 领域                  | L1                                                            | L2（入选标准：GeoSite 有独立列表，且国内用户常用）                                                     |
| --------------------- | ------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------ |
| 基础                  | 节点选择、自动选择、直连、拦截、漏网之鱼                      | —                                                                                                      |
| AI                    | AI 服务（境外）、国内 AI                                      | ChatGPT、Claude、Gemini、Copilot、Grok、Perplexity                                                     |
| 通讯                  | 即时通讯                                                      | Telegram、Discord、WhatsApp、LINE、Zoom                                                                |
| 社交                  | 社交媒体                                                      | X (Twitter)、Facebook / Instagram、Reddit、TikTok                                                      |
| 国际流媒体            | 国外媒体                                                      | YouTube、Netflix、Disney+、HBO Max、Prime Video、Apple TV+（Emby 只有合并类 `category-emby`，归入 L1） |
| 港澳台流媒体          | —                                                             | 巴哈姆特、TVB；Bilibili 港澳台无独立列表，转为 L3                                                      |
| 音乐                  | —                                                             | Spotify、Apple Music；YouTube Music 无独立列表，随 YouTube                                             |
| 游戏                  | 游戏平台、游戏下载（直连）                                    | Steam、Epic、PlayStation、Xbox、Nintendo                                                               |
| 开发者                | 开发者服务、容器                                              | GitHub、Docker Hub、npm、Hugging Face                                                                  |
| 学术                  | 学术资源                                                      | —                                                                                                      |
| 云与办公              | 境外网盘                                                      | OneDrive、Dropbox、Notion；Google Drive 随 Google 服务                                                 |
| Apple / 微软 / Google | —                                                             | Apple 服务、微软服务、Google 服务、Google FCM；Apple 推送无独立列表，转为 L3（IP 段）                  |
| 金融 / 购物           | 国外电商、加密货币                                            | PayPal、Amazon                                                                                         |
| 隐私与广告            | 广告拦截、追踪拦截                                            | —                                                                                                      |
| 国内                  | 国内直连、国内 CDN                                            | —                                                                                                      |
| 其他                  | 测速、PT 与 Tracker（直连）、非标端口、国外域名兜底、GFW 兜底 | —                                                                                                      |

合计约 **80 个**，其中 L1 约 25 个、L2 约 50 个、L3 约 5 个。`docs/policy-groups-catalog.md` 改写为这份清单的完整版。

**已核对**：上表 L2 名称都已在 v2fly/domain-list-community 中逐个核对（2026-11-28），不存在的已注明。注意 `gfw` 不在 v2fly 中，由 MetaCubeX 和 Loyalsoldier 额外提供，换用其他来源时要单独检查。

**每个 GeoSite 名称都在 CI 里校验**：拉取 MetaCubeX 的目录，确认对应的 `.list` 和 `.mrs` 存在。原清单里标「待核实」的 31 项也走这一步。名称不存在则测试失败。

### A.4 三档入场模板（对照调研重新定档）

| 档位     | 对应 Aethersailor 的哪一档 | 策略组                                                                                                   | 节点池                        | 模块                                  |
| -------- | -------------------------- | -------------------------------------------------------------------------------------------------------- | ----------------------------- | ------------------------------------- |
| **简易** | 介于极简 GFW 与轻量之间    | 节点选择、自动选择、直连、拦截、漏网之鱼，再加 **4 个 L1**：AI 服务、国外媒体、Google、Apple。约 9 个组  | 全部节点                      | DNS 防泄漏                            |
| **进阶** | 约等于标准                 | L1 全开，加 L2：ChatGPT、Telegram、YouTube、Netflix、Disney+、TikTok、Spotify、GitHub、Steam。约 30 个组 | 6 个地区池 + 全部节点         | DNS 防泄漏、嗅探、QUIC 屏蔽、广告拦截 |
| **专业** | 约等于重度                 | L1 与 L2 全开，加 L3。约 60 个组                                                                         | 12 个地区池、家宽池、低倍率池 | 全部模块（TUN 仍然默认关闭）          |

- 每档另有一个「**故障转移**」开关：主要业务组改用 `fallback`。开关旁边附上「判断不了解锁」的提醒。
- 入场之后都是普通模板，可以随意增删积木（W6），用户自己的修改按 W7 的规则记录。

---

## B. 规则来源调研与迁移

### B.1 问题

`src/builtin/catalog.ts` 的内置规则目录有 35 处指向 **blackmatrix7/ios_rule_script**。这个仓库已归档，不会再更新，规则会逐渐过时。

### B.2 方案

- **默认来源改为 MetaCubeX meta-rules-dat**：
  - mihomo 与 Stash 用 `.mrs`。
  - sing-box 用 `.srs`。
  - Surge、Loon、QX、Shadowrocket 由**本项目服务端**拉取 `.list` 纯文本，再按客户端格式输出。复用 1.0.x 已有的 `geosite` 来源类型和各客户端格式化器，不新增转换器。
  - 来源跟随 r3.1 §5.5.2 的「地理数据来源」设置，可换成 Loyalsoldier 或自定义地址。
- **迁移已有数据**：
  - 引用 blackmatrix7 的内置规则集，按名称映射到对应的 GeoSite 名。映射表由 CI 校验，例如 `OpenAI` → `openai`，`Netflix` → `netflix`。
  - 找不到对应名称的，保留原 URL，在规则页标「上游已归档，建议替换」，**不自动删除**。
  - 用户自建的、引用 blackmatrix7 URL 的规则源**不改动**，只显示同样的提示。
- **社区补充（L3）**：内置一份「推荐社区规则」清单，每条写明仓库、许可证、最近更新时间和适用客户端。用户主动添加时才会引用，默认不启用。
- **健康检查**：同步时，如果上游 404、超过 180 天未更新，或仓库已归档（通过 GitHub API 判断，可关闭），在总览的「待处理」卡片里提示。

### B.3 实施记录（B4-B1）

- 已核对 MetaCubeX `meta` 分支 `geo/geosite/*.list` 与 `geo/geoip/*.list`（`curl -sI` 均返回 HTTP 200），`src/builtin/catalog.ts` 原 30 条 `blackmatrix7` 条目**全部**完成映射（未映射条目数为 **0**；`gaming-steam-cn` → `steam@cn`，`infra-tunnel-direct` → `tailscale` 均存在且已映射）：
  - 细分站点 / 品牌：`ai-openai` → `openai`、`ai-claude` → `anthropic`、`ai-gemini` → `google-gemini`、`ai-copilot` → `github-copilot`、`streaming-youtube` → `youtube`、`streaming-netflix` → `netflix`、`streaming-disney` → `disney`、`streaming-bilibili` → `bilibili`、`streaming-spotify` → `spotify`、`streaming-tiktok` → `tiktok`、`streaming-apple-tv` → `apple-tvplus`、`social-telegram` → `telegram`、`social-twitter` → `twitter`、`social-discord` → `discord`、`social-facebook` → `facebook`、`gaming-steam` → `steam`、`gaming-steam-cn` → `steam@cn`、`gaming-epic` → `epicgames`、`infra-github` → `github`、`infra-google` → `google`、`infra-google-fcm` → `googlefcm`、`infra-apple` → `apple`、`infra-microsoft` → `microsoft`、`infra-onedrive` → `onedrive`、`infra-tunnel-direct` → `tailscale`、`other-paypal` → `paypal`。
  - 合并类：`streaming-global` → `category-media`、`gaming-all` → `category-games`、`infra-encrypted-dns` → `category-doh`、`other-speedtest` → `category-speedtest`。
  - 附带 GeoIP 映射（`noResolve: true`）：`streaming-netflix`（`geoip/netflix`）、`social-telegram`（`geoip/telegram`）、`social-twitter`（`geoip/twitter`）、`social-facebook`（`geoip/facebook`）、`infra-google`（`geoip/google`）。
- 未映射条目：0 条；`catalogEntrySchema` 与 `CatalogItem` 已支持可选 `upstreamStatus: 'archived'`，`CATALOG_PROVIDERS.blackmatrix7` 已标明 `GPL-2.0` 与已归档，用户自建规则源含 blackmatrix7 URL 时保持原库数据不变，仅在目录列表结果中带出 `upstreamStatus: 'archived'`。

---

## C. Telegram Bot 更新

### C.1 现状（1.0.x 时代）

- 命令：`/start` `/help` `/status` `/rules` `/sources` `/sync`，外加 `/categories`、`/subscriptions`、`/panel`、`/cancel` 等别名。
- 提供 Mini App（`web_app` 菜单按钮，会话 7 天上限）。
- 通知：同步失败、同步完成、安全告警；支持即时 / 汇总 / 关闭三种模式。
- **它完全不知道 1.1 的配置模板、发布、机场订阅和节点池。**

### C.2 新命令表

| 命令                         | 作用                         | 输出                                                                                              |
| ---------------------------- | ---------------------------- | ------------------------------------------------------------------------------------------------- |
| `/start`                     | 首页                         | 总览摘要（与 W3 同源）+ 快捷按钮：发布、机场、同步、打开面板                                      |
| `/links`                     | **发布中心**                 | 按应用列出我的发布；每条可「复制链接」「二维码」（直接发送 PNG 图片）。默认用已选应用筛选，可切换 |
| `/airports`                  | 机场订阅                     | 每条订阅的节点数、已用 / 总流量、到期日、同步状态，可「立即同步」                                 |
| `/route <域名或IP>`          | 域名测试（W9 §5.2 的精简版） | 「命中规则 → 策略组 → 节点池」一行结论 + 「在面板中查看详情」按钮                                 |
| `/rules`                     | 规则浏览与搜索               | 保留；增加三态标记（公开 / 私密 / 禁止访问），可切换状态（需二次确认）                            |
| `/templates`                 | 模板一览                     | 档位、输出客户端；可「试算」并发送输出摘要                                                        |
| `/sources` `/sync` `/status` | 保留                         | 字段跟随 1.1 更新                                                                                 |
| `/settings`                  | Bot 设置                     | 通知种类、汇总时间、静音；绑定默认应用                                                            |
| `/help`                      | 帮助                         | 更新为 1.1 的说法                                                                                 |

`/categories`、`/subscriptions` 等旧别名保留一个版本，回复时提示新命令名。

### C.3 新通知

| 事件                                     | 默认 | 说明               |
| ---------------------------------------- | ---- | ------------------ |
| 机场订阅流量用到 80% / 95%               | 开   | 每个阈值只提醒一次 |
| 机场订阅 7 天 / 1 天后到期               | 开   |                    |
| 机场订阅同步失败或节点数骤降 50% 以上    | 开   | 可能是机场换了地址 |
| 规则上游 404、已归档或长期未更新（§B.2） | 汇总 |                    |
| 内置模板或积木有新默认（W7）             | 汇总 | 附「查看变化」按钮 |
| 发布链接被新的客户端类型首次拉取         | 关   | 依赖 E7 的拉取计数 |
| 令牌被重置、登录异常                     | 开   | 沿用安全告警       |

### C.4 Mini App

- 打开后直接进入**手机布局**的面板，默认首页是发布中心。
- 主题跟随 Telegram（沿用 `src/web/lib/telegram/theme.ts`）。
- 复制和二维码改用 Telegram WebApp API，在 Telegram 内可靠可用。

### C.5 安全

- 改动类操作（切换规则状态、重置令牌、立即同步）都需要**按钮二次确认**，并写入审计日志。现有的 `telegramAuditMiddleware` 继续生效。
- `/links` 发出的链接带令牌：**只发送到已绑定用户的私聊**，在群组里调用时只回复「请私聊使用」。
- 二维码图片在服务端生成，不经过第三方服务。

---

## D. 发布与迁移

- **数据迁移**：beta.3 → beta.4 的迁移可逆。
  - 模板拆成「模板 + 积木引用」。
  - 内置积木只存「我的改动」。
  - blackmatrix7 引用按 §B.2 映射。
  - 规则开关不改，只在界面上合成三态。
- **兼容红线**：
  - 所有旧链接地址与输出字节**保持不变**，除非是有意的改动，例如来源换代。有意改动逐条列入发布说明。
  - 1.0.7 的黄金测试继续有效；beta.3 的输出另存一套黄金文件用来对比。
- **演练**：1.0.7 → beta.4、beta.3 → beta.4、回退（含 1.1 备份导入 1.0.7，见 r3.1 §5.5.1）。Node 与 D1（auto / migrate）都要跑。
- **体积**：首屏预算不变（120KB）。专业编辑器、结构图、总览图表都单独分包、懒加载，各设预算。
- **发布**：tag `v1.1.0-beta.4`，Docker 发布 `:1.1.0-beta.4` 和 `:beta`。`:latest` 仍为 1.0.7，不合并 main。

## G. 规则类型兼容修复（W15，beta.3 用户报告）

**现象（2026-11-28 用户报告）**：订阅中心为 iOS 客户端输出的规则集中包含 PROCESS-NAME 等 iOS 不支持的规则，客户端解析报错。

**原因**：1.0.7 只认 10 种规则类型，解析器会丢弃其他类型，所以上游列表里的 PROCESS-NAME 从未进入输出。1.1 扩展为 14 种（新增 PROCESS-NAME、DOMAIN-REGEX、URL-REGEX、USER-AGENT、NETWORK 等），上游同步来的这类规则因此被保留。`src/domain/formatters/index.ts` 只对 Loon、QX 做了过滤；Shadowrocket、Surge、Egern、Surfboard 的 `.list`，以及 Stash 的 YAML、sing-box 的 JSON，都原样输出。

**修复方案**：

1. （调研见 `docs/research/rule-type-support-2026-11.md`）建一张「客户端 × 规则类型」支持矩阵（`src/shared/rule-type-support.ts`），每格写明支持 / 不支持（忽略） / 不支持（报错），并注明官方来源。
2. 规则集输出时，按矩阵**静默丢弃**不支持的行，并写入兼容性报告。这一做法沿用 Loon/QX 的现状。规则集详情页显示「此规则在 X 客户端中被跳过」。
3. 同时覆盖 iOS 与 macOS 的客户端：Surge 与 Stash 的官方文档写明 iOS 版会忽略进程规则，所以 `-surge.list` 和 `.yaml`（`.yaml` 也供给 mihomo 系桌面客户端）**保留** PROCESS-NAME，不另设桌面专用链接。Shadowrocket、Egern、Loon、QX、sing-box 没有官方支持依据，一律 drop。（实施中修正，2026-11-28）
4. 模板编译器（完整配置）使用同一张矩阵，避免同类问题。
5. 回归测试：对每个客户端，断言其输出中不含矩阵标为不支持的类型。1.0.7 黄金文件不受影响，因为 1.0.7 数据中不存在这些新类型；如有差异，按有意改动逐条列出。

**临时规避**：把含 PROCESS-NAME 的规则停用，或单独放进只给桌面客户端订阅的规则集。

**排期**：P2 阶段（规则页相关），排在 W5b 之后。

## E. 工作拆分建议（beta.4 内部）

| 阶段          | 内容                                                 | 依赖                         |
| ------------- | ---------------------------------------------------- | ---------------------------- |
| P1 地基       | W6 积木数据模型 + W7 改动与快照 + 迁移 + §B 来源换代 | —                            |
| P2 页面       | W1、W2、W3、W4、W5（含搜索修复，可最先单独做）、W10  | P1 的数据模型                |
| P3 策略组库   | §A 清单、三档重定、CI 校验 GeoSite 名称              | P1                           |
| P4 专业模式   | W9 编辑器、结构图、域名测试、导入                    | P1、P3                       |
| P5 Bot        | §C                                                   | P2 的发布中心、P4 的域名测试 |
| P6 其他客户端 | W14                                                  | P3                           |
| P7 收尾       | 演练、真机清单、发布                                 | 全部                         |

搜索跳变是现有 bug，**放在 P2 最前面先修**。

---

## F. 待你决定

| #   | 问题                                                                                  | 推荐                                         |
| --- | ------------------------------------------------------------------------------------- | -------------------------------------------- |
| F1  | 策略组分 L1 合并类 / L2 细分站点 / L3 社区补充三层；L1 与 L2 同时启用时自动把 L2 排前 | **是**                                       |
| F2  | 内置清单约 80 个（§A.3），替代原 D14 草案                                             | **是**（清单细节你可以在文档里直接删改）     |
| F3  | 三档按 §A.4 重新定档，并提供「故障转移」开关                                          | **是**                                       |
| F4  | 默认规则来源从 blackmatrix7 换为 MetaCubeX；找不到对应的保留原样并提示                | **是**                                       |
| F5  | 归档检测通过 GitHub API 进行（会向 GitHub 发请求，可在设置中关闭）                    | **是**，默认开                               |
| F6  | Telegram 按 §C 更新；`/links` 只在私聊发送带令牌的链接                                | **是**                                       |
| F7  | beta.4 一次合并 r3.1 全部内容（原计划拆成 3 个版本）                                  | 按你的要求**是**；代价是周期更长，中间不发版 |
| —   | r3.1 的 E1–E12                                                                        | 仍待确认                                     |
