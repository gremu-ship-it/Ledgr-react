/**
 * Persists rows validated by the native CSV engine by delegating strictly to
 * the authoritative, atomic PostgreSQL batch import RPCs:
 *   - `import_products_batch`
 *   - `import_contacts_batch`
 *   - `import_accounts_batch`
 *   - `import_fixed_assets_batch`
 *
 * Never issues direct `.from(...)` writes, never silently skips/overwrites
 * rows, and surfaces redacted server-side row errors via `MasterDataImportError`.
 */

import type { EntityImportType } from '@/lib/csv/nativeCsvParser';
import type { FixedAssetRpcRow } from '@/lib/csv/fixedAssetImport';
import {
  toAccountRpcRow,
  toContactRpcRow,
  toProductRpcRow,
} from '@/lib/csv/masterDataImport';
import { submitFixedAssetImport } from '@/services/fixedAssetImportService';
import {
  MasterDataImportError,
  submitAccountImport,
  submitContactImport,
  submitProductImport,
  type MasterDataImportResult,
} from '@/services/masterDataImportService';

export { MasterDataImportError };

type ValidRow = Record<string, unknown>;

const text = (value: unknown): string | null => {
  const result = value == null ? '' : String(value).trim();
  return result || null;
};

function unwrapMasterDataResult(result: MasterDataImportResult, fallbackMessage: string): number {
  if (result.status === 'imported') {
    return result.success;
  }
  const message = result.uncertainMessage ?? result.errors[0]?.message ?? fallbackMessage;
  throw new MasterDataImportError(message, result.errors, Boolean(result.outcomeUncertain));
}

async function importProducts(businessId: string, rows: ValidRow[]): Promise<number> {
  const rpcRows = rows.map((row, index) => toProductRpcRow(row, index + 2));
  const result = await submitProductImport(businessId, rpcRows);
  return unwrapMasterDataResult(result, 'Product import failed. No products were imported.');
}

async function importFixedAssets(businessId: string, rows: ValidRow[]): Promise<number> {
  const rpcRows: FixedAssetRpcRow[] = rows.map((row, index) => ({
    row_number:
      typeof row.row_number === 'number' && Number.isInteger(row.row_number) && row.row_number > 0
        ? row.row_number
        : index + 2,
    asset_number: text(row.asset_number) ?? '',
    name: text(row.name) ?? '',
    category: text(row.category) ?? '',
    branch: text(row.branch) ?? '',
    acquisition_date: text(row.acquisition_date) ?? '',
    acquisition_cost: text(row.acquisition_cost) ?? '',
    residual_value: text(row.residual_value) ?? '',
    useful_life_years: text(row.useful_life_years) ?? '',
    depreciation_method: text(row.depreciation_method) ?? '',
    accumulated_depreciation: text(row.accumulated_depreciation) ?? '',
    location: text(row.location) ?? '',
    serial_number: text(row.serial_number) ?? '',
  }));

  const result = await submitFixedAssetImport(businessId, rpcRows);
  if (result.status === 'imported') {
    return result.success;
  }
  throw new Error(
    result.uncertainMessage ??
      result.errors[0]?.message ??
      'Fixed-asset import failed. No assets were imported.',
  );
}

async function importContacts(businessId: string, rows: ValidRow[]): Promise<number> {
  const rpcRows = rows.map((row, index) => toContactRpcRow(row, index + 2));
  const result = await submitContactImport(businessId, rpcRows);
  return unwrapMasterDataResult(result, 'Contact import failed. No contacts were imported.');
}

async function importAccounts(businessId: string, rows: ValidRow[]): Promise<number> {
  const rpcRows = rows.map((row, index) => toAccountRpcRow(row, index + 2));
  const result = await submitAccountImport(businessId, rpcRows);
  return unwrapMasterDataResult(result, 'Account import failed. No accounts were imported.');
}

/** Imports rows already validated by validateAndMapCsvRows() / parseAndValidateCsvText(). */
export async function importValidatedRows(
  businessId: string,
  entityType: EntityImportType,
  rows: ValidRow[],
): Promise<number> {
  if (!businessId) throw new Error('No business selected.');
  switch (entityType) {
    case 'products':
      return importProducts(businessId, rows);
    case 'fixed_assets':
      return importFixedAssets(businessId, rows);
    case 'contacts':
      return importContacts(businessId, rows);
    case 'accounts':
      return importAccounts(businessId, rows);
  }
}
