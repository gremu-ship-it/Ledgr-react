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
        'ledgr-page-header flex min-w-0 flex-col gap-3 sm:flex-row sm:items-center sm:justify-between sm:gap-6',
        className,
      )}
    >
      <div className="min-w-0">
        {eyebrow && (
          <p className="ledgr-page-header__eyebrow mb-1 text-[0.6875rem] font-semibold uppercase tracking-[0.08em]">
            {eyebrow}
          </p>
        )}
        <h1 className="ledgr-page-header__title text-2xl font-bold leading-tight tracking-[-0.025em]">
          {title}
        </h1>
        {description && (
          <div className="ledgr-page-header__description mt-1 text-sm leading-6">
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
