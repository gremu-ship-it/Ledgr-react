import type { ReactNode } from 'react';
import { clsx } from 'clsx';

interface PanelProps {
  title?: ReactNode;
  description?: ReactNode;
  actions?: ReactNode;
  children: ReactNode;
  className?: string;
  contentClassName?: string;
}

/**
 * Standard Ledgr content surface for dashboard and workspace sections.
 * Keeps visual framing consistent without owning data or workflow behaviour.
 */
export function Panel({
  title,
  description,
  actions,
  children,
  className,
  contentClassName,
}: PanelProps) {
  const hasHeader = title !== undefined || description !== undefined || actions !== undefined;

  return (
    <section className={clsx('min-w-0 overflow-hidden rounded-lg border border-[#E1E8ED] bg-white shadow-sm dark:border-slate-700 dark:bg-slate-900', className)}>
      {hasHeader && (
        <header className="flex flex-col gap-2 border-b border-[#E1E8ED] px-4 py-4 dark:border-slate-700 sm:px-5 sm:flex-row sm:items-center sm:justify-between">
          <div className="min-w-0">
            {title !== undefined && <h2 className="text-base font-semibold text-[#283746] dark:text-slate-100">{title}</h2>}
            {description !== undefined && <div className="mt-0.5 text-xs leading-5 text-[#778795] dark:text-slate-400">{description}</div>}
          </div>
          {actions !== undefined && <div className="flex shrink-0 flex-wrap items-center gap-2">{actions}</div>}
        </header>
      )}
      <div className={clsx('min-w-0 p-4 sm:p-5', contentClassName)}>{children}</div>
    </section>
  );
}
