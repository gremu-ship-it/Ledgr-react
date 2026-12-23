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
    <section className={clsx('ledgr-panel min-w-0 overflow-hidden rounded-lg border bg-white shadow-sm', className)}>
      {hasHeader && (
        <header className="ledgr-panel__header flex flex-col gap-2 border-b px-4 py-4 sm:flex-row sm:items-center sm:justify-between sm:px-5">
          <div className="min-w-0">
            {title !== undefined && <h2 className="ledgr-panel__title text-base font-semibold">{title}</h2>}
            {description !== undefined && <div className="ledgr-panel__description mt-0.5 text-xs leading-5">{description}</div>}
          </div>
          {actions !== undefined && <div className="flex shrink-0 flex-wrap items-center gap-2">{actions}</div>}
        </header>
      )}
      <div className={clsx('ledgr-panel__content min-w-0 p-4 sm:p-5', contentClassName)}>{children}</div>
    </section>
  );
}
