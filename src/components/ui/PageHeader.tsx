import type { ReactNode } from 'react';
import { clsx } from 'clsx';

interface PageHeaderProps {
  title: ReactNode;
  description?: ReactNode;
  actions?: ReactNode;
  eyebrow?: ReactNode;
  className?: string;
}

/**
 * Shared page-heading layout. Keeps the page title and supporting context
 * readable while allowing page-specific actions without changing their logic.
 */
export function PageHeader({
  title,
  description,
  actions,
  eyebrow,
  className,
}: PageHeaderProps) {
  return (
    <header
      className={clsx(
        'flex min-w-0 flex-col gap-3 sm:flex-row sm:items-center sm:justify-between sm:gap-6',
        className,
      )}
    >
      <div className="min-w-0">
        {eyebrow && (
          <p className="mb-1 text-[0.6875rem] font-semibold uppercase tracking-[0.08em] text-[#778795] dark:text-slate-400">
            {eyebrow}
          </p>
        )}
        <h1 className="text-2xl font-bold leading-tight tracking-[-0.025em] text-[#283746] dark:text-slate-100">
          {title}
        </h1>
        {description && (
          <div className="mt-1 text-sm leading-6 text-[#657887] dark:text-slate-400">
            {description}
          </div>
        )}
      </div>
      {actions && (
        <div className="flex min-w-0 flex-wrap items-center gap-2 sm:shrink-0">
          {actions}
        </div>
      )}
    </header>
  );
}
