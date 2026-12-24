import { useRef, useState, type FormEvent } from 'react';
import { useTranslation } from 'react-i18next';
import { ArrowDownUp, Building2, PackagePlus, SlidersHorizontal } from 'lucide-react';
import { Button } from '@/components/ui/Button';
import { ErrorNotice, Field } from '@/components/healthcare/healthcareUi';
import { HealthcareModal } from '@/components/healthcare/HealthcareModal';
import { repos } from '@/lib/repositories';
import { toDateKey } from '@/services/pharmacyService';
import { newSaveClientKey } from '@/services/quickSaveService';
import {
  adjustMedicationBatchStock,
  isHealthcareSupplyMovementItem,
  recordHealthcareSupplyMovement,
} from '@/services/healthcareInventoryService';
import type { Row } from '@/dal/types/database';
import type { HealthcareCatalogueItem } from '@/services/healthcareCatalogueService';
import type { MedicationBatch } from '@/types/healthcare';

const INPUT_CLASS =
  'mt-1 w-full rounded-xl border border-gray-300 bg-white px-3 py-2 text-sm text-gray-900 outline-none focus:border-brand-500 focus:ring-2 focus:ring-brand-100 disabled:bg-gray-50 disabled:text-gray-500';

export type SupplyMovementMode = 'purchase' | 'opening_balance' | 'adjustment_in' | 'adjustment_out';

interface SupplyStockModalProps {
  open: boolean;
  onClose: () => void;
  businessId: string;
  canWrite: boolean;
  items: HealthcareCatalogueItem[];
  locations: Row<'inventory_locations'>[];
  defaultProductId?: string | null;
  defaultMode?: SupplyMovementMode;
  onSaved?: () => void;
}

export function SupplyStockMovementModal({
  open,
  onClose,
  businessId,
  canWrite,
  items,
  locations,
  defaultProductId = null,
  defaultMode = 'purchase',
  onSaved,
}: SupplyStockModalProps) {
  if (!open) return null;
  return (
    <SupplyStockMovementBody
      key={`${defaultProductId ?? 'pick'}-${defaultMode}`}
      onClose={onClose}
      businessId={businessId}
      canWrite={canWrite}
      items={items}
      locations={locations}
      defaultProductId={defaultProductId}
      defaultMode={defaultMode}
      onSaved={onSaved}
    />
  );
}

function SupplyStockMovementBody({
  onClose,
  businessId,
  canWrite,
  items,
  locations,
  defaultProductId,
  defaultMode,
  onSaved,
}: Omit<SupplyStockModalProps, 'open'>) {
  const { t } = useTranslation();
  const trackableItems = items.filter(isHealthcareSupplyMovementItem);
  const initialProduct =
    trackableItems.find((i) => i.id === defaultProductId) ?? trackableItems[0] ?? null;

  const [productId, setProductId] = useState(initialProduct?.id ?? '');
  const [movementType, setMovementType] = useState<SupplyMovementMode>(defaultMode ?? 'purchase');
  const [locationId, setLocationId] = useState(
    (locations.find((l) => l.is_default) ?? locations[0])?.id ?? '',
  );
  const [quantity, setQuantity] = useState('');
  const [unitCost, setUnitCost] = useState(
    initialProduct ? String(initialProduct.purchase_price || 0) : '0',
  );
  const [movementDate, setMovementDate] = useState(toDateKey());
  const [reference, setReference] = useState('');
  const [notes, setNotes] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);

  const handleProductChange = (nextId: string) => {
    setProductId(nextId);
    const matched = trackableItems.find((i) => i.id === nextId);
    if (matched) setUnitCost(String(matched.purchase_price || 0));
  };

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    setError(null);
    setSaving(true);
    try {
      await recordHealthcareSupplyMovement({
        businessId,
        productId,
        locationId: locationId || null,
        movementType,
        quantity: Number(quantity),
        unitCost: Number(unitCost || 0),
        movementDate,
        reference,
        notes,
      });
      onSaved?.();
      onClose();
    } catch (err) {
      setError(
        err instanceof Error
          ? err.message
          : t('healthcare.inventory.movementError', 'Failed to record stock movement.'),
      );
    } finally {
      setSaving(false);
    }
  };

  const requiresReason = movementType !== 'purchase';

  return (
    <HealthcareModal
      open
      titleId="supply-movement-title"
      title={t('healthcare.inventory.movementModal.title', 'Record Medical Stock Movement')}
      subtitle={t(
        'healthcare.inventory.movementModal.subtitle',
        'Receive supplies, set opening balances, or record ward issues and adjustments.',
      )}
      closeLabel={t('healthcare.common.close')}
      onClose={onClose}
      width="max-w-xl"
      footer={
        <>
          <Button variant="secondary" onClick={onClose}>
            {t('healthcare.common.cancel')}
          </Button>
          <Button
            type="submit"
            form="supply-movement-form"
            isLoading={saving}
            disabled={!canWrite || !productId}
          >
            {movementType === 'purchase' ? (
              <PackagePlus className="h-4 w-4" aria-hidden />
            ) : (
              <ArrowDownUp className="h-4 w-4" aria-hidden />
            )}
            {t('healthcare.inventory.movementModal.submit', 'Save Movement')}
          </Button>
        </>
      }
    >
      <form id="supply-movement-form" onSubmit={submit} className="space-y-4">
        {error ? <ErrorNotice message={error} /> : null}
        {trackableItems.length === 0 ? (
          <div className="rounded-xl border border-amber-200 bg-amber-50 px-3 py-2 text-xs text-amber-800">
            {t(
              'healthcare.inventory.movementModal.noItems',
              'Add at least one tracked supply, product, or medicine first.',
            )}
          </div>
        ) : null}

        <div className="grid gap-3 sm:grid-cols-2">
          <Field label={t('healthcare.inventory.movementModal.item', 'Item')} className="sm:col-span-2">
            <select
              required
              value={productId}
              onChange={(e) => handleProductChange(e.target.value)}
              className={INPUT_CLASS}
            >
              {trackableItems.map((item) => (
                <option key={item.id} value={item.id}>
                  {item.name} ({item.kind}) — {item.unit_of_measure}
                </option>
              ))}
            </select>
          </Field>

          <Field label={t('healthcare.inventory.movementModal.type', 'Movement Type')}>
            <select
              value={movementType}
              onChange={(e) => setMovementType(e.target.value as SupplyMovementMode)}
              className={INPUT_CLASS}
            >
              <option value="purchase">
                {t('healthcare.inventory.movementTypes.purchase', 'Supplier Delivery / Purchase')}
              </option>
              <option value="opening_balance">
                {t('healthcare.inventory.movementTypes.opening_balance', 'Opening Stock Balance')}
              </option>
              <option value="adjustment_in">
                {t('healthcare.inventory.movementTypes.adjustment_in', 'Stock Count Gain / Return In')}
              </option>
              <option value="adjustment_out">
                {t('healthcare.inventory.movementTypes.adjustment_out', 'Ward Issue / Consumption / Write-Off')}
              </option>
            </select>
          </Field>

          <Field label={t('healthcare.inventory.movementModal.location', 'Clinic Store / Location')}>
            <select
              value={locationId}
              onChange={(e) => setLocationId(e.target.value)}
              className={INPUT_CLASS}
            >
              {locations.length === 0 ? (
                <option value="">
                  {t('healthcare.inventory.movementModal.autoStore', 'Main Clinic Store (auto-created)')}
                </option>
              ) : (
                locations.map((loc) => (
                  <option key={loc.id} value={loc.id}>
                    {loc.name}
                  </option>
                ))
              )}
            </select>
          </Field>

          <Field label={t('healthcare.inventory.movementModal.quantity', 'Quantity')}>
            <input
              type="number"
              required
              min={0.01}
              step="0.01"
              value={quantity}
              onChange={(e) => setQuantity(e.target.value)}
              className={INPUT_CLASS}
            />
          </Field>

          <Field label={t('healthcare.inventory.movementModal.unitCost', 'Unit Cost')}>
            <input
              type="number"
              min={0}
              step="0.01"
              value={unitCost}
              onChange={(e) => setUnitCost(e.target.value)}
              className={INPUT_CLASS}
            />
          </Field>

          <Field label={t('healthcare.inventory.movementModal.date', 'Date')}>
            <input
              type="date"
              required
              value={movementDate}
              onChange={(e) => setMovementDate(e.target.value)}
              className={INPUT_CLASS}
            />
          </Field>

          <Field
            label={
              requiresReason
                ? t('healthcare.inventory.movementModal.referenceRequired', 'Reason / Reference *')
                : t('healthcare.inventory.movementModal.reference', 'GRN / Invoice Ref')
            }
          >
            <input
              type="text"
              required={requiresReason}
              value={reference}
              onChange={(e) => setReference(e.target.value)}
              placeholder={
                movementType === 'adjustment_out'
                  ? 'e.g. Issued to Maternity Ward / Damaged'
                  : 'e.g. GRN-2026-014'
              }
              className={INPUT_CLASS}
            />
          </Field>

          <Field label={t('healthcare.inventory.movementModal.notes', 'Notes')} className="sm:col-span-2">
            <textarea
              rows={2}
              value={notes}
              onChange={(e) => setNotes(e.target.value)}
              className={INPUT_CLASS}
            />
          </Field>
        </div>
      </form>
    </HealthcareModal>
  );
}

interface AdjustBatchModalProps {
  batch: MedicationBatch | null;
  onClose: () => void;
  businessId: string;
  canWrite: boolean;
  onSaved?: () => void;
}

export function AdjustBatchStockModal({
  batch,
  onClose,
  businessId,
  canWrite,
  onSaved,
}: AdjustBatchModalProps) {
  if (!batch) return null;
  return (
    <AdjustBatchStockBody
      key={batch.id}
      batch={batch}
      onClose={onClose}
      businessId={businessId}
      canWrite={canWrite}
      onSaved={onSaved}
    />
  );
}

function AdjustBatchStockBody({
  batch,
  onClose,
  businessId,
  canWrite,
  onSaved,
}: Omit<AdjustBatchModalProps, 'batch'> & { batch: MedicationBatch }) {
  const { t } = useTranslation();
  const [direction, setDirection] = useState<'out' | 'in'>('out');
  const [quantity, setQuantity] = useState('');
  const [reason, setReason] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const adjustmentRequest = useRef({ fingerprint: '', clientKey: newSaveClientKey(), movementDate: '' });

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    setError(null);
    setSaving(true);
    try {
      const mag = Math.abs(Number(quantity));
      const deltaQuantity = direction === 'out' ? -mag : mag;
      const fingerprint = `${batch.id}|${deltaQuantity}|${reason.trim()}`;
      if (adjustmentRequest.current.fingerprint !== fingerprint) {
        adjustmentRequest.current = {
          fingerprint,
          clientKey: newSaveClientKey(),
          movementDate: new Date().toISOString().slice(0, 10),
        };
      }
      await adjustMedicationBatchStock({
        businessId,
        batchId: batch.id,
        deltaQuantity,
        reason,
        movementDate: adjustmentRequest.current.movementDate,
        clientKey: adjustmentRequest.current.clientKey,
      });
      adjustmentRequest.current = { fingerprint: '', clientKey: newSaveClientKey(), movementDate: '' };
      onSaved?.();
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to adjust medication batch.');
    } finally {
      setSaving(false);
    }
  };

  return (
    <HealthcareModal
      open
      titleId="adjust-batch-title"
      title={t('healthcare.inventory.adjustBatch.title', 'Adjust Drug Batch Stock')}
      subtitle={`${batch.medication_name} · Batch ${batch.batch_number} (${batch.quantity_on_hand} on hand)`}
      closeLabel={t('healthcare.common.close')}
      onClose={onClose}
      width="max-w-md"
      footer={
        <>
          <Button variant="secondary" onClick={onClose}>
            {t('healthcare.common.cancel')}
          </Button>
          <Button type="submit" form="adjust-batch-form" isLoading={saving} disabled={!canWrite}>
            <SlidersHorizontal className="h-4 w-4" aria-hidden />
            {t('healthcare.inventory.adjustBatch.submit', 'Apply Adjustment')}
          </Button>
        </>
      }
    >
      <form id="adjust-batch-form" onSubmit={submit} className="space-y-4">
        {error ? <ErrorNotice message={error} /> : null}
        <Field label={t('healthcare.inventory.adjustBatch.direction', 'Adjustment Type')}>
          <select
            value={direction}
            onChange={(e) => setDirection(e.target.value as 'out' | 'in')}
            className={INPUT_CLASS}
          >
            <option value="out">
              {t('healthcare.inventory.adjustBatch.deduct', 'Deduct (Ward Issue / Expired / Damaged)')}
            </option>
            <option value="in">
              {t('healthcare.inventory.adjustBatch.add', 'Add (Physical Count Gain / Return)')}
            </option>
          </select>
        </Field>
        <Field label={t('healthcare.inventory.adjustBatch.quantity', 'Quantity')}>
          <input
            type="number"
            required
            min={0.01}
            step="0.01"
            value={quantity}
            onChange={(e) => setQuantity(e.target.value)}
            className={INPUT_CLASS}
          />
        </Field>
        <Field label={t('healthcare.inventory.adjustBatch.reason', 'Reason / Reference')}>
          <input
            type="text"
            required
            value={reason}
            onChange={(e) => setReason(e.target.value)}
            placeholder="e.g. Expired write-off / Issued to OPD Treatment Room"
            className={INPUT_CLASS}
          />
        </Field>
      </form>
    </HealthcareModal>
  );
}

interface ClinicStoreModalProps {
  open: boolean;
  onClose: () => void;
  businessId: string;
  canWrite: boolean;
  onSaved?: () => void;
}

export function CreateClinicStoreModal({
  open,
  onClose,
  businessId,
  canWrite,
  onSaved,
}: ClinicStoreModalProps) {
  const { t } = useTranslation();
  const [name, setName] = useState('');
  const [code, setCode] = useState('');
  const [isDefault, setIsDefault] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);

  if (!open) return null;

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    if (!name.trim()) return;
    setError(null);
    setSaving(true);
    try {
      await repos.location.create({
        business_id: businessId,
        name: name.trim(),
        code: code.trim() || null,
        is_default: isDefault,
        location_type: 'warehouse',
      });
      setName('');
      setCode('');
      setIsDefault(false);
      onSaved?.();
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to create storage location.');
    } finally {
      setSaving(false);
    }
  };

  return (
    <HealthcareModal
      open
      titleId="create-clinic-store-title"
      title={t('healthcare.inventory.storeModal.title', 'Add Clinic Storage Location')}
      subtitle={t(
        'healthcare.inventory.storeModal.subtitle',
        'Track stock across Pharmacy Dispensary, Main Store, Lab Room, or Theatre.',
      )}
      closeLabel={t('healthcare.common.close')}
      onClose={onClose}
      width="max-w-md"
      footer={
        <>
          <Button variant="secondary" onClick={onClose}>
            {t('healthcare.common.cancel')}
          </Button>
          <Button type="submit" form="clinic-store-form" isLoading={saving} disabled={!canWrite}>
            <Building2 className="h-4 w-4" aria-hidden />
            {t('healthcare.inventory.storeModal.submit', 'Create Store')}
          </Button>
        </>
      }
    >
      <form id="clinic-store-form" onSubmit={submit} className="space-y-4">
        {error ? <ErrorNotice message={error} /> : null}
        <Field label={t('healthcare.inventory.storeModal.name', 'Location Name')}>
          <input
            type="text"
            required
            value={name}
            onChange={(e) => setName(e.target.value)}
            placeholder="e.g. Pharmacy Store, Lab Reagent Store"
            className={INPUT_CLASS}
          />
        </Field>
        <Field label={t('healthcare.inventory.storeModal.code', 'Store Code (optional)')}>
          <input
            type="text"
            value={code}
            onChange={(e) => setCode(e.target.value)}
            placeholder="e.g. PHARM-01"
            className={INPUT_CLASS}
          />
        </Field>
        <label className="flex items-center gap-2 text-xs font-medium text-gray-700">
          <input
            type="checkbox"
            checked={isDefault}
            onChange={(e) => setIsDefault(e.target.checked)}
            className="h-4 w-4 rounded border-gray-300 text-brand-600 focus:ring-brand-500"
          />
          {t('healthcare.inventory.storeModal.isDefault', 'Set as default receiving store')}
        </label>
      </form>
    </HealthcareModal>
  );
}
