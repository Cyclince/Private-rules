# Private Rules 1.1.0 真机验证清单（Device Test Checklist）

本文档列出所有支持客户端在 **真机 / 真实客户端环境** 下的必检验证项。重点覆盖 **C 类客户端（Loon、Quantumult X、Shadowrocket）** 的安全默认行为、导入方式、是否会覆盖用户已有节点订阅、节点筛选与分流正确性，以及 A/B 类客户端回归核对。

> **状态说明（1.1.0 M5.3）**：Loon 与 Quantumult X 的**完整配置模式**目前尚未完成真机实测，因此发布上的「实验性完整配置」开关默认关闭；默认仅输出「仅规则资源」模式，避免误导入覆盖用户已有节点订阅。完成下方对应客户端全部勾选并确认无误后，方可评估调整默认策略。
>
> **beta.4 新增**：§0 是 beta.4 本版必须核对的项目（规则类型过滤、发布中心、Telegram、流量到期、拉取动态、专业编辑手机端），§0B 是 beta.3 项目保留作回归核对。

---

## 通用前置准备

1. 准备一台已部署 Private Rules 1.1.0 的测试实例（确保 `BASE_URL`、`SESSION_SECRET`、`RULE_TOKEN` 均已正确配置）。
2. 在「配置模板」中分别准备两组测试发布：
   - **纯规则发布（无节点绑定）**：`access = public` 与 `access = token` 各一；
   - **含节点发布（已绑定机场节点槽）**：确认 `access` 强制只能为 `token` 或 `disabled`，无法切换为 `public`；访问 `/p/:slug/<file>` 返回 `404`。
3. 导入前，先在客户端内 **导出/备份现有主配置与节点订阅**。

---

## 0. beta.4 重点核对项（本版新增）

### 0.1 准备：造一份「带新规则类型」的规则集

- [ ] **造数据**：在「分流规则 → 规则」新建一个规则集，手工加几条 1.1 才支持的类型：`PROCESS-NAME,Spotify`、`DOMAIN-REGEX,^ad[0-9]+\.`、`URL-REGEX,^https?://.*\.m3u8`、`USER-AGENT,SomeApp/*`、`NETWORK,UDP`；再加几条 1.0.7 就支持、升级后必须原样保留的：`IP-ASN,13335`、`GEOSITE,category-media`、`GEOIP,CN`；再从任一上游来源同步一份含 `PROCESS-NAME` 的列表。
  → **预期**：后端接受这些类型，规则集详情页能列出它们；发布中心能看到这条规则集的链接。

### 0.2 逐客户端：规则集不再报错（重点 PROCESS-NAME）

对每个客户端：发布中心 → 选该软件 → 复制对应后缀的地址 → 在客户端里作为远程规则资源导入/更新。**每一步都要看客户端有没有报错日志或红字**，再看文件里到底有没有这条规则。

| 客户端 | 被复制的后缀 | 步骤 | 预期 |
| --- | --- | --- | --- |
| Surge（iOS / Mac） | `-surge.list` | 远程规则 → 添加地址并更新 | 导入无报错。文件里**保留** `PROCESS-NAME`：iOS 上被忽略且不报错，Mac 上生效。`DOMAIN-REGEX` / `URL-REGEX` / `USER-AGENT` / `IP-ASN` / `GEOIP` 保留，`NETWORK` 写成 `PROTOCOL` |
| Shadowrocket | `-shadowrocket.list` | 配置 → 添加配置 URL → 更新 | 导入无报错。文件里**不含** `PROCESS-NAME` / `DOMAIN-REGEX` / `URL-REGEX` / `USER-AGENT` / `NETWORK`；`GEOSITE` / `GEOIP` / `IP-ASN` **保留**（1.0.7 就输出这三类，升级不能丢） |
| Loon | `-loon.list` | 配置 → 规则 → 远程规则 → 添加地址并更新 | 导入无报错。不含 `PROCESS-NAME`；`DST-PORT` 写成 `DEST-PORT`，`NETWORK` 写成 `PROTOCOL`；`GEOIP` / `IP-ASN` / `USER-AGENT` / `URL-REGEX` 保留 |
| Quantumult X | `-qx.list` | 分流 → 引用 → 新建远程资源并更新 | 导入无报错。不含 `PROCESS-NAME`；`DOMAIN*` 写成 `HOST*`，`GEOIP` / `IP-ASN` / `USER-AGENT` 保留；IPv6 用 `ip6-cidr`；不出现 `no-resolve` |
| Stash | `.yaml`（与 mihomo 共用） | 规则集 → 添加远程 YAML 资源 | 导入无报错。**保留** `PROCESS-NAME`（iOS 忽略不报错，桌面客户端生效）、`GEOSITE` / `GEOIP` / `DOMAIN-REGEX` / `NETWORK` / `IP-ASN`；`URL-REGEX` / `USER-AGENT` 被跳过 |
| mihomo 系（Clash Verge / OpenClash / FlClash 等） | `.yaml` | 规则集 / rule-providers 添加该地址并更新 | 导入无报错。保留 `PROCESS-NAME`、`GEOSITE`、`GEOIP`、`DOMAIN-REGEX`、`NETWORK`、`IP-ASN`；不含 `URL-REGEX` / `USER-AGENT` |
| sing-box | `-sing-box.json` | route rule_set 添加远程 JSON 并更新 | 导入无报错。不含 `PROCESS-NAME`；`DOMAIN-REGEX` / `NETWORK` 保留；`GEOSITE` / `GEOIP` / `IP-ASN` **不出现**（1.0.7 的 sing-box 输出本来就没有这三类） |

- [ ] **后台对照**：打开这条规则集的详情页，确认出现「订阅输出中被跳过」一栏，并列出上面这些客户端。
  → **预期**：列出的客户端与该客户端文件里实际缺的条目一致（客户端文件里的实际内容与后台说明不能互相矛盾）。
- [ ] **1.0.7 不受影响**：任意客户端重新拉一次 1.0.7 时期就在用的规则集。
  → **预期**：文件内容与升级前逐字节一致（只有新类型会被过滤）。

### 0.3 发布中心（手机浏览器）

- [ ] **进入**：手机浏览器打开 `/admin/subscriptions`。
  → **预期**：标题是「发布中心」，规则集和完整配置在同一份列表里平铺，每条前面有类型徽标；`/admin/publish` 会自动跳到这里。
- [ ] **选软件 + 复制**：点选你手机上的软件，点卡片右侧「复制」。
  → **预期**：提示「订阅链接已复制」；粘贴出来是带正确后缀的地址（不是通用 `.list`）；这个选择会被记住，下次打开不用再选。
- [ ] **二维码**：点「二维码」。
  → **预期**：弹出「扫码导入」，二维码完整可扫；用另一台设备（或同一设备的扫码工具）扫出来的地址与复制到的一致，含令牌的私密地址没有被截断。
- [ ] **筛选**：切换「按类型」「按状态」「按应用」筛选。
  → **预期**：列表即时收敛，空结果时显示「没有符合条件的发布」和「显示全部」按钮，页面不跳回顶部。
- [ ] **从模板跳过来**：打开任一模板的「输出」页，点「查看发布」。
  → **预期**：跳到发布中心并高亮那一条（或引导你新建一条），不再在模板页直接列链接。

### 0.4 Telegram Bot

> 前提：已配置 `TELEGRAM_BOT_TOKEN` 与 `TELEGRAM_USER_ID`，并在私聊里发过 `/start`。

- [ ] **`/links`（私聊）**：发送 `/links`。
  → **预期**：按应用列出发布；每条能复制成代码块；点「二维码」收到一张 PNG 图片（不是链接、不经过第三方站点）。
- [ ] **`/links`（群组）**：把同一个 Bot 拉进群里再发送 `/links`。
  → **预期**：只回一句「发布中心包含带令牌的链接，请私聊使用。」，**回复里没有任何地址**。
- [ ] **`/airports`**：发送 `/airports`。
  → **预期**：列出每条机场订阅的节点数、同步状态；机场提供流量数据时显示已用 / 总量与到期日；点「立即同步」先出现按钮二次确认，确认后才执行，并写入审计日志（后台 Telegram 审计里能看到）。
- [ ] **`/route`**：发送 `/route www.netflix.com`（再试一个 IP）。
  → **预期**：给出「命中规则 → 策略组 → 节点池」的一行结论；遇到 GEOIP / GEOSITE / 远程规则集时明确标为不确定，而不是硬给一个结论。
- [ ] **`/rules` / `/templates`**：分别发送。
  → **预期**：`/rules` 带公开 / 私密 / 禁止访问标记，切换状态需要二次确认；`/templates` 只给档位、输出软件和试算摘要，**不含带令牌的地址**。
- [ ] **Mini App**：点「打开面板」。
  → **预期**：直接落在发布中心的手机布局，不是桌面后台首页。
- [ ] **旧命令**：发送 `/subscriptions`、`/categories`。
  → **预期**：仍然可用，回复里提示新命令名。

### 0.5 机场流量与到期显示

- [ ] **概览卡片**：打开概览，看「机场订阅健康」。
  → **预期**：机场返回 `subscription-userinfo` 时显示「流量 已用 / 总量（百分比）」进度条和「到期 日期（剩 N 天）」；不返回时这一行不出现（不是空白框、不显示 0%）。
- [ ] **到期临界**：用一条 7 天内到期的测试订阅（或临时改系统时间在测试实例上验证）。
  → **预期**：显示「到期 …（1 天内）」或「已到期」；概览和 `/airports` 说法一致。
- [ ] **数据来源是机场**：对照机场面板上的已用流量。
  → **预期**：与机场面板近似一致（会有同步间隔误差），不是客户端本地统计。
- [ ] **通知开关**：设置 → Telegram → 关掉「机场流量提醒」后再同步一次。
  → **预期**：当天不再收到流量提醒；重新打开后恢复。

### 0.6 拉取动态

- [ ] **制造一次拉取**：在任一客户端里更新刚才那条订阅。
  → **预期**：概览「拉取动态」最近 7 天计数 +1，被拉得最多的链接里出现它。
- [ ] **最后拉取**：发布中心看这条链接下方。
  → **预期**：显示「最后拉取：刚刚 / N 分钟前（客户端名）」，客户端名与该软件一致（不是一律「其他」）。
- [ ] **隐私**：同一张卡片、接口返回里只看到次数与客户端类型。
  → **预期**：界面上看不到 IP、原始 User-Agent 或令牌；`/api/stats/pulls` 未登录时拒绝访问。
- [ ] **304 计数**：让客户端在内容未变时再拉一次（多数客户端会带 `If-None-Match`）。
  → **预期**：概览里计入「其中 N 次是未修改（304）」，总数仍然增加。

### 0.7 专业编辑在手机上

- [ ] **进入**：手机打开「配置模板」→「专业编辑」。
  → **预期**：默认显示「原始配置」一栏（不是两栏挤在一起），顶部有「原始配置 / 解析结果」切换。
- [ ] **粘贴解析**：粘贴一份 mihomo 配置，停手约 300 毫秒。
  → **预期**：切到「解析结果」能看到「积木」（节点池、策略组、模块、规则集、原样保留段）和「问题」；点问题跳到对应行；键盘弹出时输入区不被遮住。
- [ ] **语法错误**：故意删掉一个冒号。
  → **预期**：解析结果标「已过期」并说明「显示的是上一次能解析出来的结果」，「保存为新模板」被禁用并提示先修好。
- [ ] **结构图**：切到「结构图」，再点全屏。
  → **预期**：手机上出现纯列表视图可读（不是只能横向拖的图）；全屏后可以缩放、按「适应宽度」看到所有列；点关闭按钮或按 Esc 退出。
- [ ] **测试**：切到「测试」，输入 `www.netflix.com`。
  → **预期**：给出 DNS 路径 → 命中规则 → 策略组 → 节点池；GEOIP / GEOSITE / 远程规则集标「离线无法判断」并给出两条分支；点某条规则能跳到编辑器对应行。
- [ ] **改积木**：在「积木」里改一个策略组的名称并保存。
  → **预期**：提示「被引用 N 次」，确认后所有引用一起改；改完后左边 YAML 里注释、空行、引号都没被动过；一次改动可以撤销。
- [ ] **保存**：点「保存为新模板」。
  → **预期**：新模板出现在模板列表，输出预览能正常编译，不报错。

### 0.8 备份与回退抽查

- [ ] **导出**：设置 → 备份与恢复。
  → **预期**：界面上任何地方都不出现「(v2)」之类的格式版本号；有「包含历史快照」勾选（默认不勾），旁边说明「回到 1.0.x 时只会恢复分流规则和设置」。
- [ ] **校验并预览**：选一个升级前导出的旧备份。
  → **预期**：先列出「规则集 / 手工规则 / 来源地址 / 模板 / 发布 / 节点池 / 历史快照」各自的数量与将被覆盖的内容，确认后才覆盖；无效文件只报问题，不动现有数据。
- [ ] **恢复前自动保存**：恢复一次备份后打开「历史」。
  → **预期**：能看到一条「还原前自动保存」，可以再还回来。

---

## 0B. beta.3 回归核对项（三档 / 多机场 / mrs / 图标 / 禁用 QUIC）

### 0B.1 三档复杂度各导入一次（mihomo 优先，其余客户端回归）

- [ ] **简易档（`simple`）**：通过 8 步向导默认选简易档生成并导入，确认客户端中仅显示 `PROXY` / `DIRECT` / `REJECT` 3 个主分组、无多余地区池，国内外与广告基础分流正常。
- [ ] **进阶档（`advanced`）**：勾选常用策略组与地区节点池生成并导入，确认地区辅助组已隐藏、可见分组精简清晰（约 8–12 个），不同策略组能切换不同地区节点池。
- [ ] **专业档（`pro`）**：开启地区池 + 机场池 + 特征池（低倍率 / 家宽 / 专线 / 游戏）+ 故障转移池及全部默认模块生成并导入，确认空池自动兜底、规则无报错且各分组可正常测速使用。

### 0B.2 多机场订阅

- [ ] **多条命名订阅**：在同一模板中绑定 2 条以上命名机场订阅（分别测试「合并所有机场」与「每个机场分组」），确认所有机场节点均能拉取且无重名冲突。
- [ ] **节点前缀与分组筛选**：检查 mihomo（`additional-prefix`）与 sing-box 节点名均带上机场名称前缀，地区/特征池能跨机场正确筛出节点。
- [ ] **苹果系客户端提醒**：核对 Loon / Quantumult X / Shadowrocket 完成页是否正确提示需要在软件内添加哪些机场订阅。

### 0B.3 MetaCubeX `.mrs` 规则集下载

- [ ] **直连下载（无镜像）**：在不填 GitHub 镜像地址时，导入 mihomo 配置并触发规则更新，确认 `MetaCubeX/meta-rules-dat` 的 `.mrs`（`geosite/*.mrs` 与 `geoip/*.mrs`）均可正常下载并加载，无规则集超时或 404 报错。
- [ ] **GitHub 镜像下载**：在后台「设置」填写 GitHub 镜像地址后重新拉取 mihomo 配置，确认 `rule-providers` 中的 `.mrs` 与图标地址已按镜像地址重写，且客户端能顺利下载更新。

### 0B.4 OpenClash 面板组图标显示

- [ ] **zashboard 面板**：将含组图标（Qure / lige 或自定义 Sub-Store / 圈X 格式图标包）的 mihomo 配置导入 OpenClash，打开 **zashboard**，核对各策略组与节点池是否正常显示对应图标（尤其测试国内网络下配合 GitHub 镜像后的加载情况）。
- [ ] **metacubexd 面板**：同一配置下打开 **metacubexd**，核对策略组图标是否正常显示、无破图或路径拦截问题。

### 0B.5 禁用 QUIC 模块（`disable-quic`，拦截 UDP 443）

- [ ] **mihomo / Stash / Surge / sing-box / Loon / Shadowrocket**：开启「禁用 QUIC」模块后分别导入，确认规则解析无报错；使用支持 HTTP/3（QUIC）的浏览器或视频应用实测 UDP 443 被拒绝后是否正常回退到 TCP/TLS 并命中域名分流规则。
- [ ] **Quantumult X 安全跳过**：开启「禁用 QUIC」后预览或导出 Quantumult X 配置，确认不会生成报错规则且兼容性报告提示跳过原因。

---

## 1. Loon（iOS / macOS — C 类客户端）

### 1.1 安全默认：仅规则资源模式（`experimentalFullConfig = false`，默认）

- [ ] **导入方式**：
  - 打开 Loon →「配置」→「规则」→「远程规则」→ 添加发布链接 `.../loon.conf`（或在主配置 `[Remote Rule]` 段中作为远程规则资源引入）。
  - 确认导入后 **不会** 弹出“覆盖主配置文件”提示。
- [ ] **是否覆盖已有节点订阅**：
  - 导入并更新远程规则后，检查「节点」→「远程节点订阅（`[Remote Proxy]`）」与已有「策略组（`[Proxy Group]`）」**完全未被修改或清空**。
- [ ] **规则语法与解析**：
  - 无语法报错日志；`DEST-PORT`（由 `DST-PORT` 映射）、`SRC-PORT`、`IP-CIDR6`、`no-resolve`、`AND`/`OR`/`NOT`（双括号语法）、`REJECT-DROP` 均可被 Loon 正常解析。
  - 若包含 `PROCESS-NAME` 规则：**beta.4 起 Loon 的规则集输出里已不含该类型**（按「客户端 × 规则类型」支持表静默跳过，即使 Loon macOS 本身可能支持）；需要在 Loon 里用进程规则请在客户端本地添加。
- [ ] **beta.4 新增：`-loon.list` 过滤核对**：按 §0.2 导入一次带新规则类型的规则集。
  - 预期：无语法报错；文件里不含 `PROCESS-NAME`，`DST-PORT` 写成 `DEST-PORT`，`NETWORK` 写成 `PROTOCOL`，`GEOIP` / `IP-ASN` / `USER-AGENT` / `URL-REGEX` 保留；后台规则集详情页的「订阅输出中被跳过」与文件实际内容一致。
- [ ] **Local-First 优先级**：
  - 排在本地规则之前的远程规则列表已被自动内联输出，请求测试确认其命中优先级高于后续本地规则。

### 1.2 实验模式：完整配置（`experimentalFullConfig = true`，未经真机验证）

- [ ] **界面与报告提示**：
  - 发布编辑弹窗开启「实验性完整配置」时，界面显示醒目警告；预览兼容性报告中出现 `EXPERIMENTAL_FULL_CONFIG_UNVERIFIED`（明确注明「未经真机验证」）。
- [ ] **导入前备份与覆盖行为确认**：
  - 在**全新/测试配置槽**导入 `.../loon.conf`（切勿直接覆盖主力配置）。
  - 实测记录：通过 URL 导入完整配置是否会替换 `[Remote Proxy]` 中已有节点订阅（预期：会新建或替换配置文件，需手动在 `[Remote Proxy]` 添加机场订阅）。
- [ ] **`[Remote Filter]` 与节点筛选**：
  - 手动添加机场节点订阅后，检查 `[Remote Filter]` 中的 `NameRegex` 是否正确匹配各地区节点（香港/台湾/日本/新加坡/美国等）并过滤掉“剩余流量/到期/官网”等信息节点。
  - 测试两段式降级（当出现不支持或异常正则时降级为 `NameKeyword`）：检查 `# Two-stage node filter` 注释与策略组可用性。
- [ ] **分流与基础段验证**：
  - `full` 模式检查 `[General]` DNS、skip-proxy、bypass-tun 生效；`minimal` 模式确认省略 `[General]` 后仍可合并使用。
  - 实测国内直连（如 `baidu.com`）、AI/海外代理（如 `openai.com` / `google.com`）、广告拦截（`REJECT` / `REJECT-DROP`）、兜底（`FINAL`）均命中预期策略组。

---

## 2. Quantumult X（iOS / macOS — C 类客户端）

### 2.1 安全默认：`filter_remote` 仅规则资源模式（`experimentalFullConfig = false`，默认）

- [ ] **导入方式**：
  - 打开 Quantumult X →「分流」→「引用（`[filter_remote]`）」→ 新建资源，填入发布链接 `.../qx.conf` 并指定默认策略，执行更新。
  - 确认 `filter.snippet` 风格的小写规则（`host`、`host-suffix`、`host-keyword`、`ip-cidr`、`ip6-cidr`、`ip-asn`、`geoip`、`user-agent`）能被无报错解析。
- [ ] **beta.4 新增：`-qx.list` 过滤核对**：按 §0.2 导入一次带新规则类型的规则集。
  - 预期：无语法报错；文件里不含 `PROCESS-NAME` / `URL-REGEX` / `NETWORK`；`DOMAIN*` 以 `HOST*` 输出，`GEOIP` / `IP-ASN` / `USER-AGENT` 保留。
- [ ] **是否覆盖已有节点订阅**：
  - 更新规则资源后，检查 `[server_remote]` 与 `[server_local]` 节点列表、已有 `[policy]` 策略组 **100% 保持原样，无覆盖风险**。
- [ ] **不支持规则跳过验证**：
  - 模板中含 `AND`/`OR`/`NOT` 逻辑规则或 `DST-PORT` / `PROCESS-NAME` / `URL-REGEX` 时，QX 输出中不包含这些条目（无解析报错），且预览兼容性报告中完整列出 `UNSUPPORTED_LOGICAL_RULE` / `UNSUPPORTED_RULE_TYPE` 与跳过计数。
  - 确认输出中不含 `,no-resolve` 参数，IPv6 规则以 `ip6-cidr` 输出，`REJECT-DROP` 已降级为 `reject`。
- [ ] **Local-First 优先级**：
  - 排在本地规则之前的远程规则列表已内联，验证在 QX 中命中顺序符合预期。

### 2.2 实验模式：完整配置（`experimentalFullConfig = true`，未经真机验证）

- [ ] **界面与报告提示**：
  - 开启实验开关后，弹窗显示醒目警告；预览兼容性报告含 `EXPERIMENTAL_FULL_CONFIG_UNVERIFIED`（「未经真机验证」）。
- [ ] **导入前备份与覆盖行为确认**：
  - 备份当前 QX 配置文件，通过「下载配置文件」导入 `.../qx.conf` 到独立测试环境。
  - 实测记录：下载完整配置是否会替换原主配置中的 `[server_remote]`（预期会替换整份配置，需手动将原 `[server_remote]` 粘回）。
- [ ] **`[policy]` 与正则两段式降级（`re2-safe`）**：
  - 确认 `static`、`url-latency-benchmark`、`available`、`dest-hash`、`img-url` 解析正常。
  - 确认所有 `server-tag-regex=` 不含负向前瞻 `(?!...)` 或后顾 `(?<!...)`（避免 QX 正则引擎解析失败）；触发排除词时确认兼容性报告显示 `REGEX_DEGRADED_TWO_STAGE`，并检查注释中的两段式排除提示。
- [ ] **分流与基础段验证**：
  - `full` 模式验证 `[general]` 与 `[dns]` 段生效；`minimal` 模式确认省略 `[general]` 与 `[dns]`。
  - 实测直连、代理、广告拦截（`reject`）及 `final` 兜底策略命中正确。

---

## 3. Shadowrocket（iOS / macOS — C 类客户端）

> Shadowrocket 默认输出完整配置（含 `[General]`（`full` 模式）、`[Proxy Group]`、`[Rule]`），节点订阅仍由用户在 Shadowrocket 客户端内独立管理（节点列表与配置文件分离）。

- [ ] **导入方式**：
  - 打开 Shadowrocket →「配置」→「添加配置」→ 粘贴发布链接 `.../shadowrocket.conf` →「使用配置」。
- [ ] **是否覆盖已有节点订阅**：
  - 切换启用该配置后，返回「首页」检查已有服务器订阅与手工节点 **全部保留、未被清除**。
- [ ] **`[Proxy Group]` 与节点正则筛选（`icu-no-lookbehind`）**：
  - 验证 `select`、`url-test`、`fallback`、`load-balance` 策略组均可正常展开并测速。
  - 验证带负向前瞻 `(?!...)` 的 `policy-regex-filter=` 能正常筛选对应地区节点并排除信息节点。
  - 验证含负向后顾 `(?<!...)` 的自定义筛选会自动降级为两段式（报告含 `REGEX_DEGRADED_TWO_STAGE`），且不会导致 Shadowrocket 策略组为空或报错。
  - 确认输出中不含 `icon-url` / `img-url` 等不支持参数。
- [ ] **`[Rule]` 顺序、IPv6 与逻辑规则**：
  - 确认 `RULE-SET,<url>,<policy>` 严格按自上而下顺序生效。
  - 确认 IPv6 规则以 `IP-CIDR`（非 `IP-CIDR6`）输出且可正常解析，`,no-resolve` 生效。
  - 确认 `AND`/`OR`/`NOT` 逻辑规则与 `REJECT-DROP`、`FINAL` 正常生效；`DST-PORT` / `PROCESS-NAME` 已跳过并在报告注明。
- [ ] **beta.4 新增：`-shadowrocket.list` 过滤核对**：按 §0.2 导入一次带新规则类型的规则集。
  - 预期：导入无报错；文件里保留 1.0.7 已支持的 10 种类型（含 `GEOSITE` / `GEOIP` / `IP-ASN`），只有 1.1 新增的 `PROCESS-NAME` / `DOMAIN-REGEX` / `URL-REGEX` / `USER-AGENT` / `NETWORK` 不出现。
- [ ] **`full` vs `minimal` 分流实测**：
  - `full` 模式检查 `[General]`（`bypass-tun`、`dns-server`、`ipv6`、`prefer-ipv6`）生效；`minimal` 模式检查省略 `[General]` 后仍可用。
  - 实测国内直连、海外代理、AI 专用组、广告拦截与 `FINAL` 兜底均正确分流。

---

## 4. Mihomo / Clash Meta（A 类客户端回归）

- [ ] **导入方式**：使用 `.../mihomo.yaml`（含节点发布必须为 `/t/<token>/<slug>/mihomo.yaml`）。
- [ ] **beta.4 新增：`.yaml` 规则集过滤核对**：按 §0.2 添加一次远程 `.yaml` 规则集。
  - 预期：导入无报错；保留 `PROCESS-NAME` / `GEOSITE` / `GEOIP` / `DOMAIN-REGEX` / `NETWORK` / `IP-ASN`；不含 `URL-REGEX` / `USER-AGENT`（它们与 Stash 共用同一份 `.yaml`，按两者能力的交集输出）。
- [ ] **节点与分流**：`proxy-providers` 自动拉取节点订阅且自定义 `User-Agent` 生效；地区策略组正则筛选、MRS/YAML 规则集、DNS（fake-ip / redir-host）、`MATCH` 兜底均正常工作。
- [ ] **安全核对**：切换 `access = public` 对含节点发布应被阻止；纯规则发布可通过 `/p/<slug>/mihomo.yaml` 正常导入。

---

## 5. Stash（iOS / macOS — A 类客户端回归）

- [ ] **导入方式**：使用 `.../stash.yaml` 导入配置。
- [ ] **beta.4 新增**：同样的 `.yaml` 规则集在 Stash 里导入一次。
  - 预期：无报错；`PROCESS-NAME` 在 Stash iOS 上被忽略而不报错，桌面客户端生效；后台兼容性报告里的说明与该 `.yaml` 实际内容一致（不能把「Stash 原生支持」当成文件里一定有）。
- [ ] **节点与分流**：`proxy-providers` 正常拉取（使用单值 `headers`）；策略组图标、YAML/classical 规则集、DNS 及分流均正常无报错。

---

## 6. Surge（iOS / macOS — A 类客户端回归）

- [ ] **导入方式**：使用 `.../surge.conf` 作为托管配置导入。
- [ ] **beta.4 新增：`-surge.list` 保留进程规则**：按 §0.2 导入一次规则集。
  - 预期：无报错；文件里**保留** `PROCESS-NAME`（iOS 忽略不报错，Mac 生效），`NETWORK` 以 `PROTOCOL` 输出；不要出现「桌面专用后缀」之类的额外地址。
- [ ] **节点与分流**：`policy-path=` 正常拉取节点，`policy-regex-filter=` 筛选地区节点；`RULE-SET`、逻辑规则、`DEST-PORT` / `SRC-IP`、`FINAL,dns-failed` 均正常工作；`minimal` 模式省略 `[General]`。

---

## 7. sing-box（全平台 — B 类客户端回归）

- [ ] **导入方式**：使用 `.../singbox.json` 导入（含节点发布必须使用 `/t/<token>/<slug>/singbox.json`）。
- [ ] **节点快照与兜底**：验证服务端自动抓取解析订阅节点并注入 `outbounds`（支持 SS/VMess/VLESS/Trojan/Hysteria2/TUIC/WireGuard）；上游短暂失败时返回过期快照并携带 `X-Node-Snapshot-Stale: true` 响应头。
- [ ] **分流与规则集**：验证 SRS / JSON 规则集、路由规则、`final` 出站及 `full` / `minimal` 输出正常。
- [ ] **beta.4 新增：`-sing-box.json` 过滤核对**：按 §0.2 导入一次规则集。
  - 预期：无报错；不含 `PROCESS-NAME`；`DOMAIN-REGEX` / `NETWORK` 保留；1.0.7 输出里出现过的类型照旧。

---

## 一键导入链接核实

以下全部为**待核实协议候选**，不是已支持的一键导入功能。原始生成器仅供真机测试；M3 接入界面时必须使用下方的 `getImportLink()` 核实门禁。

测试前备份客户端配置；用中文名称（例如「流媒体测试」）及带 token、多个查询参数的链接分别验证，确认 token 未被截断或二次解码。将测试版本、系统、日期与截图记入签收记录；不要在截图、日志或公开记录中暴露真实 token。

| 客户端          | 平台                                                               | 链接格式（待核实）                                              | 核实步骤                                                                                                                                                             | 结果 |
| --------------- | ------------------------------------------------------------------ | --------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---- |
| Clash Verge Rev | Windows / macOS / Linux                                            | `clash://install-config?url=<encoded>&name=<encoded name>`      | 在电脑浏览器打开链接，确认唤起客户端导入，显示正确名称与节点；检查带 token 的地址可更新。                                                                            | 待测 |
| FlClash         | Android / Windows / macOS / Linux                                  | `clash://install-config?url=<encoded>&name=<encoded name>`      | 在手机/电脑浏览器打开链接，确认唤起客户端导入，显示正确名称与节点；检查带 token 的地址可更新。                                                                       | 待测 |
| Clash Party     | Windows / macOS / Linux                                            | `clash://install-config?url=<encoded>&name=<encoded name>`      | 在电脑浏览器打开链接，确认唤起客户端导入，显示正确名称与节点；检查带 token 的地址可更新。                                                                            | 待测 |
| Stash           | iOS / macOS                                                        | `stash://install-config?url=<encoded>`                          | 在手机/电脑浏览器打开链接，确认客户端弹出导入并显示正确名称与节点；名称应从配置/URL 正确识别（协议不带 name）。                                                      | 待测 |
| Surge           | iOS / macOS                                                        | `surge:///install-config?url=<encoded>`                         | 在手机/电脑浏览器打开链接，确认客户端弹出导入并显示正确名称与节点；名称应从配置/URL 正确识别（协议不带 name）。                                                      | 待测 |
| sing-box        | Android / iOS / macOS / Windows / Linux（取决于 GUI 是否注册协议） | `sing-box://import-remote-profile?url=<encoded>#<encoded name>` | 在手机/电脑浏览器打开链接，确认对应 GUI 弹出远程配置导入，片段中的中文名称与节点正确；记录 GUI 名称和版本，CLI 不代表协议已支持。                                    | 待测 |
| Shadowrocket    | iOS / macOS                                                        | `shadowrocket://config/add/<url>`                               | 在手机/电脑浏览器打开链接，确认客户端弹出添加配置并显示正确名称与节点；特别检查嵌入的原始 URL 和 token 完整、原有节点未被覆盖。                                      | 待测 |
| Quantumult X    | iOS / macOS                                                        | `quantumult-x:///add-resource?remote-resource=<encoded JSON>`   | 在手机/电脑浏览器打开链接，确认客户端弹出规则资源导入并显示正确名称；确认原有节点正确且不被覆盖，核实 JSON 资源类型与 tag 语法；此候选不承诺导入完整配置或新增节点。 | 待测 |
| Loon            | iOS / macOS                                                        | 暂无；返回 `null`                                               | 先确定协议格式，再在手机/电脑浏览器打开候选链接，确认客户端弹出导入并显示正确名称与节点；未确定前继续手动导入。                                                      | 待测 |

编码规则：URL 查询值和 mihomo 的 name、sing-box 的名称片段用 `encodeURIComponent` 编码一次；Shadowrocket 按候选格式嵌入原始 URL。Quantumult X 的 JSON 候选为 `{"filter_remote":["<url>, tag=<name>, enabled=true"]}`，整体编码一次，用于默认「仅规则资源」输出；完整配置的导入协议另行核实，不要直接复用此候选。

核实通过后，把 `src/shared/client-import.ts` 对应项改为 `verified:true`。Clash 三种客户端共用 mihomo 项，须全部核实后再开启；如果平台或 GUI 之间支持不同，先细分元数据，不能用一个平台的结果替所有平台背书。Loon 还须先补生成器与格式。未经核实保持 `verified:false`，M3 界面仅使用 `getImportLink(clientId, url, name)`（未核实返回 `null`，隐藏按钮），不要使用原始生成器绕过门禁；本次不接界面。

---

## 验收签收记录

| 客户端 | 测试版本 / 系统 | 测试模式 | 是否覆盖已有节点 | 分流结果 | 测试人 / 日期 | 备注 |
| --- | --- | --- | --- | --- | --- | --- |
| Loon | | 仅规则资源 / 实验完整 | | | | |
| Quantumult X | | 仅规则资源 / 实验完整 | | | | |
| Shadowrocket | | 完整配置 | | | | |
| Mihomo | | 完整配置 | | | | |
| Stash | | 完整配置 | | | | |
| Surge | | 完整配置 | | | | |
| sing-box | | 完整配置 | | | | |

### beta.4 新增项签收

> 对应 §0 的项目。每项填一个客户端/设备，全部勾选并签收后才算本版真机核对完成。

| 项目 | 设备 / 系统 | 客户端或工具版本 | 结果（通过 / 不通过 / 待测） | 备注（报错原文、截图位置） |
| --- | --- | --- | --- | --- |
| 规则集过滤：Surge `-surge.list` | | | | |
| 规则集过滤：Shadowrocket `-shadowrocket.list` | | | | |
| 规则集过滤：Loon `-loon.list` | | | | |
| 规则集过滤：Quantumult X `-qx.list` | | | | |
| 规则集过滤：Stash `.yaml` | | | | |
| 规则集过滤：mihomo 系 `.yaml` | | | | |
| 规则集过滤：sing-box `-sing-box.json` | | | | |
| 发布中心：选软件复制（手机浏览器） | | | | |
| 发布中心：二维码扫码导入 | | | | |
| Telegram `/links`（私聊，复制 + PNG 二维码） | | | | |
| Telegram `/links`（群组拒绝且不含地址） | | | | |
| Telegram `/airports`（含同步二次确认） | | | | |
| Telegram `/route`（含不确定标记） | | | | |
| Telegram Mini App 默认落在发布中心 | | | | |
| 概览：机场流量 / 到期显示 | | | | |
| 概览：拉取动态 + 发布中心「最后拉取」 | | | | |
| 专业编辑：手机上双栏切换与解析 | | | | |
| 专业编辑：结构图全屏 / 列表视图 | | | | |
| 专业编辑：域名测试与改积木写回 | | | | |
| 备份：无版本号 + 导入预览 + 恢复前自动保存 | | | | |
