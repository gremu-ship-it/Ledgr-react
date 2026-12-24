import { useState, useCallback, useRef } from 'react';
import { useSearchParams } from 'react-router';
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import { Plus, Receipt, Zap, Trash2, AlertCircle, CheckCircle, RefreshCw, Eye, CreditCard, Ban } from 'lucide-react';
import { useIsMobile } from '@/hooks/useIsMobile';
import { useDensity } from '@/hooks/useDensity';
import { usePullToRefresh } from '@/hooks/usePullToRefresh';
import { useInfiniteKeysetList } from '@/hooks/useInfiniteKeysetList';
import { PullToRefreshIndicator } from '@/components/mobile/PullToRefreshIndicator';
import { SwipeableRow } from '@/components/mobile/SwipeableRow';
import { EmptyState } from '@/components/ui/EmptyState';
import { PageHeader } from '@/components/ui/PageHeader';
import { formatMwkDetailed } from '@/lib/formatters';
import { VAT_STANDARD_RATE, VAT_STANDARD_RATE_PERCENT } from '@/lib/vat';
import { useAppStore } from '@/store/useAppStore';
import { useBrandTheme } from '@/hooks/useBrandTheme';
import { repos } from '@/lib/repositories';
import { ImportTemplateMenu } from '@/components/data/ImportTemplateMenu';
import { RecordBillPaymentModal } from '@/components/expenses/RecordBillPaymentModal';
import { VoidSupplierBillModal } from '@/components/expenses/VoidSupplierBillModal';
import { ProductPicker } from '@/components/products/ProductPicker';
import type { InsertDto, Row } from '@/dal/types/database';
import { createExpenseJournalEntry, type ExpenseAccountAllocation } from '@/services/journalService';
import { resolveExpenseLineAccountId } from '@/services/inventoryJournalService';
import { CurrencySelector } from '@/components/CurrencySelector';
import { resolveTransactionRate } from '@/lib/currency';
import { enqueue, generateOfflineNumber, isOfflineError } from '@/offline/queueApi';
import { invalidateAfterExpense } from '@/lib/queryInvalidation';
import { createLogger } from '@/lib/logger';
import { deriveClientKey } from '@/lib/clientKeys';
import { webhookService } from '@/services/webhook/WebhookService';
import { isAbortError } from '@/lib/supabase';
import {
  saveQuickExpenseViaRpc,
  isMissingFunctionError,
  newSaveClientKey,
} from '@/services/quickSaveService';

const log = createLogger('ExpensesPage');

function today(): string {
  return new Date().toISOString().slice(0, 10);
}

type Tab = 'list' | 'quick' | 'expense';

// ── Shared hooks ──────────────────────────────────────────────────────────────

function useExpenseAccounts(businessId?: string) {
  return useQuery({
    queryKey: ['accounts_expense', businessId],
    queryFn: async () => {
      const all = await repos.account.findByBusiness(businessId!);
      return all
        .filter((a: Row<'accounts'>) => a.account_type === 'expense' && !a.is_group && a.is_active)
        .sort((a: Row<'accounts'>, b: Row<'accounts'>) => a.code.localeCompare(b.code));
    },
    enabled: Boolean(businessId),
    staleTime: 1000 * 60 * 10,
  });
}

function useBranches(businessId?: string) {
  return useQuery({
    queryKey: ['branches', businessId],
    queryFn: async () => {
      const { data, error } = await repos.inventory.db
        .from('branches')
        .select('id, name, code')
        .eq('business_id', businessId!)
        .eq('is_active', true)
        .is('deleted_at', null)
        .order('name', { ascending: true });
      if (error) throw new Error(error.message);
      return (data ?? []) as { id: string; name: string; code: string | null }[];
    },
    enabled: Boolean(businessId),
    staleTime: 1000 * 60 * 10,
  });
}

function useDepartments(businessId?: string) {
  return useQuery({
    queryKey: ['departments', businessId],
    queryFn: async () => {
      const { data, error } = await repos.inventory.db
        .from('departments')
        .select('id, name, code, cost_centre')
        .eq('business_id', businessId!)
        .eq('is_active', true)
        .is('deleted_at', null)
        .order('name', { ascending: true });
      if (error) throw new Error(error.message);
      return (data ?? []) as { id: string; name: string; code: string | null; cost_centre: string | null }[];
    },
    enabled: Boolean(businessId),
    staleTime: 1000 * 60 * 10,
  });
}

// ── Stock addition on purchase ───────────────────────────────────────────────
// Mirror of IncomePage.tsx's deductStockForBranchSale, but for buying stock
// IN rather than selling it out. Non-blocking: if the branch has no linked
// inventory location, or a line has no product, we skip silently rather
// than failing the whole expense — stock tracking is additive, not a
// precondition for recording the purchase itself.

async function addStockForBranchPurchase(
  businessId: string,
  branchId: string | null,
  purchaseLines: { productId: string; quantity: number; unitCost: number }[],
  sourceId: string,
  reference: string,
  createdBy: string | null,
): Promise<void> {
  const linesWithProducts = purchaseLines.filter((l) => l.productId && l.quantity > 0);
  if (linesWithProducts.length === 0) return;

  // PERF: locations and the tracked-product flags are independent — fetch
  // them in one parallel batch. Product rows come down in a single targeted
  // `.in()` query instead of one sequential query per line.
  const productIds = [...new Set(linesWithProducts.map((l) => l.productId))];
  const [locations, products] = await Promise.all([
    repos.inventory.findLocations(businessId),
    // Never block the purchase on a stock-lookup failure — skip the movements
    // (the warehouse reconciliation panel will surface the variance).
    repos.inventory.db
      .from('products')
      .select('id, track_inventory')
      .in('id', productIds)
      .then(
        (r) => {
          if (r.error) {
            log.warn('Could not load products for stock movement — stock not adjusted', { reference, error: r.error.message });
            return [] as { id: string; track_inventory: boolean }[];
          }
          return (r.data as { id: string; track_inventory: boolean }[]) ?? [];
        },
        () => [] as { id: string; track_inventory: boolean }[],
      ),
  ]);
  const trackedProductIds = new Set(products.filter((p) => p.track_inventory).map((p) => p.id));

  // Try branch location first if branchId is provided, otherwise fall back to default warehouse or primary location
  let targetLocation = branchId ? locations.find((l) => l.branch_id === branchId) : null;
  if (!targetLocation) {
    targetLocation = locations.find((l) => l.is_default) ?? locations[0] ?? null;
  }

  if (!targetLocation) {
    log.warn('No inventory location found — stock not adjusted for this purchase', { businessId });
    return;
  }

  const movements = [];
  for (const line of linesWithProducts) {
    if (trackedProductIds.has(line.productId)) {
      // One bill can bring in the same product at two different costs (two
      // batches, two sizes). Stock movements are unique per
      // business/source/product/location, so without a per-line key the
      // second line is silently dropped as a duplicate and the subledger ends
      // up short. The key also makes an offline replay a no-op.
      const stockKey = deriveClientKey(
        `expense-stock:${sourceId}:${line.productId}:${line.quantity}:${line.unitCost}`,
        0,
      );

      movements.push({
        business_id: businessId,
        product_id: line.productId,
        location_id: targetLocation.id,
        movement_type: 'purchase' as const,
        movement_date: new Date().toISOString().slice(0, 10),
        // Positive: stock is arriving at this location as part of the purchase.
        quantity: line.quantity,
        unit_cost: line.unitCost,
        source_type: 'expense',
        source_id: sourceId,
        reference,
        created_by: createdBy,
        client_key: stockKey,
      });
    }
  }

  try {
    if (movements.length > 0) {
      await repos.inventory.recordMovements(movements);
    }
  } catch (err) {
    log.error('Stock addition failed for purchase', err as Error, { reference });
  }
}

function useAllProducts(businessId?: string) {
  return useQuery({
    // Stem `products` so `invalidateProductCaches` (and the scoped
    // invalidation in queryInvalidation.ts) reaches this list too. See
    // lib/products/productQueryKeys.ts for why a distinct key silently broke
    // the supplier-bill picker after a product was added.
    queryKey: ['products', 'all', businessId],
    queryFn: () => repos.inventory.findAllProducts(businessId!),
    enabled: Boolean(businessId),
    staleTime: 1000 * 60 * 5,
  });
}

// ── Reusable selectors ────────────────────────────────────────────────────────

function AccountSelect({
  value,
  onChange,
  accounts,
  placeholder = 'Select category…',
  className,
}: {
  value: string;
  onChange: (v: string) => void;
  accounts: Row<'accounts'>[];
  placeholder?: string;
  className?: string;
}) {
  return (
    <select
      value={value}
      onChange={(e) => onChange(e.target.value)}
      className={className ?? 'w-full rounded-lg border border-gray-300 px-3 py-2 text-sm focus:border-brand-500 focus:outline-none focus:ring-1 focus:ring-brand-500'}
    >
      <option value="">{placeholder}</option>
      {accounts.map((a) => (
        <option key={a.id} value={a.id}>{a.code} — {a.name}</option>
      ))}
    </select>
  );
}

function BranchSelect({
  value,
  onChange,
  branches,
  label = 'Cost Centre / Branch',
  className,
}: {
  value: string;
  onChange: (v: string) => void;
  branches: { id: string; name: string; code: string | null }[];
  label?: string;
  className?: string;
}) {
  if (branches.length === 0) return null;
  return (
    <div>
      <label className="mb-1 block text-sm font-medium text-gray-700">
        {label} <span className="font-normal text-gray-400">(optional)</span>
      </label>
      <select
        value={value}
        onChange={(e) => onChange(e.target.value)}
        className={className ?? 'w-full rounded-lg border border-gray-300 px-3 py-2 text-sm focus:border-brand-500 focus:outline-none focus:ring-1 focus:ring-brand-500'}
      >
        <option value="">No cost centre</option>
        {branches.map((b) => (
          <option key={b.id} value={b.id}>
            {b.name}{b.code ? ` (${b.code})` : ''}
          </option>
        ))}
      </select>
    </div>
  );
}

function DepartmentSelect({
  value,
  onChange,
  departments,
  label = 'Department',
  className,
}: {
  value: string;
  onChange: (v: string) => void;
  departments: { id: string; name: string; code: string | null; cost_centre: string | null }[];
  label?: string;
  className?: string;
}) {
  if (departments.length === 0) return null;
  return (
    <div>
      <label className="mb-1 block text-sm font-medium text-gray-700">
        {label} <span className="font-normal text-gray-400">(optional)</span>
      </label>
      <select
        value={value}
        onChange={(e) => onChange(e.target.value)}
        className={className ?? 'w-full rounded-lg border border-gray-300 px-3 py-2 text-sm focus:border-brand-500 focus:outline-none focus:ring-1 focus:ring-brand-500'}
      >
        <option value="">No department</option>
        {departments.map((d) => (
          <option key={d.id} value={d.id}>
            {d.name}{d.code ? ` (${d.code})` : ''}
          </option>
        ))}
      </select>
    </div>
  );
}

/**
 * Product picker for every purchasing surface on this page.
 *
 * Delegates to the shared, searchable, type-grouped picker in
 * `components/products/ProductPicker`. The previous flat `<select>` was the
 * visible half of the "direct materials don't appear on a supplier bill" bug:
 * a business with 40+ catalogue entries got one undifferentiated list labelled
 * "Select product / service…", which reads as though only sellable items are
 * offered. Raw materials were always in the query result — they were just
 * impossible to find, and after adding one the cached list had not refreshed at
 * all (see `useAllProducts`).
 */
function ProductSelect({
  value,
  onChange,
  products,
  placeholder,
  className,
  searchPlaceholder,
  ariaLabel,
}: {
  value: string;
  onChange: (v: string) => void;
  products: Row<'products'>[];
  placeholder?: string;
  className?: string;
  searchPlaceholder?: string;
  ariaLabel?: string;
}) {
  return (
    <ProductPicker
      value={value}
      onChange={onChange}
      products={products}
      placeholder={placeholder ?? 'Select product / service…'}
      searchPlaceholder={searchPlaceholder}
      ariaLabel={ariaLabel}
      className={className}
    />
  );
}

// ── Constants ─────────────────────────────────────────────────────────────────

const PAYMENT_METHODS = [
  { value: 'cash',          label: 'Cash' },
  { value: 'bank_transfer', label: 'Bank Transfer' },
  { value: 'mobile_money',  label: 'Mobile Money (Airtel/TNM)' },
  { value: 'cheque',        label: 'Cheque' },
  { value: 'card',          label: 'Card' },
  { value: 'other',         label: 'Other' },
];

const TAX_OPTIONS = [
  { value: 'vat_standard', label: `VAT ${VAT_STANDARD_RATE_PERCENT}%` },
  { value: 'vat_exempt',   label: 'VAT Exempt' },
  { value: 'vat_zero',     label: 'VAT Zero Rated' },
  { value: 'none',         label: 'No Tax' },
];

// ── Form types ────────────────────────────────────────────────────────────────

interface QuickExpenseForm {
  expense_date:    string;
  description:     string;
  amount:          string;
  currency:        string;
  exchange_rate:   string;
  account_id:      string;
  payment_method:  string;
  reference:       string;
  notes:           string;
  include_vat:     boolean;
  product_id:      string;   // NEW
  branch_id:       string;   // NEW
  department_id:   string;   // NEW
  quantity:        string;   // NEW: units purchased, for stock addition
}

interface ExpenseLine {
  description: string;
  quantity:    string;
  unit_price:  string;
  /** Percentage discount received (purchase discount) — before line tax */
  discount_percent: string;
  tax_code:    string;
  account_id:  string;
  product_id:  string;   // NEW
}

interface ExpenseForm {
  contact_id:     string;
  expense_number: string;
  /** The supplier's OWN invoice reference (expenses.reference). Ledgr's internal
   *  expense_number stays separate; construction procurement duplicate prevention
   *  registers this value against the existing supplier bill. */
  reference:      string;
  expense_date:   string;
  due_date:       string;
  notes:          string;
  branch_id:      string;   // NEW
  department_id:  string;   // NEW
  currency:       string;
  exchange_rate:  string;
  /** Explicit, default-off: this bill's stock is posted by an approved construction
   *  goods-receipt command, so the legacy per-line purchase hook must not run and
   *  create a second receipt for the same bill. */
  construction_bill: boolean;
  /** How much of the bill is being paid at the point it is recorded.
   *
   *  Previously a bill was ALWAYS saved unpaid and the credit-purchase case had
   *  no way to express "we paid 1.2M of the 4M today". Leaving it at 0 saves the
   *  bill as an approved payable; anything above 0 records the supplier payment
   *  through record_expense_payment, which posts DR Trade Creditors / CR Cash and
   *  leaves the balance outstanding. */
  amount_paid_now: string;
  lines:          ExpenseLine[];
}

// ── Shared UI ─────────────────────────────────────────────────────────────────

function StatusBadge({ status }: { status: string }) {
  const map: Record<string, string> = {
    draft:           'bg-gray-100 text-gray-600',
    approved:        'bg-blue-50 text-blue-700',
    partially_paid:  'bg-amber-50 text-amber-700',
    paid:            'bg-brand-50 text-brand-700',
    void:            'bg-gray-100 text-gray-400',
  };
  return (
    <span className={`inline-flex items-center rounded-full px-2.5 py-0.5 text-xs font-medium capitalize ${map[status] ?? 'bg-gray-100 text-gray-600'}`}>
      {status.replace('_', ' ')}
    </span>
  );
}

function Alert({ type, message }: { type: 'success' | 'error'; message: string }) {
  return (
    <div className={`mb-4 flex items-center gap-2 rounded-lg px-4 py-3 text-sm ${type === 'success' ? 'bg-brand-50 text-brand-700' : 'bg-red-50 text-red-700'}`}>
      {type === 'success' ? <CheckCircle className="h-4 w-4 shrink-0" /> : <AlertCircle className="h-4 w-4 shrink-0" />}
      {message}
    </div>
  );
}

function ExpenseEmptyState({ onRecord }: { onRecord: () => void }) {
  return (
    <div className="flex min-h-[40vh] flex-col items-center justify-center gap-3 text-center">
      <div className="flex h-14 w-14 items-center justify-center rounded-full bg-red-50">
        <Receipt className="h-7 w-7 text-red-400" />
      </div>
      <h2 className="text-base font-semibold text-gray-900">No expenses recorded yet</h2>
      <p className="max-w-xs text-sm text-gray-500">Record your first expense to start tracking your business costs.</p>
      <button onClick={onRecord}
        className="mt-2 flex items-center gap-2 rounded-lg bg-brand-500 px-4 py-2 text-sm font-medium text-white hover:bg-brand-600 transition-colors">
        <Plus className="h-4 w-4" />Record Expense
      </button>
    </div>
  );
}

// ── Quick Expense Tab ─────────────────────────────────────────────────────────

function QuickExpenseTab({ businessId, onSuccess }: { businessId: string; onSuccess: () => void }) {
  const queryClient = useQueryClient();
  const currentBusiness = useAppStore((s) => s.currentBusiness);
  const { business: businessData } = useBrandTheme();
  const isVatRegistered = businessData?.vat_registered ?? false;
  const effectiveVatRate = isVatRegistered ? VAT_STANDARD_RATE : 0;
  const { data: accounts = [] } = useExpenseAccounts(businessId);
  const { data: branches = [] }  = useBranches(businessId);
  const { data: departments = [] } = useDepartments(businessId);
  const { data: products = [] }  = useAllProducts(businessId);

  const [form, setForm] = useState<QuickExpenseForm>({
    expense_date: today(), description: '', amount: '', account_id: '',
    payment_method: 'cash', reference: '', notes: '', include_vat: false,
    currency: currentBusiness?.business?.base_currency || 'MWK', exchange_rate: '',
    product_id: '', branch_id: '', department_id: '', quantity: '1',
  });
  const [alert, setAlert] = useState<{ type: 'success' | 'error'; message: string } | null>(null);
  // Idempotency key for the atomic RPC save: kept across manual retries of a
  // failed save (a lost-response commit returns the existing document instead
  // of duplicating it), rotated after success.
  const saveClientKeyRef = useRef(newSaveClientKey());

  const mutation = useMutation({
    mutationFn: async (values: QuickExpenseForm) => {
      const rawAmount = parseFloat(values.amount);
      if (isNaN(rawAmount) || rawAmount <= 0) throw new Error('Enter a valid amount');
      if (!values.description.trim()) throw new Error('Description is required');
      if (!values.account_id) throw new Error('Please select an expense category');

      const netAmount   = values.include_vat ? rawAmount / (1 + effectiveVatRate) : rawAmount;
      const vatAmount   = values.include_vat ? rawAmount - netAmount : 0;
      const totalAmount = rawAmount;
      const qty         = parseFloat(values.quantity) || 1;
      const functionalCurrency = currentBusiness?.business?.base_currency || 'MWK';
      const originalCurrency = values.currency || functionalCurrency;
      const manualRate = values.exchange_rate ? parseFloat(values.exchange_rate) : null;
      const rate = await resolveTransactionRate({
        businessId,
        originalCurrency,
        functionalCurrency,
        date: values.expense_date,
        manualRate,
      });
      const functionalAmount = totalAmount * rate.rate;

      // Resolve the GL account this purchase should debit.
      //
      // PERPETUAL INVENTORY: for an inventory-tracked product this returns
      // the inventory ASSET account (1141), so buying stock capitalises it
      // onto the balance sheet instead of expensing it straight to COGS.
      // Cost is released later, on sale, by postCogsForSale. For anything
      // else the previous behaviour is preserved exactly.
      const selectedProduct = values.product_id
        ? products.find((p) => p.id === values.product_id)
        : undefined;
      const resolvedAccountId = await resolveExpenseLineAccountId(
        businessId,
        selectedProduct ?? null,
        values.account_id,
      );

      const isOfflineNow = typeof navigator !== 'undefined' && !navigator.onLine;
      const buildPayload = (num: string) => ({
        expense: {
          business_id:     businessId,
          expense_number:  num,
          expense_type:    'receipt' as const,
          status:          'paid' as const,
          expense_date:    values.expense_date,
          currency:        originalCurrency,
          exchange_rate:   rate.rate,
          original_currency: originalCurrency,
          original_amount:   totalAmount,
          functional_currency: functionalCurrency,
          functional_amount: functionalAmount,
          rate_date:       rate.rateDate,
          rate_is_stale:   rate.isStale,
          subtotal:        netAmount,
          vat_amount:      vatAmount,
          wht_amount:      0,
          total_amount:    totalAmount,
          amount_paid:     totalAmount,
          reference:       values.reference || null,
          notes:           values.notes || values.description || null,
          branch_id:       values.branch_id || null,
          department_id:   values.department_id || null,
          created_by:      null,
        } as InsertDto<'expenses'>,
        lines: [{
          line_number:  1,
          description:  values.description,
          quantity:     qty,
          unit_price:   qty > 0 ? netAmount / qty : netAmount,
          tax_code:     values.include_vat ? 'vat_standard' : 'none',
          tax_rate:     values.include_vat ? effectiveVatRate : 0,
          tax_amount:   vatAmount,
          line_total:   totalAmount,
          account_id:   resolvedAccountId,
          product_id:   values.product_id || null,
        } as Omit<InsertDto<'expense_lines'>, 'expense_id' | 'business_id'>],
      });

      if (isOfflineNow) {
        const offlineNum = generateOfflineNumber('EXP');
        await enqueue('expense', businessId, buildPayload(offlineNum));
        return { offline: true, expense_number: offlineNum, touchedInventory: false };
      }

      // ── FAST PATH: atomic single-round-trip RPC ─────────────────────────
      // Document + journal + stock movements commit together or not at all.
      // Only a missing migration falls back to the legacy chain below; every
      // other error is a real failure where NOTHING was saved.
      try {
        const payload = buildPayload('PENDING');
        const { expense_number: _reservedByRpc, ...expenseCore } = payload.expense;
        void _reservedByRpc;
        const result = await saveQuickExpenseViaRpc({
          business_id: businessId,
          client_key: saveClientKeyRef.current,
          expense: expenseCore as unknown as Record<string, unknown>,
          lines: payload.lines as unknown as Record<string, unknown>[],
          allocations: [{
            account_id: resolvedAccountId,
            amount: netAmount,
            description: values.description,
          }],
          vat_amount: vatAmount,
          stock_lines:
            values.product_id && qty > 0
              ? [{ product_id: values.product_id, quantity: qty, unit_cost: netAmount / qty }]
              : [],
        });
        // Fire-and-forget, same as the legacy path's webhook dispatch.
        void webhookService.triggerWebhooks(businessId, 'expense.created', {
          expense_id: result.id,
          expense_number: result.number,
          total_amount: totalAmount,
        }).catch((e) => { log.warn('Webhook failed (non-blocking)', { error: e }); });
        return {
          offline: false,
          expense_number: result.number,
          touchedInventory: Boolean(selectedProduct?.track_inventory),
        };
      } catch (rpcErr) {
        if (!isMissingFunctionError(rpcErr)) {
          // IMPORTANT: for abort/timeout/network errors we do NOT know
          // whether the server committed the transaction. We surface a
          // retry-safe message because saveClientKeyRef.current is kept
          // stable across manual retries — if the first attempt did land,
          // the retry returns the existing document (idempotent) instead
          // of creating a duplicate. Do NOT claim "nothing was saved" for
          // these cases.
          if (isAbortError(rpcErr) || isOfflineError(rpcErr)) {
            log.warn('Quick-expense RPC aborted/network failure — safe to retry', {
              businessId,
              errorMessage: (rpcErr as Error)?.message,
              errorName: (rpcErr as Error)?.name,
            });
            const reason = (rpcErr as Error)?.message?.toLowerCase() ?? '';
            const timedOut = reason.includes('timed out') || (rpcErr as { name?: string })?.name === 'TimeoutError';
            throw new Error(
              timedOut
                ? `The save took longer than expected and was paused to keep the app responsive. ` +
                  `It is safe to press Record Expense again — we will not create a duplicate.`
                : `The request was interrupted (network change or slow connection). ` +
                  `It is safe to try again — we will not create a duplicate.`,
              { cause: rpcErr },
            );
          }
          log.error('Quick-expense RPC failed (nothing was saved)', rpcErr as Error, { businessId });
          throw new Error(
            `${(rpcErr as Error)?.message ?? 'The expense could not be saved.'} ` +
            `Nothing was saved — it is safe to try again.`,
            { cause: rpcErr },
          );
        }
        // Migration 20260911000001 not applied on this environment yet —
        // fall through to the legacy multi-request path.
        log.info('save_quick_expense unavailable — using legacy save path');
      }

      try {
        const expenseNumber = await repos.business.reserveNextExpenseNumber(businessId);
        // Use the row createWithLines returns rather than refetching every
        // expense for the business and scanning for this one.
        const { expense: created } = await repos.expense.createWithLines(
          buildPayload(expenseNumber).expense,
          buildPayload(expenseNumber).lines,
        );

        if (created) {
          try {
            const allocations: ExpenseAccountAllocation[] = [{
              accountId:   resolvedAccountId,
              amount:      netAmount,
              description: values.description,
            }];
            // createExpenseJournalEntry already links journal_entry_id on
            // the expense row — the extra update here duplicated that write
            // (one more round trip) on every quick expense.
            await createExpenseJournalEntry(
              businessId,
              created,
              allocations,
              vatAmount,
              values.branch_id || null,
              values.department_id || null,
            );

            await addStockForBranchPurchase(
              businessId,
              values.branch_id || null,
              [{ productId: values.product_id, quantity: qty, unitCost: qty > 0 ? netAmount / qty : netAmount }],
              created.id,
              expenseNumber,
              null,
            );
          } catch (err) {
            log.error('Journal entry failed', err as Error, { expenseNumber });
            throw new Error(
              `Expense saved, but posting to the ledger failed: ${(err as Error).message}. ` +
              `It will show as "Needs Posting" — you can retry from the expense list.`,
              { cause: err },
            );
          }
        }
        return {
          offline: false,
          expense_number: expenseNumber,
          touchedInventory: Boolean(selectedProduct?.track_inventory),
        };
      } catch (err) {
        if (isOfflineError(err)) {
          const offlineNum = generateOfflineNumber('EXP');
          await enqueue('expense', businessId, buildPayload(offlineNum));
          return { offline: true, expense_number: offlineNum, touchedInventory: false };
        }
        throw err;
      }
    },
    onSuccess: (result) => {
      saveClientKeyRef.current = newSaveClientKey();
      setAlert({ type: 'success', message: 'Expense recorded and posted successfully.' });
      setForm({
        expense_date: today(), description: '', amount: '', account_id: '',
        payment_method: 'cash', reference: '', notes: '', include_vat: false,
        currency: currentBusiness?.business?.base_currency || 'MWK', exchange_rate: '',
        product_id: '', branch_id: '', department_id: '', quantity: '1',
      });
      // Scoped: see queryInvalidation.ts.
      invalidateAfterExpense(queryClient, { touchedInventory: result.touchedInventory });
      setTimeout(() => { setAlert(null); onSuccess(); }, 1500);
    },
    onError: (err: Error) => {
      setAlert({ type: 'error', message: err.message });
      queryClient.invalidateQueries({ queryKey: ['expenses'] });
    },
  });

  function set(field: keyof QuickExpenseForm, value: string | boolean) {
    setForm((f) => ({ ...f, [field]: value }));
  }

  return (
    <div className="mx-auto max-w-lg">
      <div className="ledgr-entry-form min-w-0 rounded-xl border border-gray-200 bg-white p-4 shadow-sm sm:p-6">
        <div className="mb-5 flex items-center gap-2">
          <Zap className="h-5 w-5 text-brand-500" />
          <h2 className="text-base font-semibold text-gray-900">Quick Expense Entry</h2>
        </div>

        {alert && <Alert type={alert.type} message={alert.message} />}

        <div className="space-y-4">
          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
            <div>
              <label className="mb-1 block text-sm font-medium text-gray-700">Date</label>
              <input type="date" value={form.expense_date} onChange={(e) => set('expense_date', e.target.value)}
                className="w-full rounded-lg border border-gray-300 px-3 py-2 text-sm focus:border-brand-500 focus:outline-none focus:ring-1 focus:ring-brand-500" />
            </div>
            <div>
              <label className="mb-1 block text-sm font-medium text-gray-700">Amount (MWK)</label>
              <input type="number" min="0" step="0.01" placeholder="0.00" value={form.amount} onChange={(e) => set('amount', e.target.value)}
                className="w-full rounded-lg border border-gray-300 px-3 py-2 text-sm focus:border-brand-500 focus:outline-none focus:ring-1 focus:ring-brand-500" />
            </div>
          </div>

          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
            <div>
              <label className="mb-1 block text-sm font-medium text-gray-700">Currency</label>
              <CurrencySelector
                value={form.currency || currentBusiness?.business?.base_currency || 'MWK'}
                onChange={(c) => set('currency', c)}
              />
            </div>
            {(form.currency || currentBusiness?.business?.base_currency || 'MWK') !== (currentBusiness?.business?.base_currency || 'MWK') && (
              <div>
                <label className="mb-1 block text-sm font-medium text-gray-700">
                  Exchange rate ({form.currency} → {currentBusiness?.business?.base_currency || 'MWK'})
                </label>
                <input
                  type="number"
                  min="0"
                  step="0.000001"
                  value={form.exchange_rate}
                  onChange={(e) => set('exchange_rate', e.target.value)}
                  placeholder={`1 ${form.currency} = ? ${currentBusiness?.business?.base_currency || 'MWK'}`}
                  className="w-full rounded-lg border border-gray-300 px-3 py-2 text-sm focus:border-brand-500 focus:outline-none focus:ring-1 focus:ring-brand-500"
                />
              </div>
            )}
          </div>

          {/* NEW: Product / service selector */}
          <div>
            <label className="mb-1 block text-sm font-medium text-gray-700">
              Item being purchased <span className="font-normal text-gray-400">(optional)</span>
            </label>
            <ProductSelect
              value={form.product_id}
              onChange={(v) => {
                set('product_id', v);
                // Auto-select the GL account from the product if available.
                // Prefer the COGS account, but a raw material or finished good
                // usually has none — it has a purchase account instead, and
                // falling back to it beats leaving the category blank.
                if (v) {
                  const p = products.find((p) => p.id === v);
                  const account = p?.cogs_account_id ?? p?.purchase_account_id ?? null;
                  if (account && !form.account_id) {
                    set('account_id', account);
                  }
                }
              }}
              products={products}
              placeholder="Select the material, good or service being purchased…"
              searchPlaceholder="Search materials, goods and services…"
              ariaLabel="Item being purchased"
            />
            {form.product_id && (() => {
              const selected = products.find((p) => p.id === form.product_id);
              return selected?.cogs_account_id || selected?.purchase_account_id ? (
                <p className="mt-1 text-xs text-gray-600">
                  {selected.track_inventory
                    ? 'Stock item — the purchase will capitalise into inventory, not straight to cost of sales.'
                    : 'Account auto-selected from the item. Override below if needed.'}
                </p>
              ) : null;
            })()}
          </div>

          {/* NEW: Quantity — drives stock addition at the chosen branch */}
          {form.product_id && (
            <div>
              <label className="mb-1 block text-sm font-medium text-gray-700">Quantity Purchased</label>
              <input type="number" min="0" step="1" value={form.quantity}
                onChange={(e) => set('quantity', e.target.value)}
                className="w-full rounded-lg border border-gray-300 px-3 py-2 text-sm focus:border-brand-500 focus:outline-none focus:ring-1 focus:ring-brand-500" />
              <p className="mt-1 text-xs text-gray-600">Amount above is the total for all units — stock will increase by this quantity.</p>
            </div>
          )}

          <div>
            <label className="mb-1 block text-sm font-medium text-gray-700">Category</label>
            <AccountSelect value={form.account_id} onChange={(v) => set('account_id', v)} accounts={accounts} />
          </div>

          {/* NEW: Cost centre / branch selector */}
          <BranchSelect
            value={form.branch_id}
            onChange={(v) => set('branch_id', v)}
            branches={branches}
          />

          {/* NEW: Department selector */}
          <DepartmentSelect
            value={form.department_id}
            onChange={(v) => set('department_id', v)}
            departments={departments}
          />

          <div className="flex items-center gap-2 rounded-lg border border-gray-200 px-3 py-2">
            <input type="checkbox" id="include_vat" checked={form.include_vat}
              onChange={(e) => set('include_vat', e.target.checked)}
              className="h-4 w-4 rounded border-gray-300 text-brand-500" />
            <label htmlFor="include_vat" className="text-sm text-gray-700">
              Amount includes VAT ({VAT_STANDARD_RATE_PERCENT}%) — split automatically
            </label>
          </div>

          {form.include_vat && form.amount && (
            <div className="rounded-lg bg-gray-50 px-3 py-2 text-xs text-gray-500">
              Net: MK {(parseFloat(form.amount) / 1.175).toFixed(2)} ·{' '}
              VAT: MK {(parseFloat(form.amount) - parseFloat(form.amount) / 1.175).toFixed(2)}
            </div>
          )}

          <div>
            <label className="mb-1 block text-sm font-medium text-gray-700">Description</label>
            <input type="text" placeholder="e.g. 10 bags of maize — Blantyre branch" value={form.description}
              onChange={(e) => set('description', e.target.value)}
              className="w-full rounded-lg border border-gray-300 px-3 py-2 text-sm focus:border-brand-500 focus:outline-none focus:ring-1 focus:ring-brand-500" />
          </div>

          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
            <div>
              <label className="mb-1 block text-sm font-medium text-gray-700">Payment Method</label>
              <select value={form.payment_method} onChange={(e) => set('payment_method', e.target.value)}
                className="w-full rounded-lg border border-gray-300 px-3 py-2 text-sm focus:border-brand-500 focus:outline-none focus:ring-1 focus:ring-brand-500">
                {PAYMENT_METHODS.map((m) => <option key={m.value} value={m.value}>{m.label}</option>)}
              </select>
            </div>
            <div>
              <label className="mb-1 block text-sm font-medium text-gray-700">Reference (optional)</label>
              <input type="text" placeholder="e.g. Receipt #002" value={form.reference}
                onChange={(e) => set('reference', e.target.value)}
                className="w-full rounded-lg border border-gray-300 px-3 py-2 text-sm focus:border-brand-500 focus:outline-none focus:ring-1 focus:ring-brand-500" />
            </div>
          </div>

          <div>
            <label className="mb-1 block text-sm font-medium text-gray-700">Notes (optional)</label>
            <textarea rows={2} placeholder="Any additional notes..." value={form.notes}
              onChange={(e) => set('notes', e.target.value)}
              className="w-full rounded-lg border border-gray-300 px-3 py-2 text-sm focus:border-brand-500 focus:outline-none focus:ring-1 focus:ring-brand-500" />
          </div>

          <button onClick={() => mutation.mutate(form)} disabled={mutation.isPending}
            className="w-full rounded-lg bg-brand-500 py-2.5 text-sm font-semibold text-white hover:bg-brand-600 disabled:opacity-60 transition-colors">
            {mutation.isPending ? 'Saving…' : 'Record Expense'}
          </button>
        </div>
      </div>
    </div>
  );
}

// ── Expense Builder Tab ───────────────────────────────────────────────────────

function ExpenseBuilderTab({ businessId, onSuccess }: { businessId: string; onSuccess: () => void }) {
  const queryClient = useQueryClient();
  const currentBusiness = useAppStore((s) => s.currentBusiness);
  const { data: accounts = [] } = useExpenseAccounts(businessId);
  const { data: branches = [] }  = useBranches(businessId);
  const { data: departments = [] } = useDepartments(businessId);
  const { data: products = [] }  = useAllProducts(businessId);

  const [alert, setAlert] = useState<{ type: 'success' | 'error'; message: string } | null>(null);
  const [form, setForm]   = useState<ExpenseForm>({
    contact_id: '', expense_number: '', reference: '', expense_date: today(), due_date: '', notes: '',
    branch_id: '', department_id: '', currency: currentBusiness?.business?.base_currency || 'MWK', exchange_rate: '',
    construction_bill: false,
    amount_paid_now: '0',
    lines: [{ description: '', quantity: '1', unit_price: '', discount_percent: '0', tax_code: 'vat_standard', account_id: '', product_id: '' }],
  });

  const { data: suppliers = [] } = useQuery({
    queryKey: ['contacts', 'suppliers', businessId],
    queryFn: () => repos.contact.findByBusiness(businessId, 'supplier'),
    enabled: Boolean(businessId),
  });

  useState(() => {
    repos.business.reserveNextExpenseNumber(businessId).then((num) => {
      setForm((f) => ({ ...f, expense_number: num }));
    });
  });

  function setField(field: keyof Omit<ExpenseForm, 'lines'>, value: string) {
    setForm((f) => ({ ...f, [field]: value }));
  }

  function setFlag(field: 'construction_bill', value: boolean) {
    setForm((f) => ({ ...f, [field]: value }));
  }

  function setLine(idx: number, field: keyof ExpenseLine, value: string) {
    setForm((f) => ({
      ...f,
      lines: f.lines.map((l, i) => {
        if (i !== idx) return l;
        const updated = { ...l, [field]: value };
        // When an item is selected: auto-fill description, cost and GL account.
        //
        // The account preference is COGS first (a consumable is expensed at
        // purchase) then the product's own purchase account. Raw materials and
        // finished goods frequently carry only the latter, so omitting it left
        // those lines with no category and the save refused them with "Every
        // line needs an expense category".
        if (field === 'product_id' && value) {
          const p = products.find((p) => p.id === value);
          if (p) {
            if (!updated.description) updated.description = p.name;
            // purchase_price is the supplier cost; sale_price is what we sell
            // it for and must never be prefilled as a cost.
            if (!updated.unit_price)  updated.unit_price  = String(p.purchase_price ?? 0);
            const account = p.cogs_account_id ?? p.purchase_account_id ?? null;
            if (account && !updated.account_id) updated.account_id = account;
          }
        }
        return updated;
      }),
    }));
  }

  function addLine() {
    setForm((f) => ({
      ...f,
      lines: [...f.lines, { description: '', quantity: '1', unit_price: '', discount_percent: '0', tax_code: 'vat_standard', account_id: '', product_id: '' }],
    }));
  }

  function removeLine(idx: number) {
    setForm((f) => ({ ...f, lines: f.lines.filter((_, i) => i !== idx) }));
  }

  const { business: businessData } = useBrandTheme();
  const isVatRegistered = businessData?.vat_registered ?? false;
  const effectiveVatRate = isVatRegistered ? VAT_STANDARD_RATE : 0;

  const lineCalcs = form.lines.map((l) => {
    const qty      = parseFloat(l.quantity) || 0;
    const price    = parseFloat(l.unit_price) || 0;
    const discPct  = parseFloat(l.discount_percent) || 0;
    const gross    = qty * price;
    const discountAmt = gross * discPct / 100;
    const subtotal = gross - discountAmt;
    const taxRate  = l.tax_code === 'vat_standard' ? effectiveVatRate : 0;
    const taxAmount = subtotal * taxRate;
    return { gross, discountAmt, subtotal, taxAmount, lineTotal: subtotal + taxAmount };
  });

  const grossSubtotal = lineCalcs.reduce((s, l) => s + l.gross, 0);
  const totalDiscount = lineCalcs.reduce((s, l) => s + l.discountAmt, 0);
  const subtotal  = lineCalcs.reduce((s, l) => s + l.subtotal, 0);
  const vatAmount = lineCalcs.reduce((s, l) => s + l.taxAmount, 0);
  const total     = lineCalcs.reduce((s, l) => s + l.lineTotal, 0);

  const mutation = useMutation({
    mutationFn: async () => {
      if (!form.expense_number) throw new Error('Expense number is required');
      const validLines = form.lines.filter((l) => l.description.trim() && parseFloat(l.unit_price) > 0);
      if (validLines.length === 0) throw new Error('Add at least one line item');
      if (validLines.some((l) => !l.account_id)) throw new Error('Every line needs an expense category');

      // DUPLICATE GUARD. A bill that repeats an earlier one — same supplier,
      // same money, same document date, same goods — is how a reversed
      // purchase silently comes back as a second expense (an earlier bill reversed,
      // then a replacement bill re-entered identically and back-dated to its date).
      // Warn rather than block: two identical loads in a day is a real
      // purchase, so the user decides, but it can no longer happen silently.
      const duplicates = await repos.expense.findPossibleDuplicates(businessId, {
        contactId: form.contact_id || null,
        totalAmount: total,
        expenseDate: form.expense_date,
        lines: validLines.map((l) => ({
          productId: l.product_id || null,
          quantity: parseFloat(l.quantity) || 0,
          unitPrice: parseFloat(l.unit_price) || 0,
        })),
      });
      if (duplicates.length > 0) {
        const described = duplicates
          .map((d) => `${d.expense_number} (${d.status}, ${formatMwkDetailed(Number(d.total_amount))})`)
          .join(', ');
        const proceed = window.confirm(
          `This looks like a bill you already recorded: ${described}.\n\n` +
          'Same supplier, same total, same date and the same stock lines. ' +
          'If it is the same purchase, cancel and use the existing bill — or enter the ' +
          "supplier's invoice number so the two can be told apart.\n\n" +
          'Record it as a separate purchase anyway?',
        );
        if (!proceed) return;
      }

      const functionalCurrency = currentBusiness?.business?.base_currency || 'MWK';
      const originalCurrency = form.currency || functionalCurrency;
      const manualRate = form.exchange_rate ? parseFloat(form.exchange_rate) : null;
      const rate = await resolveTransactionRate({
        businessId,
        originalCurrency,
        functionalCurrency,
        date: form.expense_date,
        manualRate,
      });
      const functionalTotal = total * rate.rate;

      // PERPETUAL INVENTORY: resolve every line's GL account ONCE, up front.
      // Inventory-tracked products redirect to the inventory asset account
      // (capitalise), everything else keeps its previous COGS/category
      // behaviour. Resolved here rather than inline in both the line map and
      // the allocation map below so the expense_lines and the journal entry
      // can never disagree about which account a line hit.
      const resolvedLineAccountIds = await Promise.all(
        validLines.map((l) => {
          const product = l.product_id ? products.find((p) => p.id === l.product_id) : undefined;
          return resolveExpenseLineAccountId(businessId, product ?? null, l.account_id);
        }),
      );

      const { expense: created } = await repos.expense.createWithLines(
        {
          business_id:    businessId,
          expense_number: form.expense_number,
          expense_type:   'bill',
          // A bill is a liability from the moment it is recorded: the journal
          // entry (DR Inventory/expense, CR Trade Creditors) posts immediately.
          // Saving it as `draft` hid it from the payables summary, so a
          // MK 4,000,000 supplier bill moved the ledger and showed nowhere.
          status:         'approved',
          contact_id:     form.contact_id || null,
          expense_date:   form.expense_date,
          due_date:       form.due_date || null,
          currency:       originalCurrency,
          exchange_rate:  rate.rate,
          original_currency: originalCurrency,
          original_amount:   total,
          functional_currency: functionalCurrency,
          functional_amount: functionalTotal,
          rate_date:      rate.rateDate,
          rate_is_stale:  rate.isStale,
          subtotal,
          discount_amount: totalDiscount,
          discount_percent: grossSubtotal > 0 ? (totalDiscount / grossSubtotal) * 100 : 0,
          vat_amount:     vatAmount,
          wht_amount:     0,
          total_amount:   total,
          amount_paid:    0,
          // The supplier's own invoice reference, stored on the existing
          // expenses.reference column that construction procurement registers.
          reference:      form.reference.trim() || null,
          notes:          form.notes || null,
          branch_id:      form.branch_id || null,  // NEW: cost centre
          department_id:  form.department_id || null,  // NEW: cost centre
          created_by:     null,
        } as InsertDto<'expenses'>,
        validLines.map((l, idx) => {
          const qty      = parseFloat(l.quantity) || 1;
          const price    = parseFloat(l.unit_price) || 0;
          const discPct  = parseFloat(l.discount_percent) || 0;
          const gross    = qty * price;
          const discountAmt = gross * discPct / 100;
          const lineSub  = gross - discountAmt;
          const taxRate  = l.tax_code === 'vat_standard' ? effectiveVatRate : 0;
          const taxAmt   = lineSub * taxRate;
          return {
            line_number: idx + 1,
            description: l.description,
            quantity:    qty,
            unit_price:  price,
            discount_percent: discPct,
            discount_amount: discountAmt,
            tax_code:    l.tax_code,
            tax_rate:    taxRate,
            tax_amount:  taxAmt,
            line_total:  lineSub + taxAmt,
            account_id:  resolvedLineAccountIds[idx],  // inventory asset for tracked stock, else COGS/category
            product_id:  l.product_id || null,   // NEW
          } as Omit<InsertDto<'expense_lines'>, 'expense_id' | 'business_id'>;
        }),
      );

      // createWithLines returns the inserted row; no need to refetch the
      // whole expense list to find it.
      if (!created) return;

      try {
        // Group allocations by effective account — reusing the SAME resolved
        // ids the expense lines were written with, so the ledger and the
        // source document always agree.
        const allocationMap = new Map<string, number>();
        validLines.forEach((l, idx) => {
          const qty    = parseFloat(l.quantity) || 1;
          const price  = parseFloat(l.unit_price) || 0;
          const discPct  = parseFloat(l.discount_percent) || 0;
          const net    = qty * price * (1 - discPct / 100);
          const acctId = resolvedLineAccountIds[idx];
          allocationMap.set(acctId, (allocationMap.get(acctId) ?? 0) + net);
        });
        const allocations: ExpenseAccountAllocation[] = Array.from(allocationMap.entries())
          .map(([accountId, amount]) => ({ accountId, amount }));

        // createExpenseJournalEntry already links journal_entry_id on the
        // expense row — no duplicate update needed here.
        await createExpenseJournalEntry(
          businessId,
          created,
          allocations,
          vatAmount,
          form.branch_id || null,
          form.department_id || null,
        );

        // Add stock for every line that has a product selected — UNLESS this bill
        // is declared a construction procurement bill, in which case the approved
        // goods-receipt command is the only receipt. Posting here as well would
        // create a second receipt for the same bill, and the construction matcher
        // refuses a bill that has already moved stock (bill-already-inventoried).
        if (!form.construction_bill) {
          await addStockForBranchPurchase(
            businessId,
            form.branch_id || null,
            validLines
              .filter((l) => l.product_id)
              .map((l) => ({
                productId: l.product_id,
                quantity: parseFloat(l.quantity) || 0,
                unitCost: parseFloat(l.unit_price) || 0,
              })),
            created.id,
            form.expense_number,
            null,
          );
        }
      } catch (err) {
        log.error('Journal entry failed', err as Error, { expenseNumber: form.expense_number });
        throw new Error(
          `Expense saved, but posting to the ledger failed: ${(err as Error).message}. ` +
          `It will show as "Needs Posting" — you can retry from the expense list.`,
          { cause: err },
        );
      }

      // Part payment at the point of recording. Nothing is written when the
      // bill is unpaid in full — that is the common credit-purchase case, and
      // the bill simply stays an outstanding payable.
      const paidNow = parseFloat(form.amount_paid_now) || 0;
      if (paidNow > 0) {
        if (paidNow > total + 0.01) {
          throw new Error(
            `The amount paid now (${formatMwkDetailed(paidNow)}) cannot exceed the bill total ` +
            `(${formatMwkDetailed(total)}). The bill is saved; correct the payment from the expense list.`,
          );
        }
        try {
          await repos.expense.recordPaymentForBill(
            {
              business_id:      businessId,
              expense_id:       created.id,
              payment_date:     form.expense_date,
              amount:           paidNow,
              currency:         originalCurrency,
              exchange_rate:    rate.rate,
              original_currency: originalCurrency,
              original_amount:  paidNow,
              functional_currency: functionalCurrency,
              functional_amount: paidNow * rate.rate,
              rate_date:        rate.rateDate,
              rate_is_stale:    rate.isStale,
              payment_method:   'bank_transfer',
              reference:        form.reference.trim() || null,
              bank_account_id:  null,
              notes:            `Paid at bill entry — ${form.expense_number}`,
              created_by:       null,
            } as InsertDto<'expense_payments'>,
          );
        } catch (err) {
          log.error('Bill part payment failed', err as Error, { expenseNumber: form.expense_number });
          throw new Error(
            `Bill ${form.expense_number} was saved, but recording the payment against it failed: ` +
            `${(err as Error).message}. Use the Balance column in the expense list to record it.`,
            { cause: err },
          );
        }
      }
    },
    onSuccess: () => {
      const paidNow = parseFloat(form.amount_paid_now) || 0;
      setAlert({
        type: 'success',
        message: paidNow > 0
          ? `Bill created. ${formatMwkDetailed(paidNow)} paid, ${formatMwkDetailed(Math.max(0, total - paidNow))} left outstanding.`
          : `Bill created with ${formatMwkDetailed(total)} outstanding. Record payments from the expense list.`,
      });
      queryClient.invalidateQueries({ queryKey: ['expenses'] });
      setTimeout(() => { setAlert(null); onSuccess(); }, 1500);
    },
    onError: (err: Error) => {
      setAlert({ type: 'error', message: err.message });
      queryClient.invalidateQueries({ queryKey: ['expenses'] });
    },
  });

  return (
    <div className="mx-auto max-w-3xl">
      <div className="ledgr-entry-form ledgr-entry-form--builder rounded-2xl border border-gray-200 bg-white p-6 shadow-sm">
        <div className="mb-5 flex items-center gap-2">
          <Receipt className="h-5 w-5 text-brand-500" />
          <h2 className="text-base font-semibold text-gray-900">New Expense / Supplier Bill</h2>
        </div>

        {alert && <Alert type={alert.type} message={alert.message} />}

        <div className="space-y-5">
          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
            <div>
              <label className="mb-1 block text-sm font-medium text-gray-700">Supplier (optional)</label>
              <select value={form.contact_id} onChange={(e) => setField('contact_id', e.target.value)}
                className="w-full rounded-lg border border-gray-300 px-3 py-2 text-sm focus:border-brand-500 focus:outline-none focus:ring-1 focus:ring-brand-500">
                <option value="">Select supplier…</option>
                {suppliers.map((s: { id: string; name: string }) => (
                  <option key={s.id} value={s.id}>{s.name}</option>
                ))}
              </select>
            </div>
            <div>
              <label className="mb-1 block text-sm font-medium text-gray-700">Expense Number</label>
              <input type="text" value={form.expense_number} onChange={(e) => setField('expense_number', e.target.value)}
                className="w-full rounded-lg border border-gray-300 px-3 py-2 text-sm focus:border-brand-500 focus:outline-none focus:ring-1 focus:ring-brand-500" />
            </div>
          </div>

          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
            <div>
              <label className="mb-1 block text-sm font-medium text-gray-700">Supplier invoice reference</label>
              <input type="text" value={form.reference} onChange={(e) => setField('reference', e.target.value)}
                placeholder="The reference printed on the supplier's own invoice"
                className="w-full rounded-lg border border-gray-300 px-3 py-2 text-sm focus:border-brand-500 focus:outline-none focus:ring-1 focus:ring-brand-500" />
              <p className="mt-1 text-xs text-gray-500">
                Recorded as the supplier's reference for this bill (Ledgr's Expense Number stays internal). A duplicate
                reference for the same supplier is refused by construction procurement; it needs an evidenced exception.
              </p>
            </div>
            <div className="flex items-start gap-2 rounded-lg bg-gray-50 p-3">
              <input type="checkbox" id="construction_bill" checked={form.construction_bill}
                onChange={(e) => setFlag('construction_bill', e.target.checked)}
                className="mt-0.5 h-4 w-4 rounded border-gray-300 text-brand-600 focus:ring-brand-500" />
              <label htmlFor="construction_bill" className="text-xs text-gray-700">
                <span className="block text-sm font-medium text-gray-700">Construction procurement bill</span>
                Do not post stock from this bill. Stock is posted only by an approved construction goods-receipt
                command, so the bill can be matched to its receipts without a second receipt.
              </label>
            </div>
          </div>

          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
            <div>
              <label className="mb-1 block text-sm font-medium text-gray-700">Expense Date</label>
              <input type="date" value={form.expense_date} onChange={(e) => setField('expense_date', e.target.value)}
                className="w-full rounded-lg border border-gray-300 px-3 py-2 text-sm focus:border-brand-500 focus:outline-none focus:ring-1 focus:ring-brand-500" />
            </div>
            <div>
              <label className="mb-1 block text-sm font-medium text-gray-700">Due Date (optional)</label>
              <input type="date" value={form.due_date} onChange={(e) => setField('due_date', e.target.value)}
                className="w-full rounded-lg border border-gray-300 px-3 py-2 text-sm focus:border-brand-500 focus:outline-none focus:ring-1 focus:ring-brand-500" />
            </div>
          </div>

          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
            <div>
              <label className="mb-1 block text-sm font-medium text-gray-700">Expense Currency</label>
              <CurrencySelector
                value={form.currency || currentBusiness?.business?.base_currency || 'MWK'}
                onChange={(c) => setField('currency', c)}
              />
            </div>
            {(form.currency || currentBusiness?.business?.base_currency || 'MWK') !== (currentBusiness?.business?.base_currency || 'MWK') && (
              <div>
                <label className="mb-1 block text-sm font-medium text-gray-700">
                  Exchange rate ({form.currency} → {currentBusiness?.business?.base_currency || 'MWK'})
                </label>
                <input
                  type="number"
                  min="0"
                  step="0.000001"
                  value={form.exchange_rate}
                  onChange={(e) => setField('exchange_rate', e.target.value)}
                  placeholder={`1 ${form.currency} = ? ${currentBusiness?.business?.base_currency || 'MWK'}`}
                  className="w-full rounded-lg border border-gray-300 px-3 py-2 text-sm focus:border-brand-500 focus:outline-none focus:ring-1 focus:ring-brand-500"
                />
              </div>
            )}
          </div>

          {/* NEW: Cost centre selector at bill header level */}
          <BranchSelect
            value={form.branch_id}
            onChange={(v) => setField('branch_id', v)}
            branches={branches}
          />

          {/* NEW: Department selector at bill header level */}
          <DepartmentSelect
            value={form.department_id}
            onChange={(v) => setField('department_id', v)}
            departments={departments}
          />

          <div>
            <div className="mb-2 flex items-center justify-between">
              <label className="text-sm font-medium text-gray-700">Line Items</label>
              <button onClick={addLine} className="flex items-center gap-1 text-xs font-medium text-brand-600 hover:text-brand-700">
                <Plus className="h-3.5 w-3.5" /> Add Line
              </button>
            </div>
            <div className="overflow-x-auto rounded-lg border border-gray-200">
              <table className="w-full min-w-[980px] text-sm">
                <thead className="sticky top-0 z-10 bg-gray-50 text-xs font-medium uppercase tracking-wide text-gray-500">
                  <tr>
                    <th scope="col" className="px-3 py-2 text-left">
                      Item <span className="font-normal normal-case tracking-normal text-gray-400">(materials, goods, services)</span>
                    </th>
                    <th scope="col" className="px-3 py-2 text-left">Description</th>
                    <th scope="col" className="w-40 px-3 py-2 text-left">Category</th>
                    <th scope="col" className="w-16 px-3 py-2 text-right">Qty</th>
                    <th scope="col" className="w-24 px-3 py-2 text-right">Unit Price</th>
                    <th scope="col" className="w-20 px-3 py-2 text-right">Disc %</th>
                    <th scope="col" className="w-28 px-3 py-2 text-center">Tax</th>
                    <th scope="col" className="w-32 px-3 py-2 text-right">Total</th>
                    <th scope="col" className="w-8" />
                  </tr>
                </thead>
                <tbody className="divide-y divide-gray-100">
                  {form.lines.map((line, idx) => (
                    <tr key={idx}>
                      {/* NEW: per-line product picker */}
                      <td className="px-3 py-2 min-w-[150px]">
                        <ProductSelect
                          value={line.product_id}
                          onChange={(v) => setLine(idx, 'product_id', v)}
                          products={products}
                          placeholder="Select item…"
                          searchPlaceholder="Search item…"
                          ariaLabel={`Line ${idx + 1} item`}
                          className="w-full rounded bg-transparent px-1 py-0.5 text-sm focus:outline-none focus:ring-1 focus:ring-brand-500"
                        />
                      </td>
                      <td className="px-3 py-2">
                        <input type="text" placeholder="Description" value={line.description}
                          onChange={(e) => setLine(idx, 'description', e.target.value)}
                          className="w-full rounded bg-transparent px-1 py-0.5 text-sm focus:outline-none focus:ring-1 focus:ring-brand-500" />
                      </td>
                      <td className="px-3 py-2">
                        <AccountSelect
                          value={line.account_id}
                          onChange={(v) => setLine(idx, 'account_id', v)}
                          accounts={accounts}
                          placeholder="Category…"
                          className="w-full rounded bg-transparent px-1 py-0.5 text-sm focus:outline-none focus:ring-1 focus:ring-brand-500"
                        />
                      </td>
                      <td className="px-3 py-2">
                        <input type="number" min="1" value={line.quantity}
                          onChange={(e) => setLine(idx, 'quantity', e.target.value)}
                          className="w-full rounded bg-transparent px-1 py-0.5 text-right text-sm focus:outline-none focus:ring-1 focus:ring-brand-500" />
                      </td>
                      <td className="px-3 py-2">
                        <input type="number" min="0" step="0.01" placeholder="0.00" value={line.unit_price}
                          onChange={(e) => setLine(idx, 'unit_price', e.target.value)}
                          className="w-full rounded bg-transparent px-1 py-0.5 text-right text-sm focus:outline-none focus:ring-1 focus:ring-brand-500" />
                      </td>
                      <td className="px-3 py-2"><input aria-label="Line discount percentage" type="number" min="0" max="100" value={line.discount_percent} onChange={(e) => setLine(idx, 'discount_percent', e.target.value)} className="w-full rounded bg-transparent px-1 py-0.5 text-right text-sm focus:outline-none focus:ring-1 focus:ring-brand-500" /></td>
                      <td className="px-3 py-2">
                        <select value={line.tax_code} onChange={(e) => setLine(idx, 'tax_code', e.target.value)}
                          className="w-full rounded bg-transparent px-1 py-0.5 text-sm focus:outline-none focus:ring-1 focus:ring-brand-500">
                          {TAX_OPTIONS.map((t) => (
                            <option key={t.value} value={t.value}>
                              {t.value === 'vat_standard'
                                ? `VAT ${(effectiveVatRate * 100).toFixed(1).replace(/\.0$/, '')}%`
                                : t.label}
                            </option>
                          ))}
                        </select>
                      </td>
                      <td className="px-3 py-2 text-right text-sm font-medium">{formatMwkDetailed(lineCalcs[idx]?.lineTotal ?? 0)}</td>
                      <td className="px-2 py-2">
                        {form.lines.length > 1 && (
                          <button onClick={() => removeLine(idx)} className="text-gray-400 transition-colors hover:text-red-500">
                            <Trash2 className="h-4 w-4" />
                          </button>
                        )}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>

          <div className="flex justify-end">
            <div className="w-64 space-y-1.5 text-sm">
              {totalDiscount > 0.005 ? (
                <>
                  <div className="flex justify-between text-gray-600"><span>Gross Subtotal</span><span>{formatMwkDetailed(grossSubtotal)}</span></div>
                  <div className="flex justify-between text-emerald-700"><span>Less: Purchase Discount</span><span>- {formatMwkDetailed(totalDiscount)}</span></div>
                  <div className="flex justify-between font-medium text-gray-900"><span>Net Subtotal</span><span>{formatMwkDetailed(subtotal)}</span></div>
                </>
              ) : (
                <div className="flex justify-between text-gray-600"><span>Subtotal</span><span>{formatMwkDetailed(subtotal)}</span></div>
              )}
              <div className="flex justify-between text-gray-600"><span>VAT ({VAT_STANDARD_RATE_PERCENT}%)</span><span>{formatMwkDetailed(vatAmount)}</span></div>
              <div className="flex justify-between border-t border-gray-200 pt-1.5 font-semibold text-gray-900"><span>Total</span><span>{formatMwkDetailed(total)}</span></div>
            </div>
          </div>

          <div className="rounded-xl border border-gray-200 bg-gray-50 p-3">
            <label className="mb-1 block text-sm font-medium text-gray-700">
              Paid to supplier now (optional)
            </label>
            <input
              type="number"
              min="0"
              step="0.01"
              max={total}
              value={form.amount_paid_now}
              onChange={(e) => setField('amount_paid_now', e.target.value)}
              className="w-full rounded-lg border border-gray-300 px-3 py-2 text-sm focus:border-brand-500 focus:outline-none focus:ring-1 focus:ring-brand-500 sm:w-48"
            />
            <p className="mt-1 text-xs text-gray-500">
              Leave at 0 for a bill on credit — the full amount stays outstanding and shows as a
              payable. Enter a smaller figure to record a part payment now; DR Trade Creditors /
              CR Cash is posted for exactly that amount.
            </p>
            {(parseFloat(form.amount_paid_now) || 0) > 0 && (
              <p className="mt-1 text-xs font-medium text-gray-700">
                {formatMwkDetailed(Math.max(0, total - (parseFloat(form.amount_paid_now) || 0)))} will remain outstanding.
              </p>
            )}
          </div>

          <div>
            <label className="mb-1 block text-sm font-medium text-gray-700">Notes (optional)</label>
            <textarea rows={2} value={form.notes} onChange={(e) => setField('notes', e.target.value)}
              className="w-full rounded-lg border border-gray-300 px-3 py-2 text-sm focus:border-brand-500 focus:outline-none focus:ring-1 focus:ring-brand-500" />
          </div>

          <div className="flex justify-end">
            <button onClick={() => mutation.mutate()} disabled={mutation.isPending}
              className="rounded-lg bg-brand-500 px-5 py-2.5 text-sm font-semibold text-white hover:bg-brand-600 disabled:opacity-60 transition-colors">
              {mutation.isPending ? 'Saving…' : 'Create Expense'}
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}

// ── Retry posting ─────────────────────────────────────────────────────────────

function useRetryPosting(businessId: string) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: async (expense: Row<'expenses'>) => {
      const { data: lines, error } = await repos.expense.db
        .from('expense_lines')
        .select('*')
        .eq('expense_id', expense.id);
      if (error) throw new Error(error.message);
      if (!lines || lines.length === 0) throw new Error('No line items found for this expense.');
      if (lines.some((l: Row<'expense_lines'>) => !l.account_id)) {
        throw new Error('This expense has line(s) with no category — edit it before retrying.');
      }
      const allocationMap = new Map<string, number>();
      for (const l of lines as Row<'expense_lines'>[]) {
        const acctId = l.account_id!;
        const gross = Number(l.unit_price) * Number(l.quantity);
        const discPct = Number((l as unknown as { discount_percent?: number }).discount_percent ?? 0);
        const net = gross * (1 - discPct / 100);
        allocationMap.set(acctId, (allocationMap.get(acctId) ?? 0) + net);
      }
      const allocations: ExpenseAccountAllocation[] = Array.from(allocationMap.entries())
        .map(([accountId, amount]) => ({ accountId, amount }));

      const journalEntryId = await createExpenseJournalEntry(
        businessId,
        expense,
        allocations,
        Number(expense.vat_amount),
        expense.branch_id ?? null,
        expense.department_id ?? null,
      );
      await repos.expense.update(expense.id, { journal_entry_id: journalEntryId });
    },
    onSuccess: () => queryClient.invalidateQueries({ queryKey: ['expenses'] }),
  });
}

// ── Expense List ──────────────────────────────────────────────────────────────

/**
 * A bill that still owes money and can therefore take a payment.
 *
 * `amount_paid` is the source of truth, not the status: the server command
 * updates the amount first, so a bill is only offered as payable while a
 * balance genuinely remains. `void` is excluded because the payment command
 * refuses it.
 */
function outstandingOnBill(expense: Row<'expenses'>): number {
  if (expense.status === 'void') return 0;
  return Math.max(0, Number(expense.total_amount) - Number(expense.amount_paid ?? 0));
}

/**
 * Whether the Void button is offered for this row.
 *
 * This is a DISPLAY filter only. The decision that matters is taken server-side
 * in supplier_bill_void_eligibility, and the dialog renders whatever it says —
 * including a refusal for a row that looked voidable here. Keeping the two
 * apart means a change to the authority rule cannot be silently bypassed by a
 * stale client.
 *
 * It is deliberately NOT gated on `amount_paid`: a Quick Expense bill is paid
 * with no expense_payments row, and an earlier version of this predicate hid
 * the button on any amount paid. That is the same defect that removed the Void
 * button from every Quick Income invoice, and it would have shipped here too.
 * Whether a paid bill can actually be voided is the server's answer, not a
 * client-side guess.
 */
function canVoidBill(exp: Row<'expenses'>, role: string | null | undefined): boolean {
  if (!roleMayVoidBills(role)) return false;
  // Must match what void_supplier_bill accepts: a supplier bill, or a Quick
  // Expense receipt. Offering the control on any other expense type would
  // produce a dialog whose only outcome is not_a_bill.
  if (exp.expense_type !== 'bill' && exp.expense_type !== 'receipt') return false;
  if (exp.status === 'void') return false;
  return true;
}

/** Roles the bill void command itself accepts. Kept in step with the SQL gate. */
const VOID_BILL_ROLES = ['owner', 'admin', 'accountant'] as const;

function roleMayVoidBills(role: string | null | undefined): boolean {
  if (!role) return false;
  return (VOID_BILL_ROLES as readonly string[]).includes(role);
}

function ExpenseList({ businessId, role }: { businessId: string; role: string | null | undefined }) {
  const queryClient = useQueryClient();
  const isMobile = useIsMobile();
  const { thClass, tdClass } = useDensity();

  const {
    rows: expenses,
    sentinelRef,
    isLoading,
    isFetchingNextPage,
    hasNextPage,
    isError,
    error,
  } = useInfiniteKeysetList({
    queryKey: ['expenses', businessId],
    businessId,
    pageSize: 50,
    fetcher: (bid, opts) => repos.expense.listPage(bid, opts),
  });

  const retry = useRetryPosting(businessId);
  const [retryingId, setRetryingId] = useState<string | null>(null);
  // The bill currently being paid. recordPayment has always existed
  // server-side; this is the screen that finally calls it.
  const [payingBill, setPayingBill] = useState<Row<'expenses'> | null>(null);
  const [voidingBill, setVoidingBill] = useState<Row<'expenses'> | null>(null);

  // Pull-to-refresh resets the infinite query back to page 1 and re-fetches.
  const onRefresh = useCallback(async () => {
    await queryClient.resetQueries({ queryKey: ['expenses', businessId] });
  }, [queryClient, businessId]);

  const { containerRef, pullDistance, isRefreshing, progress } = usePullToRefresh({ onRefresh, disabled: !isMobile });

  if (isLoading) return <div className="space-y-3">{[...Array(5)].map((_, i) => <div key={i} className="h-16 animate-pulse rounded-xl bg-gray-100" />)}</div>;
  if (isError) return (
    <div className="flex items-center gap-2 rounded-xl bg-red-50 px-4 py-3 text-sm text-red-700">
      <AlertCircle className="h-4 w-4 shrink-0" />Failed to load expenses{(error as Error)?.message ? `: ${(error as Error).message}` : '.'}
    </div>
  );
  if (expenses.length === 0) return (
    <EmptyState
      title="No expenses yet"
      description="Record your first expense. Swipe actions will appear here on mobile."
      actionLabel="Record Expense"
      onAction={() => (window.location.href = '/expenses?action=record')}
      variant="finance"
    />
  );

  return (
    <div ref={containerRef}>
      <PullToRefreshIndicator pullDistance={pullDistance} isRefreshing={isRefreshing} progress={progress} />
      {isMobile ? (
        <div className="space-y-3">
          {expenses.map((exp) => {
            const needsPosting = !exp.journal_entry_id;
            return (
              <SwipeableRow
                key={exp.id}
                actions={[
                  { label: 'View', icon: Eye, color: 'bg-gray-700', action: () => {} },
                  ...(outstandingOnBill(exp) > 0.01
                    ? [{ label: 'Pay', icon: CreditCard, color: 'bg-brand-500', action: () => setPayingBill(exp) }]
                    : []),
                  { label: needsPosting ? 'Retry' : 'Posted', icon: needsPosting ? RefreshCw : CheckCircle, color: needsPosting ? 'bg-amber-500' : 'bg-brand-500', action: () => { if (needsPosting) { setRetryingId(exp.id); retry.mutate(exp, { onSettled: () => setRetryingId(null) }); } } },
                  // The swipe action only OPENS the reason dialog. It never voids
                  // directly: voiding takes a reason, a category and a posting
                  // date, and a one-tap irreversible financial reversal from a
                  // gesture is not something the swipe affordance should be able
                  // to do. Same contract as the invoice list.
                  ...(canVoidBill(exp, role)
                    ? [{ label: 'Void', icon: Ban, color: 'bg-red-600', action: () => setVoidingBill(exp) }]
                    : []),
                ]}
              >
                <div className="rounded-2xl border border-gray-200 bg-white p-4 shadow-sm">
                  <div className="flex items-center justify-between">
                    <p className="text-sm font-semibold text-brand-700">{exp.expense_number}</p>
                    <StatusBadge status={exp.status} />
                  </div>
                  <p className="mt-1 text-sm font-medium text-gray-900 truncate">{exp.notes || exp.reference || '—'}</p>
                  <div className="mt-2 flex items-center justify-between">
                    <p className="text-xs text-gray-500">{exp.expense_date}</p>
                    <p className="text-sm font-bold text-gray-900">{formatMwkDetailed(exp.total_amount)}</p>
                  </div>
                  <div className="mt-1 flex flex-wrap items-center gap-1.5">
                    {needsPosting ? (
                      <span className="inline-flex items-center gap-1 rounded-full bg-amber-50 px-2 py-0.5 text-[10px] font-medium text-amber-700">Needs Posting</span>
                    ) : (
                      <span className="inline-flex items-center gap-1 rounded-full bg-emerald-50 px-2 py-0.5 text-[10px] font-medium text-brand-600">Posted</span>
                    )}
                    {outstandingOnBill(exp) > 0.01 && (
                      <span className="inline-flex items-center gap-1 rounded-full bg-amber-50 px-2 py-0.5 text-[10px] font-medium text-amber-700">
                        {formatMwkDetailed(outstandingOnBill(exp))} due
                      </span>
                    )}
                  </div>
                </div>
              </SwipeableRow>
            );
          })}
        </div>
      ) : (
        <div className="ledgr-accounting-table overflow-hidden rounded-2xl border border-gray-200 bg-white shadow-sm">
          <div className="overflow-x-auto max-h-[65vh] overflow-y-auto">
            <table className="w-full text-sm">
              <thead className="sticky top-0 z-10 bg-gray-50 text-xs font-medium uppercase tracking-wide text-gray-500">
                <tr>
                  <th scope="col" className={`${thClass} text-left`}>Expense #</th>
                  <th scope="col" className={`hidden sm:table-cell ${thClass} text-left`}>Date</th>
                  <th scope="col" className={`${thClass} text-left`}>Description</th>
                  <th scope="col" className={`${thClass} text-right`}>Amount</th>
                  <th scope="col" className={`hidden sm:table-cell ${thClass} text-right`}>Paid</th>
                  <th scope="col" className={`hidden sm:table-cell ${thClass} text-center`}>Status</th>
                  <th scope="col" className={`hidden md:table-cell ${thClass} text-right`}>Balance</th>
                  <th scope="col" className={`${thClass} text-center`}>Posting</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-gray-100">
                {expenses.map((exp: Row<'expenses'>) => {
                  const needsPosting = !exp.journal_entry_id;
                  return (
                    <tr key={exp.id} className="hover:bg-gray-50 transition-colors">
                      <td className={`${tdClass} font-medium text-brand-700`}>{exp.expense_number}</td>
                      <td className={`hidden sm:table-cell ${tdClass} text-gray-500`}>{exp.expense_date}</td>
                      <td className={`${tdClass} font-medium text-gray-900 truncate max-w-[200px]`}>{exp.notes || exp.reference || '—'}</td>
                      <td className={`${tdClass} text-right font-medium`}>{formatMwkDetailed(exp.total_amount)}</td>
                      <td className={`hidden sm:table-cell ${tdClass} text-right text-gray-500`}>{formatMwkDetailed(exp.amount_paid)}</td>
                      <td className={`hidden sm:table-cell ${tdClass} text-center`}><StatusBadge status={exp.status} /></td>
                      <td className={`hidden md:table-cell ${tdClass} text-right`}>
                        {outstandingOnBill(exp) > 0.01 ? (
                          <button
                            onClick={() => setPayingBill(exp)}
                            className="inline-flex items-center gap-1 rounded-full bg-brand-50 px-2 py-0.5 text-xs font-semibold text-brand-700 hover:bg-brand-100"
                            title={`Record a payment against ${exp.expense_number}`}
                          >
                            <CreditCard className="h-3 w-3" />
                            {formatMwkDetailed(outstandingOnBill(exp))}
                          </button>
                        ) : (
                          <span className="text-xs text-gray-400">—</span>
                        )}
                      </td>
                      <td className={`${tdClass} text-center`}>
                        <div className="flex items-center justify-center gap-1">
                        {needsPosting ? (
                          <button
                            onClick={() => { setRetryingId(exp.id); retry.mutate(exp, { onSettled: () => setRetryingId(null) }); }}
                            disabled={retry.isPending && retryingId === exp.id}
                            className="inline-flex items-center gap-1 rounded-full bg-amber-50 px-2 py-0.5 text-xs font-medium text-amber-700 hover:bg-amber-100 disabled:opacity-60"
                          >
                            <RefreshCw className={`h-3 w-3 ${retry.isPending && retryingId === exp.id ? 'animate-spin' : ''}`} />
                            Needs Posting
                          </button>
                        ) : (
                          <span className="inline-flex items-center gap-1 rounded-full bg-emerald-50 px-2 py-0.5 text-xs font-medium text-brand-600">
                            <CheckCircle className="h-3 w-3" /> Posted
                          </span>
                        )}
                        {canVoidBill(exp, role) && (
                          <button
                            onClick={() => setVoidingBill(exp)}
                            className="inline-flex items-center gap-1 rounded-full bg-red-50 px-2 py-0.5 text-xs font-medium text-red-700 hover:bg-red-100"
                            title={`Void ${exp.expense_number}`}
                          >
                            <Ban className="h-3 w-3" />
                            Void
                          </button>
                        )}
                        </div>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
          {retry.isError && (
            <div className="border-t border-red-100 bg-red-50 px-4 py-2.5 text-xs text-red-700">Retry failed: {(retry.error as Error).message}</div>
          )}
        </div>
      )}

      {voidingBill && (
        <VoidSupplierBillModal
          open
          expenseId={voidingBill.id}
          expenseNumber={voidingBill.expense_number}
          expenseType={voidingBill.expense_type ?? 'bill'}
          onClose={() => setVoidingBill(null)}
          onVoided={() => {
            // The command reverses stock as well as the ledger, so inventory
            // keys are invalidated too, not just the expense list.
            invalidateAfterExpense(queryClient, { touchedInventory: true });
            setVoidingBill(null);
          }}
        />
      )}

      {payingBill && (
        <RecordBillPaymentModal
          bill={payingBill}
          businessId={businessId}
          onClose={() => setPayingBill(null)}
          onSuccess={() => setPayingBill(null)}
        />
      )}

      {/* ── Infinite scroll sentinel & status ─────────────────────── */}
      <div ref={sentinelRef} className="flex items-center justify-center py-6 text-xs text-gray-500" aria-live="polite">
        {isFetchingNextPage && (
          <span className="inline-flex items-center gap-2">
            <RefreshCw className="h-3 w-3 animate-spin" /> Loading more…
          </span>
        )}
        {!isFetchingNextPage && !hasNextPage && expenses.length > 0 && (
          <span className="text-gray-400">You've reached the end.</span>
        )}
      </div>
    </div>
  );
}



// ── Page ──────────────────────────────────────────────────────────────────────

export function ExpensesPage() {
  const [searchParams]  = useSearchParams();
  const currentBusiness = useAppStore((s) => s.currentBusiness);
  const businessId      = currentBusiness?.business?.id;

  const initialTab = (
    searchParams.get('action') === 'record'  ? 'quick'   :
    searchParams.get('action') === 'expense' ? 'expense' : 'list'
  ) as Tab;

  const [tab, setTab] = useState<Tab>(initialTab);

  const { data: expenses = [] } = useQuery({
    queryKey: ['expenses', businessId],
    queryFn: () => repos.expense.findByBusiness(businessId!),
    enabled: Boolean(businessId),
  });

  const hasExpenses = expenses.length > 0;

  if (!businessId) return (
    <div className="flex min-h-[60vh] items-center justify-center">
      <p className="text-sm text-gray-500">No business selected.</p>
    </div>
  );

  return (
    <div className="ledgr-accounting-page">
      <PageHeader
        title="Expenses"
        description={<>Track and manage expenses for {currentBusiness.business.name}</>}
        actions={<>
          <ImportTemplateMenu entityTypes={['bills']} />
          <button onClick={() => setTab('quick')}
            className="flex items-center gap-2 rounded-lg border border-gray-200 bg-white px-3 py-2 text-sm font-medium text-gray-700 hover:bg-gray-50 transition-colors">
            <Zap className="h-4 w-4 text-brand-500" />Quick Entry
          </button>
          <button onClick={() => setTab('expense')}
            className="flex items-center gap-2 rounded-lg bg-brand-500 px-3 py-2 text-sm font-medium text-white hover:bg-brand-600 transition-colors">
            <Plus className="h-4 w-4" />New Expense
          </button>
        </>}
      />

      {(tab === 'quick' || tab === 'expense') && (
        <div className="ledgr-workflow-tabs mb-6">
          <div className="flex w-fit gap-1 rounded-xl border border-gray-200 bg-gray-50 p-1">
            <button onClick={() => setTab('quick')}
              className={`flex items-center gap-2 rounded-lg px-4 py-2 text-sm font-medium transition-colors ${tab === 'quick' ? 'bg-white text-brand-700 shadow-sm' : 'text-gray-500 hover:text-gray-700'}`}>
              <Zap className="h-4 w-4" />Quick Entry
            </button>
            <button onClick={() => setTab('expense')}
              className={`flex items-center gap-2 rounded-lg px-4 py-2 text-sm font-medium transition-colors ${tab === 'expense' ? 'bg-white text-brand-700 shadow-sm' : 'text-gray-500 hover:text-gray-700'}`}>
              <Receipt className="h-4 w-4" />Expense Builder
            </button>
            <button onClick={() => setTab('list')}
              className="rounded-lg px-4 py-2 text-sm font-medium text-gray-500 hover:text-gray-700 transition-colors">
              Cancel
            </button>
          </div>
        </div>
      )}

      {tab === 'quick'   && <QuickExpenseTab   businessId={businessId} onSuccess={() => setTab('list')} />}
      {tab === 'expense' && <ExpenseBuilderTab  businessId={businessId} onSuccess={() => setTab('list')} />}
      {tab === 'list'    && (hasExpenses ? <ExpenseList businessId={businessId} role={currentBusiness?.role} /> : <ExpenseEmptyState onRecord={() => setTab('quick')} />)}
    </div>
  );
}
