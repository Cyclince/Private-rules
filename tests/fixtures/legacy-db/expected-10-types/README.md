# `expected-10-types/`：1.0.7 对 10 种规则类型的订阅输出（B4-W15-fix3）

这里不是 1.1 生成的「应该长这样」，而是 **1.0.7 实际跑出来的字节**。

- 来源：`../drill-107` 里已 build 的真 1.0.7（`package.json` `1.0.7`，commit `5cb9012`，只读）。
- 生成日期：2026-11-29。
- 生成命令（在仓库根目录）：

  ```bash
  pnpm exec tsx scripts/generate-107-ten-types-fixture.ts
  ```

  脚本会在 `127.0.0.1:5282` 启动 `drill-107/dist/server/node.js`，通过它的 HTTP API 建一个规则集、导入下面的规则、把
  `created_at` / `updated_at` 固定成 `2026-11-15T12:30:00.000Z`（这样 `# UPDATED:` 头部稳定），然后用令牌链接
  `/sub/legacy-10-types-token/<file>` 下载 18 个格式文件；用完按 PID 结束 1.0.7。`drill-107` 本身一个字节都不改。

- 用途：`tests/domain/formatters/legacy-ten-types.test.ts` 把 1.1 格式化器对同一份规则集的输出与这些文件逐字节比较。
  **不要用 1.1 的代码重新生成这里的文件**，否则回归测试就变成「自己和自己比」。
- 现有 `expected/` 黄金文件（`legacy-runtime-1.0.7` 等）与本目录无关，也不要改动。

## 规则清单（导入原文，`manifest.json` 里也有结构化版本）

```text
# exact host
DOMAIN,legacy10.example
DOMAIN-SUFFIX,suffix.legacy10.example
DOMAIN-KEYWORD,legacy10kw
# IPv4 network
IP-CIDR,192.0.2.0/24
# IPv6 network
IP-CIDR,2001:db8::/32
SRC-IP-CIDR,198.51.100.0/24
SRC-IP-CIDR,2001:db8:1::/48
# ASN
IP-ASN,13335
DST-PORT,8080
DST-PORT,8000-8010
SRC-PORT,8443
SRC-PORT,9000-9100
GEOSITE,cn
GEOSITE,geolocation-!cn
GEOIP,cn
GEOIP,us
DOMAIN,disabled.legacy10.example
```

- 覆盖 1.0.7 接受的 10 种类型：DOMAIN、DOMAIN-SUFFIX、DOMAIN-KEYWORD、IP-CIDR、SRC-IP-CIDR、IP-ASN、DST-PORT、SRC-PORT、GEOSITE、GEOIP。
- 边界值：IPv4 / IPv6 的 `IP-CIDR` 与 `SRC-IP-CIDR`、`DST-PORT` / `SRC-PORT` 的单端口与端口区间、带 `!` 的 GEOSITE 值。
- 最后一条 `DOMAIN,disabled.legacy10.example` 生成后被停用，用来确认两种实现都跳过停用规则。
- 规则集属性：名称 `Legacy 10 Types`、slug `legacy-10-types`、note `1.0.7 ten rule types`、只开令牌链接、
  `settings.policyName = LEGACY-DIRECT`（Quantumult X 行尾的策略名）。
- 导入时不带 `no-resolve`：1.0.7 的导入会把它从值里剥掉，带上反而测不到 1.0.7 的真实输出。

## 1.0.7 的实际行为（这些文件就是证据）

| 文件                                                 | GEOSITE / GEOIP | IP-ASN | 备注                                                    |
| ---------------------------------------------------- | --------------- | ------ | ------------------------------------------------------- |
| `.list` / `.conf` / `-surge.list` / `-shadowrocket.list` / `-egern.list` / `-surfboard.list` / `-v2ray.list` | 原样输出        | 原样   | 1.0.7 的 `list()` 不过滤                                |
| `.yaml` / `.yml` / `_Classical.yaml`                 | 原样输出        | 原样   | 同上                                                    |
| `-loon.list`                                         | 原样输出        | 原样   | 只把 `DST-PORT` 改写成 `DEST-PORT`                      |
| `-qx.list`                                           | 原样输出        | 原样   | `DOMAIN*` 改写成 `HOST*`，行尾加策略名                  |
| `_Domain.yaml`                                       | —               | —      | 只保留 DOMAIN / DOMAIN-SUFFIX（`+.` 前缀）              |
| `_IPCIDR.yaml`                                       | —               | —      | 只保留 IP-CIDR / SRC-IP-CIDR / DST-PORT / SRC-PORT；`IP-CIDR` 一律加 `,no-resolve` |
| `-sing-box.json` / `.json`                           | **跳过**        | **跳过** | 1.0.7 的 `singBoxJson()` 只有 7 个类型的分支          |
| `.txt`                                               | 原样输出        | 原样   | 只输出值                                               |

`# UPDATED:` 行是固定的 `2026-11-15 20:30:00`（Asia/Shanghai）。
