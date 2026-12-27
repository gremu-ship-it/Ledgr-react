import { NavLink } from 'react-router';
import { Boxes, ClipboardList, Factory, LayoutDashboard, ShieldCheck, Wrench } from 'lucide-react';
import { useTranslation } from 'react-i18next';

const tabs = [
  { to: '/manufacturing', key: 'overview', icon: LayoutDashboard, end: true },
  { to: '/manufacturing/production', key: 'production', icon: Factory },
  { to: '/manufacturing/quality', key: 'quality', icon: ShieldCheck },
  { to: '/manufacturing/work-centres', key: 'machines', icon: Wrench },
  { to: '/manufacturing/inventory', key: 'inventory', icon: Boxes },
] as const;

export function ManufacturingWorkspaceTabs() {
  const { t } = useTranslation();
  return (
    <nav aria-label={t('manufacturing.workspaceTabs.label')} className="mb-5 overflow-x-auto rounded-2xl border border-slate-200 bg-white p-2 shadow-sm">
      <div className="flex min-w-max items-center gap-1">
        {tabs.map(({ to, key, icon: Icon, ...linkProps }) => (
          <NavLink
            key={key}
            to={to}
            end={'end' in linkProps ? linkProps.end : false}
            className={({ isActive }) => [
              'inline-flex min-h-11 items-center gap-2 rounded-xl px-4 py-2 text-sm font-semibold transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-500 focus-visible:ring-offset-2',
              isActive ? 'bg-blue-50 text-blue-800' : 'text-slate-600 hover:bg-slate-50 hover:text-slate-900',
            ].join(' ')}
          >
            <Icon className="h-4 w-4 shrink-0" aria-hidden="true" />
            {t(`manufacturing.workspaceTabs.${key}`)}
          </NavLink>
        ))}
      </div>
    </nav>
  );
}
