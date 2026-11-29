export const TELEGRAM_COMMANDS = [
  { command: 'start', description: '首页摘要与快捷按钮' },
  { command: 'links', description: '发布中心：复制链接和二维码' },
  { command: 'airports', description: '机场订阅节点数与同步' },
  { command: 'route', description: '测试域名或 IP 的走向' },
  { command: 'rules', description: '浏览或搜索规则' },
  { command: 'templates', description: '模板档位、输出客户端与试算' },
  { command: 'sources', description: '查看上游与同步状态' },
  { command: 'sync', description: '查看状态或执行手动同步' },
  { command: 'status', description: '服务、数据库和同步状态' },
  { command: 'settings', description: '通知、汇总时间与默认应用' },
  { command: 'help', description: '帮助、权限和安全说明' },
] as const;
