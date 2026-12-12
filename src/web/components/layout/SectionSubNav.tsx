import { Link, useRouterState } from '@tanstack/react-router';
import type { MessageKey } from '../../i18n';
import { useI18n } from '../../i18n';
import { isNodeManagementActive, isTemplateCenterActive, matchesNavPrefix, type NavRoutePath } from './nav-items';

type PrimaryTab = {
  to: NavRoutePath;
  labelKey: MessageKey;
  testId: string;
  isActive: (pathname: string) => boolean;
};

type SecondaryTab = {
  to: NavRoutePath;
  labelKey: MessageKey;
  testId: string;
};

const TEMPLATE_PRIMARY_TABS: readonly PrimaryTab[] = [
  {
    to: '/templates',
    labelKey: 'nav.templateCenter',
    testId: 'subnav-templates',
    isActive: isTemplateCenterActive,
  },
  {
    to: '/nodes',
    labelKey: 'nav.nodeManagement',
    testId: 'subnav-node-management',
    isActive: isNodeManagementActive,
  },
];

const NODE_MANAGEMENT_TABS: readonly SecondaryTab[] = [
  { to: '/nodes', labelKey: 'nav.nodeSources', testId: 'subnav-node-sources' },
  { to: '/templates/pools', labelKey: 'nav.pools', testId: 'subnav-pools' },
  { to: '/templates/groups', labelKey: 'nav.cards', testId: 'subnav-groups' },
  { to: '/templates/modules', labelKey: 'nav.modules', testId: 'subnav-modules' },
];

const ACTIVE_TAB_CLASS = 'bg-primary text-primary-foreground shadow-sm hover:bg-primary hover:text-primary-foreground';
const INACTIVE_TAB_CLASS = 'text-text-muted hover:bg-surface-muted hover:text-text';

export function SectionSubNav({ section }: { section: 'templates' }) {
  const { t } = useI18n();
  const pathname = useRouterState({ select: (state) => state.location.pathname });
  const showNodeManagementRow = isNodeManagementActive(pathname);

  return (
    <div data-testid={`section-subnav-${section}`} className="flex flex-col gap-2">
      <nav
        aria-label={t('nav.templates')}
        data-testid="templates-subnav-primary"
        className="flex flex-wrap items-center gap-1.5 rounded-[var(--radius-md)] border border-border bg-surface p-1"
      >
        {TEMPLATE_PRIMARY_TABS.map((tab) => {
          const active = tab.isActive(pathname);
          return (
            <Link
              key={tab.testId}
              to={tab.to}
              activeOptions={{ exact: true }}
              data-testid={tab.testId}
              aria-current={active ? 'page' : undefined}
              className={`motion-press min-w-0 flex-1 whitespace-nowrap rounded-[var(--radius-sm)] px-3 py-1.5 text-center text-xs font-medium ${
                active ? ACTIVE_TAB_CLASS : INACTIVE_TAB_CLASS
              }`}
            >
              {t(tab.labelKey)}
            </Link>
          );
        })}
      </nav>

      {showNodeManagementRow ? (
        <nav
          aria-label={t('nav.nodeManagement')}
          data-testid="templates-subnav-secondary"
          className="flex flex-wrap items-center gap-1.5 rounded-[var(--radius-md)] border border-border bg-surface-muted/50 p-1"
        >
          {NODE_MANAGEMENT_TABS.map((tab) => {
            const active = matchesNavPrefix(pathname, tab.to);
            return (
              <Link
                key={tab.to}
                to={tab.to}
                data-testid={tab.testId}
                aria-current={active ? 'page' : undefined}
                className={`motion-press min-w-[calc(50%-0.25rem)] flex-1 whitespace-nowrap rounded-[var(--radius-sm)] px-3 py-1.5 text-center text-xs font-medium sm:min-w-0 ${
                  active ? ACTIVE_TAB_CLASS : INACTIVE_TAB_CLASS
                }`}
              >
                {t(tab.labelKey)}
              </Link>
            );
          })}
        </nav>
      ) : null}
    </div>
  );
}
