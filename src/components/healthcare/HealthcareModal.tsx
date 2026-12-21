import { type ReactNode } from 'react';
import { useDialogFocus } from '@/hooks/useDialogFocus';
import { X } from 'lucide-react';

/**
 * Shared dialog shell for the pharmacy/lab stations. Mirrors the Phase 1
 * registration modal (fixed overlay, scrollable panel, labelled dialog) without
 * pulling in a modal package.
 */
export function HealthcareModal({
  open,
  titleId,
  title,
  subtitle,
  closeLabel,
  onClose,
  children,
  footer,
  width = 'max-w-2xl',
  zIndex = 'z-50',
}: {
  open: boolean;
  titleId: string;
  title: string;
  subtitle?: string;
  closeLabel: string;
  onClose: () => void;
  children: ReactNode;
  footer?: ReactNode;
  width?: string;
  zIndex?: string;
}) {
  const dialogRef = useDialogFocus<HTMLDivElement>(open, onClose);\n\n  if (!open) return null;

  return (
    <div
      className={`fixed inset-0 ${zIndex} flex items-start justify-center overflow-y-auto bg-slate-900/40 p-4 sm:items-center`}
      role="presentation"
      onMouseDown={(event) => {
        if (event.target === event.currentTarget) onClose();
      }}
    >
      <div
        ref={dialogRef}
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        tabIndex={-1}
        className={"my-4 max-h-[calc(100dvh-2rem)] w-full " + width + " overflow-y-auto rounded-xl border border-gray-100 bg-white shadow-xl dark:border-slate-700 dark:bg-slate-900 sm:my-6"}
      >
        <div className="flex items-start justify-between gap-4 border-b border-gray-100 px-5 py-4">
          <div>
            <h2 id={titleId} className="text-lg font-semibold text-gray-900 dark:text-slate-100">
              {title}
            </h2>
            {subtitle ? <p className="mt-0.5 text-sm text-gray-500 dark:text-slate-400">{subtitle}</p> : null}
          </div>
          <button
            type="button"
            onClick={onClose}
            className="rounded-lg p-2 text-gray-500 transition hover:bg-gray-100 hover:text-gray-700 dark:text-slate-300 dark:hover:bg-slate-800 dark:hover:text-white"
            aria-label={closeLabel}
          >
            <X className="h-5 w-5" aria-hidden />
          </button>
        </div>

        <div className="px-4 py-4 sm:px-5">{children}</div>

        {footer ? (
          <div className="flex flex-wrap items-center justify-end gap-2 border-t border-gray-100 px-4 py-3 dark:border-slate-700 sm:px-5">
            {footer}
          </div>
        ) : null}
      </div>
    </div>
  );
}
