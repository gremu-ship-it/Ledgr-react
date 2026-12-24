import { useState, type FormEvent } from 'react';
import { useQuery } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import { PackagePlus } from 'lucide-react';
import { Button } from '@/components/ui/Button';
import { ErrorNotice } from '@/components/healthcare/healthcareUi';
import { HealthcareBranchSelect } from '@/components/healthcare/HealthcareBranchSelect';
import { useHealthcareBranchSelection } from '@/hooks/useHealthcareBranchSelection';
import { HealthcareModal } from '@/components/healthcare/HealthcareModal';
import { repos } from '@/lib/repositories';
import { listHealthcareCatalogue } from '@/services/healthcareCatalogueService';
import {
  addDaysToDateKey,
  createMedicationBatch,
  toDateKey,
} from '@/services/pharmacyService';
import type { MedicationBatch } from '@/types/healthcare';

const INPUT_CLASS =
  'mt-1 w-full rounded-xl border border-gray-300 bg-white px-3 py-2 text-sm text-gray-900 outline-none focus:border-brand-500 focus:ring-2 focus:ring-brand-100';

/** Receives a physical delivery into the pharmacy store as one FEFO batch. */
interface ReceiveBatchProps {
  open: boolean;
  onClose: () => void;
  businessId: string | null;
  canWrite: boolean;
  defaultMedicationName?: string;
  /** Optional products.id when the delivery is recorded from the catalogue. */
  defaultProductId?: string | null;
  onCreated?: (batch: MedicationBatch) => void;
}

export function ReceiveMedicationBatchModal({
  open,
  defaultMedicationName = '',
  defaultProductId = null,
  ...props
}: ReceiveBatchProps) {
  if (!open) return null;
  return (
    <ReceiveBatchBody
      key={`${defaultMedicationName}-${defaultProductId ?? ''}`}
      defaultMedicationName={defaultMedicationName}
      defaultProductId={defaultProductId ?? null}
      {...props}
    />
  );
}

function ReceiveBatchBody({
  onClose,
  businessId,
  canWrite,
  defaultMedicationName,
  defaultProductId,
  onCreated,
}: Omit<ReceiveBatchProps, 'open'> & { defaultMedicationName: string; defaultProductId: string | null }) {
  const { t } = useTranslation();
  const today = toDateKey();
  const earliestExpiry = addDaysToDateKey(today, 1);
  const [medicationName, setMedicationName] = useState(defaultMedicationName);
  const [productId, setProductId] = useState(defaultProductId ?? '');
  const [locationId, setLocationId] = useState('');
  const [batchNumber, setBatchNumber] = useState('');
  const [quantity, setQuantity] = useState('');
  const [unitCost, setUnitCost] = useState('');
  const [expiryDate, setExpiryDate] = useState('');
  const [receivedDate, setReceivedDate] = useState(today);
  const [supplierName, setSupplierName] = useState('');
  const [storageLocation, setStorageLocation] = useState('');
  const [notes, setNotes] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [isSaving, setIsSaving] = useState(false);
  const branchSelection = useHealthcareBranchSelection(businessId);
  const productsQuery = useQuery({
    queryKey: ['healthcare', 'receive-medication-products', businessId],
    queryFn: () => listHealthcareCatalogue(businessId as string, { kind: 'drug' }),
    enabled: Boolean(businessId),
    staleTime: 60_000,
  });
  const locationsQuery = useQuery({
    queryKey: ['healthcare', 'receive-medication-locations', businessId],
    queryFn: () => repos.inventory.findLocations(businessId as string),
    enabled: Boolean(businessId),
    staleTime: 60_000,
  });
  const products = (productsQuery.data ?? []).filter(
    (product) => product.business_id === businessId && product.is_active && product.kind === 'drug',
  );
  const branchLocations = (locationsQuery.data ?? []).filter(
    (location) => location.business_id === businessId
      && location.branch_id === branchSelection.branchId
      && location.is_active,
  );
  const selectedLocationId = branchLocations.some((location) => location.id === locationId)
    ? locationId
    : '';

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    if (!businessId) return;
    setError(null);
    if (branchSelection.requiresSelection && !branchSelection.branchId) {
      setError(t('healthcare.branch.required', 'Select a healthcare branch before continuing.'));
      return;
    }
    if (branchSelection.error) {
      setError(branchSelection.error instanceof Error ? branchSelection.error.message : t('healthcare.branch.loadError', 'Could not load branches.'));
      return;
    }
    if (productsQuery.isLoading || locationsQuery.isLoading) {
      setError(t('healthcare.pharmacy.receive.referencesLoading', 'Wait for catalogue products and branch locations to finish loading.'));
      return;
    }
    if (productsQuery.error) {
      setError(t('healthcare.pharmacy.receive.productLoadError', 'Could not load medication products.'));
      return;
    }
    if (locationsQuery.error) {
      setError(t('healthcare.pharmacy.receive.locationLoadError', 'Could not load inventory locations.'));
      return;
    }
    if (!products.some((product) => product.id === productId)) {
      setError(t('healthcare.pharmacy.receive.productRequired', 'Select an active catalogue medication product.'));
      return;
    }
    if (!branchLocations.some((location) => location.id === locationId)) {
      setError(t('healthcare.pharmacy.receive.locationRequired', 'Select an active inventory location for this branch. Branch defaults are not selected automatically.'));
      return;
    }
    setIsSaving(true);
    try {
      const batch = await createMedicationBatch({
        businessId,
        productId,
        locationId,
        branchId: branchSelection.branchId,
        medicationName,
        batchNumber,
        quantityReceived: Number(quantity),
        unitCost: Number(unitCost || 0),
        expiryDate,
        receivedDate: receivedDate || today,
        supplierName,
        storageLocation,
        notes,
      });
      onCreated?.(batch);
      onClose();
    } catch (submitError) {
      setError(
        submitError instanceof Error
          ? submitError.message
          : t('healthcare.pharmacy.receive.error'),
      );
    } finally {
      setIsSaving(false);
    }
  };

  return (
    <HealthcareModal
      open
      titleId="receive-batch-title"
      title={t('healthcare.pharmacy.receive.title')}
      subtitle={t('healthcare.pharmacy.receive.subtitle')}
      closeLabel={t('healthcare.common.close')}
      onClose={onClose}
      width="max-w-2xl"
      footer={
        <>
          <Button variant="secondary" onClick={onClose}>
            {t('healthcare.common.cancel')}
          </Button>
          <Button
            type="submit"
            form="receive-batch-form"
            isLoading={isSaving}
            disabled={
              !canWrite
              || !products.some((product) => product.id === productId)
              || !selectedLocationId
              || productsQuery.isLoading
              || locationsQuery.isLoading
            }
          >
            <PackagePlus className="h-4 w-4" aria-hidden />
            {t('healthcare.pharmacy.receive.submit')}
          </Button>
        </>
      }
    >
      <form id="receive-batch-form" onSubmit={submit} className="space-y-4">
        {error ? <ErrorNotice message={error} /> : null}
        {branchSelection.error && <ErrorNotice message={branchSelection.error instanceof Error ? branchSelection.error.message : t('healthcare.branch.loadError', 'Could not load branches.')} />}
        {productsQuery.error && <ErrorNotice message={productsQuery.error instanceof Error ? productsQuery.error.message : t('healthcare.pharmacy.receive.productLoadError', 'Could not load medication products.')} />}
        {locationsQuery.error && <ErrorNotice message={locationsQuery.error instanceof Error ? locationsQuery.error.message : t('healthcare.pharmacy.receive.locationLoadError', 'Could not load inventory locations.')} />}
        <HealthcareBranchSelect branches={branchSelection.branches} value={branchSelection.branchId} required={branchSelection.requiresSelection} disabled={branchSelection.isLoading || branchSelection.locked} onChange={branchSelection.setBranchId} />
        {!canWrite ? (
          <div className="rounded-xl border border-amber-200 bg-amber-50 px-3 py-2 text-xs text-amber-800">
            {t('healthcare.pharmacy.receive.readOnly')}
          </div>
        ) : null}

        <div className="grid gap-3 sm:grid-cols-2">
          <label className="block">
            <span className="text-xs font-semibold text-gray-600">
              {t('healthcare.pharmacy.receive.catalogueProduct', 'Catalogue medication')} <span className="text-red-600">*</span>
            </span>
            <select
              required
              value={productId}
              disabled={productsQuery.isLoading || products.length === 0}
              onChange={(event) => {
                const nextProductId = event.target.value;
                const product = products.find((item) => item.id === nextProductId);
                setProductId(nextProductId);
                if (!medicationName.trim() && product) setMedicationName(product.name);
                if (!unitCost && product) setUnitCost(String(product.purchase_price || 0));
              }}
              className={INPUT_CLASS}
            >
              <option value="">{t('healthcare.pharmacy.receive.chooseProduct', 'Select an active catalogue drug')}</option>
              {products.map((product) => (
                <option key={product.id} value={product.id}>
                  {product.name}{product.strength ? ` · ${product.strength}` : ''}{product.sku ? ` (${product.sku})` : ''}
                </option>
              ))}
            </select>
            <span className="mt-1 block text-[11px] text-gray-500">
              {t('healthcare.pharmacy.receive.productIdentityHint', 'Product identity is selected explicitly; matching the name alone is not used.')}
            </span>
          </label>

          <label className="block">
            <span className="text-xs font-semibold text-gray-600">
              {t('healthcare.pharmacy.receive.physicalLocation', 'Physical inventory location')} <span className="text-red-600">*</span>
            </span>
            <select
              required
              value={selectedLocationId}
              disabled={!branchSelection.branchId || locationsQuery.isLoading}
              onChange={(event) => setLocationId(event.target.value)}
              className={INPUT_CLASS}
            >
              <option value="">{t('healthcare.pharmacy.receive.chooseLocation', 'Select the actual branch store')}</option>
              {branchLocations.map((location) => (
                <option key={location.id} value={location.id}>{location.name}</option>
              ))}
            </select>
            <span className="mt-1 block text-[11px] text-gray-500">
              {t('healthcare.pharmacy.receive.locationIdentityHint', 'Choose the store holding this delivery. Branch defaults are not selected automatically.')}
            </span>
          </label>

          <label className="block sm:col-span-2">
            <span className="text-xs font-semibold text-gray-600">
              {t('healthcare.pharmacy.receive.medicationName')}
            </span>
            <input
              type="text"
              required
              value={medicationName}
              onChange={(event) => setMedicationName(event.target.value)}
              placeholder={t('healthcare.pharmacy.receive.medicationPlaceholder')}
              className={INPUT_CLASS}
            />
          </label>

          <label className="block">
            <span className="text-xs font-semibold text-gray-600">
              {t('healthcare.pharmacy.receive.batchNumber')}
            </span>
            <input
              type="text"
              required
              value={batchNumber}
              onChange={(event) => setBatchNumber(event.target.value)}
              placeholder={t('healthcare.pharmacy.receive.batchPlaceholder')}
              className={INPUT_CLASS}
            />
          </label>

          <label className="block">
            <span className="text-xs font-semibold text-gray-600">
              {t('healthcare.pharmacy.receive.quantity')}
            </span>
            <input
              type="number"
              required
              min={0.01}
              step="0.01"
              value={quantity}
              onChange={(event) => setQuantity(event.target.value)}
              className={INPUT_CLASS}
            />
          </label>

          <label className="block">
            <span className="text-xs font-semibold text-gray-600">
              {t('healthcare.pharmacy.receive.unitCost')}
            </span>
            <input
              type="number"
              min={0}
              step="0.01"
              value={unitCost}
              onChange={(event) => setUnitCost(event.target.value)}
              className={INPUT_CLASS}
            />
          </label>

          <label className="block">
            <span className="text-xs font-semibold text-gray-600">
              {t('healthcare.pharmacy.receive.expiryDate')}
            </span>
            <input
              type="date"
              required
              min={earliestExpiry}
              value={expiryDate}
              onChange={(event) => setExpiryDate(event.target.value)}
              className={INPUT_CLASS}
            />
            <span className="mt-1 block text-[11px] text-gray-400">
              {t('healthcare.pharmacy.receive.expiryHint')}
            </span>
          </label>

          <label className="block">
            <span className="text-xs font-semibold text-gray-600">
              {t('healthcare.pharmacy.receive.receivedDate')}
            </span>
            <input
              type="date"
              value={receivedDate}
              onChange={(event) => setReceivedDate(event.target.value)}
              className={INPUT_CLASS}
            />
          </label>

          <label className="block">
            <span className="text-xs font-semibold text-gray-600">
              {t('healthcare.pharmacy.receive.supplier')}
            </span>
            <input
              type="text"
              value={supplierName}
              onChange={(event) => setSupplierName(event.target.value)}
              className={INPUT_CLASS}
            />
          </label>

          <label className="block">
            <span className="text-xs font-semibold text-gray-600">
              {t('healthcare.pharmacy.receive.storageLocation')}
            </span>
            <input
              type="text"
              value={storageLocation}
              onChange={(event) => setStorageLocation(event.target.value)}
              placeholder={t('healthcare.pharmacy.receive.storagePlaceholder')}
              className={INPUT_CLASS}
            />
          </label>

          <label className="block sm:col-span-2">
            <span className="text-xs font-semibold text-gray-600">
              {t('healthcare.pharmacy.receive.notes')}
            </span>
            <textarea
              rows={2}
              value={notes}
              onChange={(event) => setNotes(event.target.value)}
              className={INPUT_CLASS}
            />
          </label>
        </div>
      </form>
    </HealthcareModal>
  );
}
