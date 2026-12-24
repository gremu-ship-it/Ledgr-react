import { useMemo, useRef, useState } from 'react';
import { useDialogFocus } from '@/hooks/useDialogFocus';
import { useSearchParams } from 'react-router';
import { useTranslation } from 'react-i18next';
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import {
  Plus, Trash2, Pencil, AlertCircle, CheckCircle,
  Package, BarChart3, ArrowUpDown, X, Search, Upload, Barcode, AlertTriangle,
} from 'lucide-react';
import { formatMwkDetailed } from '@/lib/formatters';
import { useAppStore } from '@/store/useAppStore';
import { repos } from '@/lib/repositories';
import { getErrorMessage } from '@/lib/errorHandler';
import { ImportTemplateMenu } from '@/components/data/ImportTemplateMenu';
import { CsvImportModal } from '@/components/common/CsvImportModal';
import { BarcodeLabelPrintModal, type BarcodeLabelProduct } from '@/components/inventory/BarcodeLabelPrintModal';
import { importValidatedRows } from '@/services/nativeCsvImportService';
import { downloadTemplate } from '@/services/dataImportService';
import type { Row, InsertDto } from '@/dal/types/database';
import { weightedAverageCost } from '@/services/inventoryValuation';
import { newSaveClientKey } from '@/services/quickSaveService';
import { useIsMobile } from '@/hooks/useIsMobile';
import { useDensity } from '@/hooks/useDensity';
import { usePullToRefresh } from '@/hooks/usePullToRefresh';
import { useCapability } from '@/hooks/useCapability';
import { useInventoryPageLabels } from '@/hooks/useInventoryPageLabels';
import { PullToRefreshIndicator } from '@/components/mobile/PullToRefreshIndicator';
import { SwipeableRow } from '@/components/mobile/SwipeableRow';
import { EmptyState, InventoryEmptyState } from '@/components/ui/EmptyState';
import { PageHeader } from '@/components/ui/PageHeader';
import {
  PRODUCT_TYPE_FILTER_ORDER,
  PRODUCT_TYPE_LABELS,
  canonicaliseProductType,
  productTypeLabel,
  toSelectableProductType,
  type ProductTypeValue,
} from '@/lib/products/productTypes';
import { invalidateProductCaches } from '@/lib/products/productQueryKeys';

// ── Formatters ────────────────────────────────────────────────────────────────


function today(): string {
  return new Date().toISOString().slice(0, 10);
}

// ── Types ─────────────────────────────────────────────────────────────────────

type Tab = 'products' | 'stock' | 'movements';

interface ProductForm {
  name: string;
  sku: string;
  description: string;
  /**
   * Every value the `products_product_type_check` constraint admits, not just
   * `'product' | 'service'`. Typing this narrowly is what let the form silently
   * rewrite a `raw_material` row to `'product'` on save: the `<select>` had no
   * option for the stored value, so the browser fell back to the first one.
   */
  product_type: ProductTypeValue;
  unit_of_measure: string;
  sale_price: string;
  purchase_price: string;
  track_inventory: boolean;
  reorder_level: string;
  reorder_quantity: string;
  // GL account overrides. Empty string = use the chart-of-accounts default
  // (1141 Trading Stock / 5100 Cost of Goods Sold). Previously these columns
  // existed in the database but had no UI, so they were always null and the
  // defaults were the only possible behaviour.
  inventory_account_id: string;
  cogs_account_id: string;
}

interface MovementForm {
  product_id: string;
  location_id: string;
  movement_type: 'adjustment_in' | 'adjustment_out' | 'purchase' | 'opening_balance';
  movement_date: string;
  quantity: string;
  unit_cost: string;
  reference: string;
  notes: string;
}

const EMPTY_PRODUCT: ProductForm = {
  name: '', sku: '', description: '', product_type: 'trading_good',
  unit_of_measure: '', sale_price: '', purchase_price: '',
  track_inventory: false, reorder_level: '', reorder_quantity: '',
  inventory_account_id: '', cogs_account_id: '',
};

const MOVEMENT_TYPES = [
  { value: 'purchase', label: 'Purchase (Stock In)' },
  { value: 'adjustment_in', label: 'Adjustment In' },
  { value: 'adjustment_out', label: 'Adjustment Out' },
  { value: 'opening_balance', label: 'Opening Balance' },
];

// ── Alert ─────────────────────────────────────────────────────────────────────

function Alert({ type, message }: { type: 'success' | 'error'; message: string }) {
  return (
    <div className={`mb-4 flex items-center gap-2 rounded-lg px-4 py-3 text-sm ${
      type === 'success' ? 'bg-brand-50 text-brand-700' : 'bg-red-50 text-red-700'
    }`}>
      {type === 'success' ? <CheckCircle className="h-4 w-4 shrink-0" /> : <AlertCircle className="h-4 w-4 shrink-0" />}
      {message}
    </div>
  );
}

/**
 * Colour per product type.
 *
 * Raw materials and finished goods used to fall into the same blue "Product"
 * pill as trading goods, so the one distinction that matters on this page —
 * what you buy versus what production makes — was invisible.
 */
function productTypeBadgeClass(productType: string | null | undefined): string {
  switch (canonicaliseProductType(productType)) {
    case 'raw_material':
      return 'bg-amber-50 text-amber-700';
    case 'finished_good':
      return 'bg-emerald-50 text-emerald-700';
    case 'wip':
      return 'bg-orange-50 text-orange-700';
    case 'service':
      return 'bg-purple-50 text-purple-700';
    default:
      return 'bg-blue-50 text-blue-700';
  }
}

// ── Product Modal ─────────────────────────────────────────────────────────────

function ProductModal({
  existing, businessId, onClose,
}: {
  existing?: Row<'products'>;
  businessId: string;
  onClose: () => void;
}) {
  const queryClient = useQueryClient();
  const dialogRef = useDialogFocus<HTMLDivElement>(true, onClose);
  const servicesEnabled = useCapability('services', '/products');
  const [form, setForm] = useState<ProductForm>(
    existing ? {
      name: existing.name ?? '',
      sku: existing.sku ?? '',
      description: existing.description ?? '',
      // A genuine raw material / finished good / wip round-trips untouched, so
      // opening the modal cannot reclassify it. Only the legacy aliases collapse
      // — they are exact synonyms of trading_good, and they have no `<option>`
      // of their own, so leaving them literal would make the select show the
      // wrong type while the form still held the old value.
      product_type: toSelectableProductType(existing.product_type),
      unit_of_measure: existing.unit_of_measure ?? '',
      sale_price: String(existing.sale_price ?? ''),
      purchase_price: String(existing.purchase_price ?? ''),
      track_inventory: existing.track_inventory ?? false,
      reorder_level: String(existing.reorder_level ?? ''),
      reorder_quantity: String(existing.reorder_quantity ?? ''),
      inventory_account_id: existing.inventory_account_id ?? '',
      cogs_account_id: existing.cogs_account_id ?? '',
    } : { ...EMPTY_PRODUCT },
  );
  const [alert, setAlert] = useState<{ type: 'success' | 'error'; message: string } | null>(null);

  // Posting accounts available for the GL overrides below. Group/header
  // accounts are excluded — posting to one breaks the roll-up.
  const { data: postingAccounts = [] } = useQuery({
    queryKey: ['posting_accounts', businessId],
    queryFn: () => repos.account.findPostingAccounts(businessId),
    enabled: Boolean(businessId),
    staleTime: 1000 * 60 * 10,
  });

  const inventoryAccountOptions = (postingAccounts as Row<'accounts'>[])
    .filter((a) => a.account_type === 'asset' && a.account_subtype === 'current_asset');
  const cogsAccountOptions = (postingAccounts as Row<'accounts'>[])
    .filter((a) => a.account_type === 'expense');

  function set(field: keyof ProductForm, value: string | boolean) {
    setForm((f) => ({ ...f, [field]: value }));
  }

  const mutation = useMutation({
    mutationFn: async () => {
      if (!form.name.trim()) throw new Error('Product name is required');
      const salePrice = parseFloat(form.sale_price);
      if (isNaN(salePrice) || salePrice < 0) throw new Error('Enter a valid sale price');

      // Persist the canonical type. Legacy aliases (`product`, `goods`,
      // `inventory`) collapse onto `trading_good` here so re-saving an old row
      // upgrades it rather than perpetuating the drift; a genuine raw material
      // or finished good passes through untouched.
      const productType = canonicaliseProductType(form.product_type);

      const payload: InsertDto<'products'> = {
        business_id: businessId,
        name: form.name.trim(),
        sku: form.sku || null,
        description: form.description || null,
        product_type: productType,
        unit_of_measure: form.unit_of_measure || null,
        sale_price: salePrice,
        purchase_price: parseFloat(form.purchase_price) || 0,
        currency: 'MWK',
        sales_tax_code: 'vat_standard',
        purchase_tax_code: 'vat_standard',
        // Only a service is untracked. Raw materials and finished goods are
        // held in stock exactly like trading goods, and gating on the literal
        // 'product' meant a raw material could never be tracked — so its
        // purchase was expensed instead of capitalised.
        track_inventory: form.product_type === 'service' ? false : form.track_inventory,
        reorder_level: form.reorder_level ? parseFloat(form.reorder_level) : null,
        reorder_quantity: form.reorder_quantity ? parseFloat(form.reorder_quantity) : null,
        // null = fall back to the chart-of-accounts defaults (1141 / 5100).
        inventory_account_id: form.inventory_account_id || null,
        cogs_account_id: form.cogs_account_id || null,
        is_active: true,
      };

      if (existing) {
        const { error } = await repos.inventory['client']
          .from('products')
          .update(payload as never)
          .eq('id', existing.id);
        if (error) throw new Error(error.message);
      } else {
        const { error } = await repos.inventory['client']
          .from('products')
          .insert(payload as never);
        if (error) throw new Error(error.message);
      }
    },
    onSuccess: () => {
      // Every catalogue-derived list, not just this page's. A create here used
      // to invalidate only ['products'], leaving the supplier-bill and invoice
      // pickers (['products_all'], ['products_trackable'], the mobile keys)
      // serving a cached list — so a newly added raw material was genuinely
      // absent from the bill's item dropdown until the cache expired.
      invalidateProductCaches(queryClient);
      setAlert({ type: 'success', message: existing ? 'Item updated.' : 'Item added.' });
      // Brief success flash, but close promptly — the save itself is a single
      // insert, so holding the modal for a full second made recording a
      // product feel much slower than it is.
      setTimeout(onClose, 400);
    },
    onError: (err: Error) => setAlert({ type: 'error', message: getErrorMessage(err) }),
  });

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 p-4">
      <div ref={dialogRef} role="dialog" aria-modal="true" aria-label={existing ? "Edit item" : "Add item"} tabIndex={-1} className="max-h-[min(90dvh,56rem)] w-full max-w-xl overflow-hidden rounded-xl border border-gray-200 bg-white shadow-xl dark:border-slate-700 dark:bg-slate-900">
        <div className="flex items-center justify-between border-b border-gray-200 px-6 py-4">
          <h2 className="text-base font-semibold text-gray-900">{existing ? 'Edit Item' : 'Add Item'}</h2>
          <button onClick={onClose} className="text-gray-400 hover:text-gray-600"><X className="h-5 w-5" /></button>
        </div>

        <div className="max-h-[70vh] overflow-y-auto px-6 py-5 space-y-4">
          {alert && <Alert type={alert.type} message={alert.message} />}

          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
            <div className="col-span-2">
              <label className="mb-1 block text-sm font-medium text-gray-700">Name *</label>
              <input type="text" value={form.name} onChange={(e) => set('name', e.target.value)}
                placeholder="e.g. Consulting Package"
                className="w-full rounded-lg border border-gray-300 px-3 py-2 text-sm focus:border-brand-500 focus:outline-none focus:ring-1 focus:ring-brand-500" />
            </div>

            <div>
              <label htmlFor="product_type" className="mb-1 block text-sm font-medium text-gray-700">Type</label>
              <select id="product_type" value={form.product_type}
                onChange={(e) => set('product_type', e.target.value)}
                className="w-full rounded-lg border border-gray-300 px-3 py-2 text-sm focus:border-brand-500 focus:outline-none focus:ring-1 focus:ring-brand-500">
                {/* The four physical types the constraint accepts. 'Trading Good'
                    is what "Physical Product" always meant; raw materials and
                    finished goods are what this screen previously could not
                    create at all, even though the purchasing and manufacturing
                    screens depend on them. */}
                <option value="trading_good">{PRODUCT_TYPE_LABELS.trading_good} — bought and sold as-is</option>
                <option value="raw_material">{PRODUCT_TYPE_LABELS.raw_material} — consumed in production</option>
                <option value="finished_good">{PRODUCT_TYPE_LABELS.finished_good} — produced for sale</option>
                {/* WIP is produced by a production run, never typed in, but an
                    existing row must still round-trip rather than be rewritten. */}
                {form.product_type === 'wip' && (
                  <option value="wip">{PRODUCT_TYPE_LABELS.wip}</option>
                )}
                {(servicesEnabled || form.product_type === 'service') && (
                  <option value="service" disabled={!servicesEnabled}>
                    {servicesEnabled ? 'Service' : 'Service (not enabled)'}
                  </option>
                )}
              </select>
              <p className="mt-1 text-xs text-gray-500">
                Raw materials are what you buy from suppliers; finished goods are what production
                makes from them. Both appear on supplier bills.
              </p>
            </div>

            <div>
              <label className="mb-1 block text-sm font-medium text-gray-700">SKU (optional)</label>
              <input type="text" value={form.sku} onChange={(e) => set('sku', e.target.value)}
                placeholder="e.g. PROD-001"
                className="w-full rounded-lg border border-gray-300 px-3 py-2 text-sm focus:border-brand-500 focus:outline-none focus:ring-1 focus:ring-brand-500" />
            </div>

            <div>
              <label className="mb-1 block text-sm font-medium text-gray-700">Sale Price (MWK) *</label>
              <input type="number" min="0" step="0.01" value={form.sale_price}
                onChange={(e) => set('sale_price', e.target.value)}
                placeholder="0.00"
                className="w-full rounded-lg border border-gray-300 px-3 py-2 text-sm focus:border-brand-500 focus:outline-none focus:ring-1 focus:ring-brand-500" />
            </div>

            <div>
              <label className="mb-1 block text-sm font-medium text-gray-700">Purchase Price (MWK)</label>
              <input type="number" min="0" step="0.01" value={form.purchase_price}
                onChange={(e) => set('purchase_price', e.target.value)}
                placeholder="0.00"
                className="w-full rounded-lg border border-gray-300 px-3 py-2 text-sm focus:border-brand-500 focus:outline-none focus:ring-1 focus:ring-brand-500" />
            </div>

            <div>
              <label className="mb-1 block text-sm font-medium text-gray-700">Unit of Measure</label>
              <input type="text" value={form.unit_of_measure} onChange={(e) => set('unit_of_measure', e.target.value)}
                placeholder="e.g. kg, litre, piece, hour"
                className="w-full rounded-lg border border-gray-300 px-3 py-2 text-sm focus:border-brand-500 focus:outline-none focus:ring-1 focus:ring-brand-500" />
            </div>

            <div className="col-span-2">
              <label className="mb-1 block text-sm font-medium text-gray-700">Description (optional)</label>
              <textarea rows={2} value={form.description} onChange={(e) => set('description', e.target.value)}
                className="w-full rounded-lg border border-gray-300 px-3 py-2 text-sm focus:border-brand-500 focus:outline-none focus:ring-1 focus:ring-brand-500" />
            </div>

            {/* Every physical type is stockable. Gating this on the literal
                'product' value hid the inventory + cost-of-sales accounts for
                raw materials and finished goods, which are the types that most
                need them. */}
            {form.product_type !== 'service' && (
              <>
                <div className="col-span-2 flex items-center gap-2">
                  <input type="checkbox" id="track_inventory" checked={form.track_inventory}
                    onChange={(e) => set('track_inventory', e.target.checked)}
                    className="h-4 w-4 rounded border-gray-300 text-brand-500 focus:ring-brand-500" />
                  <label htmlFor="track_inventory" className="text-sm text-gray-700">Track inventory for this item</label>
                </div>

                {form.track_inventory && (
                  <>
                    <div>
                      <label className="mb-1 block text-sm font-medium text-gray-700">Reorder Level</label>
                      <input type="number" min="0" value={form.reorder_level}
                        onChange={(e) => set('reorder_level', e.target.value)}
                        placeholder="e.g. 10"
                        className="w-full rounded-lg border border-gray-300 px-3 py-2 text-sm focus:border-brand-500 focus:outline-none focus:ring-1 focus:ring-brand-500" />
                    </div>
                    <div>
                      <label className="mb-1 block text-sm font-medium text-gray-700">Reorder Quantity</label>
                      <input type="number" min="0" value={form.reorder_quantity}
                        onChange={(e) => set('reorder_quantity', e.target.value)}
                        placeholder="e.g. 50"
                        className="w-full rounded-lg border border-gray-300 px-3 py-2 text-sm focus:border-brand-500 focus:outline-none focus:ring-1 focus:ring-brand-500" />
                    </div>

                    {/* GL accounts — only meaningful for tracked stock, since
                        that is what gets capitalised on purchase and released
                        on sale. Blank uses the chart-of-accounts defaults. */}
                    <div className="col-span-2 rounded-lg bg-gray-50 p-3">
                      <p className="mb-2 text-xs font-semibold uppercase tracking-wide text-gray-500">
                        Accounting
                      </p>
                      <p className="mb-3 text-xs text-gray-500">
                        Buying this product debits the inventory account (it becomes an asset on the
                        balance sheet). Selling it moves that cost to the cost-of-sales account.
                        Leave blank to use the defaults.
                      </p>
                      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                        <div>
                          <label htmlFor="inventory_account_id" className="mb-1 block text-xs font-medium text-gray-700">
                            Inventory account
                          </label>
                          <select id="inventory_account_id" value={form.inventory_account_id}
                            onChange={(e) => set('inventory_account_id', e.target.value)}
                            className="w-full rounded-lg border border-gray-300 px-3 py-2 text-sm focus:border-brand-500 focus:outline-none focus:ring-1 focus:ring-brand-500">
                            <option value="">Default — 1141 Trading Stock</option>
                            {inventoryAccountOptions.map((a) => (
                              <option key={a.id} value={a.id}>{a.code} — {a.name}</option>
                            ))}
                          </select>
                        </div>
                        <div>
                          <label htmlFor="cogs_account_id" className="mb-1 block text-xs font-medium text-gray-700">
                            Cost of sales account
                          </label>
                          <select id="cogs_account_id" value={form.cogs_account_id}
                            onChange={(e) => set('cogs_account_id', e.target.value)}
                            className="w-full rounded-lg border border-gray-300 px-3 py-2 text-sm focus:border-brand-500 focus:outline-none focus:ring-1 focus:ring-brand-500">
                            <option value="">Default — 5100 Cost of Goods Sold</option>
                            {cogsAccountOptions.map((a) => (
                              <option key={a.id} value={a.id}>{a.code} — {a.name}</option>
                            ))}
                          </select>
                        </div>
                      </div>
                    </div>
                  </>
                )}
              </>
            )}
          </div>
        </div>

        <div className="flex justify-end gap-2 border-t border-gray-200 px-6 py-4">
          <button onClick={onClose}
            className="rounded-lg border border-gray-200 px-4 py-2 text-sm font-medium text-gray-700 hover:bg-gray-50 transition-colors">
            Cancel
          </button>
          <button onClick={() => mutation.mutate()} disabled={mutation.isPending}
            className="rounded-lg bg-brand-500 px-4 py-2 text-sm font-semibold text-white hover:bg-brand-600 disabled:opacity-60 transition-colors">
            {mutation.isPending ? 'Saving…' : existing ? 'Save Changes' : 'Add Item'}
          </button>
        </div>
      </div>
    </div>
  );
}

// ── Delete Confirm ────────────────────────────────────────────────────────────

function DeleteConfirm({ name, onConfirm, onCancel, isPending }: {
  name: string; onConfirm: () => void; onCancel: () => void; isPending: boolean;
}) {
  const dialogRef = useDialogFocus<HTMLDivElement>(true, onCancel);
  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 p-4">
      <div ref={dialogRef} role="alertdialog" aria-modal="true" aria-label="Delete product" className="w-full max-w-sm rounded-xl border border-gray-200 bg-white p-5 shadow-xl dark:border-slate-700 dark:bg-slate-900 sm:p-6">
        <h3 className="text-base font-semibold text-gray-900">Delete product?</h3>
        <p className="mt-2 text-sm text-gray-500">
          <span className="font-medium text-gray-700">{name}</span> will be removed. This cannot be undone.
        </p>
        <div className="mt-5 flex justify-end gap-2">
          <button onClick={onCancel}
            className="rounded-lg border border-gray-200 px-4 py-2 text-sm font-medium text-gray-700 hover:bg-gray-50 transition-colors">
            Cancel
          </button>
          <button onClick={onConfirm} disabled={isPending}
            className="rounded-lg bg-red-500 px-4 py-2 text-sm font-semibold text-white hover:bg-red-600 disabled:opacity-60 transition-colors">
            {isPending ? 'Deleting…' : 'Delete'}
          </button>
        </div>
      </div>
    </div>
  );
}

// ── Products Tab ──────────────────────────────────────────────────────────────


function ProductsTab({ businessId, initialSearch, businessName }: {
  businessId: string; initialSearch: string; businessName?: string;
}) {
  const queryClient = useQueryClient();
  const { t } = useTranslation();
  const isMobile = useIsMobile();
  const { thClass, tdClass } = useDensity();
  const [search, setSearch] = useState(initialSearch);
  const [showModal, setShowModal] = useState(false);
  const [editing, setEditing] = useState<Row<'products'> | undefined>();
  const [deleting, setDeleting] = useState<Row<'products'> | undefined>();
  const [isLabelModalOpen, setIsLabelModalOpen] = useState(false);
  /** Product-type filter. `'all'` shows everything, which is the default. */
  const [typeFilter, setTypeFilter] = useState<'all' | ProductTypeValue>('all');
  /** Include archived (inactive) rows in the list. */
  const [showInactive, setShowInactive] = useState(false);

  const onRefresh = async () => {
    await queryClient.invalidateQueries({ queryKey: ['products', businessId] });
  };
  const { containerRef, pullDistance, isRefreshing, progress } = usePullToRefresh({ onRefresh, disabled: !isMobile });

  /**
   * The catalogue list.
   *
   * Archived rows are fetched too, and hidden in `filtered` unless the user asks
   * for them. Previously the query itself filtered them out, so a deactivated
   * raw material vanished from this page with no way to find it again — and
   * because `findAllProducts` did the same, it disappeared from the bill picker
   * too, with nothing on screen explaining why.
   */
  const { data: products = [], isLoading } = useQuery({
    queryKey: ['products', businessId, showInactive ? 'with-inactive' : 'active'],
    queryFn: async () => {
      const base = repos.inventory['client']
        .from('products')
        .select('*')
        .eq('business_id', businessId);
      const scoped = showInactive ? base : base.eq('is_active', true);
      const { data, error } = await scoped
        // Healthcare catalogue rows have their own authorized management UI;
        // keeping them out of the generic product table avoids dead-end edits
        // that the database correctly rejects.
        .is('healthcare_item_type', null)
        .is('deleted_at', null)
        .order('name', { ascending: true });
      if (error) throw new Error(error.message);
      return data ?? [];
    },
    enabled: Boolean(businessId),
  });

  const deleteMutation = useMutation({
    mutationFn: async (id: string) => {
      const { error } = await repos.inventory['client']
        .from('products')
        .update({ deleted_at: new Date().toISOString(), is_active: false } as never)
        .eq('id', id);
      if (error) throw new Error(error.message);
    },
    onSuccess: () => {
      invalidateProductCaches(queryClient);
      setDeleting(undefined);
    },
  });

  const filtered = (products as Row<'products'>[])
    .filter((p) => showInactive || p.is_active !== false)
    .filter((p) => typeFilter === 'all' || canonicaliseProductType(p.product_type) === typeFilter)
    .filter((p) =>
      p.name.toLowerCase().includes(search.toLowerCase()) ||
      (p.sku ?? '').toLowerCase().includes(search.toLowerCase()) ||
      (p.description ?? '').toLowerCase().includes(search.toLowerCase()),
    );

  /** Counts per type for the filter chips — computed from the unfiltered list. */
  const typeCounts = useMemo(() => {
    const counts = new Map<ProductTypeValue, number>();
    for (const p of products as Row<'products'>[]) {
      if (!showInactive && p.is_active === false) continue;
      const type = canonicaliseProductType(p.product_type);
      counts.set(type, (counts.get(type) ?? 0) + 1);
    }
    return counts;
  }, [products, showInactive]);

  /**
   * Duplicate names, surfaced rather than silently tolerated.
   *
   * Live tenants have rows such as three "Concrete Block (Hollow 200mm)" entries
   * with different prices and stock settings. On a bill picker they are
   * indistinguishable, so the user picks one at random and the stock or GL
   * posting lands wherever that row's accounts point.
   */
  const duplicateNames = useMemo(() => {
    const seen = new Map<string, number>();
    for (const p of filtered) {
      const key = p.name.trim().toLowerCase();
      seen.set(key, (seen.get(key) ?? 0) + 1);
    }
    return new Set([...seen.entries()].filter(([, n]) => n > 1).map(([name]) => name));
  }, [filtered]);

  const labelProducts = useMemo<BarcodeLabelProduct[]>(
    () => (products as Row<'products'>[]).map((product) => ({
      id: product.id,
      name: product.name,
      sku: product.sku,
      barcode: product.barcode,
      unit_price: Number(product.sale_price ?? 0),
      stock_quantity: 1,
    })),
    [products],
  );

  return (
    <div ref={containerRef}>
      <PullToRefreshIndicator pullDistance={pullDistance} isRefreshing={isRefreshing} progress={progress} />
      <div className="mb-4 flex items-center justify-between gap-3">
        <div className="relative flex-1 max-w-sm">
          <Search className="absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-gray-400" />
          <input
            type="text"
            placeholder="Search products…"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            className="w-full rounded-xl border border-gray-200 bg-white py-2.5 pl-9 pr-3 text-sm focus:border-brand-500 focus:outline-none focus:ring-1 focus:ring-brand-500"
          />
        </div>
        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={() => setIsLabelModalOpen(true)}
            className="flex items-center gap-2 rounded-xl border border-gray-200 bg-white px-3 py-2.5 text-sm font-medium text-gray-700 hover:bg-gray-50"
          >
            <Barcode className="h-4 w-4" />{t('barcodeLabels.open')}
          </button>
          <button
            onClick={() => { setEditing(undefined); setShowModal(true); }}
            className="flex items-center gap-2 rounded-xl bg-brand-500 px-4 py-2.5 text-sm font-medium text-white hover:bg-brand-600 active:scale-95 transition-all shadow-sm"
          >
            <Plus className="h-4 w-4" />{isMobile ? 'Add' : 'Add Item'}
          </button>
        </div>
      </div>

      {/* Type filter + archived toggle. Without these, a raw material was only
          findable by scrolling one long mixed list, and an archived one was not
          findable at all. */}
      <div className="mb-4 flex flex-wrap items-center gap-2">
        <button
          type="button"
          onClick={() => setTypeFilter('all')}
          aria-pressed={typeFilter === 'all'}
          className={`rounded-full border px-3 py-1 text-xs font-medium transition ${
            typeFilter === 'all'
              ? 'border-brand-500 bg-brand-50 text-brand-700'
              : 'border-gray-200 bg-white text-gray-600 hover:bg-gray-50'
          }`}
        >
          All ({isLoading ? (products as Row<'products'>[]).length : filtered.length})
        </button>
        {PRODUCT_TYPE_FILTER_ORDER
          .filter((type) => (typeCounts.get(type) ?? 0) > 0)
          .map((type) => (
            <button
              key={type}
              type="button"
              onClick={() => setTypeFilter(typeFilter === type ? 'all' : type)}
              aria-pressed={typeFilter === type}
              className={`rounded-full border px-3 py-1 text-xs font-medium transition ${
                typeFilter === type
                  ? 'border-brand-500 bg-brand-50 text-brand-700'
                  : 'border-gray-200 bg-white text-gray-600 hover:bg-gray-50'
              }`}
            >
              {PRODUCT_TYPE_LABELS[type]} ({typeCounts.get(type)})
            </button>
          ))}
        <label className="ml-auto flex items-center gap-1.5 text-xs text-gray-600">
          <input
            type="checkbox"
            checked={showInactive}
            onChange={(e) => setShowInactive(e.target.checked)}
            className="h-3.5 w-3.5 rounded border-gray-300 text-brand-500 focus:ring-brand-500"
          />
          Show archived
        </label>
      </div>

      {duplicateNames.size > 0 && (
        <div className="mb-4 flex items-start gap-2 rounded-lg border border-amber-200 bg-amber-50 px-3 py-2 text-xs text-amber-800">
          <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0" aria-hidden />
          <span>
            {duplicateNames.size === 1
              ? `1 item name is duplicated (${[...duplicateNames][0]}).`
              : `${duplicateNames.size} item names are duplicated.`}{' '}
            Duplicates are indistinguishable on supplier bills and invoices — open each one and
            either archive the obsolete copy or make the names unique with a size, grade or SKU.
          </span>
        </div>
      )}

      {isLoading ? (
        <div className="space-y-3">{[...Array(5)].map((_, i) => <div key={i} className="h-16 animate-pulse rounded-xl bg-gray-100" />)}</div>
      ) : filtered.length === 0 ? (
        search ? (
          <EmptyState
            title={`No results for "${search}"`}
            description="Try adjusting search. Products are searched by name and SKU."
            secondaryLabel="Clear search"
            onSecondary={() => setSearch('')}
            variant="search"
          />
        ) : (
          <>
            <InventoryEmptyState onAction={() => { setEditing(undefined); setShowModal(true); }} />
            {/* A supplier bill can only offer what exists here, and several
                tenants have an entirely empty catalogue while assuming their
                "direct materials" are stored somewhere else. */}
            <p className="mx-auto mt-4 max-w-md text-center text-xs text-gray-500">
              Raw materials, finished goods and trading goods all live here. A supplier bill can
              only offer items you have added to this catalogue.
            </p>
          </>
        )
      ) : isMobile ? (
        <div className="space-y-3">
          {filtered.slice(0, 100).map((p) => (
            <SwipeableRow
              key={p.id}
              actions={[
                { label: 'Edit', icon: Pencil, color: 'bg-gray-700', action: () => { setEditing(p); setShowModal(true); } },
                { label: 'Delete', icon: Trash2, color: 'bg-red-500', action: () => setDeleting(p) },
              ]}
            >
              <div className="rounded-xl border border-gray-200 bg-white p-4 shadow-sm dark:border-slate-700 dark:bg-slate-900">
                <div className="flex items-start justify-between gap-2">
                  <div className="min-w-0 flex-1">
                    <p className="whitespace-normal break-words text-sm font-semibold text-gray-900 dark:text-slate-100">{p.name}</p>
                    {p.sku && <p className="whitespace-normal break-words text-[11px] font-mono text-gray-500 dark:text-slate-400">{p.sku}</p>}
                    {p.description && <p className="mt-1 whitespace-normal break-words text-xs text-gray-500 dark:text-slate-400">{p.description}</p>}
                  </div>
                  <span className={`shrink-0 rounded-full px-2 py-0.5 text-[10px] font-bold uppercase ${productTypeBadgeClass(p.product_type)}`}>
                    {productTypeLabel(p.product_type)}
                  </span>
                </div>
                <div className="mt-3 flex items-center justify-between">
                  <span className="whitespace-normal break-words text-sm font-bold text-gray-900 dark:text-slate-100">{formatMwkDetailed(p.sale_price)}</span>
                  <span className="text-xs text-gray-500 dark:text-slate-400">{p.track_inventory ? 'Tracked' : 'No tracking'}</span>
                </div>
              </div>
            </SwipeableRow>
          ))}
        </div>
      ) : (
        <div className="overflow-hidden rounded-2xl border border-gray-200 bg-white shadow-sm">
          <div className="overflow-x-auto max-h-[65vh] overflow-y-auto">
            <table className="w-full text-sm">
              <thead className="sticky top-0 z-10 bg-gray-50 text-xs font-medium uppercase tracking-wide text-gray-500">
                <tr>
                  <th scope="col" className={`${thClass} text-left`}>Name</th>
                  <th scope="col" className={`hidden sm:table-cell ${thClass} text-left`}>Type</th>
                  <th scope="col" className={`hidden sm:table-cell ${thClass} text-left`}>SKU</th>
                  <th scope="col" className={`${thClass} text-right`}>Sale Price</th>
                  <th scope="col" className={`hidden sm:table-cell ${thClass} text-right`}>Purchase Price</th>
                  <th scope="col" className={`hidden sm:table-cell ${thClass} text-center`}>Inventory</th>
                  <th scope="col" className={`${thClass} text-center`}>Actions</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-gray-100">
                {filtered.slice(0, 200).map((p) => (
                  <tr key={p.id} className="hover:bg-gray-50 transition-colors">
                    <td className={tdClass}>
                      <div className="font-medium text-gray-900">{p.name}</div>
                      {p.description && <div className="text-xs text-gray-600 truncate max-w-xs">{p.description}</div>}
                    </td>
                    <td className={`hidden sm:table-cell ${tdClass}`}>
                      <span className={`inline-flex items-center gap-1 rounded-full px-2.5 py-0.5 text-xs font-medium ${productTypeBadgeClass(p.product_type)}`}>
                        {productTypeLabel(p.product_type)}
                      </span>
                    </td>
                    <td className={`hidden sm:table-cell ${tdClass} text-gray-500`}>{p.sku ?? '—'}</td>
                    <td className={`${tdClass} text-right font-medium`}>{formatMwkDetailed(p.sale_price)}</td>
                    <td className={`hidden sm:table-cell ${tdClass} text-right text-gray-500`}>{formatMwkDetailed(p.purchase_price)}</td>
                    <td className={`hidden sm:table-cell ${tdClass} text-center`}>
                      {p.track_inventory ? <span className="inline-flex rounded-full bg-brand-50 px-2 py-0.5 text-xs font-medium text-brand-700">Tracked</span> : <span className="text-xs text-gray-600">—</span>}
                    </td>
                    <td className={tdClass}>
                      <div className="flex items-center justify-center gap-1">
                        <button onClick={() => { setEditing(p); setShowModal(true); }} className="rounded-lg p-1.5 text-gray-400 hover:bg-gray-100 hover:text-gray-600">
                          <Pencil className="h-4 w-4" />
                        </button>
                        <button onClick={() => setDeleting(p)} className="rounded-lg p-1.5 text-gray-400 hover:bg-red-50 hover:text-red-500">
                          <Trash2 className="h-4 w-4" />
                        </button>
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {showModal && (
        <ProductModal
          existing={editing}
          businessId={businessId}
          onClose={() => { setShowModal(false); setEditing(undefined); }}
        />
      )}

      {deleting && (
        <DeleteConfirm
          name={deleting.name}
          onConfirm={() => deleteMutation.mutate(deleting.id)}
          onCancel={() => setDeleting(undefined)}
          isPending={deleteMutation.isPending}
        />
      )}

      <BarcodeLabelPrintModal
        open={isLabelModalOpen}
        onClose={() => setIsLabelModalOpen(false)}
        products={labelProducts}
        businessName={businessName}
      />
    </div>
  );
}



function StockTab({ businessId, businessName }: { businessId: string; businessName?: string }) {
  const { t } = useTranslation();
  const [isLabelModalOpen, setIsLabelModalOpen] = useState(false);
  const { data: products = [] } = useQuery({
    queryKey: ['products', businessId],
    queryFn: async () => {
      const { data, error } = await repos.inventory['client']
        .from('products')
        .select('*')
        .eq('business_id', businessId)
        .eq('is_active', true)
        .is('healthcare_item_type', null)
        .is('deleted_at', null)
        .order('name', { ascending: true });
      if (error) throw new Error(error.message);
      return (data ?? []) as Row<'products'>[];
    },
    enabled: Boolean(businessId),
  });

  const { data: locations = [] } = useQuery({
    queryKey: ['locations', businessId],
    queryFn: () => repos.inventory.findLocations(businessId),
    enabled: Boolean(businessId),
  });

  const { data: balances = [], isLoading } = useQuery({
    queryKey: ['balances', businessId],
    queryFn: async () => {
      const { data, error } = await repos.inventory['client']
        .from('inventory_balances')
        .select('*')
        .eq('business_id', businessId);
      if (error) throw new Error(error.message);
      return (data ?? []) as Row<'inventory_balances'>[];
    },
    enabled: Boolean(businessId),
  });

  const { data: alerts = [] } = useQuery({
    queryKey: ['reorder_alerts', businessId],
    queryFn: () => repos.inventory.findReorderAlerts(businessId),
    enabled: Boolean(businessId),
  });

  const trackedProducts = (products as Row<'products'>[]).filter((p) => p.track_inventory);

  const labelProducts = useMemo<BarcodeLabelProduct[]>(
    () => (products as Row<'products'>[])
      .filter((product) => product.track_inventory)
      .map((product) => ({
        id: product.id,
        name: product.name,
        sku: product.sku,
        barcode: product.barcode,
        unit_price: Number(product.sale_price ?? 0),
        stock_quantity: balances
          .filter((balance) => balance.product_id === product.id)
          .reduce((sum, balance) => sum + Number(balance.quantity_on_hand ?? 0), 0),
      })),
    [products, balances],
  );

  function getBalance(productId: string, locationId: string) {
    return balances.find((b) => b.product_id === productId && b.location_id === locationId);
  }

  function isLowStock(productId: string) {
    return alerts.some((a) => a.product_id === productId);
  }

  if (isLoading) return <div className="space-y-3">{[...Array(4)].map((_, i) => <div key={i} className="h-16 animate-pulse rounded-xl bg-gray-100" />)}</div>;

  if (trackedProducts.length === 0) {
    return (
      <div className="flex min-h-[40vh] flex-col items-center justify-center gap-3 text-center">
        <div className="flex h-14 w-14 items-center justify-center rounded-full bg-brand-50">
          <BarChart3 className="h-7 w-7 text-brand-400" />
        </div>
        <h2 className="text-base font-semibold text-gray-900">No tracked products</h2>
        <p className="max-w-xs text-sm text-gray-500">Enable inventory tracking on a product to see stock levels here.</p>
      </div>
    );
  }

  return (
    <div>
      <div className="mb-4 flex justify-end">
        <button
          type="button"
          onClick={() => setIsLabelModalOpen(true)}
          className="flex items-center gap-2 rounded-xl border border-gray-200 bg-white px-3 py-2 text-sm font-medium text-gray-700 hover:bg-gray-50"
        >
          <Barcode className="h-4 w-4" />{t('barcodeLabels.open')}
        </button>
      </div>
      <div className="max-w-full overflow-x-auto rounded-xl border border-gray-200 bg-white shadow-sm">
      <table className="min-w-[760px] w-full text-sm">
        <thead className="sticky top-0 z-10 bg-gray-50 text-xs font-medium uppercase tracking-wide text-gray-500">
          <tr>
            <th scope="col" className="px-4 py-3 text-left">Product</th>
            {locations.map((loc) => (
              <th scope="col" key={loc.id} className="px-4 py-3 text-right">{loc.name}</th>
            ))}
            <th scope="col" className="px-4 py-3 text-right">Total On Hand</th>
            <th scope="col" className="hidden sm:table-cell px-4 py-3 text-right">Avg Cost</th>
            <th scope="col" className="px-4 py-3 text-center">Status</th>
          </tr>
        </thead>
        <tbody className="divide-y divide-gray-100">
          {trackedProducts.map((p) => {
            const totalOnHand = balances
              .filter((b) => b.product_id === p.id)
              .reduce((s, b) => s + Number(b.quantity_on_hand), 0);
            // Quantity-weighted across locations. The first balance row is not
            // an average — that is how mixed manure was shown costing more
            // than pure when the warehouse row happened to come back first.
            const avgCost = weightedAverageCost(
              balances.filter((b) => b.product_id === p.id),
            );
            const low = isLowStock(p.id);

            return (
              <tr key={p.id} className="hover:bg-gray-50 transition-colors">
                <td className="px-4 py-3">
                  <div className="font-medium text-gray-900">{p.name}</div>
                  {p.sku && <div className="text-xs text-gray-600">{p.sku}</div>}
                </td>
                {locations.map((loc) => {
                  const bal = getBalance(p.id, loc.id);
                  return (
                    <td key={loc.id} className="px-4 py-3 text-right text-gray-600">
                      {bal ? Number(bal.quantity_on_hand).toFixed(2) : '—'}
                    </td>
                  );
                })}
                <td className="px-4 py-3 text-right font-semibold text-gray-900">{totalOnHand.toFixed(2)}</td>
                <td className="hidden sm:table-cell px-4 py-3 text-right text-gray-500">{formatMwkDetailed(Number(avgCost))}</td>
                <td className="px-4 py-3 text-center">
                  {low
                    ? <span className="inline-flex rounded-full bg-red-50 px-2 py-0.5 text-xs font-medium text-red-600">Low Stock</span>
                    : <span className="inline-flex rounded-full bg-brand-50 px-2 py-0.5 text-xs font-medium text-brand-700">OK</span>}
                </td>
              </tr>
            );
          })}
        </tbody>
        </table>
      </div>

      <BarcodeLabelPrintModal
        open={isLabelModalOpen}
        onClose={() => setIsLabelModalOpen(false)}
        products={labelProducts}
        businessName={businessName}
      />
    </div>
  );
}

// ── Movements Tab ─────────────────────────────────────────────────────────────

function MovementsTab({ businessId }: { businessId: string }) {
  const queryClient = useQueryClient();
  const [alert, setAlert] = useState<{ type: 'success' | 'error'; message: string } | null>(null);
  // One key per click. A double tap or a lost response must not insert the
  // movement twice — the balance trigger would add the quantity twice.
  const movementKey = useRef(newSaveClientKey());
  const submitLock = useRef(false);
  const [selectedProduct, setSelectedProduct] = useState('');
  const [form, setForm] = useState<MovementForm>({
    product_id: '', location_id: '', movement_type: 'purchase',
    movement_date: today(), quantity: '', unit_cost: '', reference: '', notes: '',
  });

  const { data: products = [] } = useQuery({
    queryKey: ['products', businessId],
    queryFn: async () => {
      const { data, error } = await repos.inventory['client']
        .from('products')
        .select('*')
        .eq('business_id', businessId)
        .eq('is_active', true)
        .eq('track_inventory', true)
        .is('healthcare_item_type', null)
        .is('deleted_at', null)
        .order('name', { ascending: true });
      if (error) throw new Error(error.message);
      return (data ?? []) as Row<'products'>[];
    },
    enabled: Boolean(businessId),
  });

  const { data: locations = [] } = useQuery({
    queryKey: ['locations', businessId],
    queryFn: () => repos.inventory.findLocations(businessId),
    enabled: Boolean(businessId),
  });

  const { data: history = [], isLoading: historyLoading } = useQuery({
    queryKey: ['movements', businessId, selectedProduct],
    queryFn: () => repos.inventory.findMovementHistory(businessId, selectedProduct),
    enabled: Boolean(businessId) && Boolean(selectedProduct),
  });

  // Current per-location balances: the write-off form shows the location's real
  // average cost so the user can see the value the ledger will release.
  const { data: balances = [] } = useQuery({
    queryKey: ['balances', businessId, 'by-location'],
    queryFn: () => repos.inventory.findAllWithDetails(businessId, undefined, false),
    enabled: Boolean(businessId),
  });

  function setF(field: keyof MovementForm, value: string) {
    setForm((f) => ({ ...f, [field]: value }));
  }

  // A write-off is valued at the cost the stock actually carries, not at
  // whatever is typed here — the server enforces that. Surfacing the real
  // average stops the user believing their figure is what hits 5180: in Nov
  // 2026 every write-off was priced at a round 5,000 while the stock carried
  // ~4,000, inventing a variance that reconciliation then pushed to cost of
  // sales a second time.
  const isWriteOff = form.movement_type === 'adjustment_out';
  const locationAvgCost = (() => {
    const row = balances.find(
      (b) => b.productid === form.product_id && b.locationid === form.location_id,
    );
    return row ? Number(row.average_cost) : 0;
  })();

  const mutation = useMutation({
    mutationFn: async () => {
      if (!form.product_id) throw new Error('Select a product');
      if (!form.location_id) throw new Error('Select a location');
      const qty = parseFloat(form.quantity);
      if (isNaN(qty) || qty <= 0) throw new Error('Enter a valid quantity');
      const unitCost = parseFloat(form.unit_cost) || 0;
      if (submitLock.current) throw new Error('This movement is already being recorded');
      submitLock.current = true;

      try {
        // H-3 (2026-09-26): the movement (sign applied server-side for
        // adjustment_out) and its inventory-adjustment journal commit in ONE
        // server transaction, idempotent per movementKey. Journal failures
        // are no longer swallowed after the stock has already moved.
        await repos.inventory.recordInventoryJournalMovement({
          businessId,
          kind: 'adjustment',
          clientKey: movementKey.current,
          locationId: form.location_id,
          movementDate: form.movement_date,
          movementType: form.movement_type,
          reference: form.reference || null,
          notes: form.notes || null,
          lines: [{ productId: form.product_id, quantity: qty, unitCost }],
        });
      } finally {
        submitLock.current = false;
      }
    },
    onSuccess: () => {
      movementKey.current = newSaveClientKey();
      setAlert({ type: 'success', message: 'Stock movement recorded.' });
      setForm((f) => ({ ...f, quantity: '', unit_cost: '', reference: '', notes: '' }));
      queryClient.invalidateQueries({ queryKey: ['balances'] });
      queryClient.invalidateQueries({ queryKey: ['movements'] });
      queryClient.invalidateQueries({ queryKey: ['reorder_alerts'] });
      setTimeout(() => setAlert(null), 2000);
    },
    onError: (err: Error) => setAlert({ type: 'error', message: getErrorMessage(err) }),
  });

  const locationMap = Object.fromEntries(locations.map((l) => [l.id, l.name]));

  return (
    <div className="space-y-6">
      {/* Record Movement Form */}
      <div className="rounded-2xl border border-gray-200 bg-white p-6 shadow-sm">
        <div className="mb-5 flex items-center gap-2">
          <ArrowUpDown className="h-5 w-5 text-brand-500" />
          <h2 className="text-base font-semibold text-gray-900">Record Stock Movement</h2>
        </div>

        {alert && <Alert type={alert.type} message={alert.message} />}

        <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 sm:grid-cols-3">
          <div>
            <label className="mb-1 block text-sm font-medium text-gray-700">Product *</label>
            <select value={form.product_id}
              onChange={(e) => { setF('product_id', e.target.value); setSelectedProduct(e.target.value); }}
              className="w-full rounded-lg border border-gray-300 px-3 py-2 text-sm focus:border-brand-500 focus:outline-none focus:ring-1 focus:ring-brand-500">
              <option value="">Select product…</option>
              {(products as Row<'products'>[]).map((p) => (
                <option key={p.id} value={p.id}>{p.name}</option>
              ))}
            </select>
          </div>

          <div>
            <label className="mb-1 block text-sm font-medium text-gray-700">Location *</label>
            <select value={form.location_id} onChange={(e) => setF('location_id', e.target.value)}
              className="w-full rounded-lg border border-gray-300 px-3 py-2 text-sm focus:border-brand-500 focus:outline-none focus:ring-1 focus:ring-brand-500">
              <option value="">Select location…</option>
              {locations.map((l) => (
                <option key={l.id} value={l.id}>{l.name}</option>
              ))}
            </select>
          </div>

          <div>
            <label className="mb-1 block text-sm font-medium text-gray-700">Movement Type *</label>
            <select value={form.movement_type} onChange={(e) => setF('movement_type', e.target.value)}
              className="w-full rounded-lg border border-gray-300 px-3 py-2 text-sm focus:border-brand-500 focus:outline-none focus:ring-1 focus:ring-brand-500">
              {MOVEMENT_TYPES.map((t) => (
                <option key={t.value} value={t.value}>{t.label}</option>
              ))}
            </select>
          </div>

          <div>
            <label className="mb-1 block text-sm font-medium text-gray-700">Date *</label>
            <input type="date" value={form.movement_date} onChange={(e) => setF('movement_date', e.target.value)}
              className="w-full rounded-lg border border-gray-300 px-3 py-2 text-sm focus:border-brand-500 focus:outline-none focus:ring-1 focus:ring-brand-500" />
          </div>

          <div>
            <label className="mb-1 block text-sm font-medium text-gray-700">Quantity *</label>
            <input type="number" min="0" step="0.01" value={form.quantity}
              onChange={(e) => setF('quantity', e.target.value)} placeholder="0.00"
              className="w-full rounded-lg border border-gray-300 px-3 py-2 text-sm focus:border-brand-500 focus:outline-none focus:ring-1 focus:ring-brand-500" />
          </div>

          <div>
            <label className="mb-1 block text-sm font-medium text-gray-700">Unit Cost (MWK)</label>
            <input type="number" min="0" step="0.01" value={form.unit_cost}
              onChange={(e) => setF('unit_cost', e.target.value)} placeholder={isWriteOff && locationAvgCost > 0 ? locationAvgCost.toFixed(2) : '0.00'}
              className="w-full rounded-lg border border-gray-300 px-3 py-2 text-sm focus:border-brand-500 focus:outline-none focus:ring-1 focus:ring-brand-500" />
            {isWriteOff ? (
              <p className="mt-1 text-[11px] text-gray-500">
                {locationAvgCost > 0
                  ? <>Stock at this location is carried at <strong>{formatMwkDetailed(locationAvgCost)}</strong> per unit. A write-off is valued at that average, so the ledger and the stock records give up the same amount — the figure here is only a record of what you entered.</>
                  : <>No stock balance at this location yet, so the ledger will use the figure you enter.</>}
              </p>
            ) : (
              <p className="mt-1 text-[11px] text-gray-500">Leave blank to add quantity without changing the average cost.</p>
            )}
          </div>

          <div>
            <label className="mb-1 block text-sm font-medium text-gray-700">Reference (optional)</label>
            <input type="text" value={form.reference} onChange={(e) => setF('reference', e.target.value)}
              placeholder="e.g. PO-001"
              className="w-full rounded-lg border border-gray-300 px-3 py-2 text-sm focus:border-brand-500 focus:outline-none focus:ring-1 focus:ring-brand-500" />
          </div>

          <div className="sm:col-span-2">
            <label className="mb-1 block text-sm font-medium text-gray-700">Notes (optional)</label>
            <input type="text" value={form.notes} onChange={(e) => setF('notes', e.target.value)}
              placeholder="Any additional notes…"
              className="w-full rounded-lg border border-gray-300 px-3 py-2 text-sm focus:border-brand-500 focus:outline-none focus:ring-1 focus:ring-brand-500" />
          </div>
        </div>

        <div className="mt-4 flex justify-end">
          <button onClick={() => mutation.mutate()} disabled={mutation.isPending}
            className="flex items-center gap-2 rounded-lg bg-brand-500 px-4 py-2.5 text-sm font-semibold text-white hover:bg-brand-600 disabled:opacity-60 transition-colors">
            <ArrowUpDown className="h-4 w-4" />
            {mutation.isPending ? 'Recording…' : 'Record Movement'}
          </button>
        </div>
      </div>

      {/* Movement History */}
      <div className="rounded-2xl border border-gray-200 bg-white shadow-sm">
        <div className="flex items-center justify-between border-b border-gray-200 px-6 py-4">
          <h2 className="text-base font-semibold text-gray-900">Movement History</h2>
          <select value={selectedProduct} onChange={(e) => setSelectedProduct(e.target.value)}
            className="rounded-lg border border-gray-200 px-3 py-1.5 text-sm focus:border-brand-500 focus:outline-none focus:ring-1 focus:ring-brand-500">
            <option value="">Select product…</option>
            {(products as Row<'products'>[]).map((p) => (
              <option key={p.id} value={p.id}>{p.name}</option>
            ))}
          </select>
        </div>

        {!selectedProduct ? (
          <div className="flex items-center justify-center py-12 text-sm text-gray-600">Select a product to view history</div>
        ) : historyLoading ? (
          <div className="space-y-2 p-4">{[...Array(4)].map((_, i) => <div key={i} className="h-12 animate-pulse rounded-lg bg-gray-100" />)}</div>
        ) : (history as Row<'stock_movements'>[]).length === 0 ? (
          <div className="flex items-center justify-center py-12 text-sm text-gray-600">No movements recorded yet</div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-sm">
              <thead className="sticky top-0 z-10 bg-gray-50 text-xs font-medium uppercase tracking-wide text-gray-500">
                <tr>
                  <th scope="col" className="px-4 py-3 text-left">Date</th>
                  <th scope="col" className="px-4 py-3 text-left">Type</th>
                  <th scope="col" className="hidden sm:table-cell px-4 py-3 text-left">Location</th>
                  <th scope="col" className="px-4 py-3 text-right">Qty</th>
                  <th scope="col" className="hidden sm:table-cell px-4 py-3 text-right">Unit Cost</th>
                  <th scope="col" className="hidden sm:table-cell px-4 py-3 text-left">Reference</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-gray-100">
                {(history as Row<'stock_movements'>[]).map((m) => (
                  <tr key={m.id} className="hover:bg-gray-50 transition-colors">
                    <td className="px-4 py-3 text-gray-500">{m.movement_date}</td>
                    <td className="px-4 py-3">
                      <span className={`inline-flex rounded-full px-2 py-0.5 text-xs font-medium ${
                        m.movement_type.includes('in') || m.movement_type === 'purchase' || m.movement_type === 'opening_balance'
                          ? 'bg-brand-50 text-brand-700'
                          : 'bg-red-50 text-red-600'
                      }`}>
                        {m.movement_type.replace(/_/g, ' ')}
                      </span>
                    </td>
                    <td className="hidden sm:table-cell px-4 py-3 text-gray-600">{locationMap[m.location_id] ?? '—'}</td>
                    <td className="px-4 py-3 text-right font-medium">{Number(m.quantity).toFixed(2)}</td>
                    <td className="hidden sm:table-cell px-4 py-3 text-right text-gray-500">{formatMwkDetailed(Number(m.unit_cost))}</td>
                    <td className="hidden sm:table-cell px-4 py-3 text-gray-500">{m.reference ?? '—'}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>
    </div>
  );
}

// ── Main Page ─────────────────────────────────────────────────────────────────

export function ProductsPage() {
  const currentBusiness = useAppStore((s) => s.currentBusiness);
  const [searchParams] = useSearchParams();
  const { t } = useTranslation();
  const queryClient = useQueryClient();
  const businessId = currentBusiness?.business?.id;
  const [tab, setTab] = useState<Tab>('products');
  const [isCsvImportOpen, setIsCsvImportOpen] = useState(false);
  const productSearch = searchParams.get('search') ?? '';
  // Construction businesses read this page as "Materials" (see
  // useInventoryPageLabels); everyone else keeps "Products & Inventory".
  const pageLabels = useInventoryPageLabels('products', {
    businessName: currentBusiness?.business?.name ?? '',
  });

  if (!businessId) {
    return (
      <div className="flex min-h-[60vh] items-center justify-center">
        <p className="text-sm text-gray-500">No business selected.</p>
      </div>
    );
  }

  return (
    <div className="ledgr-specialised-workspace inventory-workspace">
      <PageHeader
        className="mb-6"
        title={pageLabels.title}
        description={pageLabels.subtitle}
        actions={<>
          <ImportTemplateMenu entityTypes={['products', 'inventory_opening']} />
          <button
            type="button"
            onClick={() => setIsCsvImportOpen(true)}
            className="inline-flex items-center gap-2 rounded-lg border border-gray-200 bg-white px-3 py-2 text-sm font-medium text-gray-700 transition-colors hover:bg-gray-50"
          >
            <Upload className="mr-1.5 h-4 w-4" />{t('csvImport.uploadButton')}
          </button>
        </>}
      />

      {/* Tabs */}
      <div className="mb-6 flex w-fit gap-1 rounded-xl border border-gray-200 bg-gray-50 p-1">
        <button onClick={() => setTab('products')}
          className={`flex items-center gap-2 rounded-lg px-4 py-2 text-sm font-medium transition-colors ${
            tab === 'products' ? 'bg-white text-brand-700 shadow-sm' : 'text-gray-500 hover:text-gray-700'
          }`}>
          <Package className="h-4 w-4" />Products
        </button>
        <button onClick={() => setTab('stock')}
          className={`flex items-center gap-2 rounded-lg px-4 py-2 text-sm font-medium transition-colors ${
            tab === 'stock' ? 'bg-white text-brand-700 shadow-sm' : 'text-gray-500 hover:text-gray-700'
          }`}>
          <BarChart3 className="h-4 w-4" />Stock Levels
        </button>
        <button onClick={() => setTab('movements')}
          className={`flex items-center gap-2 rounded-lg px-4 py-2 text-sm font-medium transition-colors ${
            tab === 'movements' ? 'bg-white text-brand-700 shadow-sm' : 'text-gray-500 hover:text-gray-700'
          }`}>
          <ArrowUpDown className="h-4 w-4" />Movements
        </button>
      </div>

      {tab === 'products' && <ProductsTab key={productSearch} businessId={businessId} initialSearch={productSearch} businessName={currentBusiness?.business?.name} />}
      {tab === 'stock' && <StockTab businessId={businessId} businessName={currentBusiness?.business?.name} />}
      {tab === 'movements' && <MovementsTab businessId={businessId} />}

      <CsvImportModal
        isOpen={isCsvImportOpen}
        onClose={() => setIsCsvImportOpen(false)}
        entityType="products"
        title={t('csvImport.modalTitle', { entity: t('csvImport.entityProducts') })}
        onDownloadTemplate={() => downloadTemplate('products')}
        onImport={async (rows) => {
          await importValidatedRows(businessId, 'products', rows);
          await queryClient.invalidateQueries({ queryKey: ['products', businessId] });
          await queryClient.invalidateQueries({ queryKey: ['balances', businessId] });
          // An import can add raw materials and finished goods too; the
          // purchasing pickers must see them immediately.
          invalidateProductCaches(queryClient);
        }}
      />
    </div>
  );
}
