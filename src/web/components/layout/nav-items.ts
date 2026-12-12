import { Layers, LayoutDashboard, Link2, Settings, ShieldCheck, type LucideIcon } from 'lucide-react';
import type { MessageKey } from '../../i18n';

export type MainNavRoutePath = '/' | '/rules' | '/subscriptions' | '/templates' | '/nodes' | '/settings';
export type NavRoutePath = MainNavRoutePath | '/templates/groups' | '/templates/pools' | '/templates/modules';

export type NavItem = {
  to: MainNavRoutePath;
  labelKey: MessageKey;
  icon: LucideIcon;
  mobile?: boolean;
};

export type SidebarNavSection = {
  id: 'overview' | 'rules' | 'templates' | 'publish' | 'settings';
  groupLabelKey?: MessageKey;
  items: readonly NavItem[];
};

export const SIDEBAR_NAV_SECTIONS: readonly SidebarNavSection[] = [
  {
    id: 'overview',
    items: [{ to: '/', labelKey: 'nav.dashboard', icon: LayoutDashboard, mobile: true }],
  },
  {
    id: 'rules',
    groupLabelKey: 'nav.groupRules',
    items: [{ to: '/rules', labelKey: 'nav.rules', icon: ShieldCheck, mobile: true }],
  },
  {
    id: 'templates',
    groupLabelKey: 'nav.groupTemplates',
    items: [{ to: '/templates', labelKey: 'nav.templates', icon: Layers, mobile: true }],
  },
  {
    id: 'publish',
    items: [{ to: '/subscriptions', labelKey: 'nav.subscriptions', icon: Link2, mobile: true }],
  },
  {
    id: 'settings',
    items: [{ to: '/settings', labelKey: 'nav.settings', icon: Settings, mobile: true }],
  },
];

export const SIDEBAR_NAV_ITEMS: readonly NavItem[] = SIDEBAR_NAV_SECTIONS.flatMap((section) => section.items);

export const MOBILE_NAV_ITEMS: readonly NavItem[] = SIDEBAR_NAV_ITEMS.filter((item) => item.mobile);

const NODE_MANAGEMENT_PREFIXES = ['/nodes', '/templates/pools', '/templates/groups', '/templates/modules'] as const;

export function normalizeNavPathname(pathname: string): string {
  return pathname.replace(/^\/admin(?=\/|$)/, '') || '/';
}

export function matchesNavPrefix(pathname: string, prefix: string): boolean {
  const normalized = normalizeNavPathname(pathname);
  return normalized === prefix || normalized.startsWith(`${prefix}/`);
}

export function isNodeManagementActive(pathname: string): boolean {
  return NODE_MANAGEMENT_PREFIXES.some((prefix) => matchesNavPrefix(pathname, prefix));
}

export function isTemplateCenterActive(pathname: string): boolean {
  if (isNodeManagementActive(pathname)) return false;
  return matchesNavPrefix(pathname, '/templates');
}

export function isMainNavItemActive(to: MainNavRoutePath, pathname: string): boolean {
  const normalized = normalizeNavPathname(pathname);
  if (to === '/') {
    return normalized === '/';
  }
  if (to === '/templates') {
    return matchesNavPrefix(normalized, '/templates') || matchesNavPrefix(normalized, '/nodes');
  }
  return matchesNavPrefix(normalized, to);
}

export const ROUTE_TITLE_ENTRIES: ReadonlyArray<{ path: NavRoutePath; labelKey: MessageKey }> = [
  { path: '/', labelKey: 'nav.dashboard' },
  { path: '/rules', labelKey: 'nav.rules' },
  { path: '/subscriptions', labelKey: 'nav.subscriptions' },
  { path: '/templates/groups', labelKey: 'nav.cards' },
  { path: '/templates/pools', labelKey: 'nav.pools' },
  { path: '/templates/modules', labelKey: 'nav.modules' },
  { path: '/templates', labelKey: 'nav.templates' },
  { path: '/nodes', labelKey: 'nav.nodes' },
  { path: '/settings', labelKey: 'nav.settings' },
];
