import { useState, useCallback, useMemo, useEffect } from 'react';
import { useQuery } from '@tanstack/react-query';
import {
  Shield, CheckCircle2, XCircle, AlertTriangle, Download,
  Search, Filter, ChevronDown, ChevronRight, RefreshCw,
  Eye, Clock, User, Database, FileText,
} from 'lucide-react';
import { useAppStore } from '@/store/useAppStore';
import { supabase } from '@/lib/supabase';
import { AuditExportIncompleteError, AuditLogRepository } from '@/dal/repositories/AuditLogRepository';
import { PermissionGate } from '@/components/rbac/PermissionGate';
import {
  pushAuditChainWarning,
  pushAuditLegacyNotice,
  pushAuditVerified,
} from '@/lib/notifications';
import type {
  AuditLogEntry,
  AuditVerificationStatus,
  ChainVerificationResult,
} from '@/dal/repositories/AuditLogRepository';

function getRowVerificationStatus(
  result?: Pick<ChainVerificationResult, 'chain_valid' | 'verification_status'>,
): AuditVerificationStatus | undefined {
  if (!result) return undefined;
  if (result.verification_status) return result.verification_status;
  return result.chain_valid ? 'canonical_verified' : 'invalid';
}

const auditRepo = new AuditLogRepository(supabase);

// ── Helpers ───────────────────────────────────────────────────────────────────

function cls(...c: (string | false | null | undefined)[]) {
  return c.filter(Boolean).join(' ');
}

function fmtDate(iso: string) {
  return new Date(iso).toLocaleString('en-MW', {
    day: '2-digit', month: 'short', year: 'numeric',
    hour: '2-digit', minute: '2-digit', second: '2-digit',
  });
}

function fmtTable(name: string) {
  return name.replace(/_/g, ' ').replace(/\b\w/g, (c) => c.toUpperCase());
}

const EVENT_COLORS: Record<string, string> = {
  INSERT:                    'bg-emerald-50 text-emerald-700',
  UPDATE:                    'bg-blue-50 text-blue-700',
  DELETE:                    'bg-red-50 text-red-700',
  journal_entry_reversed:    'bg-purple-50 text-purple-700',
  pos_sale:                  'bg-teal-50 text-teal-700',
  pos_refund:                'bg-amber-50 text-amber-700',
  pos_void:                  'bg-rose-50 text-rose-700',
  period_locked:             'bg-slate-100 text-slate-700',
  period_unlocked:           'bg-indigo-50 text-indigo-700',
};
const EVENT_COLOR_FALLBACK = 'bg-gray-100 text-gray-600';

/**
 * Human labels for the event types this app writes.
 *
 * The raw value is what the filter sends and what a row carries, so it is never
 * rewritten — only displayed. A type that appears in the data but not here still
 * lists and still filters; it is shown with a label derived from the value
 * itself rather than being hidden, because a filter that silently omits a value
 * is worse than one with a plain label.
 */
const EVENT_LABELS: Record<string, string> = {
  INSERT:                  'INSERT (row created)',
  UPDATE:                  'UPDATE (row changed)',
  DELETE:                  'DELETE (row removed)',
  journal_entry_reversed:  'Journal entry reversed',
  pos_sale:                'POS sale',
  pos_refund:              'POS refund',
  pos_void:                'POS void',
  period_locked:           'Period locked',
  period_unlocked:         'Period unlocked',
  employee_created:        'Employee created',
  employee_updated:        'Employee updated',
  employee_deleted:        'Employee deleted',
  invoice_voided:          'Invoice voided',
  supplier_bill_voided:    'Supplier bill voided',
  payment_reversed:        'Payment reversed',
  healthcare_audit:        'Healthcare event',
};

function eventLabel(type: string) {
  if (EVENT_LABELS[type]) return EVENT_LABELS[type];
  // pos_sale / period_locked / anything the server adds later: pos sale, period
  // locked. Never blank, never the raw identifier in a sentence.
  return fmtTable(type);
}

function EventBadge({ type }: { type: string }) {
  const color = EVENT_COLORS[type] ?? EVENT_COLOR_FALLBACK;
  return (
    <span
      className={cls('inline-flex rounded-full px-2 py-0.5 text-xs font-semibold', color)}
      title={type}
    >
      {type}
    </span>
  );
}

function ChainBadge({
  status,
  hash,
}: {
  status?: AuditVerificationStatus;
  hash?: string | null;
}) {
  if (!hash) return <span className="text-xs text-gray-600">—</span>;
  if (status === undefined) {
    return <span className="font-mono text-xs text-gray-600">{hash.slice(0, 8)}…</span>;
  }
  if (status === 'canonical_verified') {
    return (
      <span
        className="inline-flex items-center gap-1 rounded-full bg-emerald-50 px-2 py-0.5 text-xs font-semibold text-emerald-700"
        title="Verified under canonical business-wide chain"
      >
        <CheckCircle2 className="h-3 w-3" />
        {hash.slice(0, 8)}…
      </span>
    );
  }
  if (status === 'legacy_verified') {
    return (
      <span
        className="inline-flex items-center gap-1 rounded-full bg-amber-50 px-2 py-0.5 text-xs font-semibold text-amber-800"
        title="Verified under legacy pre-cutover per-resource hash scheme"
      >
        <Clock className="h-3 w-3" />
        LEGACY · {hash.slice(0, 8)}…
      </span>
    );
  }
  if (status === 'unclassifiable') {
    return (
      <span
        className="inline-flex items-center gap-1 rounded-full bg-rose-50 px-2 py-0.5 text-xs font-semibold text-rose-800"
        title="Entry hash matches neither canonical nor legacy schema — payload modified or unsupported historical writer"
      >
        <AlertTriangle className="h-3 w-3" />
        UNCLASSIFIABLE
      </span>
    );
  }
  return (
    <span
      className="inline-flex items-center gap-1 rounded-full bg-red-50 px-2 py-0.5 text-xs font-semibold text-red-700"
      title="Predecessor link or post-cutover scheme invalid"
    >
      <XCircle className="h-3 w-3" />
      INVALID
    </span>
  );
}

// ── JSON Diff Viewer ──────────────────────────────────────────────────────────

function JsonDiff({ old: oldVal, next: newVal, fields }: {
  old?: Record<string, unknown> | null;
  next?: Record<string, unknown> | null;
  fields?: string[] | null;
}) {
  if (!oldVal && !newVal) return <p className="text-xs text-gray-600">No data</p>;

  const keys = Array.from(new Set([
    ...Object.keys(oldVal ?? {}),
    ...Object.keys(newVal ?? {}),
  ])).filter((k) => !['updated_at', 'created_at'].includes(k));

  const changedKeys = new Set(fields ?? []);

  return (
    <div className="overflow-x-auto rounded-lg border border-gray-100 bg-gray-50">
      <table className="w-full text-xs">
        <thead>
          <tr className="border-b border-gray-200 bg-gray-100">
            <th scope="col" className="px-3 py-1.5 text-left font-semibold text-gray-500">Field</th>
            {oldVal && <th scope="col" className="px-3 py-1.5 text-left font-semibold text-gray-500">Before</th>}
            {newVal && <th scope="col" className="px-3 py-1.5 text-left font-semibold text-gray-500">After</th>}
          </tr>
        </thead>
        <tbody className="divide-y divide-gray-100">
          {keys.map((k) => {
            const isChanged = changedKeys.size > 0 ? changedKeys.has(k) : oldVal?.[k] !== newVal?.[k];
            return (
              <tr key={k} className={isChanged ? 'bg-amber-50' : ''}>
                <td className="px-3 py-1.5 font-mono text-gray-600">{k}</td>
                {oldVal && (
                  <td className="px-3 py-1.5 font-mono text-red-700">
                    {oldVal[k] !== undefined ? JSON.stringify(oldVal[k]) : '—'}
                  </td>
                )}
                {newVal && (
                  <td className="px-3 py-1.5 font-mono text-emerald-700">
                    {newVal[k] !== undefined ? JSON.stringify(newVal[k]) : '—'}
                  </td>
                )}
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}

// ── Audit Entry Row ───────────────────────────────────────────────────────────

function AuditRow({
  entry,
  chainResult,
}: {
  entry: AuditLogEntry;
  chainResult?: ChainVerificationResult;
}) {
  const [expanded, setExpanded] = useState(false);
  const rowStatus = getRowVerificationStatus(chainResult);

  return (
    <>
      <tr
        className="cursor-pointer hover:bg-gray-50 transition-colors"
        onClick={() => setExpanded((v) => !v)}
      >
        <td className="px-4 py-3 text-xs text-gray-600 whitespace-nowrap">
          <div className="flex items-center gap-1.5">
            <Clock className="h-3 w-3" />
            {fmtDate(entry.occurred_at)}
          </div>
        </td>
        <td className="px-4 py-3">
          <div className="flex items-center gap-2">
            <Database className="h-3.5 w-3.5 text-gray-400 shrink-0" />
            <span className="text-xs font-medium text-gray-700">{fmtTable(entry.resource_type)}</span>
          </div>
          {entry.resource_ref && (
            <p className="mt-0.5 text-xs text-gray-600">{entry.resource_ref}</p>
          )}
        </td>
        <td className="px-4 py-3">
          <EventBadge type={entry.event_type} />
        </td>
        <td className="px-4 py-3">
          <div className="flex items-center gap-1.5">
            <User className="h-3 w-3 text-gray-400" />
            <span className="text-xs text-gray-600">{entry.user_email ?? entry.user_id?.slice(0, 8) ?? '—'}</span>
          </div>
        </td>
        <td className="px-4 py-3">
          <ChainBadge
            status={rowStatus}
            hash={entry.entry_hash}
          />
        </td>
        <td className="px-4 py-3 text-right">
          {expanded
            ? <ChevronDown className="h-4 w-4 text-gray-400 ml-auto" />
            : <ChevronRight className="h-4 w-4 text-gray-400 ml-auto" />}
        </td>
      </tr>

      {expanded && (
        <tr>
          <td colSpan={6} className="px-4 pb-4 pt-0 bg-gray-50 border-b border-gray-100">
            <div className="space-y-3 pt-2">
              {/* Hash chain info */}
              <div className="rounded-lg border border-gray-200 bg-white p-3">
                <p className="mb-2 text-xs font-semibold uppercase tracking-wide text-gray-400">Hash Chain</p>
                <div className="grid grid-cols-1 gap-1.5 sm:grid-cols-2">
                  <div>
                    <p className="text-xs text-gray-500">Previous hash</p>
                    <p className="font-mono text-xs text-gray-700 break-all">{entry.prev_hash ?? 'GENESIS'}</p>
                  </div>
                  <div>
                    <p className="text-xs text-gray-500">Entry hash</p>
                    <p className="font-mono text-xs text-gray-700 break-all">{entry.entry_hash ?? '—'}</p>
                  </div>
                </div>
                {rowStatus === 'legacy_verified' && (
                  <div className="mt-2 flex items-center gap-2 rounded-lg bg-amber-50 px-3 py-2 text-xs text-amber-800">
                    <Clock className="h-4 w-4 shrink-0" />
                    Verified under the legacy pre-cutover per-resource hash scheme; preserved without rewriting.
                  </div>
                )}
                {rowStatus === 'invalid' && (
                  <div className="mt-2 flex items-center gap-2 rounded-lg bg-red-50 px-3 py-2 text-xs text-red-700">
                    <AlertTriangle className="h-4 w-4 shrink-0" />
                    Chain integrity violation detected — predecessor hash link or post-cutover hash scheme is invalid.
                  </div>
                )}
                {rowStatus === 'unclassifiable' && (
                  <div className="mt-2 flex items-center gap-2 rounded-lg bg-rose-50 px-3 py-2 text-xs text-rose-800">
                    <AlertTriangle className="h-4 w-4 shrink-0" />
                    Unclassifiable entry — stored hash matches neither the canonical nor the legacy formula.
                  </div>
                )}
              </div>

              {/* Data diff */}
              <div>
                <p className="mb-1.5 text-xs font-semibold uppercase tracking-wide text-gray-400">
                  {entry.event_type === 'INSERT' ? 'Created Values' :
                   entry.event_type === 'DELETE' ? 'Deleted Values' : 'Changes'}
                </p>
                <JsonDiff
                  old={entry.old_values as Record<string, unknown> | null}
                  next={entry.new_values as Record<string, unknown> | null}
                  fields={entry.changed_fields}
                />
              </div>

              {/* Notes */}
              {entry.notes && (
                <div className="rounded-lg border border-gray-200 bg-white p-3">
                  <p className="text-xs font-semibold uppercase tracking-wide text-gray-400 mb-1">Notes</p>
                  <p className="text-sm text-gray-700">{entry.notes}</p>
                </div>
              )}
            </div>
          </td>
        </tr>
      )}
    </>
  );
}

// ── Main Page ─────────────────────────────────────────────────────────────────

const PAGE_SIZE = 50;

export function AuditLogPage() {
  const currentBusiness = useAppStore((s) => s.currentBusiness);
  const businessId = currentBusiness?.business?.id;

  const [page, setPage]             = useState(0);
  const [search, setSearch]         = useState('');
  const [fromDate, setFromDate]     = useState('');
  const [toDate, setToDate]         = useState('');
  const [resourceType, setResourceType] = useState('');
  const [eventType, setEventType]   = useState('');
  const [userId, setUserId]         = useState('');
  const [showVerify, setShowVerify] = useState(false);
  // Export state. The export is a server round-trip that can return thousands of
  // rows, so it gets its own busy flag and its own failure message rather than
  // silently producing a short file.
  const [exporting, setExporting] = useState<'csv' | 'pdf' | null>(null);
  const [exportError, setExportError] = useState<string | null>(null);
  const [filtersOpen, setFiltersOpen] = useState(false);

  // ── Audit log query ───────────────────────────────────────────
  const { data: logData, isLoading, isError, refetch } = useQuery({
    queryKey: ['audit_log', businessId, page, search, fromDate, toDate, resourceType, eventType, userId],
    queryFn: () => auditRepo.findByBusiness({
      businessId: businessId!,
      fromDate:     fromDate || undefined,
      toDate:       toDate   || undefined,
      userId:       userId   || undefined,
      resourceType: resourceType || undefined,
      eventType:    eventType    || undefined,
      search:       search       || undefined,
      limit:  PAGE_SIZE,
      offset: page * PAGE_SIZE,
    }),
    enabled: Boolean(businessId),
    staleTime: 30_000,
  });

  // ── Chain verification query ──────────────────────────────────
  const {
    data: chainData,
    isLoading: chainLoading,
    isError: chainError,
    refetch: refetchChain,
  } = useQuery({
    queryKey: ['audit_chain', businessId, resourceType],
    queryFn: () => auditRepo.verifyChain(businessId!, resourceType || undefined),
    enabled: Boolean(businessId) && showVerify,
    staleTime: 60_000,
  });

  // ── Resource types ────────────────────────────────────────────
  const { data: resourceTypes = [] } = useQuery({
    queryKey: ['audit_resource_types', businessId],
    queryFn: () => auditRepo.getDistinctResourceTypes(businessId!),
    enabled: Boolean(businessId),
    staleTime: 5 * 60_000,
  });

  // ── Event types ───────────────────────────────────────────────
  // Every value present in this business's rows, not a fixed list: the Action
  // filter has to offer what the data holds, or a row can be read but never
  // filtered for. Served by list_audit_event_types(), not by reading the
  // column — max_rows would cut a column read off at 1000 rows.
  const { data: eventTypes = [] } = useQuery({
    queryKey: ['audit_event_types', businessId],
    queryFn: () => auditRepo.getDistinctEventTypes(businessId!),
    enabled: Boolean(businessId),
    staleTime: 5 * 60_000,
  });

  // ── Users ─────────────────────────────────────────────────────
  const { data: users = [] } = useQuery({
    queryKey: ['audit_users', businessId],
    queryFn: () => auditRepo.getDistinctUsers(businessId!),
    enabled: Boolean(businessId),
    staleTime: 5 * 60_000,
  });

  const verificationUnavailable = showVerify && chainError;
  // Do not retain a prior successful result after a later verifier failure:
  // it is no longer a conclusion about the current verification attempt.
  const visibleChainData = verificationUnavailable ? undefined : chainData;

  // Chain lookup map for O(1) access — memoised so its identity is stable
  // across renders and downstream useCallback dependencies don't change on
  // every render.
  const chainMap = useMemo(
    () => new Map<number, ChainVerificationResult>(
      (visibleChainData ?? []).map((r) => [r.id, r]),
    ),
    [visibleChainData],
  );

  const totalPages = Math.ceil((logData?.count ?? 0) / PAGE_SIZE);
  const verificationCounts = useMemo(() => {
    const counts = {
      canonicalVerified: 0,
      legacyVerified: 0,
      invalid: 0,
      unclassifiable: 0,
    };
    if (!showVerify || verificationUnavailable || !visibleChainData) return counts;
    for (const r of visibleChainData) {
      const s = getRowVerificationStatus(r);
      if (s === 'canonical_verified') counts.canonicalVerified += 1;
      else if (s === 'legacy_verified') counts.legacyVerified += 1;
      else if (s === 'unclassifiable') counts.unclassifiable += 1;
      else counts.invalid += 1;
    }
    return counts;
  }, [showVerify, verificationUnavailable, visibleChainData]);

  const tamperCount = verificationCounts.invalid + verificationCounts.unclassifiable;
  const verifiedTotalCount = verificationCounts.canonicalVerified + verificationCounts.legacyVerified;

  // Push notifications only for a completed verifier result. A verifier error
  // is not evidence that the chain is intact or tampered with, and historical
  // legacy rows must not emit a blanket "all entries canonical" success notice.
  useEffect(() => {
    if (!showVerify || verificationUnavailable || !chainData || !businessId) return;

    if (tamperCount > 0) {
      pushAuditChainWarning(tamperCount, businessId);
    } else if (verificationCounts.legacyVerified > 0) {
      pushAuditLegacyNotice(
        verificationCounts.canonicalVerified,
        verificationCounts.legacyVerified,
        businessId,
      );
    } else if (verificationCounts.canonicalVerified > 0) {
      pushAuditVerified(businessId);
    }
  }, [
    businessId,
    chainData,
    tamperCount,
    verificationCounts.canonicalVerified,
    verificationCounts.legacyVerified,
    showVerify,
    verificationUnavailable,
  ]);

  // ── PDF Export (Signed for auditors) ─────────────────────────
  // What the export actually covers, in the words the file will use. Stated on
  // the document because "Entries: 50" over a 19,924-row log was the defect.
  const describeFilters = useCallback((): string => {
    const parts: string[] = [];
    if (fromDate)     parts.push(`from ${fromDate}`);
    if (toDate)       parts.push(`to ${toDate}`);
    if (resourceType) parts.push(`resource type "${resourceType}"`);
    if (eventType)    parts.push(`action "${eventType}"`);
    if (userId)       parts.push(`user ${userId}`);
    if (search)       parts.push(`matching "${search}"`);
    return parts.length ? parts.join(', ') : 'no filters (every entry)';
  }, [fromDate, toDate, resourceType, eventType, userId, search]);

  // One fetch, used by both formats, so the CSV and the PDF can never disagree
  // about what was exported.
  const fetchExport = useCallback(async () => {
    if (!businessId) return null;
    const result = await auditRepo.exportAll({
      businessId,
      fromDate:     fromDate     || undefined,
      toDate:       toDate       || undefined,
      userId:       userId       || undefined,
      resourceType: resourceType || undefined,
      eventType:    eventType    || undefined,
      search:       search       || undefined,
    });
    return result;
  }, [businessId, fromDate, toDate, userId, resourceType, eventType, search]);

  const handleExportPDF = useCallback(async () => {
    setExportError(null);
    setExporting('pdf');
    let exp;
    try {
      exp = await fetchExport();
    } catch (err) {
      // A verification failure explains itself (it names the count or the
      // checksum that did not match); anything else is generic.
      setExportError(err instanceof AuditExportIncompleteError
        ? err.message
        : 'Could not build the export. Nothing was downloaded — the file would have been incomplete.');
      setExporting(null);
      return;
    }
    if (!exp) { setExporting(null); return; }
    if (exp.rows.length === 0) {
      setExportError('No audit entries match these filters. Nothing to export.');
      setExporting(null);
      return;
    }

    // SECURITY: Escape HTML entities to prevent XSS from audit log content
    const esc = (str: string | null | undefined): string => {
      if (!str) return "";
      return str.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
    };

    const doc = document.implementation.createHTMLDocument('Audit Log');
    const style = doc.createElement('style');
    style.textContent = `
      body { font-family: system-ui, -apple-system, sans-serif; font-size: 11px; margin: 40px; }
      h1 { font-size: 18px; margin-bottom: 4px; }
      .meta { color: #666; margin-bottom: 20px; }
      table { width: 100%; border-collapse: collapse; }
      th, td { border: 1px solid #ddd; padding: 6px 8px; text-align: left; }
      th { background: #f8f9fa; font-weight: 600; }
      .hash { font-family: ui-monospace, monospace; font-size: 9px; }
      .valid { color: #15803d; } .tampered { color: #b91c1c; }
      .footer { margin-top: 40px; font-size: 9px; color: #666; }
    `;
    doc.head.appendChild(style);

    const bodyHTML = `
      <h1>Ledgr Audit Log — Verified Export</h1>
      <div class="meta">
        Business: ${esc(currentBusiness?.business?.name) || '—'}<br>
        Generated: ${esc(new Date().toISOString())}<br>
        Filters: ${esc(describeFilters())}<br>
        <strong>Entries: ${exp.matches}</strong> (every matching row; id ${exp.firstId ?? '—'}–${exp.lastId ?? '—'})<br>
        Verification scope: ${
          verificationUnavailable
            ? 'UNAVAILABLE (verifier error — no integrity conclusion)'
            : showVerify && visibleChainData
              ? `Canonical verified: ${verificationCounts.canonicalVerified} · Legacy verified: ${verificationCounts.legacyVerified} · Invalid: ${verificationCounts.invalid} · Unclassifiable: ${verificationCounts.unclassifiable}`
              : 'NOT RUN (enable Verify Chain before export to include row-level verification outcomes)'
        }<br>
        Export checksum (SHA-256 over all ${exp.matches} rows): <span class="hash">${esc(exp.contentSha256)}</span>
      </div>
      <table>
        <thead>
          <tr>
            <th scope="col">Timestamp</th><th scope="col">Resource</th><th scope="col">Action</th><th scope="col">User</th>
            <th scope="col">Entry Hash</th><th scope="col">Chain</th>
          </tr>
        </thead>
        <tbody>
          ${exp.rows.map(e => {
            const chain = chainMap.get(e.id as unknown as number);
            const rowStatus = getRowVerificationStatus(chain);
            const status = verificationUnavailable
              ? 'UNAVAILABLE'
              : rowStatus === 'canonical_verified'
                ? 'CANONICAL VERIFIED'
                : rowStatus === 'legacy_verified'
                  ? 'LEGACY VERIFIED'
                  : rowStatus === 'invalid'
                    ? 'INVALID'
                    : rowStatus === 'unclassifiable'
                      ? 'UNCLASSIFIABLE'
                      : 'NOT VERIFIED';
            const cssClass = rowStatus === 'canonical_verified'
              ? 'valid'
              : rowStatus === 'invalid' || rowStatus === 'unclassifiable'
                ? 'tampered'
                : '';
            return `
              <tr>
                <td>${esc(fmtDate(e.occurred_at))}</td>
                <td>${esc(fmtTable(e.resource_type))}<br><small>${esc(e.resource_ref)}</small></td>
                <td>${esc(e.event_type)}</td>
                <td>${esc(e.user_email) || esc(e.user_id?.slice(0,8)) || '—'}</td>
                <td class="hash">${esc(e.entry_hash) || '—'}</td>
                <td class="${cssClass}">${esc(status)}</td>
              </tr>`;
          }).join('')}
        </tbody>
      </table>
      <div class="footer">
        <strong>Export Content Checksum (SHA-256):</strong><br>
        <span class="hash">${esc(exp.contentSha256)}</span><br><br>
        Append-only export from audit_log. Post-cutover entries follow one canonical business-wide chain; pre-cutover legacy entries and historical chain anomalies are preserved unmodified and reported explicitly as LEGACY VERIFIED, INVALID, or UNCLASSIFIABLE rather than rewritten or suppressed.
      </div>
    `;
    doc.body.innerHTML = bodyHTML;

    // Do not pass noopener in window.open features — browsers return null and
    // document.write never runs (same bug that broke invoice downloads).
    const html = '<!DOCTYPE html>\n' + doc.documentElement.outerHTML;
    const blob = new Blob([html], { type: 'text/html;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const printWindow = window.open(url, '_blank');
    if (printWindow) {
      try { printWindow.opener = null; } catch { /* ignore */ }
      const triggerPrint = () => {
        setTimeout(() => {
          try { printWindow.print(); } catch { /* aborted */ }
          setTimeout(() => URL.revokeObjectURL(url), 60_000);
        }, 300);
      };
      try {
        if (printWindow.document.readyState === 'complete') triggerPrint();
        else printWindow.addEventListener('load', triggerPrint, { once: true });
      } catch {
        setTimeout(triggerPrint, 500);
      }
    } else {
      // Popup blocked — fall back to file download
      const a = document.createElement('a');
      a.href = url;
      a.download = `ledgr_audit_log_${new Date().toISOString().slice(0, 10)}.html`;
      a.rel = 'noopener';
      document.body.appendChild(a);
      a.click();
      document.body.removeChild(a);
      setTimeout(() => URL.revokeObjectURL(url), 60_000);
    }
    setExporting(null);
  }, [
    currentBusiness,
    showVerify,
    visibleChainData,
    verificationCounts,
    chainMap,
    verificationUnavailable,
    fetchExport,
    describeFilters,
  ]);

  // ── CSV Export ────────────────────────────────────────────────
  const handleExportCSV = useCallback(async () => {
    setExportError(null);
    setExporting('csv');
    let exp;
    try {
      exp = await fetchExport();
    } catch (err) {
      // A verification failure explains itself (it names the count or the
      // checksum that did not match); anything else is generic.
      setExportError(err instanceof AuditExportIncompleteError
        ? err.message
        : 'Could not build the export. Nothing was downloaded — the file would have been incomplete.');
      setExporting(null);
      return;
    }
    if (!exp) { setExporting(null); return; }
    if (exp.rows.length === 0) {
      setExportError('No audit entries match these filters. Nothing to export.');
      setExporting(null);
      return;
    }

    // The columns the checksum covers, in the order it covers them, so a reader
    // holding only this file can recompute contentSha256 and prove nothing was
    // dropped. `occurred_at` is the pre-formatted UTC string the digest hashed,
    // not a re-rendered timestamp.
    const headers = [
      'id', 'occurred_at', 'event_type', 'resource_type', 'resource_id',
      'user_id', 'entry_hash',
    ];

    const rows = exp.rows.map((e) => [
      e.id,
      e.occurred_at_utc,
      e.event_type,
      e.resource_type,
      e.resource_id ?? '',
      e.user_id ?? '',
      e.entry_hash ?? '',
    ].map((v) => `"${String(v).replace(/"/g, '""')}"`).join(','));

    // The provenance block. A CSV cannot carry a header, so the facts that make
    // the file auditable go in the first rows: what was filtered, how many rows
    // the server says match, verification state/counts, and the checksum over all of them.
    const verificationState = verificationUnavailable
      ? 'unavailable'
      : showVerify && visibleChainData
        ? 'verified'
        : 'not_run';
    const meta = [
      `"# Ledgr audit log export"`,
      `"# generated",${JSON.stringify(new Date().toISOString())}`,
      `"# filters",${JSON.stringify(describeFilters())}`,
      `"# entries",${JSON.stringify(String(exp.matches))}`,
      `"# first_id",${JSON.stringify(String(exp.firstId ?? ''))}`,
      `"# last_id",${JSON.stringify(String(exp.lastId ?? ''))}`,
      `"# verification_state",${JSON.stringify(verificationState)}`,
      ...(verificationState === 'verified' ? [
        `"# canonical_verified",${JSON.stringify(String(verificationCounts.canonicalVerified))}`,
        `"# legacy_verified",${JSON.stringify(String(verificationCounts.legacyVerified))}`,
        `"# invalid",${JSON.stringify(String(verificationCounts.invalid))}`,
        `"# unclassifiable",${JSON.stringify(String(verificationCounts.unclassifiable))}`,
      ] : []),
      `"# checksum_sha256",${JSON.stringify(exp.contentSha256)}`,
      `"# checksum_covers",${JSON.stringify(headers.join(','))}`,
    ];

    const csv = [...meta, headers.join(','), ...rows].join('\n');
    const blob = new Blob([csv], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `ledgr_audit_log_${new Date().toISOString().slice(0, 10)}.csv`;
    a.click();
    URL.revokeObjectURL(url);
    setExporting(null);
  }, [
    fetchExport,
    describeFilters,
    verificationUnavailable,
    showVerify,
    visibleChainData,
    verificationCounts,
  ]);


  if (!businessId) {
    return (
      <div className="flex min-h-[60vh] items-center justify-center">
        <p className="text-sm text-gray-500">No business selected.</p>
      </div>
    );
  }

  return (
    <PermissionGate
      require = "canExport"
      fallback={
        <div className="flex min-h-[60vh] flex-col items-center justify-center gap-3 text-center">
          <Shield className="h-10 w-10 text-gray-300" />
          <p className="text-sm font-medium text-gray-500">Access Restricted</p>
          <p className="text-xs text-gray-600">You need at least Auditor role to view the audit log.</p>
        </div>
      }
    >
      <div className="space-y-5">
        {exportError && (
          <div role="alert" className="flex items-start gap-2 rounded-xl border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-800">
            <Shield className="mt-0.5 h-4 w-4 shrink-0" />
            <span>{exportError}</span>
          </div>
        )}
        {/* Header */}
        <div className="flex flex-col gap-4 sm:flex-row sm:items-center sm:justify-between">
          <div>
            <h1 className="text-2xl font-extrabold text-gray-900">Audit Log</h1>
            <p className="mt-0.5 text-sm text-gray-500">
              Immutable, hash-chained record of all financial changes · IFRS compliant
            </p>
          </div>
          <div className="flex flex-wrap gap-2">
            <button
              onClick={() => { setShowVerify((v) => !v); if (!showVerify) refetchChain(); }}
              className={cls(
                'flex items-center gap-2 rounded-xl px-4 py-2 text-sm font-semibold transition-colors',
                showVerify
                  ? 'bg-brand-500 text-white hover:bg-brand-600'
                  : 'border border-gray-200 bg-white text-gray-700 hover:bg-gray-50',
              )}
            >
              {chainLoading
                ? <RefreshCw className="h-4 w-4 animate-spin" />
                : <CheckCircle2 className="h-4 w-4" />}
              {showVerify ? 'Verification On' : 'Verify Chain'}
            </button>
            <button
              onClick={handleExportCSV}
              disabled={exporting !== null}
              title="Exports every matching entry, not just this page"
              className="flex items-center gap-2 rounded-xl border border-gray-200 bg-white px-4 py-2 text-sm font-semibold text-gray-700 hover:bg-gray-50 disabled:opacity-40 transition-colors"
            >
              {exporting === 'csv' ? <RefreshCw className="h-4 w-4 animate-spin" /> : <Download className="h-4 w-4" />}
              {exporting === 'csv' ? 'Exporting…' : 'Export CSV'}
            </button>
            <button
              onClick={handleExportPDF}
              disabled={exporting !== null}
              title="Exports every matching entry, not just this page"
              className="flex items-center gap-2 rounded-xl bg-brand-600 px-4 py-2 text-sm font-semibold text-white hover:bg-brand-700 disabled:opacity-40 transition-colors"
            >
              {exporting === 'pdf' ? <RefreshCw className="h-4 w-4 animate-spin" /> : <FileText className="h-4 w-4" />}
              {exporting === 'pdf' ? 'Exporting…' : 'Export Signed PDF'}
            </button>
          </div>
        </div>

        {/* Verification unavailable is distinct from a detected integrity violation. */}
        {verificationUnavailable && (
          <div className="flex items-center gap-3 rounded-2xl border border-amber-200 bg-amber-50 px-5 py-4" role="status">
            <AlertTriangle className="h-5 w-5 shrink-0 text-amber-600" />
            <div>
              <p className="text-sm font-bold text-amber-900">Verification unavailable</p>
              <p className="text-xs text-amber-800">
                The audit chain could not be verified. No conclusion about integrity is available; try again later or contact your system administrator.
              </p>
            </div>
          </div>
        )}

        {/* Tamper / unclassifiable alert */}
        {showVerify && !verificationUnavailable && tamperCount > 0 && (
          <div className="flex items-center gap-3 rounded-2xl border border-red-200 bg-red-50 px-5 py-4">
            <AlertTriangle className="h-5 w-5 shrink-0 text-red-500" />
            <div>
              <p className="text-sm font-bold text-red-800">
                {tamperCount} integrity violation{tamperCount !== 1 ? 's' : ''} detected
              </p>
              <p className="text-xs text-red-700">
                {verificationCounts.canonicalVerified} canonical verified · {verificationCounts.legacyVerified} legacy verified · {verificationCounts.invalid} invalid · {verificationCounts.unclassifiable} unclassifiable. Invalid or unclassifiable entries are preserved for inspection and never rewritten.
              </p>
            </div>
          </div>
        )}

        {/* Legacy pre-cutover notice (no invalid/unclassifiable rows, but legacy scheme present) */}
        {showVerify && !chainLoading && !verificationUnavailable && tamperCount === 0 && verificationCounts.legacyVerified > 0 && (
          <div className="flex items-center gap-3 rounded-2xl border border-amber-200 bg-amber-50 px-5 py-3">
            <Clock className="h-5 w-5 shrink-0 text-amber-600" />
            <div>
              <p className="text-sm font-semibold text-amber-900">
                Chain includes legacy pre-cutover entries ({verificationCounts.canonicalVerified} canonical verified, {verificationCounts.legacyVerified} legacy verified, 0 invalid, 0 unclassifiable)
              </p>
              <p className="text-xs text-amber-800">
                Pre-cutover rows were written under the historical per-resource hash scheme and are verified against that scheme without rewriting history.
              </p>
            </div>
          </div>
        )}

        {/* Pure canonical chain OK banner */}
        {showVerify && !chainLoading && !verificationUnavailable && tamperCount === 0 && verificationCounts.legacyVerified === 0 && verificationCounts.canonicalVerified > 0 && (
          <div className="flex items-center gap-3 rounded-2xl border border-emerald-200 bg-emerald-50 px-5 py-3">
            <CheckCircle2 className="h-5 w-5 shrink-0 text-emerald-500" />
            <p className="text-sm font-semibold text-emerald-800">
              Canonical hash chain verified — {verificationCounts.canonicalVerified} entries verified, 0 legacy, 0 invalid, 0 unclassifiable.
            </p>
          </div>
        )}

        {/* Filters */}
        <div className="rounded-2xl border border-gray-200 bg-white p-4 shadow-sm">
          <div className="flex items-center gap-3">
            <div className="relative flex-1">
              <Search className="absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-gray-400" />
              <input
                type="text"
                placeholder="Search by reference, email, or notes…"
                value={search}
                onChange={(e) => { setSearch(e.target.value); setPage(0); }}
                className="w-full rounded-xl border border-gray-200 py-2 pl-9 pr-3 text-sm focus:border-brand-500 focus:outline-none focus:ring-1 focus:ring-brand-500"
              />
            </div>
            <button
              onClick={() => setFiltersOpen((v) => !v)}
              className={cls(
                'flex items-center gap-2 rounded-xl border px-3 py-2 text-sm font-medium transition-colors',
                filtersOpen
                  ? 'border-brand-500 bg-brand-50 text-brand-700'
                  : 'border-gray-200 text-gray-600 hover:bg-gray-50',
              )}
            >
              <Filter className="h-4 w-4" />
              Filters
            </button>
            <button
              onClick={() => { refetch(); if (showVerify) refetchChain(); }}
              className="rounded-xl border border-gray-200 p-2 text-gray-500 hover:bg-gray-50 transition-colors"
              title="Refresh"
            >
              <RefreshCw className="h-4 w-4" />
            </button>
          </div>

          {filtersOpen && (
            <div className="mt-4 grid grid-cols-1 gap-3 border-t border-gray-100 pt-4 sm:grid-cols-2 lg:grid-cols-4">
              <div>
                <label htmlFor="audit-filter-from" className="mb-1 block text-xs font-medium text-gray-500">From Date</label>
                <input
                  id="audit-filter-from"
                  type="date"
                  value={fromDate}
                  onChange={(e) => { setFromDate(e.target.value); setPage(0); }}
                  className="w-full rounded-lg border border-gray-200 px-3 py-1.5 text-sm focus:border-brand-500 focus:outline-none"
                />
              </div>
              <div>
                <label htmlFor="audit-filter-to" className="mb-1 block text-xs font-medium text-gray-500">To Date</label>
                <input
                  id="audit-filter-to"
                  type="date"
                  value={toDate}
                  onChange={(e) => { setToDate(e.target.value); setPage(0); }}
                  className="w-full rounded-lg border border-gray-200 px-3 py-1.5 text-sm focus:border-brand-500 focus:outline-none"
                />
              </div>
              <div>
                <label htmlFor="audit-filter-resource-type" className="mb-1 block text-xs font-medium text-gray-500">Table</label>
                <select
                  id="audit-filter-resource-type"
                  value={resourceType}
                  onChange={(e) => { setResourceType(e.target.value); setPage(0); }}
                  className="w-full rounded-lg border border-gray-200 px-3 py-1.5 text-sm focus:border-brand-500 focus:outline-none"
                >
                  <option value="">All tables</option>
                  {resourceTypes.map((t) => (
                    <option key={t} value={t}>{fmtTable(t)}</option>
                  ))}
                </select>
              </div>
              <div>
                <label htmlFor="audit-filter-event-type" className="mb-1 block text-xs font-medium text-gray-500">Action</label>
                <select
                  id="audit-filter-event-type"
                  value={eventType}
                  onChange={(e) => { setEventType(e.target.value); setPage(0); }}
                  className="w-full rounded-lg border border-gray-200 px-3 py-1.5 text-sm focus:border-brand-500 focus:outline-none"
                >
                  <option value="">All actions</option>
                  {eventTypes.map((t) => (
                    <option key={t} value={t}>{eventLabel(t)}</option>
                  ))}
                </select>
              </div>
              <div>
                <label htmlFor="audit-filter-user" className="mb-1 block text-xs font-medium text-gray-500">User</label>
                <select
                  id="audit-filter-user"
                  value={userId}
                  onChange={(e) => { setUserId(e.target.value); setPage(0); }}
                  className="w-full rounded-lg border border-gray-200 px-3 py-1.5 text-sm focus:border-brand-500 focus:outline-none"
                >
                  <option value="">All users</option>
                  {users.map((u) => (
                    <option key={u.user_id} value={u.user_id}>
                      {u.user_email ?? u.user_id.slice(0, 8)}
                    </option>
                  ))}
                </select>
              </div>
              <div className="flex items-end sm:col-span-2 lg:col-span-3">
                <button
                  onClick={() => {
                    setFromDate(''); setToDate(''); setResourceType('');
                    setEventType(''); setUserId(''); setSearch(''); setPage(0);
                  }}
                  className="text-sm font-medium text-gray-400 hover:text-gray-600"
                >
                  Clear filters
                </button>
              </div>
            </div>
          )}
        </div>

        {/* Summary stats */}
        <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
          {[
            { label: 'Total Entries', value: logData?.count ?? '—', sub: null, icon: FileText, color: 'text-gray-900' },
            { label: 'Shown',         value: logData?.data.length ?? '—', sub: null, icon: Eye, color: 'text-brand-700' },
            {
              label: 'Verified',
              value: showVerify ? (verificationUnavailable ? 'unavailable' : verifiedTotalCount) : '—',
              sub: showVerify && !verificationUnavailable && visibleChainData
                ? `${verificationCounts.canonicalVerified} canonical · ${verificationCounts.legacyVerified} legacy`
                : null,
              icon: CheckCircle2,
              color: verificationUnavailable ? 'text-amber-700' : 'text-emerald-700',
            },
            {
              label: 'Violations',
              value: showVerify ? (verificationUnavailable ? 'unavailable' : tamperCount) : '—',
              sub: showVerify && !verificationUnavailable && visibleChainData
                ? `${verificationCounts.invalid} invalid · ${verificationCounts.unclassifiable} unclassifiable`
                : null,
              icon: AlertTriangle,
              color: verificationUnavailable ? 'text-amber-700' : tamperCount > 0 ? 'text-red-600' : 'text-gray-400',
            },
          ].map((stat) => {
            const Icon = stat.icon;
            return (
              <div key={stat.label} className="rounded-2xl border border-gray-200 bg-white p-4 shadow-sm">
                <div className="flex items-center gap-2">
                  <Icon className={cls('h-4 w-4', stat.color)} />
                  <p className="text-xs text-gray-500">{stat.label}</p>
                </div>
                <p className={cls('mt-1 text-xl font-bold', stat.color)}>{stat.value}</p>
                {stat.sub && <p className="mt-0.5 text-[11px] text-gray-500">{stat.sub}</p>}
              </div>
            );
          })}
        </div>

        {/* Table */}
        <div className="overflow-hidden rounded-2xl border border-gray-200 bg-white shadow-sm">
          {isLoading ? (
            <div className="space-y-2 p-4">
              {[...Array(8)].map((_, i) => (
                <div key={i} className="h-12 animate-pulse rounded-lg bg-gray-100" />
              ))}
            </div>
          ) : isError ? (
            <div className="flex flex-col items-center justify-center gap-2 py-16 text-center">
              <AlertTriangle className="h-8 w-8 text-red-400" />
              <p className="text-sm font-medium text-red-600">Failed to load audit log</p>
              <button onClick={() => refetch()} className="text-xs text-brand-600 hover:underline">Try again</button>
            </div>
          ) : !logData?.data.length ? (
            <div className="flex flex-col items-center justify-center gap-2 py-16 text-center">
              <Shield className="h-8 w-8 text-gray-200" />
              <p className="text-sm font-medium text-gray-500">No audit entries found</p>
              <p className="text-xs text-gray-600">Try adjusting your filters</p>
            </div>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full min-w-[700px] text-sm">
                <thead className="border-b border-gray-100 bg-gray-50">
                  <tr>
                    <th scope="col" className="px-4 py-3 text-left text-xs font-bold uppercase tracking-wide text-gray-700">Timestamp</th>
                    <th scope="col" className="px-4 py-3 text-left text-xs font-bold uppercase tracking-wide text-gray-700">Resource</th>
                    <th scope="col" className="px-4 py-3 text-left text-xs font-bold uppercase tracking-wide text-gray-700">Action</th>
                    <th scope="col" className="px-4 py-3 text-left text-xs font-bold uppercase tracking-wide text-gray-700">User</th>
                    <th scope="col" className="px-4 py-3 text-left text-xs font-bold uppercase tracking-wide text-gray-700">Hash</th>
                    <th scope="col" className="px-4 py-3" />
                  </tr>
                </thead>
                <tbody className="divide-y divide-gray-50">
                  {logData.data.map((entry) => (
                    <AuditRow
                      key={entry.id}
                      entry={entry}
                      chainResult={chainMap.get(entry.id as unknown as number)}
                    />
                  ))}
                </tbody>
              </table>
            </div>
          )}

          {/* Pagination */}
          {totalPages > 1 && (
            <div className="flex items-center justify-between border-t border-gray-100 px-4 py-3">
              <p className="text-xs text-gray-500">
                {page * PAGE_SIZE + 1}–{Math.min((page + 1) * PAGE_SIZE, logData?.count ?? 0)} of {logData?.count ?? 0}
              </p>
              <div className="flex gap-1">
                <button
                  disabled={page === 0}
                  onClick={() => setPage((p) => p - 1)}
                  className="flex h-7 w-7 items-center justify-center rounded-lg border border-gray-200 text-sm font-semibold text-gray-500 transition-colors hover:border-brand-500 hover:bg-brand-500 hover:text-white disabled:opacity-40"
                >‹</button>
                {Array.from({ length: Math.min(totalPages, 7) }, (_, i) => i).map((i) => (
                  <button
                    key={i}
                    onClick={() => setPage(i)}
                    className={cls(
                      'flex h-7 w-7 items-center justify-center rounded-lg border text-xs font-bold transition-colors',
                      i === page
                        ? 'border-brand-500 bg-brand-500 text-white'
                        : 'border-gray-200 text-gray-500 hover:border-brand-500 hover:bg-brand-500 hover:text-white',
                    )}
                  >{i + 1}</button>
                ))}
                <button
                  disabled={page >= totalPages - 1}
                  onClick={() => setPage((p) => p + 1)}
                  className="flex h-7 w-7 items-center justify-center rounded-lg border border-gray-200 text-sm font-semibold text-gray-500 transition-colors hover:border-brand-500 hover:bg-brand-500 hover:text-white disabled:opacity-40"
                >›</button>
              </div>
            </div>
          )}
        </div>

        {/* IFRS compliance note */}
        <div className="rounded-2xl border border-gray-100 bg-gray-50 px-5 py-4">
          <div className="flex items-start gap-3">
            <Shield className="mt-0.5 h-4 w-4 shrink-0 text-brand-500" />
            <div className="text-xs text-gray-500">
              <span className="font-semibold text-gray-700">IFRS Compliance: </span>
              This audit log is append-only and immutable at the database level via trigger enforcement.
              Post-cutover entries follow one canonical business-wide SHA-256 hash chain; pre-cutover legacy entries and any historical anomalies are verified and reported distinctly (canonical verified, legacy verified, invalid, or unclassifiable) without rewriting history.
              Export as CSV or PDF for external auditors or regulators.
            </div>
          </div>
        </div>
      </div>
    </PermissionGate>
  );
}
