import { useMemo, useState } from 'react';
import { Link } from 'react-router';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import {
  AlertTriangle,
  ArrowDownUp,
  Building2,
  Boxes,
  CalendarClock,
  ClipboardList,
  PackageCheck,
  PackagePlus,
  Pill,
  Plus,
  Search,
  SlidersHorizontal,
} from 'lucide-react';
import { Button } from '@/components/ui/Button';
import { useAppStore } from '@/store/useAppStore';
import { useHealthcareStationPermission, usePermissions } from '@/hooks/usePermissions';
import { useHealthcareRealtime } from '@/hooks/useHealthcareRealtime';
import { formatCurrency } from '@/lib/formatters';
import {
  ErrorNotice,
  LoadingNotice,
} from '@/components/healthcare/healthcareUi';
import { ReceiveMedicationBatchModal } from '@/components/healthcare/ReceiveMedicationBatchModal';
import {
  AdjustBatchStockModal,
  CreateClinicStoreModal,
  SupplyStockMovementModal,
  type SupplyMovementMode,
} from '@/components/healthcare/HealthcareStockModals';
import { CatalogueItemModal } from '@/pages/healthcare/CataloguePage';
import {
  getHealthcareInventorySnapshot,
  INVENTORY_KIND_FILTERS,
  STOCK_STATUS_ORDER,
  type HealthcareInventoryRow,
  type HealthcareStockStatus,
} from '@/services/healthcareInventoryService';
import {
  daysUntilExpiry,
  getBatchExpiryStatus,
} from '@/services/pharmacyService';
import type { CatalogueItemKind, HealthcareCatalogueItem } from '@/services/healthcareCatalogueService';
import type { MedicationBatch } from '@/types/healthcare';

type InventoryTab = 'register' | 'batches' | 'movements';

const STATUS_BADGE: Record<HealthcareStockStatus, { labelKey: string; fallback: string; cls: string }> = {
  in_stock: {
    labelKey: 'healthcare.inventory.status.inStock',
    fallback: 'In Stock',
    cls: 'bg-emerald-50 text-emerald-700',
  },
  near_expiry: {
    labelKey: 'healthcare.inventory.status.nearExpiry',
    fallback: 'Near Expiry',
    cls: 'bg-amber-50 text-amber-800',
  },
  low_stock: {
    labelKey: 'healthcare.inventory.status.lowStock',
    fallback: 'Low Stock',
    cls: 'bg-amber-100 text-amber-900',
  },
  out_of_stock: {
    labelKey: 'healthcare.inventory.status.outOfStock',
    fallback: 'Out of Stock',
    cls: 'bg-red-50 text-red-700',
  },
  not_tracked: {
    labelKey: 'healthcare.inventory.status.notTracked',
    fallback: 'Not Tracked',
    cls: 'bg-gray-100 text-gray-500',
  },
};

const KIND_BADGE: Record<CatalogueItemKind, { label: string; cls: string }> = {
  drug: { label: 'Medicine / Drug', cls: 'bg-emerald-50 text-emerald-700' },
  supply: { label: 'Medical Supply', cls: 'bg-sky-50 text-sky-700' },
  product: { label: 'Device / Product', cls: 'bg-indigo-50 text-indigo-700' },
  service: { label: 'Service', cls: 'bg-gray-100 text-gray-600' },
};

export function HealthcareInventoryPage() {
  const { t, i18n } = useTranslation();
  const queryClient = useQueryClient();
  const business = useAppStore((state) => state.currentBusiness?.business ?? null);
  const businessId = business?.id ?? null;
  const currency = business?.base_currency ?? 'MWK';
  const { canWrite, canDelete } = usePermissions();
  const canWriteCatalogue = useHealthcareStationPermission('pharmacy_write');
  const isPlatformAdmin = useAppStore((state) => state.currentUser?.profile?.is_platform_admin === true);

  useHealthcareRealtime(
    businessId,
    ['medication_batches', 'stock_movements', 'products'],
    'inventory',
  );

  const [tab, setTab] = useState<InventoryTab>('register');
  const [search, setSearch] = useState('');
  const [kindFilter, setKindFilter] = useState<CatalogueItemKind | 'all'>('all');
  const [alertsOnly, setAlertsOnly] = useState(false);

  const [catalogueModalOpen, setCatalogueModalOpen] = useState(false);
  const [editItem, setEditItem] = useState<HealthcareCatalogueItem | null>(null);
  const [receiveDrugTarget, setReceiveDrugTarget] = useState<{
    open: boolean;
    name: string;
    productId: string | null;
  }>({ open: false, name: '', productId: null });
  const [supplyModal, setSupplyModal] = useState<{
    open: boolean;
    productId: string | null;
    mode: SupplyMovementMode;
  }>({ open: false, productId: null, mode: 'purchase' });
  const [adjustBatchTarget, setAdjustBatchTarget] = useState<MedicationBatch | null>(null);
  const [storeModalOpen, setStoreModalOpen] = useState(false);

  const snapshotQuery = useQuery({
    queryKey: ['healthcare', 'inventory', 'snapshot', businessId],
    queryFn: () => getHealthcareInventorySnapshot(businessId as string),
    enabled: Boolean(businessId),
    staleTime: 15_000,
  });

  const snapshot = snapshotQuery.data;

  const invalidate = () => {
    void queryClient.invalidateQueries({ queryKey: ['healthcare', 'inventory'] });
    void queryClient.invalidateQueries({ queryKey: ['healthcare', 'catalogue'] });
    void queryClient.invalidateQueries({ queryKey: ['healthcare', 'pharmacy'] });
    void queryClient.invalidateQueries({ queryKey: ['products'] });
  };

  const trackedRows = useMemo(() => {
    if (!snapshot) return [];
    const term = search.trim().toLowerCase();
    return snapshot.items
      .filter((row) => row.item.is_active && row.item.kind !== 'service')
      .filter((row) => {
        if (kindFilter !== 'all' && row.item.kind !== kindFilter) return false;
        if (alertsOnly) {
          if (
            row.status !== 'out_of_stock' &&
            row.status !== 'low_stock' &&
            row.status !== 'near_expiry'
          ) {
            return false;
          }
        }
        if (!term) return true;
        return (
          row.item.name.toLowerCase().includes(term) ||
          (row.item.sku ?? '').toLowerCase().includes(term) ||
          (row.item.strength ?? '').toLowerCase().includes(term) ||
          (row.item.dosage_form ?? '').toLowerCase().includes(term)
        );
      })
      .sort((a, b) => {
        const diff = STOCK_STATUS_ORDER[a.status] - STOCK_STATUS_ORDER[b.status];
        if (diff !== 0) return diff;
        return a.item.name.localeCompare(b.item.name);
      });
  }, [alertsOnly, kindFilter, search, snapshot]);

  const filteredBatches = useMemo(() => {
    if (!snapshot) return [];
    const term = search.trim().toLowerCase();
    return snapshot.batches.filter((batch) => {
      if (alertsOnly) {
        const exp = getBatchExpiryStatus(batch, 60);
        if (exp !== 'near_expiry' && exp !== 'expired') return false;
      }
      if (!term) return true;
      return (
        batch.medication_name.toLowerCase().includes(term) ||
        batch.batch_number.toLowerCase().includes(term) ||
        (batch.supplier_name ?? '').toLowerCase().includes(term)
      );
    });
  }, [alertsOnly, search, snapshot]);

  const filteredMovements = useMemo(() => {
    if (!snapshot) return [];
    const term = search.trim().toLowerCase();
    if (!term) return snapshot.movements;
    return snapshot.movements.filter(
      (mov) =>
        mov.productName.toLowerCase().includes(term) ||
        (mov.productSku ?? '').toLowerCase().includes(term) ||
        (mov.reference ?? '').toLowerCase().includes(term) ||
        (mov.notes ?? '').toLowerCase().includes(term),
    );
  }, [search, snapshot]);

  const openReceiveForRow = (row: HealthcareInventoryRow) => {
    if (row.item.kind === 'drug') {
      setReceiveDrugTarget({
        open: true,
        name: row.item.name,
        productId: row.item.id,
      });
    } else {
      setSupplyModal({
        open: true,
        productId: row.item.id,
        mode: 'purchase',
      });
    }
  };

  const openAdjustForRow = (row: HealthcareInventoryRow) => {
    if (row.item.kind === 'drug') {
      const matchingBatch = snapshot?.batches.find(
        (b) =>
          Number(b.quantity_on_hand) > 0 &&
          (b.product_id ? b.product_id === row.item.id : b.medication_name.toLowerCase() === row.item.name.toLowerCase()),
      );
      if (matchingBatch) {
        setAdjustBatchTarget(matchingBatch);
        return;
      }
    }
    setSupplyModal({
      open: true,
      productId: row.item.id,
      mode: 'adjustment_out',
    });
  };

  if (!businessId) {
    return (
      <div className="ledgr-specialised-workspace healthcare-workspace mx-auto max-w-[1280px] px-4 py-6">
        <ErrorNotice message={t('healthcare.workspace.noBusiness')} />
      </div>
    );
  }

  const allCatalogueItems = snapshot?.items.map((r) => r.item) ?? [];
  const locations = snapshot?.locations ?? [];

  return (
    <div className="ledgr-specialised-workspace healthcare-workspace mx-auto max-w-[1280px] space-y-5 px-4 py-6">
      <header className="flex flex-wrap items-start justify-between gap-3">
        <div className="flex items-start gap-3">
          <span className="inline-flex h-11 w-11 items-center justify-center rounded-xl bg-brand-50 text-brand-700">
            <Boxes className="h-5 w-5" aria-hidden />
          </span>
          <div>
            <h1 className="text-xl font-semibold text-gray-900">
              {t('healthcare.inventory.title', 'Medical & Pharmacy Inventory')}
            </h1>
            <p className="text-sm text-gray-500">
              {t(
                'healthcare.inventory.subtitle',
                'Track medicines, FEFO drug batches, medical consumables, and clinic supplies across storage locations.',
              )}
            </p>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <Link
            to="/healthcare/pharmacy"
            className="inline-flex items-center gap-1.5 rounded-xl border border-gray-200 bg-white px-3 py-2 text-xs font-semibold text-gray-700 hover:bg-gray-50"
          >
            <Pill className="h-3.5 w-3.5 text-emerald-600" aria-hidden />
            {t('healthcare.pharmacy.title', 'Pharmacy & Dispensary')}
          </Link>
          <Link
            to="/healthcare/catalogue"
            className="inline-flex items-center gap-1.5 rounded-xl border border-gray-200 bg-white px-3 py-2 text-xs font-semibold text-gray-700 hover:bg-gray-50"
          >
            <ClipboardList className="h-3.5 w-3.5 text-brand-600" aria-hidden />
            {t('healthcare.catalogue.title', 'Drug & Service Catalogue')}
          </Link>
          <Button
            variant="secondary"
            size="sm"
            disabled={!canWrite}
            onClick={() => setStoreModalOpen(true)}
          >
            <Building2 className="h-4 w-4" aria-hidden />
            {t('healthcare.inventory.addStore', 'Add Store')}
          </Button>
          <Button
            variant="secondary"
            size="sm"
            disabled={!canWrite}
            onClick={() => setSupplyModal({ open: true, productId: null, mode: 'purchase' })}
          >
            <PackagePlus className="h-4 w-4" aria-hidden />
            {t('healthcare.inventory.receiveSupplies', 'Receive Supplies')}
          </Button>
          <Button
            variant="secondary"
            size="sm"
            disabled={!canWrite}
            onClick={() => setReceiveDrugTarget({ open: true, name: '', productId: null })}
          >
            <Pill className="h-4 w-4" aria-hidden />
            {t('healthcare.inventory.receiveDrugBatch', 'Receive Drug Batch')}
          </Button>
          <Button
            size="sm"
            disabled={!canWriteCatalogue}
            onClick={() => {
              setEditItem(null);
              setCatalogueModalOpen(true);
            }}
          >
            <Plus className="h-4 w-4" aria-hidden />
            {t('healthcare.inventory.addItem', 'New Medicine / Supply')}
          </Button>
        </div>
      </header>

      {snapshotQuery.error ? (
        <ErrorNotice
          message={
            snapshotQuery.error instanceof Error
              ? snapshotQuery.error.message
              : 'Failed to load healthcare inventory.'
          }
        />
      ) : null}

      <div className="grid grid-cols-2 gap-3 sm:grid-cols-5">
        <div className="rounded-2xl border border-gray-200 bg-white p-4 shadow-xs">
          <p className="text-[11px] font-semibold uppercase tracking-wide text-gray-400">
            {t('healthcare.inventory.kpi.stockValue', 'Total Stock Value')}
          </p>
          <p className="mt-1 text-xl font-bold text-gray-900">
            {formatCurrency(snapshot?.summary.totalStockValue ?? 0, currency, i18n.language)}
          </p>
        </div>
        <div className="rounded-2xl border border-gray-200 bg-white p-4 shadow-xs">
          <p className="text-[11px] font-semibold uppercase tracking-wide text-gray-400">
            {t('healthcare.inventory.kpi.drugs', 'Medicines & Drugs')}
          </p>
          <p className="mt-1 text-2xl font-bold text-emerald-700">
            {snapshot?.summary.drugCount ?? 0}
          </p>
        </div>
        <div className="rounded-2xl border border-gray-200 bg-white p-4 shadow-xs">
          <p className="text-[11px] font-semibold uppercase tracking-wide text-gray-400">
            {t('healthcare.inventory.kpi.supplies', 'Supplies & Devices')}
          </p>
          <p className="mt-1 text-2xl font-bold text-sky-700">
            {snapshot?.summary.supplyAndProductCount ?? 0}
          </p>
        </div>
        <div className="rounded-2xl border border-gray-200 bg-white p-4 shadow-xs">
          <p className="text-[11px] font-semibold uppercase tracking-wide text-gray-400">
            {t('healthcare.inventory.kpi.lowOut', 'Low / Out of Stock')}
          </p>
          <p className="mt-1 text-2xl font-bold text-red-600">
            {(snapshot?.summary.lowStockCount ?? 0) + (snapshot?.summary.outOfStockCount ?? 0)}
          </p>
        </div>
        <div className="rounded-2xl border border-gray-200 bg-white p-4 shadow-xs">
          <p className="text-[11px] font-semibold uppercase tracking-wide text-gray-400">
            {t('healthcare.inventory.kpi.expiring', 'Expiring / Expired')}
          </p>
          <p className="mt-1 text-2xl font-bold text-amber-600">
            {(snapshot?.summary.nearExpiryBatchCount ?? 0) + (snapshot?.summary.expiredBatchCount ?? 0)}
          </p>
        </div>
      </div>

      {/* Navigation tabs + search & filters */}
      <div className="flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-gray-200 bg-white px-4 py-3">
        <div className="flex flex-wrap items-center gap-1.5">
          <button
            type="button"
            onClick={() => setTab('register')}
            className={`inline-flex items-center gap-1.5 rounded-xl px-3 py-1.5 text-xs font-semibold transition ${
              tab === 'register'
                ? 'bg-brand-600 text-white shadow-xs'
                : 'text-gray-600 hover:bg-gray-100'
            }`}
          >
            <PackageCheck className="h-3.5 w-3.5" aria-hidden />
            {t('healthcare.inventory.tabs.register', 'Stock Register')}
          </button>
          <button
            type="button"
            onClick={() => setTab('batches')}
            className={`inline-flex items-center gap-1.5 rounded-xl px-3 py-1.5 text-xs font-semibold transition ${
              tab === 'batches'
                ? 'bg-brand-600 text-white shadow-xs'
                : 'text-gray-600 hover:bg-gray-100'
            }`}
          >
            <CalendarClock className="h-3.5 w-3.5" aria-hidden />
            {t('healthcare.inventory.tabs.batches', 'Drug Batches (FEFO)')}
          </button>
          <button
            type="button"
            onClick={() => setTab('movements')}
            className={`inline-flex items-center gap-1.5 rounded-xl px-3 py-1.5 text-xs font-semibold transition ${
              tab === 'movements'
                ? 'bg-brand-600 text-white shadow-xs'
                : 'text-gray-600 hover:bg-gray-100'
            }`}
          >
            <ArrowDownUp className="h-3.5 w-3.5" aria-hidden />
            {t('healthcare.inventory.tabs.movements', 'Stock Movements')}
          </button>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <div className="relative">
            <Search
              className="pointer-events-none absolute left-3 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-gray-400"
              aria-hidden
            />
            <input
              type="search"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder={t(
                'healthcare.inventory.searchPlaceholder',
                'Search item, SKU, batch, or ref…',
              )}
              className="w-56 rounded-xl border border-gray-200 bg-gray-50 py-1.5 pl-8 pr-3 text-xs text-gray-800 outline-none focus:border-brand-400 focus:bg-white"
            />
          </div>
          <label className="inline-flex cursor-pointer items-center gap-1.5 rounded-xl border border-gray-200 px-2.5 py-1.5 text-xs font-medium text-gray-700 hover:bg-gray-50">
            <input
              type="checkbox"
              checked={alertsOnly}
              onChange={(e) => setAlertsOnly(e.target.checked)}
              className="h-3.5 w-3.5 rounded border-gray-300 text-brand-600 focus:ring-brand-500"
            />
            <AlertTriangle className="h-3.5 w-3.5 text-amber-500" aria-hidden />
            {t('healthcare.inventory.alertsOnly', 'Low / Expiring Only')}
          </label>
        </div>
      </div>

      {snapshotQuery.isLoading ? <LoadingNotice label={t('healthcare.inventory.loading', 'Loading medical inventory…')} /> : null}

      {!snapshotQuery.isLoading && tab === 'register' ? (
        <div className="space-y-3">
          <div className="flex flex-wrap items-center gap-1.5">
            {INVENTORY_KIND_FILTERS.map((kind) => (
              <button
                key={kind}
                type="button"
                onClick={() => setKindFilter(kind)}
                className={`rounded-full px-3 py-1 text-xs font-semibold transition ${
                  kindFilter === kind
                    ? 'bg-gray-900 text-white'
                    : 'border border-gray-200 bg-white text-gray-600 hover:bg-gray-50'
                }`}
              >
                {kind === 'all'
                  ? t('healthcare.inventory.filters.all', 'All Stock Items')
                  : KIND_BADGE[kind].label}
              </button>
            ))}
          </div>

          {trackedRows.length === 0 ? (
            <div className="rounded-2xl border border-dashed border-gray-300 bg-white px-6 py-10 text-center text-sm text-gray-500">
              {t(
                'healthcare.inventory.emptyRegister',
                'No tracked medicines or supplies match the current filter. Add a medicine or medical supply to begin tracking stock.',
              )}
            </div>
          ) : (
            <div className="overflow-x-auto rounded-2xl border border-gray-200 bg-white shadow-xs">
              <table className="min-w-full divide-y divide-gray-200 text-sm">
                <thead className="bg-gray-50 text-left text-[11px] font-semibold uppercase tracking-wide text-gray-500">
                  <tr>
                    <th className="px-4 py-3">{t('healthcare.inventory.col.item', 'Item')}</th>
                    <th className="px-4 py-3">{t('healthcare.inventory.col.category', 'Category')}</th>
                    <th className="px-4 py-3">{t('healthcare.inventory.col.onHand', 'On Hand')}</th>
                    <th className="px-4 py-3">{t('healthcare.inventory.col.status', 'Status')}</th>
                    <th className="px-4 py-3">{t('healthcare.inventory.col.expiryOrStore', 'Expiry / Store')}</th>
                    <th className="px-4 py-3 text-right">{t('healthcare.inventory.col.value', 'Stock Value')}</th>
                    <th className="px-4 py-3 text-right">{t('healthcare.inventory.col.actions', 'Actions')}</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-gray-100">
                  {trackedRows.map((row) => {
                    const statusBadge = STATUS_BADGE[row.status];
                    const kindBadge = KIND_BADGE[row.item.kind];
                    return (
                      <tr key={row.item.id} className="hover:bg-gray-50/70">
                        <td className="px-4 py-3">
                          <p className="font-semibold text-gray-900">{row.item.name}</p>
                          <p className="text-xs text-gray-500">
                            {[row.item.strength, row.item.dosage_form, row.item.sku]
                              .filter(Boolean)
                              .join(' · ') || row.item.unit_of_measure}
                          </p>
                        </td>
                        <td className="px-4 py-3">
                          <span
                            className={`inline-flex rounded-full px-2 py-0.5 text-[11px] font-semibold ${kindBadge.cls}`}
                          >
                            {kindBadge.label}
                          </span>
                        </td>
                        <td className="px-4 py-3">
                          <p className="font-semibold text-gray-900">
                            {row.onHand} <span className="text-xs font-normal text-gray-500">{row.item.unit_of_measure}</span>
                          </p>
                          {row.item.reorder_level != null ? (
                            <p className="text-[11px] text-gray-400">
                              Reorder at {row.item.reorder_level}
                            </p>
                          ) : null}
                        </td>
                        <td className="px-4 py-3">
                          <span
                            className={`inline-flex rounded-full px-2 py-0.5 text-[11px] font-semibold ${statusBadge.cls}`}
                          >
                            {t(statusBadge.labelKey, statusBadge.fallback)}
                          </span>
                        </td>
                        <td className="px-4 py-3 text-xs text-gray-600">
                          {row.item.kind === 'drug' ? (
                            row.nearestExpiry ? (
                              <span>
                                Exp: <strong>{row.nearestExpiry}</strong> ({row.batchCount}{' '}
                                {row.batchCount === 1 ? 'batch' : 'batches'})
                              </span>
                            ) : (
                              <span className="text-gray-400">No active batch</span>
                            )
                          ) : row.locationBreakdown.length > 0 ? (
                            <span>
                              {row.locationBreakdown
                                .map((b) => `${b.locationName}: ${b.quantity}`)
                                .join(' · ')}
                            </span>
                          ) : (
                            <span className="text-gray-400">Main Clinic Store</span>
                          )}
                        </td>
                        <td className="px-4 py-3 text-right">
                          <p className="font-semibold text-gray-900">
                            {formatCurrency(row.totalValue, currency, i18n.language)}
                          </p>
                          <p className="text-[11px] text-gray-400">
                            @ {formatCurrency(row.unitCost, currency, i18n.language)}
                          </p>
                        </td>
                        <td className="px-4 py-3">
                          <div className="flex flex-wrap justify-end gap-1.5">
                            {row.item.track_inventory ? (
                              <>
                                <button
                                  type="button"
                                  disabled={!canWrite}
                                  onClick={() => openReceiveForRow(row)}
                                  className="inline-flex items-center gap-1 rounded-lg border border-emerald-200 bg-emerald-50 px-2 py-1 text-[11px] font-semibold text-emerald-700 hover:bg-emerald-100 disabled:opacity-50"
                                >
                                  <PackagePlus className="h-3 w-3" aria-hidden />
                                  {t('healthcare.inventory.receive', 'Receive')}
                                </button>
                                <button
                                  type="button"
                                  disabled={!canWrite}
                                  onClick={() => openAdjustForRow(row)}
                                  className="inline-flex items-center gap-1 rounded-lg border border-gray-200 bg-white px-2 py-1 text-[11px] font-semibold text-gray-700 hover:bg-gray-50 disabled:opacity-50"
                                >
                                  <SlidersHorizontal className="h-3 w-3" aria-hidden />
                                  {t('healthcare.inventory.adjust', 'Adjust / Issue')}
                                </button>
                              </>
                            ) : null}
                          </div>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}
        </div>
      ) : null}

      {!snapshotQuery.isLoading && tab === 'batches' ? (
        filteredBatches.length === 0 ? (
          <div className="rounded-2xl border border-dashed border-gray-300 bg-white px-6 py-10 text-center text-sm text-gray-500">
            {t(
              'healthcare.inventory.emptyBatches',
              'No medication batches found. Receive a drug batch to start FEFO expiry tracking.',
            )}
          </div>
        ) : (
          <div className="overflow-x-auto rounded-2xl border border-gray-200 bg-white shadow-xs">
            <table className="min-w-full divide-y divide-gray-200 text-sm">
              <thead className="bg-gray-50 text-left text-[11px] font-semibold uppercase tracking-wide text-gray-500">
                <tr>
                  <th className="px-4 py-3">Medication</th>
                  <th className="px-4 py-3">Batch #</th>
                  <th className="px-4 py-3">Supplier / Storage</th>
                  <th className="px-4 py-3">Expiry</th>
                  <th className="px-4 py-3">Qty On Hand</th>
                  <th className="px-4 py-3 text-right">Value</th>
                  <th className="px-4 py-3 text-right">Action</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-gray-100">
                {filteredBatches.map((batch) => {
                  const expStatus = getBatchExpiryStatus(batch, 60);
                  const daysLeft = daysUntilExpiry(batch);
                  const expCls =
                    expStatus === 'expired'
                      ? 'bg-red-50 text-red-700'
                      : expStatus === 'near_expiry'
                        ? 'bg-amber-50 text-amber-800'
                        : 'bg-emerald-50 text-emerald-700';
                  return (
                    <tr key={batch.id} className="hover:bg-gray-50/70">
                      <td className="px-4 py-3">
                        <p className="font-semibold text-gray-900">{batch.medication_name}</p>
                        <p className="text-xs text-gray-500">
                          {batch.received_date ? `Received ${batch.received_date}` : 'FEFO batch'}
                        </p>
                      </td>
                      <td className="px-4 py-3 font-mono text-xs text-gray-700">
                        {batch.batch_number}
                      </td>
                      <td className="px-4 py-3 text-xs text-gray-600">
                        <p>{batch.supplier_name || '—'}</p>
                        <p className="text-[11px] text-gray-400">
                          {batch.storage_location || 'Pharmacy Dispensary'}
                        </p>
                      </td>
                      <td className="px-4 py-3">
                        <span className={`inline-flex rounded-full px-2 py-0.5 text-[11px] font-semibold ${expCls}`}>
                          {batch.expiry_date} ({daysLeft < 0 ? `${Math.abs(daysLeft)}d overdue` : `${daysLeft}d`})
                        </span>
                      </td>
                      <td className="px-4 py-3 text-sm font-semibold text-gray-900">
                        {batch.quantity_on_hand} / {batch.quantity_received}
                      </td>
                      <td className="px-4 py-3 text-right font-medium text-gray-900">
                        {formatCurrency(
                          Number(batch.quantity_on_hand) * Number(batch.unit_cost || 0),
                          currency,
                          i18n.language,
                        )}
                      </td>
                      <td className="px-4 py-3 text-right">
                        <button
                          type="button"
                          disabled={!canWrite}
                          onClick={() => setAdjustBatchTarget(batch)}
                          className="inline-flex items-center gap-1 rounded-lg border border-gray-200 bg-white px-2.5 py-1 text-[11px] font-semibold text-gray-700 hover:bg-gray-50 disabled:opacity-50"
                        >
                          <SlidersHorizontal className="h-3 w-3" aria-hidden />
                          {t('healthcare.inventory.adjustBatchBtn', 'Adjust / Write-Off')}
                        </button>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )
      ) : null}

      {!snapshotQuery.isLoading && tab === 'movements' ? (
        filteredMovements.length === 0 ? (
          <div className="rounded-2xl border border-dashed border-gray-300 bg-white px-6 py-10 text-center text-sm text-gray-500">
            {t(
              'healthcare.inventory.emptyMovements',
              'No stock movements recorded yet. Receive medicines or medical supplies to generate an audit trail.',
            )}
          </div>
        ) : (
          <div className="overflow-x-auto rounded-2xl border border-gray-200 bg-white shadow-xs">
            <table className="min-w-full divide-y divide-gray-200 text-sm">
              <thead className="bg-gray-50 text-left text-[11px] font-semibold uppercase tracking-wide text-gray-500">
                <tr>
                  <th className="px-4 py-3">Date</th>
                  <th className="px-4 py-3">Item</th>
                  <th className="px-4 py-3">Location</th>
                  <th className="px-4 py-3">Movement</th>
                  <th className="px-4 py-3 text-right">Qty</th>
                  <th className="px-4 py-3 text-right">Unit Cost</th>
                  <th className="px-4 py-3">Reference / Notes</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-gray-100">
                {filteredMovements.map((mov) => {
                  const isOut =
                    mov.movementType.includes('out') ||
                    mov.movementType === 'sale' ||
                    mov.quantity < 0;
                  return (
                    <tr key={mov.id} className="hover:bg-gray-50/70">
                      <td className="px-4 py-3 text-xs text-gray-600">{mov.movementDate}</td>
                      <td className="px-4 py-3">
                        <p className="font-semibold text-gray-900">{mov.productName}</p>
                        {mov.productSku ? (
                          <p className="text-[11px] text-gray-400">{mov.productSku}</p>
                        ) : null}
                      </td>
                      <td className="px-4 py-3 text-xs text-gray-600">{mov.locationName}</td>
                      <td className="px-4 py-3">
                        <span
                          className={`inline-flex rounded-full px-2 py-0.5 text-[11px] font-semibold ${
                            isOut ? 'bg-amber-50 text-amber-800' : 'bg-emerald-50 text-emerald-700'
                          }`}
                        >
                          {mov.movementType.replace(/_/g, ' ')}
                        </span>
                      </td>
                      <td
                        className={`px-4 py-3 text-right font-semibold ${
                          isOut ? 'text-amber-700' : 'text-emerald-700'
                        }`}
                      >
                        {isOut ? `-${Math.abs(mov.quantity)}` : `+${Math.abs(mov.quantity)}`}
                      </td>
                      <td className="px-4 py-3 text-right text-xs text-gray-700">
                        {formatCurrency(mov.unitCost, currency, i18n.language)}
                      </td>
                      <td className="px-4 py-3 text-xs text-gray-600">
                        {[mov.reference, mov.notes].filter(Boolean).join(' — ') || '—'}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )
      ) : null}

      <CatalogueItemModal
        open={catalogueModalOpen}
        item={editItem}
        businessId={businessId}
        currency={currency}
        canWrite={canWriteCatalogue}
        canDelete={canDelete || isPlatformAdmin}
        onClose={() => {
          setCatalogueModalOpen(false);
          setEditItem(null);
        }}
        onSaved={() => {
          invalidate();
          setCatalogueModalOpen(false);
          setEditItem(null);
        }}
      />

      <ReceiveMedicationBatchModal
        open={receiveDrugTarget.open}
        businessId={businessId}
        canWrite={canWrite}
        defaultMedicationName={receiveDrugTarget.name}
        defaultProductId={receiveDrugTarget.productId}
        onClose={() => setReceiveDrugTarget({ open: false, name: '', productId: null })}
        onCreated={() => {
          invalidate();
          setReceiveDrugTarget({ open: false, name: '', productId: null });
        }}
      />

      <SupplyStockMovementModal
        open={supplyModal.open}
        onClose={() => setSupplyModal({ open: false, productId: null, mode: 'purchase' })}
        businessId={businessId}
        canWrite={canWrite}
        items={allCatalogueItems}
        locations={locations}
        defaultProductId={supplyModal.productId}
        defaultMode={supplyModal.mode}
        onSaved={() => {
          invalidate();
          setSupplyModal({ open: false, productId: null, mode: 'purchase' });
        }}
      />

      <AdjustBatchStockModal
        batch={adjustBatchTarget}
        onClose={() => setAdjustBatchTarget(null)}
        businessId={businessId}
        canWrite={canWrite}
        onSaved={() => {
          invalidate();
          setAdjustBatchTarget(null);
        }}
      />

      <CreateClinicStoreModal
        open={storeModalOpen}
        onClose={() => setStoreModalOpen(false)}
        businessId={businessId}
        canWrite={canWrite}
        onSaved={() => {
          invalidate();
          setStoreModalOpen(false);
        }}
      />
    </div>
  );
}

export const MedicalInventoryStation = HealthcareInventoryPage;
export default HealthcareInventoryPage;
