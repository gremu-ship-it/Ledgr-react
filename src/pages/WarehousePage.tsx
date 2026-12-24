import { useRef, useState } from 'react';
import { useDialogFocus } from '@/hooks/useDialogFocus';
import { Link } from 'react-router';
import { useTranslation } from 'react-i18next';
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import {
  Plus, Search, AlertTriangle, Warehouse, Loader2, X, ChevronDown, AlertCircle, CheckCircle2,
} from 'lucide-react';
import { useAppStore } from '@/store/useAppStore';
import { repos } from '@/lib/repositories';
import { ImportTemplateMenu } from '@/components/data/ImportTemplateMenu';
import { formatMwk } from '@/lib/formatters';
import { useIsMobile } from '@/hooks/useIsMobile';
import { useInventoryPageLabels } from '@/hooks/useInventoryPageLabels';
import { PageHeader } from '@/components/ui/PageHeader';
import type { Row } from '@/dal/types/database';
import { newSaveClientKey } from '@/services/quickSaveService';
import {
  reconcileInventoryToLedger,
  postInventoryReconciliationAdjustment,
  repairDuplicateWarehouseReceiptAnomalies,
} from '@/services/inventoryJournalService';

// ── Types ─────────────────────────────────────────────────────────────────────

interface ReceiveLineForm {
  productId: string;
  quantity: number;
  unitCost: number;
}

// ── Receive Stock Modal ───────────────────────────────────────────────────────
// FIX: Added `locationId` field so the user can pick which location to receive
// into. Previously the modal used a hard-coded default location lookup, which
// silently failed (and did nothing) when no default location was configured.

function ReceiveStockModal({
  open,
  products,
  locations,
  onClose,
  onSubmit,
  isLoading,
  error,
}: {
  open: boolean;
  products: Row<'products'>[];
  locations: Row<'inventory_locations'>[];
  onClose: () => void;
  onSubmit: (lines: ReceiveLineForm[], locationId: string, notes: string) => void;
  isLoading: boolean;
  error: string | null;
}) {
  const { t } = useTranslation();
  const [lines, setLines] = useState<ReceiveLineForm[]>([
    { productId: '', quantity: 1, unitCost: 0 },
  ]);
  const [notes, setNotes] = useState('');
  // Pre-select the default location if one exists
  const defaultLocation = locations.find((l) => l.is_default);
  const [locationId, setLocationId] = useState(defaultLocation?.id ?? '');
  const dialogRef = useDialogFocus<HTMLDivElement>(open, onClose);

  if (!open) return null;

  const addLine = () =>
    setLines((l) => [...l, { productId: '', quantity: 1, unitCost: 0 }]);

  const removeLine = (i: number) =>
    setLines((l) => l.filter((_, idx) => idx !== i));

  const updateLine = (i: number, field: keyof ReceiveLineForm, value: string | number) =>
    setLines((l) =>
      l.map((line, idx) => {
        if (idx !== i) return line;
        if (field === 'productId') {
          const p = products.find((p) => p.id === value);
          return {
            ...line,
            productId: value as string,
            unitCost: p ? Number(p.purchase_price) : 0,
          };
        }
        return { ...line, [field]: value };
      }),
    );

  const valid =
    lines.every((l) => l.productId && l.quantity > 0) && Boolean(locationId);

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 p-3 sm:p-4">
      <div ref={dialogRef} role="dialog" aria-modal="true" aria-label="Receive stock" tabIndex={-1} className="max-h-[min(90dvh,56rem)] w-full max-w-2xl overflow-y-auto rounded-xl border border-gray-200 bg-white p-4 shadow-xl dark:border-slate-700 dark:bg-slate-900 sm:p-6">
        <div className="mb-4 flex items-center justify-between gap-3">
          <h2 className="text-base font-semibold text-gray-900 dark:text-slate-100">Receive Stock</h2>
          <button onClick={onClose} className="text-gray-400 hover:text-gray-600">
            <X size={18} />
          </button>
        </div>

        {/* FIX: surface any mutation error inside the modal */}
        {error && (
          <div className="mb-4 flex items-start gap-2 rounded-lg bg-red-50 px-4 py-3 text-sm text-red-700">
            <AlertCircle size={15} className="mt-0.5 shrink-0" />
            {error}
          </div>
        )}

        {/* FIX: location picker — required, pre-filled with default if available */}
        <div className="mb-4">
          <label className="mb-1 block text-xs font-medium text-gray-500">
            Receive into location <span className="text-red-400">*</span>
          </label>
          {locations.length === 0 ? (
            /* P2-1: this used to be a hardcoded dead end pointing at a tab that
               did not exist. The Locations tab is real now — link to it. */
            <p className="rounded-lg border border-amber-200 bg-amber-50 px-3 py-2 text-xs text-amber-700">
              {t('pages.inventory.noLocationsMessage')}{' '}
              <Link
                to="/locations"
                className="font-semibold underline hover:text-amber-900"
              >
                {t('pages.inventory.goToLocations')}
              </Link>
            </p>
          ) : (
            <select
              value={locationId}
              onChange={(e) => setLocationId(e.target.value)}
              className="w-full rounded-lg border border-gray-200 px-3 py-2 text-sm focus:border-brand-500 focus:outline-none focus:ring-1 focus:ring-brand-500"
            >
              <option value="">Select location…</option>
              {locations.map((l) => (
                <option key={l.id} value={l.id}>
                  {l.name}{l.is_default ? ' (default)' : ''}
                </option>
              ))}
            </select>
          )}
        </div>

        <div className="max-h-72 space-y-3 overflow-y-auto pr-1">
          {lines.map((line, i) => (
            <div key={i} className="grid grid-cols-1 gap-2 sm:grid-cols-12 sm:items-end">
              <div className="sm:col-span-5">
                <label className="mb-1 block text-xs font-medium text-gray-500">Product</label>
                <select
                  value={line.productId}
                  onChange={(e) => updateLine(i, 'productId', e.target.value)}
                  className="w-full rounded-lg border border-gray-200 px-2 py-2 text-sm focus:border-brand-500 focus:outline-none"
                >
                  <option value="">Select product…</option>
                  {products.map((p) => (
                    <option key={p.id} value={p.id}>{p.name}</option>
                  ))}
                </select>
              </div>
              <div className="grid grid-cols-2 gap-2 sm:col-span-6 sm:grid-cols-[1fr_1fr_auto] sm:items-end">
                <div>
                  <label className="mb-1 block text-xs font-medium text-gray-500">Quantity</label>
                  <input
                    type="number" min={1} value={line.quantity}
                    onChange={(e) => updateLine(i, 'quantity', Number(e.target.value))}
                    className="w-full rounded-lg border border-gray-200 px-2 py-2 text-sm focus:border-brand-500 focus:outline-none"
                  />
                </div>
                <div>
                  <label className="mb-1 block text-xs font-medium text-gray-500">Unit Cost</label>
                  <input
                    type="number" min={0} value={line.unitCost}
                    onChange={(e) => updateLine(i, 'unitCost', Number(e.target.value))}
                    className="w-full rounded-lg border border-gray-200 px-2 py-2 text-sm focus:border-brand-500 focus:outline-none"
                  />
                </div>
                <div className="flex items-end justify-end pb-0.5">
                  {lines.length > 1 && (
                    <button onClick={() => removeLine(i)} className="text-gray-300 hover:text-red-400">
                      <X size={15} />
                    </button>
                  )}
                </div>
              </div>
            </div>
          ))}
        </div>

        <button
          onClick={addLine}
          className="mt-3 flex items-center gap-1.5 text-xs font-medium text-brand-500 hover:text-brand-700"
        >
          <Plus size={13} /> Add line
        </button>

        <div className="mt-4">
          <label className="mb-1 block text-xs font-medium text-gray-500">Notes (optional)</label>
          <input
            value={notes}
            onChange={(e) => setNotes(e.target.value)}
            placeholder="Reference, supplier, delivery note number…"
            className="w-full rounded-lg border border-gray-200 px-3 py-2 text-sm focus:border-brand-500 focus:outline-none"
          />
        </div>

        <div className="mt-5 flex flex-col-reverse gap-2 sm:flex-row sm:justify-end">
          <button
            onClick={onClose}
            className="rounded-lg border border-gray-200 px-4 py-2 text-sm font-medium text-gray-600 hover:bg-gray-50"
          >
            Cancel
          </button>
          <button
            onClick={() => onSubmit(lines, locationId, notes)}
            disabled={!valid || isLoading}
            className="flex items-center justify-center gap-2 rounded-lg bg-brand-500 px-4 py-2 text-sm font-semibold text-white hover:bg-brand-600 disabled:opacity-50"
          >
            {isLoading && <Loader2 size={14} className="animate-spin" />}
            Receive Stock
          </button>
        </div>
      </div>
    </div>
  );
}

// ── Shared row type ───────────────────────────────────────────────────────────

type BalanceRow = Awaited<ReturnType<typeof repos.inventory.findAllWithDetails>>[number];

// ── Mobile stock card ─────────────────────────────────────────────────────────

function StockCard({ balance }: { balance: BalanceRow }) {
  const reorderLevel = balance.products?.reorder_level;
  const available    = Number(balance.quantity_available ?? 0);
  const isLow        = reorderLevel != null && available <= Number(reorderLevel);
  const stockValue   = available * Number(balance.average_cost);

  return (
    <div className="rounded-2xl border border-gray-200 bg-white p-4 shadow-sm">
      <div className="mb-2 flex items-start justify-between gap-2">
        <div className="min-w-0">
          <p className="truncate text-sm font-semibold text-gray-900">{balance.products?.name ?? '—'}</p>
          <p className="text-xs text-gray-600">
            {balance.products?.sku ?? '—'} · {balance.inventory_locations?.name ?? '—'}
          </p>
        </div>
        <span className={`shrink-0 rounded-full px-2.5 py-0.5 text-[10px] font-semibold ${isLow ? 'bg-amber-50 text-amber-600' : 'bg-emerald-50 text-brand-600'}`}>
          {isLow ? 'Low Stock' : 'OK'}
        </span>
      </div>
      <div className="mt-3 grid grid-cols-3 gap-2 border-t border-gray-100 pt-3 text-center">
        <div>
          <p className="text-[10px] uppercase tracking-wide text-gray-400">On Hand</p>
          <p className="text-sm font-semibold text-gray-800">{Number(balance.quantity_on_hand).toLocaleString()}</p>
        </div>
        <div>
          <p className="text-[10px] uppercase tracking-wide text-gray-400">Available</p>
          <p className="text-sm font-semibold text-gray-800">{available.toLocaleString()}</p>
        </div>
        <div>
          <p className="text-[10px] uppercase tracking-wide text-gray-400">Value</p>
          <p className="text-sm font-semibold text-gray-800">{formatMwk(stockValue)}</p>
        </div>
      </div>
    </div>
  );
}

// ── Stock sync panel ─────────────────────────────────────────────────────────
// Different problem from the GL reconciliation below: this compares
// quantity_on_hand against what the sales (invoices) and purchase (expenses)
// records themselves imply it should be, for businesses where inventory
// tracking was switched on after those transactions already existed. Fixes
// it by backfilling the missing stock_movements rows and recomputing
// balances from the full movement history — see
// backfill_and_recalculate_inventory() and
// scripts/diagnose-sales-vs-inventory.sql for the read-only version of this
// check.

// INCIDENT CONTAINMENT 2026-09-25 (P2): backfill_and_recalculate_inventory()
// was reproduced consuming stock for draft/void/credit-note invoices at
// unposted WAC. EXECUTE is revoked from client roles server-side (migration
// 20261011000000); this flag only keeps the UI honest — it is NOT the control.
export const STOCK_SYNC_SUSPENDED = true;
export const STOCK_SYNC_SUSPENDED_MESSAGE =
  'Stock reconciliation is temporarily suspended while an inventory integrity issue is investigated. ' +
  'No stock levels will be changed from this screen. Contact support if you need a correction.';

function StockSyncPanel({ businessId }: { businessId: string }) {
  const queryClient = useQueryClient();
  const [feedback, setFeedback] = useState<{ type: 'success' | 'error'; message: string } | null>(null);

  const syncMutation = useMutation({
    mutationFn: () => repos.inventory.backfillFromSalesAndPurchases(businessId),
    onSuccess: ({ salesBackfilled, purchasesBackfilled, adjustmentsInserted, balancesUpdated }) => {
      if (salesBackfilled === 0 && purchasesBackfilled === 0 && adjustmentsInserted === 0) {
        setFeedback({
          type: 'success',
          message: 'Every tracked sale and purchase already has a matching stock movement — nothing to sync.',
        });
      } else {
        const plural = (n: number) => (n === 1 ? '' : 's');
        setFeedback({
          type: 'success',
          message:
            `Added ${salesBackfilled} missing sale movement${plural(salesBackfilled)} and ` +
            `${purchasesBackfilled} missing purchase movement${plural(purchasesBackfilled)}` +
            (adjustmentsInserted > 0
              ? `, plus ${adjustmentsInserted} opening-stock movement${plural(adjustmentsInserted)} for goods sold before tracking began`
              : '') +
            `, then updated ${balancesUpdated} stock balance${plural(balancesUpdated)}. ` +
            'Check the ledger reconciliation below next, since stock values have changed.',
        });
      }
      queryClient.invalidateQueries({ queryKey: ['inventory_balances', businessId] });
      queryClient.invalidateQueries({ queryKey: ['inventory_reconciliation', businessId] });
    },
    onError: (err: Error) => setFeedback({ type: 'error', message: err.message }),
  });

  return (
    <div className="mb-4 rounded-xl border border-gray-200 bg-white px-4 py-3 shadow-sm">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <p className="text-sm font-semibold text-gray-900">Reconcile stock levels against sales &amp; purchases</p>
          <p className="text-xs text-gray-500">
            If inventory tracking started after invoices or expenses were already recorded, stock on hand can
            disagree with what those transactions imply. This finds tracked-product sale/purchase lines with no
            matching stock movement and adds the missing movements, updating stock balances by the same amounts.
            Sales whose goods were never recorded as received get a one-off opening-stock movement so quantities
            stay valid.
          </p>
        </div>
        <button
          onClick={() => { if (!STOCK_SYNC_SUSPENDED) syncMutation.mutate(); }}
          disabled={STOCK_SYNC_SUSPENDED || syncMutation.isPending}
          title={STOCK_SYNC_SUSPENDED ? STOCK_SYNC_SUSPENDED_MESSAGE : undefined}
          className="flex shrink-0 items-center gap-1.5 rounded-lg border border-gray-300 px-3 py-1.5 text-xs font-semibold text-gray-700 hover:bg-gray-50 disabled:opacity-50"
        >
          {syncMutation.isPending && <Loader2 size={12} className="animate-spin" />}
          Reconcile stock levels
        </button>
      </div>

      {STOCK_SYNC_SUSPENDED && (
        <div role="status" className="mt-2 rounded-lg bg-amber-50 px-3 py-2 text-xs text-amber-800">
          {STOCK_SYNC_SUSPENDED_MESSAGE}
        </div>
      )}

      {feedback && (
        <div
          className={`mt-2 rounded-lg px-3 py-2 text-xs ${
            feedback.type === 'success' ? 'bg-brand-50 text-brand-700' : 'bg-red-50 text-red-700'
          }`}
        >
          {feedback.message}
        </div>
      )}
    </div>
  );
}

// ── Duplicate receipt repair panel ───────────────────────────────────────────
// Cleanup for the bug where Receive Stock retries could post the same
// warehouse receipt twice: legacy unkeyed receipts submitted in quick
// succession, and replays that re-posted an existing receipt key. The repair
// is additive and auditable: it posts compensating stock movements plus a
// GRNI reversal rather than deleting history.

function DuplicateReceiptRepairPanel({
  businessId,
  currentUserId,
}: {
  businessId: string;
  currentUserId: string | null;
}) {
  const queryClient = useQueryClient();
  const [feedback, setFeedback] = useState<{ type: 'success' | 'error'; message: string } | null>(null);

  const repairMutation = useMutation({
    mutationFn: () => repairDuplicateWarehouseReceiptAnomalies(businessId, currentUserId),
    onSuccess: (result) => {
      if (result.duplicatesFound === 0) {
        setFeedback({
          type: 'success',
          message: 'No duplicate legacy warehouse receipts were found.',
        });
      } else {
        setFeedback({
          type: 'success',
          message:
            `Corrected ${result.duplicatesFound} duplicate receipt movement${result.duplicatesFound === 1 ? '' : 's'}, ` +
            `reducing stock by ${result.quantityAdjusted.toLocaleString()} unit${result.quantityAdjusted === 1 ? '' : 's'} ` +
            `and reversing ${formatMwk(result.valueAdjusted)} from duplicated GRNI accounting.`,
        });
      }
      queryClient.invalidateQueries({ queryKey: ['inventory_balances', businessId] });
      queryClient.invalidateQueries({ queryKey: ['inventory_reconciliation', businessId] });
      queryClient.invalidateQueries({ queryKey: ['journal', businessId] });
    },
    onError: (err: Error) => setFeedback({ type: 'error', message: err.message }),
  });

  return (
    <div className="mb-4 rounded-xl border border-gray-200 bg-white px-4 py-3 shadow-sm">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <p className="text-sm font-semibold text-gray-900">Repair duplicate Receive Stock entries</p>
          <p className="text-xs text-gray-500">
            If a receive action was submitted twice, this finds the re-posted receipt — the same receipt posted
            again under its own reference, or an identical legacy receipt created within two minutes — posts a
            stock correction, and reverses the duplicated GRNI accounting.
          </p>
        </div>
        <button
          onClick={() => repairMutation.mutate()}
          disabled={repairMutation.isPending}
          className="flex shrink-0 items-center gap-1.5 rounded-lg border border-gray-300 px-3 py-1.5 text-xs font-semibold text-gray-700 hover:bg-gray-50 disabled:opacity-50"
        >
          {repairMutation.isPending && <Loader2 size={12} className="animate-spin" />}
          Scan & repair duplicates
        </button>
      </div>

      {feedback && (
        <div
          className={`mt-2 rounded-lg px-3 py-2 text-xs ${
            feedback.type === 'success' ? 'bg-brand-50 text-brand-700' : 'bg-red-50 text-red-700'
          }`}
        >
          {feedback.message}
        </div>
      )}
    </div>
  );
}

// ── Ledger reconciliation panel ───────────────────────────────────────────────
// Compares the stock subledger (quantity_on_hand × average_cost) against the
// balance of the inventory GL accounts that the Statement of Financial
// Position actually reads.
//
// Two jobs:
//   1. Migration. Stock bought before perpetual inventory was expensed
//      straight to COGS, so it never reached the balance sheet. One click
//      posts the catch-up entry that puts it there.
//   2. Ongoing control. Shrinkage, manual journals or a failed background
//      posting all show up here as a variance instead of quietly wrong
//      financial statements.

function ReconciliationPanel({ businessId }: { businessId: string }) {
  const queryClient = useQueryClient();
  const [note, setNote] = useState('');
  const [feedback, setFeedback] = useState<{ type: 'success' | 'error'; message: string } | null>(null);
  const asOfDate = new Date().toISOString().slice(0, 10);

  const { data: reconciliation, isLoading } = useQuery({
    queryKey: ['inventory_reconciliation', businessId, asOfDate],
    queryFn: () => reconcileInventoryToLedger(businessId, asOfDate),
    enabled: Boolean(businessId),
  });

  const adjustMutation = useMutation({
    mutationFn: () => postInventoryReconciliationAdjustment(businessId, asOfDate, note || undefined),
    onSuccess: (result) => {
      setNote('');
      setFeedback(
        result
          ? {
              type: 'success',
              message:
                `Posted an adjustment of ${formatMwk(Math.abs(result.variance))}. ` +
                'Inventory now agrees with the stock on hand and will appear under Current Assets.',
            }
          : { type: 'success', message: 'Already reconciled — nothing to post.' },
      );
      queryClient.invalidateQueries({ queryKey: ['inventory_reconciliation', businessId] });
    },
    onError: (err: Error) => setFeedback({ type: 'error', message: err.message }),
  });

  if (isLoading || !reconciliation) return null;

  const { subledgerValue, ledgerBalance, variance, isReconciled } = reconciliation;

  return (
    <div className="mb-4 rounded-xl border border-gray-200 bg-white px-4 py-3 shadow-sm">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-2">
          {isReconciled ? (
            <CheckCircle2 size={16} className="shrink-0 text-brand-500" />
          ) : (
            <AlertTriangle size={16} className="shrink-0 text-amber-500" />
          )}
          <div>
            <p className="text-sm font-semibold text-gray-900">
              {isReconciled ? 'Inventory agrees with the ledger' : 'Inventory does not agree with the ledger'}
            </p>
            <p className="text-xs text-gray-500">
              Stock on hand {formatMwk(subledgerValue)} · Balance sheet {formatMwk(ledgerBalance)}
              {!isReconciled && (
                <>
                  {' · '}
                  <span className="font-semibold text-amber-700">
                    {variance > 0 ? 'missing from' : 'overstated on'} the balance sheet{' '}
                    {formatMwk(Math.abs(variance))}
                  </span>
                </>
              )}
            </p>
          </div>
        </div>

        {!isReconciled && (
          <div className="flex flex-1 flex-wrap items-center justify-end gap-2">
            <input
              value={note}
              onChange={(e) => setNote(e.target.value)}
              placeholder="Reason (optional)"
              className="min-w-40 flex-1 rounded-lg border border-gray-200 px-3 py-1.5 text-xs focus:border-brand-500 focus:outline-none sm:max-w-56"
            />
            <button
              onClick={() => adjustMutation.mutate()}
              disabled={adjustMutation.isPending}
              className="flex items-center gap-1.5 rounded-lg bg-brand-500 px-3 py-1.5 text-xs font-semibold text-white hover:bg-brand-600 disabled:opacity-50"
            >
              {adjustMutation.isPending && <Loader2 size={12} className="animate-spin" />}
              Post adjustment
            </button>
          </div>
        )}
      </div>

      {!isReconciled && (
        <p className="mt-2 border-t border-gray-100 pt-2 text-xs text-gray-500">
          {variance > 0
            ? 'Stock bought before perpetual inventory was switched on went straight to cost of sales, so it never reached the balance sheet. Posting the adjustment moves it to Inventory under Current Assets and reduces cost of sales by the same amount.'
            : 'The ledger holds more inventory than the warehouse counts — usually shrinkage, breakage or stock sold without being recorded. Posting the adjustment writes the difference off to Inventory Adjustments & Shrinkage.'}
        </p>
      )}

      {feedback && (
        <div
          className={`mt-2 rounded-lg px-3 py-2 text-xs ${
            feedback.type === 'success' ? 'bg-brand-50 text-brand-700' : 'bg-red-50 text-red-700'
          }`}
        >
          {feedback.message}
        </div>
      )}
    </div>
  );
}

// ── Main page ─────────────────────────────────────────────────────────────────

export function WarehousePage() {
  const businessId  = useAppStore((s) => s.currentBusiness?.business.id);
  const currentUser = useAppStore((s) => s.currentUser);
  const queryClient = useQueryClient();
  const isMobile    = useIsMobile();
  // Construction businesses read this page as "Site Stores" (see
  // useInventoryPageLabels); everyone else keeps "Warehouse".
  const pageLabels  = useInventoryPageLabels('warehouse');

  const [search, setSearch]               = useState('');
  const [locationFilter, setLocationFilter] = useState<string>('all');
  const [receiveOpen, setReceiveOpen]     = useState(false);
  const [receiveError, setReceiveError]   = useState<string | null>(null);
  // One idempotency key per logical warehouse receipt. Keep it stable while
  // the modal is open so a double click or retry cannot insert the same stock
  // movement twice; rotate it when the user starts a fresh receipt.
  const receiveClientKeyRef = useRef(newSaveClientKey());
  const receiveSubmittingRef = useRef(false);

  const { data: locations } = useQuery({
    queryKey: ['locations', businessId],
    queryFn: () => repos.inventory.findLocations(businessId!),
    enabled: Boolean(businessId),
  });

  const { data: balances, isLoading: balancesLoading } = useQuery({
    queryKey: ['inventory_balances', businessId, locationFilter],
    queryFn: () =>
      repos.inventory.findAllWithDetails(
        businessId!,
        locationFilter !== 'all' ? locationFilter : undefined,
        false,
      ),
    enabled: Boolean(businessId),
  });

  const { data: products } = useQuery({
    queryKey: ['products_trackable', businessId],
    queryFn: () => repos.inventory.findTrackableProducts(businessId!),
    enabled: Boolean(businessId),
  });

  // FIX: mutationFn now accepts locationId from the modal instead of looking
  // up the default location internally. onError is wired to surface errors
  // inside the modal rather than swallowing them.
  const receiveMutation = useMutation({
    mutationFn: async ({
      lines,
      locationId,
      notes,
      receiptKey,
    }: {
      lines: ReceiveLineForm[];
      locationId: string;
      notes: string;
      receiptKey: string;
    }) => {
      if (!locationId) throw new Error('Please select a location to receive stock into.');
      const movementDate = new Date().toISOString().slice(0, 10);
      const receiptReference = `GRN-${receiptKey.slice(0, 8).toUpperCase()}`;
      // H-3 (2026-09-26): movements + DR Inventory / CR GRNI 2114 in ONE
      // server transaction. A retry with the same receiptKey returns the
      // committed receipt instead of recording it twice; a journal failure
      // now fails the whole receipt instead of being swallowed.
      await repos.inventory.recordInventoryJournalMovement({
        businessId: businessId!,
        kind: 'receipt',
        clientKey: receiptKey,
        locationId,
        movementDate,
        reference: receiptReference,
        notes: notes || null,
        lines: lines.map((l) => ({ productId: l.productId, quantity: l.quantity, unitCost: l.unitCost })),
      });
      const receiptMovements = await repos.inventory.findMovementsForSource(businessId!, 'stock_receipt', receiptKey);
      return receiptMovements;
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['inventory_balances', businessId] });
      queryClient.invalidateQueries({ queryKey: ['inventory_reconciliation', businessId] });
      setReceiveError(null);
      setReceiveOpen(false);
      receiveClientKeyRef.current = newSaveClientKey();
    },
    onError: (err: Error) => {
      // Keep receiveClientKeyRef unchanged on error: if the stock movement
      // committed but the response was lost, pressing Receive Stock again is a
      // safe retry of the same logical receipt instead of a second receipt.
      setReceiveError(err.message);
    },
    onSettled: () => {
      receiveSubmittingRef.current = false;
    },
  });

  const filtered = (balances ?? []).filter((b) => {
    const name = b.products?.name ?? '';
    const sku  = b.products?.sku ?? '';
    return (
      name.toLowerCase().includes(search.toLowerCase()) ||
      sku.toLowerCase().includes(search.toLowerCase())
    );
  });

  const lowStock = filtered.filter((b) => {
    const reorderLevel = b.products?.reorder_level;
    return reorderLevel != null && Number(b.quantity_available) <= Number(reorderLevel);
  });

  if (!businessId) return null;

  return (
    <div className={`ledgr-specialised-workspace inventory-workspace ${isMobile ? 'pb-4' : ''}`}>
      <PageHeader
        className="mb-6"
        title={pageLabels.title}
        description={pageLabels.subtitle}
        actions={
          <>
            <ImportTemplateMenu entityTypes={['inventory_opening']} />
            <button
              onClick={() => {
                receiveClientKeyRef.current = newSaveClientKey();
                receiveSubmittingRef.current = false;
                setReceiveError(null);
                setReceiveOpen(true);
              }}
              className="flex items-center gap-2 rounded-lg bg-brand-500 px-4 py-2.5 text-sm font-semibold text-white shadow-sm hover:bg-brand-600"
            >
              <Plus size={16} /> {isMobile ? 'Receive' : 'Receive Stock'}
            </button>
          </>
        }
      />

      <StockSyncPanel businessId={businessId} />
      <DuplicateReceiptRepairPanel businessId={businessId} currentUserId={currentUser?.id ?? null} />
      <ReconciliationPanel businessId={businessId} />

      {lowStock.length > 0 && (
        <div className="mb-4 flex items-center gap-3 rounded-xl border border-amber-100 bg-amber-50 px-4 py-3">
          <AlertTriangle size={16} className="shrink-0 text-amber-500" />
          <p className="text-sm text-amber-700">
            <span className="font-semibold">{lowStock.length} product{lowStock.length > 1 ? 's' : ''}</span>{' '}
            at or below reorder level
          </p>
        </div>
      )}

      <div className="mb-4 flex flex-wrap items-center gap-3">
        <div className="relative min-w-48 flex-1">
          <Search size={14} className="absolute left-3 top-1/2 -translate-y-1/2 text-gray-400" />
          <input
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="Search products…"
            className="w-full rounded-xl border border-gray-200 bg-white py-2 pl-9 pr-3 text-sm focus:border-brand-500 focus:outline-none focus:ring-1 focus:ring-brand-500"
          />
        </div>
        <div className="relative">
          <select
            value={locationFilter}
            onChange={(e) => setLocationFilter(e.target.value)}
            className="appearance-none rounded-xl border border-gray-200 bg-white py-2 pl-3 pr-8 text-sm text-gray-700 focus:border-brand-500 focus:outline-none"
          >
            <option value="all">All locations</option>
            {locations?.map((l) => (
              <option key={l.id} value={l.id}>{l.name}</option>
            ))}
          </select>
          <ChevronDown size={13} className="pointer-events-none absolute right-2.5 top-1/2 -translate-y-1/2 text-gray-400" />
        </div>
      </div>

      {isMobile ? (
        balancesLoading ? (
          <div className="space-y-3">
            {Array.from({ length: 4 }).map((_, i) => (
              <div key={i} className="h-24 animate-pulse rounded-2xl bg-gray-100" />
            ))}
          </div>
        ) : filtered.length === 0 ? (
          <div className="flex flex-col items-center justify-center rounded-2xl border border-dashed border-gray-200 py-12 text-center">
            <Warehouse size={28} className="mb-2 text-gray-200" />
            <p className="text-sm text-gray-600">No stock records found</p>
            <p className="text-xs text-gray-300">Receive stock to start tracking inventory</p>
          </div>
        ) : (
          <div className="space-y-3">
            {filtered.map((b) => <StockCard key={b.id} balance={b} />)}
          </div>
        )
      ) : (
        <div className="max-w-full overflow-x-auto rounded-xl border border-gray-200 bg-white shadow-soft">
          <table className="min-w-[960px] w-full text-sm">
            <thead>
              <tr className="border-b border-gray-100 bg-gray-50">
                {['Product', 'Location', 'On Hand', 'Reserved', 'Available', 'Avg Cost', 'Stock Value', 'Status'].map((h, i) => (
                  <th
                    scope="col"
                    key={h}
                    className={`px-5 py-3 text-xs font-semibold uppercase tracking-wide text-gray-600 ${
                      i >= 2 && i <= 6 ? 'text-right' : i === 7 ? 'text-center' : 'text-left'
                    }`}
                  >
                    {h}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody className="divide-y divide-gray-50">
              {balancesLoading ? (
                Array.from({ length: 5 }).map((_, i) => (
                  <tr key={i} className="animate-pulse">
                    {Array.from({ length: 8 }).map((_, j) => (
                      <td key={j} className="px-5 py-4">
                        <div className="h-3 rounded bg-gray-100" />
                      </td>
                    ))}
                  </tr>
                ))
              ) : filtered.length === 0 ? (
                <tr>
                  <td colSpan={8} className="py-16 text-center">
                    <div className="flex flex-col items-center gap-2">
                      <Warehouse size={28} className="text-gray-200" />
                      <p className="text-sm text-gray-600">No stock records found</p>
                      <p className="text-xs text-gray-300">Receive stock to start tracking inventory</p>
                    </div>
                  </td>
                </tr>
              ) : (
                filtered.map((b) => {
                  const reorderLevel = b.products?.reorder_level;
                  const available    = Number(b.quantity_available ?? 0);
                  const isLow        = reorderLevel != null && available <= Number(reorderLevel);
                  const stockValue   = available * Number(b.average_cost);

                  return (
                    <tr key={b.id} className="transition-colors hover:bg-gray-50/50">
                      <td className="px-5 py-3.5">
                        <p className="font-medium text-gray-800">{b.products?.name ?? '—'}</p>
                        {b.products?.sku && <p className="text-xs text-gray-600">{b.products.sku}</p>}
                      </td>
                      <td className="px-5 py-3.5 text-gray-500">{b.inventory_locations?.name ?? '—'}</td>
                      <td className="px-5 py-3.5 text-right font-medium text-gray-800">{Number(b.quantity_on_hand).toLocaleString()}</td>
                      <td className="px-5 py-3.5 text-right text-gray-500">{Number(b.quantity_reserved).toLocaleString()}</td>
                      <td className="px-5 py-3.5 text-right font-semibold text-gray-800">{available.toLocaleString()}</td>
                      <td className="px-5 py-3.5 text-right text-gray-500">{formatMwk(Number(b.average_cost))}</td>
                      <td className="px-5 py-3.5 text-right font-semibold text-gray-800">{formatMwk(stockValue)}</td>
                      <td className="px-5 py-3.5 text-center">
                        <span className={`rounded-full px-2.5 py-0.5 text-[10px] font-semibold ${isLow ? 'bg-amber-50 text-amber-600' : 'bg-emerald-50 text-brand-600'}`}>
                          {isLow ? 'Low Stock' : 'OK'}
                        </span>
                      </td>
                    </tr>
                  );
                })
              )}
            </tbody>
          </table>
        </div>
      )}

      <ReceiveStockModal
        open={receiveOpen}
        products={products ?? []}
        locations={locations ?? []}
        onClose={() => {
          setReceiveOpen(false);
          setReceiveError(null);
          receiveSubmittingRef.current = false;
          receiveClientKeyRef.current = newSaveClientKey();
        }}
        onSubmit={(lines, locationId, notes) => {
          if (receiveSubmittingRef.current || receiveMutation.isPending) return;
          receiveSubmittingRef.current = true;
          receiveMutation.mutate({
            lines,
            locationId,
            notes,
            receiptKey: receiveClientKeyRef.current,
          });
        }}
        isLoading={receiveMutation.isPending}
        error={receiveError}
      />
    </div>
  );
}
