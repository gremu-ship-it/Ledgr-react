/**
 * Persists rows validated by the native CSV engine without changing any
 * existing schema or repository. Field names here are the database column
 * names; the parser's friendlier names (unit_price, purchase_cost, etc.) are
 * translated at this boundary only.
 */

import { supabase } from '@/lib/supabase';
import type { InsertDto, UpdateDto } from '@/dal/types/database';
import type { EntityImportType } from '@/lib/csv/nativeCsvParser';
import type { FixedAssetRpcRow } from '@/lib/csv/fixedAssetImport';
import { submitFixedAssetImport } from '@/services/fixedAssetImportService';

type ValidRow = Record<string, unknown>;

const text = (value: unknown): string | null => {
  const result = value == null ? '' : String(value).trim();
  return result || null;
};

const number = (value: unknown, fallback = 0): number => {
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : fallback;
};

function assertNoError(error: { message: string } | null): void {
  if (error) throw new Error(error.message);
}

/**
 * Map a CSV `type`/`product_type` cell onto the constraint's vocabulary.
 * Unknown and blank values fall back to the column default, `trading_good`.
 */
function normaliseCsvProductType(raw: unknown): string {
  const value = String(raw ?? '').trim().toLowerCase().replace(/[\s-]+/g, '_');
  const aliases: Record<string, string> = {
    raw: 'raw_material',
    raw_material: 'raw_material',
    raw_materials: 'raw_material',
    material: 'raw_material',
    wip: 'wip',
    work_in_progress: 'wip',
    finished_good: 'finished_good',
    finished_goods: 'finished_good',
    finished: 'finished_good',
    trading_good: 'trading_good',
    trading_goods: 'trading_good',
    product: 'trading_good',
    goods: 'trading_good',
    inventory: 'trading_good',
    stock: 'trading_good',
    service: 'service',
    services: 'service',
  };
  return aliases[value] ?? 'trading_good';
}

async function importProducts(businessId: string, rows: ValidRow[]): Promise<number> {
  const { data: existing, error: lookupError } = await supabase
    .from('products')
    .select('id, sku')
    .eq('business_id', businessId)
    .is('deleted_at', null);
  assertNoError(lookupError);

  const bySku = new Map(
    (existing ?? []).filter((product) => product.sku).map((product) => [product.sku as string, product.id]),
  );

  for (const row of rows) {
    const name = text(row.name);
    if (!name) continue;
    const sku = text(row.sku);
    const price = number(row.unit_price);
    const cost = number(row.cost_price);
    const stock = number(row.stock_quantity);

    if (sku && bySku.has(sku)) {
      const update: UpdateDto<'products'> = {
        name,
        sku,
        barcode: text(row.barcode),
        sale_price: price,
        purchase_price: cost,
        cost_price: cost,
        unit_of_measure: text(row.unit_of_measure) ?? 'pcs',
        track_inventory: stock > 0,
        updated_at: new Date().toISOString(),
      };
      const { error } = await supabase.from('products').update(update).eq('id', bySku.get(sku)!);
      assertNoError(error);
    } else {
      const insert: InsertDto<'products'> = {
        business_id: businessId,
        name,
        sku,
        barcode: text(row.barcode),
        sale_price: price,
        purchase_price: cost,
        cost_price: cost,
        unit_of_measure: text(row.unit_of_measure) ?? 'pcs',
        track_inventory: stock > 0,
        // The parser exposes a `type` column; writing a hardcoded 'product' was
        // silently discarding it, so an imported raw material arrived as a
        // trading good. See normaliseImportProductType in dataImportService.
        product_type: normaliseCsvProductType(row.type ?? row.product_type),
        currency: 'MWK',
        is_active: true,
      };
      const { error } = await supabase.from('products').insert(insert);
      assertNoError(error);
    }
  }

  return rows.filter((row) => Boolean(text(row.name))).length;
}

async function importFixedAssets(businessId: string, rows: ValidRow[]): Promise<number> {
  // Delegate straight to the single authoritative, strictly atomic RPC.
  // Never invents categories, guesses dates, generates timestamp asset numbers,
  // truncates amounts, or writes directly to public.fixed_assets.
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
  const inserts: InsertDto<'contacts'>[] = rows
    .filter((row) => Boolean(text(row.name)))
    .map((row) => {
      const type = String(row.type ?? 'customer');
      return {
        business_id: businessId,
        name: text(row.name)!,
        contact_type: type === 'supplier' || type === 'both' ? type : 'customer',
        email: text(row.email),
        phone: text(row.phone),
        tpin: text(row.tax_id),
        address_line1: text(row.address),
        credit_limit: number(row.credit_limit),
        currency: 'MWK',
        is_active: true,
      };
    });

  if (inserts.length === 0) return 0;
  const { error } = await supabase.from('contacts').insert(inserts);
  assertNoError(error);
  return inserts.length;
}

const ACCOUNT_TYPES = new Set(['asset', 'liability', 'equity', 'income', 'expense']);
const ACCOUNT_SUBTYPES = new Set([
  'current_asset', 'contra_ar', 'non_current_asset', 'fixed_asset',
  'current_liability', 'non_current_liability', 'share_capital',
  'retained_earnings', 'reserves', 'revenue', 'other_income',
  'cost_of_sales', 'operating_expense', 'finance_cost', 'tax_expense',
  'depreciation_amortisation',
]);

async function importAccounts(businessId: string, rows: ValidRow[]): Promise<number> {
  const { data: existing, error: lookupError } = await supabase
    .from('accounts')
    .select('code')
    .eq('business_id', businessId)
    .is('deleted_at', null);
  assertNoError(lookupError);

  const existingCodes = new Set((existing ?? []).map((account) => account.code));
  const inserts: InsertDto<'accounts'>[] = [];

  for (const row of rows) {
    const code = text(row.code);
    const name = text(row.name);
    if (!code || !name || existingCodes.has(code)) continue;
    const rawType = String(row.type ?? '').toLowerCase();
    const accountType = rawType === 'revenue' ? 'income' : rawType;
    if (!ACCOUNT_TYPES.has(accountType)) continue;

    const subtype = text(row.subtype);
    inserts.push({
      business_id: businessId,
      code,
      name,
      account_type: accountType as InsertDto<'accounts'>['account_type'],
      account_subtype: subtype && ACCOUNT_SUBTYPES.has(subtype)
        ? subtype as InsertDto<'accounts'>['account_subtype']
        : null,
      normal_balance: accountType === 'asset' || accountType === 'expense' ? 'debit' : 'credit',
      currency: 'MWK',
      is_active: true,
      is_system: false,
      is_group: false,
      tax_code: 'none',
    });
    existingCodes.add(code);
  }

  if (inserts.length === 0) return 0;
  const { error } = await supabase.from('accounts').insert(inserts);
  assertNoError(error);
  return inserts.length;
}

/** Imports rows already validated by validateAndMapCsvRows(). */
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
