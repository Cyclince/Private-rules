# 社区配置模板调研：先选客户端，再选规则来源

调研日期：2026-12-12。范围：[应用目录](../../src/shared/apps.ts)中的 25 个应用、[七个输出目标](../../src/domain/templates/capabilities.ts)及[现有社区目录](../../src/builtin/community-catalog.ts)。这是公开来源和静态配置核对，**不是已经接入、获得再发布许可或通过真机验收的清单**。链接指向可审阅的上游文件，不是让用户直接导入的订阅链接。

## 1. 最值得先看的配置

| 入口 | 建议先看 | 为什么 |
| --- | --- | --- |
| 原生 Geo | [daitcl](https://github.com/daitcl/mihomo/blob/main/config.yaml.template) | 路由中 20 条 GEOSITE、8 条 GEOIP、0 条 RULE-SET。是模板，需填充环境参数。 |
| Geo + 远程规则混合 | [Aethersailor](https://github.com/Aethersailor/Custom_OpenClash_Rules/blob/main/cfg/yaml/Custom_Clash.yaml) | 30 条 GEOSITE、7 条 GEOIP、8 条 RULE-SET。可用来验证混合来源不被误分到纯 Geo。 |
| 同一方案跨端对照 | [Lane](https://github.com/wenjinliuu/Lane) | 七个输出目标均有独立文件，还提供 Egern。用官方推荐的 `release` 分支，不能拿一份 YAML 复制成七张卡。 |
| 圈 X 专用 | [lonecoding 推荐版](https://github.com/lonecoding/QuantumultX-Rules/blob/main/config/recommended.conf) | 有独立策略和 18 个远程分流条目，适合先看不含复杂重写的分流结构。 |
| Loon 专用 | [Eliu0426](https://github.com/Eliu0426/loon-config/blob/main/loon.conf) / [LoonKit](https://github.com/YohakuSama/loonkit/blob/main/LoonKit.lcf) | 两种复杂度，分别有 16、44 条远程引用，可核对本地优先级、节点筛选及插件边界。 |
| Surge 专用 | [RiverFlowsInUUU](https://github.com/RiverFlowsInUUU/Self-Configuration/blob/main/surge/profiles/routing.conf) / [Jankan](https://github.com/Jankan/proxy-configs/blob/main/surge/surge-main.conf) | 同一规则段内混排远程与本地规则。后者有需自行替换的订阅及管理参数。 |
| Shadowrocket 专用 | [danielgzd](https://github.com/danielgzd/proxy-rules/blob/main/Shadowrocket/Default.conf) | 有自己的策略组、规则与兜底；不拿 Surge 文件冒充。 |
| Stash 专用 | [zuluion](https://github.com/zuluion/Stash-Template-Config/blob/master/Stash-Template-Config.yaml) / [JJ](https://github.com/sydneygao/JJ-stash-config/blob/main/JJ-config.yaml) | 对照非 MRS 和 MRS 两种 provider 配置。 |
| sing-box 专用 | [qixuancao](https://github.com/qixuancao/sing-box-config-templates) | 按系统、内核版本和入站方式给出 JSON，适合选版本后再生成。 |

**计数口径。** 第 3 至 5 节共 **45 个「客户端 × 来源系列」候选**：圈 X 9、Loon 8、Surge 7、Shadowrocket 4、Stash 3、sing-box 3、mihomo 11。同一来源的不同客户端分开计，同端精简版、完整版、不同系统及镜像不重复计。不是 45 个独立项目，也不是 45 份已确认可再分发的模板。另列 Egern、Surfboard 专用资源，以及许可或用途需另核的参考项。

**核对方法。** 查仓库默认分支或作者指定的发布分支、许可证文件、主配置正文。对 INI 风格客户端检查策略、实际规则段及 FINAL；下表「远程」按未注释、未显式关闭的 HTTP(S) 分流引用行计，不计节点订阅、脚本、插件和重写；不是 URL 去重数或展开后的规则数。YAML 解析后分别统计 `rules` 中的直接匹配项和 `rule-providers`，不把 DNS、注释、数据库下载地址计作路由。JSON 核对 `outbounds`、`route.rules`、`route.rule_set` 和 `route.final`。所有数字是调研时分支内容，随上游变化。

**尚未验证。** 未跟随模板内的外部资源，未执行任何上游脚本，未联网拉取机场、安装证书或在客户端导入。引用数不保证每个资源都可达、规则等价或客户端支持。仓库许可只作初筛；引用的规则、图标、底稿、第三方脚本、衍生作品需另查。正式引入前固定提交和文件哈希，保留来源、声明与变更记录；许可冲突或不明时只保留上游浏览入口。

## 2. 为什么不能按扩展名或内核直接分组

现有 14 项是 **9 份订阅转换 INI、4 份 mihomo YAML、1 个仅链接目录**。[导入器](../../src/domain/templates/importers/index.ts)只有 Subconverter INI 和 mihomo YAML 两个入口。能输出七端，不等于能读七端原生文件。

| 现有来源 | 核对结果 | 应放位置 |
| --- | --- | --- |
| [ACL4SSR](https://github.com/ACL4SSR/ACL4SSR/tree/master/Clash/config) Online Mini / Online / Full | `ruleset=` 中分别有 11 / 14 / 31 个 HTTPS 引用，各有 1 条 GEOIP，无 GEOSITE | 订阅转换 → 远程规则为主，不是 Surge 或圈 X 原生配置 |
| [ACL4SSR BackCN](https://github.com/ACL4SSR/ACL4SSR/blob/master/Clash/config/ACL4SSR_BackCN.ini) | 相对路径及内联项，不能当作已提供远程 URL | 订阅转换 → 本地路径依赖 |
| [Aethersailor](https://github.com/Aethersailor/Custom_OpenClash_Rules/tree/main/cfg) GFW / Lite / 标准 / Full / Fallback | 直接 GEOSITE 分别 1 / 13 / 30 / 49 / 30；HTTPS 引用 0 / 7 / 7 / 6 / 7 | 订阅转换 → Geo 或混合，单独标识目标内核 |
| Aethersailor 标准 YAML | 原生 Geo 与远程规则并用 | mihomo → 混合 |
| [666OS](https://github.com/666OS/YYDS/tree/main/mihomo/config/cn) Mini / Lite / Pro | 三份 `rules` 均无直接 GEOSITE / GEOIP，分别声明 6 / 24 / 33 个 MRS provider | mihomo → 远程规则集，绝非全部 YAML 都是 Geo |
| [HenryChiao](https://github.com/HenryChiao/MIHOMO_YAMLS/tree/main/THEYAMLS/General_Config) | 现目录为浏览入口，不是一份已选定的配置 | 继续仅链接，按实际文件复核 |

**分类建议**：先按客户端原生格式筛选，再按来源筛选「原生 Geo」「远程规则集」「混合」「本地 / 其他」。单列「订阅转换模板」「纯规则库」「覆写 / 插件」。远程项另标 text、YAML、MRS、SRS；本地 `GEOIP,CN` 或私网兜底单独打标，不自动把整份 URL 模板划入 Geo 入口。若显式依赖 GEOSITE 或主要按多组 GEOIP 数据库路由，则按是否另有远程规则划入 Geo 或混合。对无法判断的模板保留待核状态。

## 3. 原生文本配置：四个客户端分开

### 3.1 Quantumult X（圈 X）

只认 `[policy]`、`[filter_local]`、`[filter_remote]` 的对应关系。`[server_remote]` 是节点订阅；`[rewrite_remote]` 不是远程分流。分流 URL 与 `force-policy`、标签、启停状态一起看。本地规则优先，不能只把所有远程项放到文件尾部就声称无损。

| 主配置 | 远程 | 仓库许可 | 选用注意 |
| --- | ---: | --- | --- |
| [Lane](https://github.com/wenjinliuu/Lane/blob/release/dist/qx/Lane_qx.conf) | 18 | MIT¹ | 跨端基线，节点另配 |
| [lonecoding](https://github.com/lonecoding/QuantumultX-Rules/blob/main/config/recommended.conf) | 18 | MIT | 同仓多版本归一系列 |
| [curtinp118](https://github.com/curtinp118/QuantumultX/blob/main/profile/QX_Config.conf) | 24 | MIT | 含重写、任务等附加内容 |
| [taotie6](https://github.com/taotie6/QuantumultX/blob/main/profile/QX_Config.conf) | 25 | MIT | 上游规则另有许可，含 GEOIP |
| [hwind2021](https://github.com/hwind2021/QuantumultX-Profile-CN/blob/main/QuantumultX_Profiles.conf) | 21 | MIT | 任务和重写不要默认启用 |
| [danielgzd](https://github.com/danielgzd/proxy-rules/blob/main/QuantumultX/Default.conf) | 14 | MIT | 有对应 Loon、小火箭文件 |
| [junchan0412](https://github.com/junchan0412/proxy-configs/blob/main/quantumultx/quantumultx.conf) | 1 | MIT² | 单表保序，不代表规则少，也不是 Surge 全功能副本 |
| [yeepZhang](https://github.com/yeepZhang/qx-rules/blob/main/QuantumultX.conf) | 13 | GPL-3.0 | 墨鱼底稿的衍生版，先核对底稿授权，仅参考 |
| [FMZ](https://github.com/fmz200/wool_scripts/blob/main/QuantumultX/config/QuanX.conf) | 14 | GPL-3.0 | README 曾声明停止更新 QX，列作历史对照，不作为默认维护源 |

### 3.2 Loon

看 `[Proxy Group]`、`[Rule]`、`[Remote Rule]`。`[Remote Filter]` 是节点过滤，不是远程分流。模块、插件可能另行改变匹配；Lite 版不能根据名称推断完整兼容。

| 主配置 | 远程 | 仓库许可 | 选用注意 |
| --- | ---: | --- | --- |
| [Lane](https://github.com/wenjinliuu/Lane/blob/release/dist/loon/Lane_loon.lcf) | 18 | MIT¹ | 同仓 `.conf` 不重复统计 |
| [danielgzd](https://github.com/danielgzd/proxy-rules/blob/main/Loon/Default.lcf) | 15 | MIT | 较短的远程规则配置 |
| [Eliu0426](https://github.com/Eliu0426/loon-config/blob/main/loon.conf) | 16 | MIT | 另有机场 / VPS 版本 |
| [curtinp118](https://github.com/curtinp118/Loon/blob/main/profile/Loon.conf) | 18 | MIT | 插件与分流分开处理 |
| [Jankan](https://github.com/Jankan/proxy-configs/blob/main/loon/loon-main.lcf) | 21 | MIT | 订阅占位需替换 |
| [FMZ](https://github.com/fmz200/wool_scripts/blob/main/Loon/config/Loon.conf) | 25 | GPL-3.0 | [Mac 版本](https://github.com/fmz200/wool_scripts/blob/main/Loon/config/Loon4Mac.conf)另有 29 条，不重复计 |
| [junchan0412](https://github.com/junchan0412/proxy-configs/blob/main/loon/loon.lcf) | 33 | 混合² | 底稿含非商业限制，单列参考 |
| [LoonKit](https://github.com/YohakuSama/loonkit/blob/main/LoonKit.lcf) | 44 | GPL-2.0-only | 采用生产文件，不拿 beta 和基线快照凑数 |

### 3.3 Surge

看 `[Proxy Group]` 和 `[Rule]` 里的 `RULE-SET` / `DOMAIN-SET` 远程地址及行序。`policy-path` 是策略订阅，内嵌 `[Ruleset ...]` 不是 URL。不能套用圈 X / Loon 的本地段优先逻辑。

| 主配置 | 远程 | 仓库许可 | 选用注意 |
| --- | ---: | --- | --- |
| [Lane](https://github.com/wenjinliuu/Lane/blob/release/dist/surge/Lane_surge.conf) | 17 | MIT¹ | 与本地 GEOIP 共存 |
| [shylock-wu](https://github.com/shylock-wu/surge-config/blob/main/Surge-CN.conf) | 14 | MIT | 较少引用的 CN 样本 |
| [RiverFlowsInUUU](https://github.com/RiverFlowsInUUU/Self-Configuration/blob/main/surge/profiles/routing.conf) | 22 | MIT | 选 routing 而非 min、历史版本 |
| [curtinp118](https://github.com/curtinp118/Surge5/blob/main/surge5.conf) | 23 | MIT | Surge 5 样本，注意版本与重写 |
| [JJ](https://github.com/sydneygao/JJ-surge-config/blob/main/JJ-config.conf) | 29 | MIT | 不将该仓库许可推及同作者其他仓库 |
| [junchan0412](https://github.com/junchan0412/proxy-configs/blob/main/surge/Surge.conf) | 39 | MIT² | 对比同源圈 X 单表的差异 |
| [Jankan](https://github.com/Jankan/proxy-configs/blob/main/surge/surge-main.conf) | 43 | MIT | 自定义订阅和管理密码不能继承 |

### 3.4 Shadowrocket（小火箭）

同样检查策略组、规则集和兜底，但只收录作者明确标出 Shadowrocket 的文件。`.conf` 后缀相同不是兼容证明。

| 主配置 | 远程 | 仓库许可 | 用途 |
| --- | ---: | --- | --- |
| [danielgzd](https://github.com/danielgzd/proxy-rules/blob/main/Shadowrocket/Default.conf) | 14 | MIT | 轻量样本 |
| [Lane](https://github.com/wenjinliuu/Lane/blob/release/dist/shadowrocket/Lane_shadowrocket.conf) | 17 | MIT¹ | 与 Surge 文件独立维护 |
| [FMZ iOS](https://github.com/fmz200/wool_scripts/blob/main/Shadowrocket/config/Shadow-iOS.conf) | 33 | GPL-3.0 | 含脚本及重写，单独审查 |
| [junchan0412](https://github.com/junchan0412/proxy-configs/blob/main/shadowrocket/shadowrocket.conf) | 39 | MIT² | 用于多客户端同源对照 |

¹ [Lane 的第三方声明](https://github.com/wenjinliuu/Lane/blob/main/NOTICE.md)：MIT 覆盖自有代码和指定原创图标，不给所有上游数据统一授权。² [junchan0412 的参考与许可](https://github.com/junchan0412/proxy-configs)：原创部分 MIT，部分规则 GPL-3.0，Loon 底稿含 CC BY-NC-SA 4.0；不能当作纯 MIT 集成。

## 4. Stash 与 sing-box：单独建类

### 4.1 Stash：YAML 不是 mihomo 的同义词

[官方规则集文档](https://stash.wiki/rules/rule-set)说明 YAML、text、MRS 的适用行为，MRS 限 `domain` / `ipcidr`。处理 GEOSITE 应核对版本和分类，不把 Stash 当作完全不支持或完全同构。[官方示例](https://stash.wiki/configuration/example-config)用于核对语法。

| 原生配置 | 正文核对 | 仓库许可 |
| --- | --- | --- |
| [zuluion](https://github.com/zuluion/Stash-Template-Config/blob/master/Stash-Template-Config.yaml) | 41 条 RULE-SET，42 个带 URL 的 provider；需配置订阅名或替换链接 | Unlicense |
| [JJ Stash](https://github.com/sydneygao/JJ-stash-config/blob/main/JJ-config.yaml) | 28 条 RULE-SET，28 个 MRS provider，节点来源另填 | MIT |
| [Lane Stash](https://github.com/wenjinliuu/Lane/blob/release/dist/stash/Lane_stash.yaml) | 27 条 RULE-SET，19 个 MRS，其余为文本，另有 GEOIP | MIT¹ |

补充参考：[henrysha1989](https://github.com/henrysha1989/stash-config/blob/main/config.yaml) 路由出现 11 条 GEOSITE、2 条 GEOIP、8 条 RULE-SET，是混合样本；未确认明确开源授权，不计入主表。

### 4.2 sing-box：版本化 JSON 和远程 SRS

官方 [GeoIP](https://sing-box.sagernet.org/configuration/route/geoip/) 和 [Geosite](https://sing-box.sagernet.org/configuration/route/geosite/) 在 1.8 弃用、1.12 移除。现代配置按 `route.rule_set` 的 `type`、`format`、`url` 及规则中的引用判断；名为 geosite 的 `.srs` 文件仍是规则集，不是旧数据库。`source` JSON 和 `binary` SRS 不能混用。

| 原生配置 | 正文核对 | 仓库许可 |
| --- | --- | --- |
| [Lane sing-box](https://github.com/wenjinliuu/Lane/blob/release/dist/sing-box/Lane_sing_box.json) | 17 个远程 SRS，有出口、路由与 final；按作者说明面向 ≥1.12 | MIT¹ |
| qixuancao：[Android 1.13](https://github.com/qixuancao/sing-box-config-templates/blob/main/platforms/android/1.13/realip.json) / [iOS 1.14](https://github.com/qixuancao/sing-box-config-templates/blob/main/platforms/ios/1.14/realip.json) / [Linux 1.14](https://github.com/qixuancao/sing-box-config-templates/blob/main/platforms/linux/1.14/tun.json) | 上述各 16 个远程 SRS；按平台和版本选用，不混合 TUN 与其他入站 | MIT |
| [berrychiao](https://github.com/berrychiao/sing-box-subscribe-config_template/blob/main/sb-config-1.13.14tun.json) | 4 个远程 SRS；供 sing-box-subscribe 填充，非现成节点配置 | MIT |

另有 [Toperlock 1.12](https://github.com/Toperlock/sing-box-subscribe/blob/main/config_template/sb-config-1.12.json)（30 个远程 SRS）和 [shpirt 1.13](https://github.com/shpirt/singbox-config/blob/main/references/templates/config-1.13-tun.json)（19 个）。未确认明确仓库许可，先作链接参考。

## 5. mihomo：拆成三个入口，不用它代表全部客户端

以下数字为路由中的直接 **GEOSITE / GEOIP / RULE-SET** 行数，不是规则库条数。统计不替代嵌套逻辑和所有引用的递归检查。

| 分区 | 模板 | 行数 | 仓库许可与适用范围 |
| --- | --- | --- | --- |
| 原生 Geo | [daitcl](https://github.com/daitcl/mihomo/blob/main/config.yaml.template) | 20 / 8 / 0 | [许可正文](https://github.com/daitcl/mihomo/blob/main/License)为 MIT 文本附第三方排除，GitHub 未自动归类；需填参 |
| 原生 Geo | [zenvor](https://github.com/zenvor/mihomo-config/blob/main/mihomo.yaml) | 8 / 2 / 0 | GPL-3.0，3x-ui 订阅转换器专用，不能当通用即用配置 |
| 混合 | [Aethersailor 标准版](https://github.com/Aethersailor/Custom_OpenClash_Rules/blob/main/cfg/yaml/Custom_Clash.yaml) | 30 / 7 / 8 | CC BY-SA 4.0，现有目录已收录 |
| 混合 | [lim98939](https://github.com/lim98939/Mihomo-config/blob/main/config.yaml) | 27 / 6 / 4 | GPL-3.0，仅有 2 个带 URL 的 provider，需核对本地依赖 |
| 混合 | [QianYu-u](https://github.com/QianYu-u/Clash-Mihomo-Config/blob/main/config.yaml) | 8 / 4 / 5 | MIT，带 URL 的 provider 与引用数不同，注意文件依赖 |
| 远程 | [666OS Mini](https://github.com/666OS/YYDS/blob/main/mihomo/config/cn/Mini_cn.yaml) / [Lite](https://github.com/666OS/YYDS/blob/main/mihomo/config/cn/Lite_cn.yaml) / [Pro](https://github.com/666OS/YYDS/blob/main/mihomo/config/cn/Pro_cn.yaml) | 0 / 0 / 6、19、28 | GPL-3.0，现有目录三项归同一系列 |
| 远程 | [AIsouler Lite](https://github.com/AIsouler/MyClash/blob/main/Config/mihomoConfigLite.yaml) / [标准](https://github.com/AIsouler/MyClash/blob/main/Config/mihomoConfig.yaml) | 0 / 0 / 20、45 | MIT，MRS |
| 远程 | Lane：[Clash Verge Rev](https://github.com/wenjinliuu/Lane/blob/release/dist/clash-verge-rev/Lane_clash_verge_rev.yaml) / [FlClash](https://github.com/wenjinliuu/Lane/blob/release/dist/flclash/Lane_flclash.yaml) | 各 0 / 1 / 27 | MIT¹，两个应用有独立发布文件 |
| 远程 | Hawaiine：[Android](https://github.com/Hawaiine/mihomo-rules/blob/main/configs/Android/config.yaml) / [Nikki](https://github.com/Hawaiine/mihomo-rules/blob/main/configs/Nikki/config.yaml) | 0 / 1 / 9、8 | MIT，设备专用，含大量 provider，需核对嵌套引用 |
| 远程 | [junchan0412](https://github.com/junchan0412/proxy-configs/blob/main/mihomo/mihomo.yaml) | 0 / 1 / 39 | MIT²，选主文件，覆写另算 |
| 远程 | [Chunlion](https://github.com/Chunlion/Clash_Rule-Set/blob/main/Chunlion_Rule-Set_DNS-Leak.yaml) | 0 / 0 / 52 | MIT，55 个带 URL 的 provider，51 个 MRS |

## 6. 25 个应用逐项映射

以下是**项目当前路由到的输出目标**和调查后的候选，不是应用全部能力。19 个应用有输出映射；其中圈 X、Loon 的完整配置仍受现有实验开关限制，绑定、自定义节点等还要看交付条件。5 个仅规则，1 个计划中。没有专用样本时明确标注，不把同内核映射当成整份配置实测。

| 应用 | 项目目标 | 选用与边界 |
| --- | --- | --- |
| Quantumult X | 圈 X | §3.1，优先 `[filter_remote]`，本地优先级单测 |
| Loon | Loon | §3.2，只把 `[Remote Rule]` 当分流源 |
| [Loon Lite](https://apps.apple.com/us/app/loon-lite/id6444029612) | Loon | 商店确认订阅导入，未确认完整版文件和插件完全兼容；先验证纯分流 |
| [Surge](https://nssurge.com) | Surge | §3.3；iOS、Mac 变体和版本另标 |
| Shadowrocket | Shadowrocket | §3.4；不沿用 Surge 模板的兼容结论 |
| [Stash](https://stash.wiki) | Stash | §4.1；分开检查 MRS、文本与 GEOSITE |
| [sing-box](https://sing-box.sagernet.org) | sing-box | §4.2；按系统、版本、入站选 JSON |
| [GUI.for.SingBox](https://github.com/GUI-for-Cores/GUI.for.SingBox) | sing-box | 参考 qixuancao 桌面文件，未证实界面能无损载入任意 JSON |
| [Clash Verge Rev](https://github.com/clash-verge-rev/clash-verge-rev) | mihomo | Lane 有对应文件；合并与脚本覆写另查 |
| [Clash Party](https://github.com/mihomo-party-org/clash-party) | mihomo | 先测 666OS Mini，未确认专用版 |
| [FlClash](https://github.com/concord-net/FlClash) | mihomo | Lane 有对应文件，移动端单独验收 |
| [Clash Meta for Android](https://github.com/MetaCubeX/ClashMetaForAndroid) | mihomo | Hawaiine Android 作候选，Android 内核分支单独验证 |
| [OpenClash](https://github.com/vernesong/OpenClash) | mihomo | Aethersailor YAML；INI、覆写和主配置分区 |
| [Sparkle](https://github.com/xishang0128/sparkle) | mihomo | 通用精简 YAML 待测，不等同于所有 Clash Party 配置 |
| [ClashX Meta](https://github.com/MetaCubeX/ClashX.Meta) | mihomo | 先核对实际核心版本，尤其 MRS；不直接推荐最新字段 |
| [Nikki](https://github.com/nikkinikki-org/OpenWrt-nikki) | mihomo | 优先 Hawaiine Nikki；与 OpenWrt 混入设置核对 |
| [ShellCrash](https://github.com/juewuy/ShellCrash) | mihomo | 软件可选 mihomo / sing-box，项目当前只映射前者，应先辨别实际核心 |
| [GUI.for.Clash](https://github.com/GUI-for-Cores/GUI.for.Clash) | mihomo | 通用 YAML 候选，区分 GUI 自身配置与内核配置 |
| [Clash by Hako](https://apps.apple.com/us/app/clash-by-hako/id6794257189) | mihomo | Apple 设备；未确认所有 mihomo 字段或路由器设置兼容 |
| [Egern](https://egernapp.com) | 仅规则 | 有独立 YAML，见 §7；不能套用 Clash 解析器 |
| [Surfboard](https://getsurfboard.com/docs/profile-format/overview/) | 仅规则 | 有专用 `.conf`，见 §7；不是直接勾选 Surge 全部功能 |
| [ClashMi](https://github.com/KaringX/clashmi) | 仅规则 | 内置 Mihomo，但项目目前用通用 Clash 规则链接，没有整份配置输出映射 |
| [Karing](https://github.com/KaringX/karing) | 仅规则 | 支持多格式订阅、自定义分流；不能由导入节点推断原样保留 sing-box 路由 |
| [HomeProxy](https://github.com/immortalwrt/homeproxy) | 仅规则 | OpenWrt / ImmortalWrt 管理层与核心 JSON 需要区分，未确认完整直导 |
| [Hiddify](https://github.com/hiddify/hiddify-app) | 计划中，隐藏 | 支持多种订阅输入，独立规则 URL 及路由保留未确认，不能标成可用 |

## 7. 主分类外值得保留的资料

- **Egern**：四个独立文件均有 `policy_groups`、`rules[].rule_set.match` URL 和 `default`。按声明数（含可能被关闭的项）：[Lane](https://github.com/wenjinliuu/Lane/blob/release/dist/egern/Lane_egern.yaml) 17、[RiverFlowsInUUU](https://github.com/RiverFlowsInUUU/Self-Configuration/blob/main/egern/profiles/routing.yaml) 24、[FMZ](https://github.com/fmz200/wool_scripts/blob/main/Egern/config/Egern_iOS.yaml) 27、[junchan0412](https://github.com/junchan0412/proxy-configs/blob/main/egern/egern.yaml) 39。可单列原生候选，当前只提供规则。
- **Surfboard**：[kanwox](https://github.com/kanwox/Proxy-Rule/blob/main/Surfboard/Surfboard.conf) 仓库 MIT，19 条远程引用，有策略和 FINAL。另见 [Repcz](https://github.com/Repcz/Tool/blob/X/Surfboard/Surfboard.conf) 25 条；有额外转载声明，仅作参考。
- **仅查阅**：[Rabbit-Spec Surge](https://github.com/Rabbit-Spec/Surge/blob/Master/Conf/Spec/Surge.conf)、[KOP-XIAO 圈 X](https://github.com/KOP-XIAO/QuantumultX/blob/master/QuantumultX_Profiles.conf)、[Semporia 圈 X](https://github.com/Semporia/Quantumult-X/blob/master/Quantumult-X.conf)、[Gavin-L Loon](https://github.com/Gavin-L/loon-config/blob/main/Loon.conf)、[Repcz 多端](https://github.com/Repcz/Tool)、[Smart-Config-Kit](https://github.com/IvanSolis1989/Smart-Config-Kit)。有原生文件不代表可内置，未明许可或有附加声明的先不列为可导入。
- **不是完整社区模板**：[Quantumult X 官方 sample](https://github.com/crossutility/Quantumult-X/blob/master/sample.conf) 用作语法对照；[Sukka](https://github.com/SukkaW/Surge)、[blackmatrix7](https://github.com/blackmatrix7/ios_rule_script)、[MetaCubeX](https://github.com/MetaCubeX/meta-rules-dat) 的规则资源应按具体文件放进规则库，不因可供多端引用就变成多套成品配置。

## 8. 后续接入前的判定标准

1. 用户选应用后，**先展示原生模板**，无原生样本再显示同内核候选并说明待验证项；转换生成放在单独入口。跨端方案共享系列名，不共享一份强制转换的正文。
2. 仅有链接、可解析预览、可完整生成、真机已验证是四种不同状态。无对应导入器或需要外部渲染时，不显示一键导入。规则数据与完整配置的可用性分开标注。
3. 先解析策略、远程规则、顺序、启停与兜底；默认不继承节点凭据、管理接口密码、证书、MITM、任务、脚本和重写。移除会改变功能的部分要列明差异，不称无损还原。
4. 首批对照用同一系列 Lane + 每端一个独立作者；另用纯 Geo、混合、MRS 三类反例。逐项验证目标应用版本、远程规则刷新、重叠域名命中、本地例外和兜底。不能保序时明确阻断，不把大库静默展开，也不通过删规则压缩体积。
