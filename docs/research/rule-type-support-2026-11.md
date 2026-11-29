# 规则类型 × 客户端支持调研（2026-11-28，W15 依据）

来源以各客户端官方文档为准；未被官方来源确认的标为「未确认」。下表记录的是**原生能力与文档证据**，不是所有订阅后缀的实际输出策略。W15 的矩阵记录规则集输出时的保留、转写或跳过；1.1 新增的未确认类型保守跳过，1.0.7 已支持的 10 种类型保留 1.0.7 的输出。不能把「本链接没有输出」等同于「客户端核心绝不支持」。

当前 `RULE_TYPE_VALUES` 定义 **15 种存储类型**；`IP-CIDR6` 仅是导入别名，`PROCESS-PATH` 仅纳入本次调研、尚未进入存储 schema。

## 进程类规则（PROCESS-NAME / PROCESS-PATH）

| 客户端       | iOS                                                   | iOS 上的行为                            | macOS / Android                                       | 来源                                              |
| ------------ | ----------------------------------------------------- | --------------------------------------- | ----------------------------------------------------- | ------------------------------------------------- |
| Surge        | 不支持                                                | 忽略（"Surge iOS ignores these rules"） | 仅 Mac                                                | manual.nssurge.com/rules/process.html             |
| Stash        | 不支持（iOS/tvOS，含 Apple 芯片 Mac 上运行的 iOS 版） | 忽略                                    | macOS 支持                                            | stash.wiki/rules/rule-types                       |
| Loon         | 不支持                                                | 忽略；含进程条件的逻辑规则整条忽略      | 仅 macOS                                              | nsloon.app/docs/Rule/process_rule                 |
| Egern        | 文档中没有进程规则                                    | 未确认                                  | —                                                     | egernapp.com/docs/configuration/rules             |
| sing-box     | App Store / TestFlight 版不支持                       | 未确认（文档未说明）                    | Linux/Windows/macOS 独立版；Android 用 `package_name` | sing-box.sagernet.org/configuration/route/rule/   |
| mihomo       | 无 iOS 客户端                                         | —                                       | 桌面支持；Android 上按包名匹配                        | wiki.metacubex.one/en/config/rules/               |
| Surfboard    | —                                                     | —                                       | Android：`PROCESS-NAME,<包名>`                        | getsurfboard.com/docs/profile-format/rule/process |
| Shadowrocket | 未确认（无官方文档）                                  | 未确认                                  | —                                                     | —                                                 |
| Quantumult X | 官方 sample.conf 中没有                               | 未确认                                  | —                                                     | github.com/crossutility/Quantumult-X              |

## 远程规则集内的规则类型

Y = 官方文档列出；N = 未列出；I = 文档写明在 iOS 上被忽略；? = 未确认。

| 类型               | Surge     | Stash          | Loon      | Egern     | QX  | sing-box       | mihomo  | Surfboard |
| ------------------ | --------- | -------------- | --------- | --------- | --- | -------------- | ------- | --------- |
| DOMAIN-REGEX       | N         | Y              | N         | Y         | N   | Y              | Y       | ?         |
| URL-REGEX          | Y         | Y              | Y         | Y         | N   | N              | N       | ?         |
| USER-AGENT         | Y         | Y              | Y         | Y         | Y   | N              | N       | Y         |
| NETWORK / PROTOCOL | PROTOCOL  | 两者皆可       | PROTOCOL  | protocol  | N   | network        | NETWORK | PROTOCOL  |
| DST-PORT           | DEST-PORT | Y              | DEST-PORT | dest_port | N   | port           | Y       | DEST-PORT |
| SRC-PORT           | Y         | Y（5.0+）      | Y         | N         | N   | source_port    | Y       | Y         |
| SRC-IP-CIDR        | SRC-IP    | SRC-IP（5.0+） | N         | N         | N   | source_ip_cidr | Y       | SRC-IP    |
| IP-ASN             | Y         | Y              | Y         | asn       | Y   | N              | Y       | ?         |
| GEOSITE            | N         | Y              | N         | N         | N   | N              | Y       | N         |
| GEOIP              | Y         | Y              | Y         | Y         | Y   | N              | Y       | Y         |
| PROCESS-PATH       | I         | I              | I         | N         | N   | 仅 macOS       | Y       | ?         |

## 失败处理

- **Surge**：规则集里的无效行会被跳过并给出警告，不会导致整个规则集失效。规则集文件内只禁止 FINAL 和 `pre-matching`。来源：manual.nssurge.com/rules/ruleset.html。
- **Stash**：classical 规则集接受任意类型；不支持的行如何处理未确认。进程、User-Agent、URL、PROTOCOL、SCRIPT 类规则与 `pre-matching` 同用会报错。
- **Egern**：原生规则集是 YAML 键集合（`domain_set` 等）。能否导入 Surge/Clash 列表未确认。
- **Loon、mihomo、Surfboard、sing-box、QX**：不支持的行会怎样处理，文档未说明。
- **Shadowrocket**：规则类型支持全部未确认。用户没有提供 beta.3 出问题的客户端，这里不做归因。

## 对 W15 的结论

1. 共享 `.yaml` / `.yml` / `_Classical.yaml` 保留进程类规则（iOS 客户端忽略而不报错），但丢弃 mihomo 系不支持的 USER-AGENT 与 URL-REGEX；`.list` 家族按矩阵各行决定。
2. 「未确认」的格子一律当作不支持，宁可少写，也不要让客户端报错。
3. 现有格式化器已经把 `DST-PORT` 转写为 `DEST-PORT`、`NETWORK` 转写为 `PROTOCOL`（Loon）。W15 要把这些转写统一到矩阵里，其他客户端按矩阵套用。
4. **「未确认一律 drop」只适用于 1.1 新增的 5 种类型**（PROCESS-NAME、DOMAIN-REGEX、URL-REGEX、USER-AGENT、NETWORK）。1.0.7 已经支持并输出过的 10 种类型（DOMAIN、DOMAIN-SUFFIX、DOMAIN-KEYWORD、IP-CIDR、SRC-IP-CIDR、IP-ASN、DST-PORT、SRC-PORT、GEOSITE、GEOIP）**保持 1.0.7 的输出**：1.0.7 输出就输出、改写就改写（Loon 的 DEST-PORT、QX 的 HOST\*）、跳过就跳过（sing-box / JSON 本来就不映射 GEOSITE、GEOIP、IP-ASN）。证据是 1.0.7（commit `5cb9012`）实际跑出来的夹具 `tests/fixtures/legacy-db/expected-10-types/`，升级 1.0.x 不会丢掉 GEOIP / GEOSITE / IP-ASN 分流。
