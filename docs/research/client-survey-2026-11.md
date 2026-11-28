# 代理客户端与内核调研（2026-11）

> 来源：https://huarun.win（华润赢）首页及 /core/mihomo、/core/sing-box、/core/xray、/core/native，抓取于 2026-11-28。
> 站点只给分类与开源标签，不给许可证名称、内核仓库和客户端更新日期；以下"开源状态"均为站点标签，**未逐一到仓库核实**。
> 用途：为 `src/shared/apps.ts` 的应用目录（App-first 向导）挑选补充对象，不是要全量收录。

## 1. 总览

- 站点收录：261 项。其中客户端 198、服务端 27、订阅工具 3、规则与配置 31、其他 2。
- 按内核：Mihomo 69、sing-box 60、Xray 39、其他 26（一个应用可跨多个内核页）。另有"自研"内核（Surge、QX、Loon、Shadowrocket、Stash 等），以及 meow-rs、clash-rs 两个新内核。
- 按平台：Mac 79、Android 68、Windows 66、iOS 59、Linux 55、OpenWrt 21、tvOS 18、HarmonyOS 9、华硕/梅林 4、Steam Deck 1。

**对本项目的意义**：本项目输出的是**规则集 + 完整配置**，只对能吃 Clash/mihomo YAML、sing-box JSON 或 Apple 系专有格式的客户端有用。Xray/V2Ray 系（v2rayN、v2rayNG 等）主要消费节点订阅，不读我们的分流规则，**不纳入**。

## 2. 当前目录（16 个）对照

| 家族        | 已收录                                                                                    | 站点状态                                                |
| ----------- | ----------------------------------------------------------------------------------------- | ------------------------------------------------------- |
| Apple 系    | Shadowrocket、Quantumult X、Loon、Surge、Egern、Surfboard（Android，Surge 格式）          | 均为闭源付费/免费，在售                                 |
| mihomo 系   | Stash、Clash Verge Rev、Clash Party、FlClash、Clash Meta for Android、OpenClash、Clash Mi | 全部活跃；Clash Mi 标"源码不完整"                       |
| sing-box 系 | sing-box 官方、Karing、Hiddify                                                            | Karing 源码不完整；Hiddify 源码公开但许可受限（非商用） |

修正点：

- **Stash** 现已有 Android（抢先体验）和 Windows（早期免费）版本。目录里的平台需要补上。
- **FlClash** 的仓库显示为 `Vialibrex/FlClash`（站点链接），需核实是否已迁移。

## 3. 建议补充（按优先级，需你确认）

### P1：用户多、格式完全兼容、活跃

| 应用                            | 家族                | 平台          | 开源       | 理由                                    |
| ------------------------------- | ------------------- | ------------- | ---------- | --------------------------------------- |
| Sparkle                         | mihomo              | Win/Mac/Linux | 开源       | Clash Party 系桌面端，常见              |
| ClashX Meta                     | mihomo              | Mac           | 开源       | Mac 老牌                                |
| Nikki                           | mihomo              | OpenWrt       | 开源       | OpenClash 之外的主流路由插件（fw4/nft） |
| ShellCrash                      | mihomo / sing-box   | Linux/OpenWrt | 开源       | 路由与软路由脚本，覆盖面广              |
| GUI.for.Clash / GUI.for.SingBox | mihomo / sing-box   | Win/Mac/Linux | 开源       | 同一作者的两个前端                      |
| Clash by Hako                   | mihomo（Hako 派生） | iOS/Mac/tvOS  | 开源       | 少见的免费 iOS mihomo 客户端            |
| HomeProxy                       | sing-box            | OpenWrt       | 开源       | ImmortalWrt 官方维护                    |
| Loon Lite                       | Apple               | iOS/tvOS      | 闭源 $0.99 | 与 Loon 同格式，便宜版本                |

### P2：小众、分支或格式需验证

- mihomo 系：FlClashX（FlClash 分支）、Clash Nyanpasu、Bettbox、Stelliberty、YumeBox、FlClash OpenHarmony（鸿蒙）、ClashBox（鸿蒙，修改版内核）、Pharos Pro（iOS 闭源）。
- sing-box 系：Husi、Throne（Nekoray 继任者）、NekoBox for PC（NyameBox）、Momo（OpenWrt）、OneBox、sing-box for Apple 社区分支。
- 新内核：meow-rs（Meow iOS/Android、宝莲灯）和 clash-rs（Nikki RS）。它们是否完整兼容 mihomo YAML 需实测，暂不收录。

### 不收录

- **已归档或已下架**：NekoBox for Android、Nekoray（已归档，由 Throne/Husi 接替）、Clash .NET、Clash Lite、Mio、Nekobox-Next 等。
- **Xray/V2Ray 系**：v2rayN、v2rayNG、V2rayU、v2rayA、OneXray、Happ 等。
- **非代理工具或自营网络**：GoodbyeDPI、SNIBypassGUI、Sheas Cealer、Geph、Outline、dae/daed（dae 有自己的规则语法，可作为远期候选）。
- **Root 模块**：Box for Root、Box4Magisk、akashaProxy 等。它们只是替用户跑内核，配置可直接用 mihomo/sing-box 链接，不需要单独入口。

## 4. 待核实

1. 站点首页最后一段仅有摘要：Paws（鸿蒙，meow-rs）、Kilobat CLI、FoXray、Pantheon、lvory、Oneok VPN。
2. P1 每个应用的图标来源、URL Scheme 导入方式、对 mrs 规则集和 `icon` 字段的支持。图标以 Qure 优先，lige 次之。
3. 内核本身（mihomo、sing-box 等）的许可证与版本要求，以官方仓库为准。
