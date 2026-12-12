# 原生模板首批来源审查

核验日期为 2026-12-12。首批包含 16 个客户端与来源组合。目录保存固定提交和按原字节计算的哈希。新加入的 19 个文件中，九份经 API 验证可创建分流模板，七份可预览，三份只提供来源浏览。各端正向文件与尚待真机验证的边界见[本地验收](../native-community-template-validation.md)。第三方规则、插件和图标的托管与再分发范围按各自许可处理。

| 目标 | 文件和固定版本 | 来源形式 | 许可依据及当前用途 |
| --- | --- | --- | --- |
| mihomo | [Lane Clash Verge Rev][lane-clash]、[FlClash][lane-flclash] | URL、MRS | 自有内容 MIT，第三方另计。两份应用专用文件。 |
| mihomo | [daitcl][daitcl] | 原生 Geo | MIT 文本附第三方排除，需填充模板参数。 |
| mihomo | [Aethersailor][aether] | Geo 与 URL 混合 | CC BY-SA 4.0，已有目录导入。 |
| mihomo | [666OS Mini][yyds] | URL、MRS | GPL-3.0，已有目录导入。 |
| Quantumult X | [Lane][lane-qx] | URL | Lane 第三方声明适用。 |
| Quantumult X | [lonecoding 推荐版][qx] | URL | 仓库 MIT。核对 force-policy、本地规则和远程启停。 |
| Loon | [Lane][lane-loon]、[同内容 .conf][lane-loon-conf] | URL | Lane 第三方声明适用。两种后缀的内容哈希一致。 |
| Loon | [Eliu0426][loon] | URL | 仓库 MIT。核对节点筛选、插件与路由段边界。 |
| Surge | [Lane][lane-surge] | URL | Lane 第三方声明适用。 |
| Surge | [RiverFlowsInUUU][surge] | URL | 仓库 MIT。检查规则集与本地例外顺序。 |
| Shadowrocket | [Lane][lane-rock] | URL | Lane 第三方声明适用。 |
| Shadowrocket | [danielgzd][rock] | URL | 仓库 MIT。独立客户端配置。 |
| Stash | [Lane][lane-stash] | URL、MRS、text | Lane 第三方声明适用。 |
| Stash | [zuluion][stash] | URL、YAML | Unlicense。存在需要用户绑定的订阅。 |
| sing-box | [Lane][lane-box] | URL、SRS | Lane 第三方声明适用。出口由用户配置。 |
| sing-box | [qixuancao Android 1.13][box-android]、[iOS 1.14][box-ios]、[Linux 1.14][box-linux] | URL、SRS | 仓库 MIT。各平台文件独立审核。 |

[Egern Lane][lane-egern] 是仅规则应用的独立配置资料。其目标身份为 Egern。Surfboard 第三方候选见[分客户端调研](./community-templates-by-client-2026-12.md)。[Lane 第三方声明][notice]分别说明规则、图标和其他依赖的来源。

[lane-clash]: https://github.com/wenjinliuu/Lane/blob/6b3a66fcadad6e5b9044a9704c59e3932e9b9a96/dist/clash-verge-rev/Lane_clash_verge_rev.yaml
[lane-flclash]: https://github.com/wenjinliuu/Lane/blob/6b3a66fcadad6e5b9044a9704c59e3932e9b9a96/dist/flclash/Lane_flclash.yaml
[lane-qx]: https://github.com/wenjinliuu/Lane/blob/6b3a66fcadad6e5b9044a9704c59e3932e9b9a96/dist/qx/Lane_qx.conf
[lane-loon]: https://github.com/wenjinliuu/Lane/blob/6b3a66fcadad6e5b9044a9704c59e3932e9b9a96/dist/loon/Lane_loon.lcf
[lane-loon-conf]: https://github.com/wenjinliuu/Lane/blob/6b3a66fcadad6e5b9044a9704c59e3932e9b9a96/dist/loon/Lane_loon.conf
[lane-surge]: https://github.com/wenjinliuu/Lane/blob/6b3a66fcadad6e5b9044a9704c59e3932e9b9a96/dist/surge/Lane_surge.conf
[lane-rock]: https://github.com/wenjinliuu/Lane/blob/6b3a66fcadad6e5b9044a9704c59e3932e9b9a96/dist/shadowrocket/Lane_shadowrocket.conf
[lane-stash]: https://github.com/wenjinliuu/Lane/blob/6b3a66fcadad6e5b9044a9704c59e3932e9b9a96/dist/stash/Lane_stash.yaml
[lane-box]: https://github.com/wenjinliuu/Lane/blob/6b3a66fcadad6e5b9044a9704c59e3932e9b9a96/dist/sing-box/Lane_sing_box.json
[lane-egern]: https://github.com/wenjinliuu/Lane/blob/6b3a66fcadad6e5b9044a9704c59e3932e9b9a96/dist/egern/Lane_egern.yaml
[notice]: https://github.com/wenjinliuu/Lane/blob/main/NOTICE.md
[daitcl]: https://github.com/daitcl/mihomo/blob/2c88d0408f116a851fd3600a16541a9edbbc4604/config.yaml.template
[aether]: https://github.com/Aethersailor/Custom_OpenClash_Rules/blob/315182ec1c976db96f80f25429502065140184b8/cfg/yaml/Custom_Clash.yaml
[yyds]: https://github.com/666OS/YYDS/blob/a6c60eff3be764644d7b50844a4c4a064c678221/mihomo/config/cn/Mini_cn.yaml
[qx]: https://github.com/lonecoding/QuantumultX-Rules/blob/29a47837865d0fd18ee3b89d9d58b24fee018f3f/config/recommended.conf
[loon]: https://github.com/Eliu0426/loon-config/blob/b83e45f674dba7d10e072d7d9eb45dcbff902ac2/loon.conf
[surge]: https://github.com/RiverFlowsInUUU/Self-Configuration/blob/3a72f629c0bfe1162ff6d38fe96fbeeb840cc452/surge/profiles/routing.conf
[rock]: https://github.com/danielgzd/proxy-rules/blob/01fe3da463c0beecf706643899a4f1ca3fc9a66c/Shadowrocket/Default.conf
[stash]: https://github.com/zuluion/Stash-Template-Config/blob/a3b54b3bc4be56431fb2f50707e70d781cc026b5/Stash-Template-Config.yaml
[box-android]: https://github.com/qixuancao/sing-box-config-templates/blob/60e53045cb67c388d7d1c8144ccd93d3a69fa7ba/platforms/android/1.13/realip.json
[box-ios]: https://github.com/qixuancao/sing-box-config-templates/blob/60e53045cb67c388d7d1c8144ccd93d3a69fa7ba/platforms/ios/1.14/realip.json
[box-linux]: https://github.com/qixuancao/sing-box-config-templates/blob/60e53045cb67c388d7d1c8144ccd93d3a69fa7ba/platforms/linux/1.14/tun.json
