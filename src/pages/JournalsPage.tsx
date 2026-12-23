import { useState, useMemo } from 'react';
import { useDensity } from '@/hooks/useDensity';
import { useSearchParams } from 'react-router';
import { useTranslation } from 'react-i18next';
import { Search, AlertCircle, ScrollText, Plus } from 'lucide-react';
import { useAppStore } from '@/store/useAppStore';
import { useJournalEntries } from '@/hooks/useJournalEntries';
import { LockedPeriodBadge } from '@/components/ui/LockedPeriodBadge';
import { PageHeader } from '@/components/ui/PageHeader';
import { JournalEntryDetailModal } from '@/components/dashboard/JournalEntryDetailModal';
import { NewJournalEntryModal } from '@/components/dashboard/NewJournalEntryModal';

// ── Helpers ───────────────────────────────────────────────────────────────────

function todayStr(): string {
  return new Date().toISOString().slice(0, 10);
}

function startOfYear(): string {
  return `${new Date().getFullYear()}-01-01`;
}

interface DateRange { from: string; to: string; }

const PRESETS = [
  { label: 'This Month', from: () => { const d = new Date(); return `${d.getFullYear()}-${String(d.getMonth()+1).padStart(2,'0')}-01`; }, to: todayStr },
  { label: 'This Year', from: startOfYear, to: todayStr },
  { label: 'Last Year', from: () => `${new Date().getFullYear()-1}-01-01`, to: () => `${new Date().getFullYear()-1}-12-31` },
  { label: 'All Time', from: () => '2000-01-01', to: todayStr },
];

const statusColors: Record<string, { bg: string; text: string }> = {
  posted: { bg: 'bg-emerald-50', text: 'text-emerald-700' },
  draft:  { bg: 'bg-amber-50',   text: 'text-amber-600' },
};

export function JournalsPage() {
  const { t } = useTranslation();
  const [searchParams] = useSearchParams();
  const currentBusiness = useAppStore((s) => s.currentBusiness);
  const businessId = currentBusiness?.business?.id;
  const { thClass, tdClass, rowClass } = useDensity();

  const [range, setRange] = useState<DateRange>({ from: startOfYear(), to: todayStr() });
  const [search, setSearch] = useState('');
  const [statusFilter, setStatusFilter] = useState<string>('all');
  const [sourceFilter, setSourceFilter] = useState<string>('all');
  const [reversedOnly, setReversedOnly] = useState(false);
  const [page, setPage] = useState(1);
  const [selectedEntryId, setSelectedEntryId] = useState<string | null>(() => searchParams.get('entry'));
  const [showNewEntry, setShowNewEntry] = useState(false);
  const [approvalNotice, setApprovalNotice] = useState(false);
  const pageSize = 15;

  const { data: entries, isLoading, isError } = useJournalEntries(businessId, range.from, range.to);

  const sourceTypes = useMemo(() => {
    if (!entries) return [];
    return Array.from(new Set(entries.map((e) => e.source_type).filter(Boolean))) as string[];
  }, [entries]);

  const statuses = useMemo(() => {
    if (!entries) return [];
    return Array.from(new Set(entries.map((e) => e.status)));
  }, [entries]);

  const filtered = useMemo(() => {
    if (!entries) return [];
    return entries.filter((e) => {
      if (statusFilter !== 'all' && e.status !== statusFilter) return false;
      if (sourceFilter !== 'all' && e.source_type !== sourceFilter) return false;
      if (reversedOnly && !e.reversed_by) return false;
      if (search) {
        const q = search.toLowerCase();
        const matches =
          e.description.toLowerCase().includes(q) ||
          e.entry_number.toLowerCase().includes(q) ||
          (e.reference ?? '').toLowerCase().includes(q);
        if (!matches) return false;
      }
      return true;
    });
  }, [entries, statusFilter, sourceFilter, reversedOnly, search]);

  const total = filtered.length;
  const pages = Math.max(1, Math.ceil(total / pageSize));
  const safePage = Math.min(page, pages);
  const rows = filtered.slice((safePage - 1) * pageSize, safePage * pageSize);

  if (!businessId) {
    return (
      <div className="flex min-h-[60vh] items-center justify-center">
        <p className="text-sm text-gray-500">No business selected.</p>
      </div>
    );
  }

  return (
    <div className="ledgr-accounting-page">
      <PageHeader
        title="Journals"
        description={<>Browse and search all journal entries for {currentBusiness?.business.name}</>}
        actions={
          <button
            onClick={() => setShowNewEntry(true)}
            className="flex items-center gap-2 rounded-lg bg-brand-600 px-4 py-2 text-sm font-medium text-white hover:bg-brand-700"
          >
            <Plus className="h-4 w-4" /> New Entry
          </button>
        }
      />

      {approvalNotice && (
        <p role="status" className="mb-4 rounded-lg border border-indigo-200 bg-indigo-50 px-4 py-3 text-sm font-medium text-indigo-900">
          {t('approvals.banner.submittedNotice')}
        </p>
      )}

      {/* Date range presets */}
      <div className="mb-4 flex flex-wrap items-center gap-3">
        <div className="flex items-center gap-2">
          <label className="text-sm font-medium text-gray-600">From</label>
          <input
            type="date"
            value={range.from}
            onChange={(e) => { setRange({ ...range, from: e.target.value }); setPage(1); }}
            className="rounded-lg border border-gray-200 px-3 py-1.5 text-sm focus:border-brand-500 focus:outline-none focus:ring-1 focus:ring-brand-500"
          />
        </div>
        <div className="flex items-center gap-2">
          <label className="text-sm font-medium text-gray-600">To</label>
          <input
            type="date"
            value={range.to}
            onChange={(e) => { setRange({ ...range, to: e.target.value }); setPage(1); }}
            className="rounded-lg border border-gray-200 px-3 py-1.5 text-sm focus:border-brand-500 focus:outline-none focus:ring-1 focus:ring-brand-500"
          />
        </div>
        <div className="flex shrink-0 gap-1">
          {PRESETS.map((p) => (
            <button
              key={p.label}
              onClick={() => { setRange({ from: p.from(), to: p.to() }); setPage(1); }}
              className="rounded-lg border border-gray-200 bg-white px-3 py-1.5 text-xs font-medium text-gray-600 hover:bg-gray-50 transition-colors"
            >
              {p.label}
            </button>
          ))}
        </div>
      </div>

      {/* Filters */}
      <div className="mb-4 flex flex-wrap items-center gap-3">
        <div className="flex flex-1 min-w-[200px] items-center gap-2 rounded-xl border border-gray-200 bg-gray-50 px-3 py-2">
          <Search className="h-4 w-4 text-gray-400 shrink-0" />
          <input
            type="text"
            placeholder="Search description, entry number, reference…"
            value={search}
            onChange={(e) => { setSearch(e.target.value); setPage(1); }}
            className="w-full bg-transparent text-sm text-gray-700 outline-none placeholder:text-gray-600"
          />
        </div>

        <select
          value={statusFilter}
          onChange={(e) => { setStatusFilter(e.target.value); setPage(1); }}
          className="rounded-lg border border-gray-200 px-3 py-2 text-sm text-gray-700 focus:border-brand-500 focus:outline-none focus:ring-1 focus:ring-brand-500"
        >
          <option value="all">All statuses</option>
          {statuses.map((s) => (
            <option key={s} value={s} className="capitalize">{s}</option>
          ))}
        </select>

        <select
          value={sourceFilter}
          onChange={(e) => { setSourceFilter(e.target.value); setPage(1); }}
          className="rounded-lg border border-gray-200 px-3 py-2 text-sm text-gray-700 focus:border-brand-500 focus:outline-none focus:ring-1 focus:ring-brand-500"
        >
          <option value="all">All types</option>
          {sourceTypes.map((s) => (
            <option key={s} value={s} className="capitalize">{s}</option>
          ))}
        </select>

        <label className="flex items-center gap-1.5 text-sm text-gray-600">
          <input
            type="checkbox"
            checked={reversedOnly}
            onChange={(e) => { setReversedOnly(e.target.checked); setPage(1); }}
            className="rounded border-gray-300 text-brand-600 focus:ring-brand-500"
          />
          Reversed only
        </label>
      </div>

      {/* Table */}
      {isLoading ? (
        <div className="space-y-3">
          {[...Array(6)].map((_, i) => (
            <div key={i} className="h-12 animate-pulse rounded-xl bg-gray-100" />
          ))}
        </div>
      ) : isError ? (
        <div className="flex items-center gap-2 rounded-xl border border-red-100 bg-red-50 px-4 py-3">
          <AlertCircle className="h-4 w-4 text-red-500 shrink-0" />
          <p className="text-sm text-red-600">Failed to load journal entries.</p>
        </div>
      ) : rows.length === 0 ? (
        <div className="flex flex-col items-center justify-center gap-2 rounded-2xl border border-dashed border-gray-200 py-12 text-center">
          <ScrollText className="h-8 w-8 text-gray-300" />
          <p className="text-sm font-medium text-gray-500">No journal entries match your filters</p>
        </div>
      ) : (
        <div className="ledgr-accounting-table overflow-hidden rounded-xl border border-gray-200 bg-white shadow-sm dark:border-slate-700 dark:bg-slate-900">
          <div className="overflow-x-auto">
            <table className="w-full min-w-[720px] text-sm">
              <thead className="sticky top-0 z-10 bg-gray-50 text-xs font-medium uppercase tracking-wide text-gray-500 dark:bg-slate-800 dark:text-slate-400">
                <tr>
                  <th scope="col" className={`${thClass} text-left`}>Date</th>
                  <th scope="col" className={`${thClass} text-left`}>Entry #</th>
                  <th scope="col" className={`${thClass} text-left`}>Description</th>
                  <th scope="col" className={`${thClass} text-left`}>Type</th>
                  <th scope="col" className={`${thClass} text-left`}>Status</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-gray-100 dark:divide-slate-700">
                {rows.map((entry) => (
                  <tr
                    key={entry.id}
                    onClick={() => setSelectedEntryId(entry.id)}
                    className={`cursor-pointer hover:bg-gray-50 transition-colors ${rowClass}`}
                  >
                    <td className={`${tdClass} whitespace-nowrap text-gray-500 dark:text-slate-400`}>
                      {new Date(entry.entry_date).toLocaleDateString('en-GB', { day: '2-digit', month: 'short', year: 'numeric' })}
                    </td>
                    <td className={`${tdClass} font-mono text-xs text-gray-600 dark:text-slate-300`}>
                      <button
                        type="button"
                        onClick={(event) => {
                          event.stopPropagation();
                          setSelectedEntryId(entry.id);
                        }}
                        aria-label={"Open journal entry " + entry.entry_number}
                        className="rounded-sm text-left font-mono text-xs text-brand-700 underline-offset-2 hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand-500 dark:text-brand-300"
                      >
                        {entry.entry_number}
                      </button>
                    </td>
                    <td className={tdClass}>
                      <p title={entry.description} className="max-w-[220px] whitespace-normal break-words font-medium text-gray-800 dark:text-slate-200">{entry.description}</p>
                      {entry.reference && <p className="text-xs text-gray-600 dark:text-slate-400">{entry.reference}</p>}
                    </td>
                    <td className={tdClass}>
                      <span className="rounded-md border border-gray-200 bg-gray-50 px-2 py-0.5 text-xs font-semibold capitalize text-gray-500 dark:border-slate-600 dark:bg-slate-800 dark:text-slate-300">
                        {entry.source_type ?? 'journal'}
                      </span>
                    </td>
                    <td className={tdClass}>
                      <div className="flex flex-wrap items-center gap-1.5">
                        <span className={`rounded-full px-2.5 py-0.5 text-[11px] font-bold capitalize ${statusColors[entry.status]?.bg ?? 'bg-gray-100'} ${statusColors[entry.status]?.text ?? 'text-gray-600'}`}>
                          {entry.status}
                        </span>
                        {entry.reversed_by && (
                          <span className="rounded-full bg-gray-100 px-2 py-0.5 text-[11px] font-semibold text-gray-500 dark:bg-slate-700 dark:text-slate-300">
                            Reversed
                          </span>
                        )}
                        {entry.isLocked && <LockedPeriodBadge />}
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>

          {pages > 1 && (
            <div className="flex flex-wrap items-center justify-between gap-3 border-t border-gray-100 px-4 py-3 dark:border-slate-700">
              <p className="text-xs text-gray-600">
                Showing {(safePage - 1) * pageSize + 1}–{Math.min(safePage * pageSize, total)} of {total}
              </p>
              <div className="flex shrink-0 gap-1">
                <button
                  aria-label="Previous page"
                  disabled={safePage === 1}
                  onClick={() => setPage((p) => p - 1)}
                  className="flex h-7 w-7 items-center justify-center rounded-lg border border-gray-200 text-sm font-semibold text-gray-500 hover:border-brand-500 hover:bg-brand-500 hover:text-white disabled:opacity-40 disabled:cursor-not-allowed"
                >‹</button>
                <button
                  aria-label="Next page"
                  disabled={safePage === pages}
                  onClick={() => setPage((p) => p + 1)}
                  className="flex h-7 w-7 items-center justify-center rounded-lg border border-gray-200 text-sm font-semibold text-gray-500 hover:border-brand-500 hover:bg-brand-500 hover:text-white disabled:opacity-40 disabled:cursor-not-allowed"
                >›</button>
              </div>
            </div>
          )}
        </div>
      )}

      {selectedEntryId && (
        <JournalEntryDetailModal
          entryId={selectedEntryId}
          onClose={() => setSelectedEntryId(null)}
        />
      )}

      {showNewEntry && (
        <NewJournalEntryModal
          businessId={businessId}
          onClose={() => setShowNewEntry(false)}
          onCreated={({ approvalSubmitted }) => setApprovalNotice(approvalSubmitted)}
        />
      )}
    </div>
  );
}
