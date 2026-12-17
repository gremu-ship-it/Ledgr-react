/**
 * dataImportService.ts
 * 
 * Comprehensive data import service for onboarding from external systems.
 * Supports CSV import for multiple entities with validation, mapping, and bulk insert.
 * 
 * Designed for new users migrating from QuickBooks, Xero, Sage, Excel, etc.
 */

import Papa from 'papaparse';
import { supabase } from '@/lib/supabase';
import {
  FIXED_ASSET_EXAMPLE_ROWS,
  FIXED_ASSET_IMPORT_HEADERS,
  FIXED_ASSET_IMPORT_OUTCOME_UNCERTAIN_MESSAGE,
  FIXED_ASSET_REQUIRED_HEADERS,
  normalizeAssetNumber,
  validateFixedAssetRowStructure,
  type FixedAssetRpcRow,
} from '@/lib/csv/fixedAssetImport';
import { submitFixedAssetImport } from '@/services/fixedAssetImportService';
import {
  ACCOUNT_EXAMPLE_ROWS,
  ACCOUNT_IMPORT_HEADERS,
  ACCOUNT_IMPORT_OUTCOME_UNCERTAIN_MESSAGE,
  ACCOUNT_REQUIRED_HEADERS,
  CONTACT_EXAMPLE_ROWS,
  CONTACT_IMPORT_HEADERS,
  CONTACT_IMPORT_OUTCOME_UNCERTAIN_MESSAGE,
  CONTACT_REQUIRED_HEADERS,
  PRODUCT_EXAMPLE_ROWS,
  PRODUCT_IMPORT_HEADERS,
  PRODUCT_IMPORT_OUTCOME_UNCERTAIN_MESSAGE,
  PRODUCT_REQUIRED_HEADERS,
  normalizeLookupKey,
  toAccountRpcRow,
  toContactRpcRow,
  toProductRpcRow,
  validateMasterDataBatch,
} from '@/lib/csv/masterDataImport';
import {
  submitAccountImport,
  submitContactImport,
  submitProductImport,
} from '@/services/masterDataImportService';

export {
  FIXED_ASSET_IMPORT_OUTCOME_UNCERTAIN_MESSAGE,
  ACCOUNT_IMPORT_OUTCOME_UNCERTAIN_MESSAGE,
  CONTACT_IMPORT_OUTCOME_UNCERTAIN_MESSAGE,
  PRODUCT_IMPORT_OUTCOME_UNCERTAIN_MESSAGE,
};

// ── Types ────────────────────────────────────────────────────────────────────

export type ImportEntityType = 
  | 'chart_of_accounts'
  | 'contacts'
  | 'products'
  | 'opening_balances'
  | 'trial_balance'
  | 'invoices'
  | 'bills'
  | 'fixed_assets'
  | 'inventory_opening'
  | 'bank_transactions'
  | 'employees';

export interface ImportTemplate {
  entityType: ImportEntityType;
  label: string;
  description: string;
  headers: string[];
  requiredHeaders: string[];
  exampleRows: Record<string, string>[];
  systemMappings?: Record<string, Record<string, string>>; // system -> { external header -> ledgr header }
}

export interface ParsedRow {
  rowNumber: number;
  data: Record<string, string>;
  errors: string[];
  warnings: string[];
  isValid: boolean;
  hasExtraNonEmptyColumns?: boolean;
}

export interface ImportPreview {
  totalRows: number;
  validRows: number;
  invalidRows: number;
  headers: string[];
  rows: ParsedRow[];
  detectedSystem?: string;
  fileErrors?: string[];
  missingHeaders?: string[];
}

export interface ImportResult {
  success: number;
  failed: number;
  errors: Array<{ row: number; message: string }>;
  insertedIds?: string[];
  succeededRows?: number[];
  outcomeUncertain?: boolean;
  uncertainMessage?: string;
}

export const IMPORT_OUTCOME_UNCERTAIN_MESSAGE =
  'Import outcome uncertain; refresh the employee directory before retrying.';

// Only PostgreSQL statement-atomic constraint/data SQLSTATEs that cannot arise
// from an auth/session outage, network drop, or generic trigger exception are
// eligible for automatic batch-to-row fallback.
// Audited exclusions:
// - 42501 (insufficient_privilege / RLS): returned on expired/missing JWT or
//   auth.uid() IS NULL; retrying per row would fan out an auth outage.
// - P0001 (raise_exception): generic catch-all; does not prove a row-level
//   data rejection.
const DETERMINISTIC_ROW_FALLBACK_CODES = new Set([
  '23505', // unique_violation
  '23502', // not_null_violation
  '23503', // foreign_key_violation
  '23514', // check_violation (incl. normalize_employee_number blank guard)
  '22P02', // invalid_text_representation
  '22001', // string_data_right_truncation
  '22003', // numeric_value_out_of_range
  '22007', // invalid_datetime_format
  '22008', // datetime_field_overflow
  '22023', // invalid_parameter_value
]);

function isTransportOrServerFailure(error: unknown): boolean {
  if (!error || typeof error !== 'object') return true;
  const candidate = error as { status?: unknown };
  return typeof candidate.status === 'number' && (candidate.status >= 500 || candidate.status === 0);
}

function isDeterministicRowFallbackError(error: unknown): boolean {
  if (!error || typeof error !== 'object' || isTransportOrServerFailure(error)) return false;
  const candidate = error as { code?: unknown };
  return typeof candidate.code === 'string' && DETERMINISTIC_ROW_FALLBACK_CODES.has(candidate.code);
}

function isAuthOrPermissionRejection(error: unknown): boolean {
  if (!error || typeof error !== 'object' || isTransportOrServerFailure(error)) return false;
  const candidate = error as { code?: unknown; status?: unknown };
  if (candidate.status === 401 || candidate.code === 'PGRST301') return true;
  return candidate.code === '42501';
}

// ── Template Definitions ─────────────────────────────────────────────────────

export const IMPORT_TEMPLATES: Record<ImportEntityType, ImportTemplate> = {
  chart_of_accounts: {
    entityType: 'chart_of_accounts',
    label: 'Chart of Accounts',
    description: 'Import your account structure using canonical Ledgr headers',
    headers: [...ACCOUNT_IMPORT_HEADERS],
    requiredHeaders: [...ACCOUNT_REQUIRED_HEADERS],
    exampleRows: ACCOUNT_EXAMPLE_ROWS.map((row) => ({ ...row })),
  },
  contacts: {
    entityType: 'contacts',
    label: 'Customers & Suppliers',
    description: 'Import customers and suppliers using canonical Ledgr headers',
    headers: [...CONTACT_IMPORT_HEADERS],
    requiredHeaders: [...CONTACT_REQUIRED_HEADERS],
    exampleRows: CONTACT_EXAMPLE_ROWS.map((row) => ({ ...row })),
  },
  products: {
    entityType: 'products',
    label: 'Products & Services',
    description: 'Import products and services using canonical Ledgr headers (record opening stock separately with a warehouse location and journal)',
    headers: [...PRODUCT_IMPORT_HEADERS],
    requiredHeaders: [...PRODUCT_REQUIRED_HEADERS],
    exampleRows: PRODUCT_EXAMPLE_ROWS.map((row) => ({ ...row })),
  },
  opening_balances: {
    entityType: 'opening_balances',
    label: 'Opening Balances',
    description: 'Set opening balances for your accounts as of migration date',
    headers: ['account_code', 'account_name', 'opening_balance', 'balance_type', 'as_of_date', 'description'],
    requiredHeaders: ['account_code', 'opening_balance'],
    exampleRows: [
      { account_code: '1110', account_name: 'Cash on Hand', opening_balance: '1500000', balance_type: 'debit', as_of_date: '2024-01-01', description: 'Opening cash' },
      { account_code: '3110', account_name: 'Share Capital', opening_balance: '5000000', balance_type: 'credit', as_of_date: '2024-01-01', description: 'Initial capital' },
    ]
  },
  trial_balance: {
    entityType: 'trial_balance',
    label: 'Trial Balance',
    description: 'Import trial balance from previous system to set opening balances',
    headers: ['account_code', 'account_name', 'debit', 'credit', 'account_type', 'description'],
    requiredHeaders: ['account_code', 'account_name'],
    exampleRows: [
      { account_code: '1110', account_name: 'Cash on Hand', debit: '1500000', credit: '', account_type: 'asset', description: '' },
      { account_code: '3110', account_name: 'Share Capital', debit: '', credit: '5000000', account_type: 'equity', description: '' },
    ],
    systemMappings: {
      quickbooks: { 'Account': 'account_name', 'Debit': 'debit', 'Credit': 'credit' },
      xero: { 'Account Code': 'account_code', 'Account': 'account_name', 'Debit': 'debit', 'Credit': 'credit' },
      sage: { 'Nominal Code': 'account_code', 'Nominal Name': 'account_name', 'Debit': 'debit', 'Credit': 'credit' },
    }
  },
  invoices: {
    entityType: 'invoices',
    label: 'Sales Invoices',
    description: 'Import historical sales invoices',
    headers: ['invoice_number', 'customer_name', 'issue_date', 'due_date', 'item_name', 'item_sku', 'quantity', 'unit_price', 'tax_code', 'description', 'currency'],
    requiredHeaders: ['invoice_number', 'customer_name', 'issue_date'],
    exampleRows: [
      { invoice_number: 'INV-001', customer_name: 'Acme Corp', issue_date: '2024-01-15', due_date: '2024-02-15', item_name: 'Maize Flour 50kg', item_sku: 'MF-50', quantity: '10', unit_price: '25000', tax_code: 'vat_standard', description: 'Monthly supply', currency: 'MWK' },
    ],
    systemMappings: {
      quickbooks: { 'Invoice No.': 'invoice_number', 'Customer': 'customer_name', 'Invoice Date': 'issue_date', 'Due Date': 'due_date' },
      xero: { 'InvoiceNumber': 'invoice_number', 'ContactName': 'customer_name', 'InvoiceDate': 'issue_date' },
    }
  },
  bills: {
    entityType: 'bills',
    label: 'Bills & Expenses',
    description: 'Import supplier bills and expenses',
    headers: ['bill_number', 'supplier_name', 'bill_date', 'due_date', 'category', 'amount', 'tax_code', 'description', 'currency', 'payment_method'],
    requiredHeaders: ['supplier_name', 'bill_date', 'amount'],
    exampleRows: [
      { bill_number: 'BILL-001', supplier_name: 'Supplies Ltd', bill_date: '2024-01-10', due_date: '2024-01-24', category: 'Office Supplies', amount: '150000', tax_code: 'vat_standard', description: 'Stationery', currency: 'MWK', payment_method: 'bank_transfer' },
    ]
  },
  fixed_assets: {
    entityType: 'fixed_assets',
    label: 'Fixed Assets',
    description: 'Import fixed asset register (strict all-or-nothing batch)',
    headers: [...FIXED_ASSET_IMPORT_HEADERS],
    requiredHeaders: [...FIXED_ASSET_REQUIRED_HEADERS],
    exampleRows: FIXED_ASSET_EXAMPLE_ROWS.map((row) => ({ ...row })),
  },
  inventory_opening: {
    entityType: 'inventory_opening',
    label: 'Inventory Opening Stock',
    description: 'Set opening stock quantities and values',
    headers: ['product_sku', 'product_name', 'location', 'quantity', 'average_cost', 'total_value', 'as_of_date'],
    requiredHeaders: ['product_sku', 'quantity', 'average_cost'],
    exampleRows: [
      { product_sku: 'MF-50', product_name: 'Maize Flour 50kg', location: 'Main Warehouse', quantity: '100', average_cost: '20000', total_value: '2000000', as_of_date: '2024-01-01' },
    ]
  },
  bank_transactions: {
    entityType: 'bank_transactions',
    label: 'Bank Transactions',
    description: 'Import historical bank transactions',
    headers: ['date', 'description', 'amount', 'type', 'reference', 'account_code', 'currency'],
    requiredHeaders: ['date', 'description', 'amount'],
    exampleRows: [
      { date: '2024-01-05', description: 'Payment from Acme Corp', amount: '250000', type: 'credit', reference: 'INV-001', account_code: '1121', currency: 'MWK' },
    ]
  },
  employees: {
    entityType: 'employees',
    label: 'Employees',
    description: 'Import employee data with branch and cost centre assignment',
    headers: [
      'employee_number',
      'first_name',
      'last_name',
      'job_title',
      'branch_code',
      'cost_centre_code',
      'department',
      'gross_salary',
      'payment_method',
      'bank_name',
      'bank_account_number',
      'mobile_money_type',
      'mobile_money_number',
      'start_date',
      'email',
      'phone',
      'national_id',
      'tpin',
    ],
    requiredHeaders: ['employee_number', 'first_name', 'last_name'],
    exampleRows: [
      {
        employee_number: 'EMP-001',
        first_name: 'John',
        last_name: 'Banda',
        job_title: 'Accountant',
        branch_code: 'HQ',
        cost_centre_code: 'FIN-01',
        department: 'Finance',
        gross_salary: '750000',
        payment_method: 'bank_transfer',
        bank_name: 'National Bank',
        bank_account_number: '1002345678',
        mobile_money_type: '',
        mobile_money_number: '',
        start_date: '2025-01-15',
        email: 'john.banda@example.com',
        phone: '+265 999 123 456',
        national_id: 'MW12345678',
        tpin: '10029384',
      },
      {
        employee_number: 'EMP-002',
        first_name: 'Grace',
        last_name: 'Phiri',
        job_title: 'Sales Representative',
        branch_code: 'BLZ',
        cost_centre_code: 'SLS-02',
        department: 'Sales',
        gross_salary: '450000',
        payment_method: 'airtel_money',
        bank_name: '',
        bank_account_number: '',
        mobile_money_type: 'airtel_money',
        mobile_money_number: '0999888777',
        start_date: '2025-03-01',
        email: 'grace.phiri@example.com',
        phone: '+265 999 888 777',
        national_id: 'MW87654321',
        tpin: '20019283',
      },
    ],
  }
};

// ── CSV Parsing ────────────────────────────────────────────────────────────────

export function parseCSVFile(file: File): Promise<ImportPreview> {
  return new Promise((resolve, reject) => {
    // Papa.parse expects File | string; cast to any to satisfy TS overload which in @types/papaparse
    // uses a generic that sometimes resolves to unique symbol when File type is not matched.
    (Papa as unknown as { parse: (file: unknown, config: unknown) => void }).parse(file, {
      header: true,
      skipEmptyLines: true,
      trimHeaders: true,
      transformHeader: (header: string) => header.trim().toLowerCase(),
      complete: (results: Papa.ParseResult<Record<string, string>>) => {
        const headers = (results.meta.fields as string[] | undefined)?.map((h: string) => h.trim().toLowerCase()) || [];
        const rawRows = results.data as Record<string, string>[];
        
        const parsedRows: ParsedRow[] = rawRows.map((row, index) => {
          // Normalize keys to lowercase
          const normalizedRow: Record<string, string> = {};
          Object.keys(row).forEach(key => {
            normalizedRow[key.trim().toLowerCase()] = String(row[key] ?? '').trim();
          });

          return {
            rowNumber: index + 2, // +2 for 1-based + header
            data: normalizedRow,
            errors: [],
            warnings: [],
            isValid: true
          };
        });

        // Detect system based on headers
        const detectedSystem = detectExternalSystem(headers);

        resolve({
          totalRows: rawRows.length,
          validRows: parsedRows.filter(r => r.isValid).length,
          invalidRows: parsedRows.filter(r => !r.isValid).length,
          headers,
          rows: parsedRows,
          detectedSystem
        });
      },
      error: (error: Error) => reject(error)
    });
  });
}

function detectExternalSystem(headers: string[]): string | undefined {
  const headerStr = headers.join(' ').toLowerCase();
  
  if (headerStr.includes('quickbooks') || headers.some(h => ['account name', 'display name', 'product/service'].some(qb => h.includes(qb.toLowerCase())))) {
    return 'quickbooks';
  }
  if (headers.some(h => ['contactname', 'invoicenumber', 'account code'].some(x => h === x.toLowerCase()))) {
    return 'xero';
  }
  if (headers.some(h => h.includes('nominal') || h.includes('sage'))) {
    return 'sage';
  }
  if (headers.some(h => ['item code', 'item name'].some(x => h.includes(x.toLowerCase())))) {
    return 'xero';
  }
  return undefined;
}

// ── Validation ───────────────────────────────────────────────────────────────

export function validateRows(
  preview: ImportPreview,
  entityType: ImportEntityType,
  existingCodes?: Set<string>
): ImportPreview {
  if (
    entityType === 'chart_of_accounts' ||
    entityType === 'contacts' ||
    entityType === 'products'
  ) {
    const masterEntity = entityType === 'chart_of_accounts' ? 'accounts' : entityType;
    const normalizedExisting = existingCodes
      ? new Set(Array.from(existingCodes).map((key) => normalizeLookupKey(key)))
      : undefined;
    const batch = validateMasterDataBatch(
      preview.headers,
      preview.rows.map((r) => ({
        rowNumber: r.rowNumber,
        data: r.data,
        hasExtraNonEmptyColumns: r.hasExtraNonEmptyColumns,
      })),
      masterEntity,
      {
        existingKeys: normalizedExisting,
        parseErrors: (preview.fileErrors ?? []).map((message) => ({ row: 0, message })),
      },
    );
    const validatedRows: ParsedRow[] = batch.rows.map((r) => ({
      rowNumber: r.rowNumber,
      data: r.data,
      errors: r.errors,
      warnings: [],
      isValid: r.isValid,
    }));
    return {
      ...preview,
      headers: batch.headers,
      rows: validatedRows,
      validRows: batch.validRows.length,
      invalidRows: batch.invalidRows.length,
      fileErrors: batch.fileErrors,
      missingHeaders: batch.missingHeaders,
    };
  }

  const template = IMPORT_TEMPLATES[entityType];
  const required = template.requiredHeaders.map(h => h.toLowerCase());
  const seenEmployeeNumbers = entityType === 'employees' ? new Set<string>() : undefined;
  const seenAssetNumbers = entityType === 'fixed_assets' ? new Map<string, number>() : undefined;

  const validatedRows = preview.rows.map(row => {
    const errors: string[] = [];
    const warnings: string[] = [];

    if (entityType === 'fixed_assets') {
      const { errors: assetErrors } = validateFixedAssetRowStructure(row.data);
      errors.push(...assetErrors);
      const rawNum = (row.data['asset_number'] || '').trim();
      if (rawNum && seenAssetNumbers) {
        const norm = normalizeAssetNumber(rawNum);
        const firstRow = seenAssetNumbers.get(norm);
        if (firstRow !== undefined) {
          errors.push(`Duplicate asset number "${rawNum}" (first appears on row ${firstRow}).`);
        } else {
          seenAssetNumbers.set(norm, row.rowNumber);
          if (existingCodes?.has(norm)) {
            errors.push(`Asset number "${rawNum}" already exists in this business.`);
          }
        }
      }
      return {
        ...row,
        errors,
        warnings,
        isValid: errors.length === 0,
      };
    }

    // Check required fields
    required.forEach(field => {
      if (!row.data[field] || row.data[field].trim() === '') {
        if (entityType === 'employees' && field === 'employee_number') {
          errors.push(`Row ${row.rowNumber}: Employee number is required.`);
        } else {
          errors.push(`Missing required field: ${field}`);
        }
      }
    });

    // Entity-specific validations
    switch (entityType) {
      case 'opening_balances':
      case 'trial_balance':
        validateOpeningBalanceRow(row, errors);
        break;
      case 'employees':
        validateEmployeeRow(row, errors, warnings, seenEmployeeNumbers);
        break;
      default:
        break;
    }

    return {
      ...row,
      errors,
      warnings,
      isValid: errors.length === 0
    };
  });

  return {
    ...preview,
    rows: validatedRows,
    validRows: validatedRows.filter(r => r.isValid).length,
    invalidRows: validatedRows.filter(r => !r.isValid).length
  };
}

function validateOpeningBalanceRow(row: ParsedRow, errors: string[]) {
  const balance = row.data['opening_balance'] || row.data['debit'] || row.data['credit'];
  if (balance && isNaN(Number(balance.replace(/,/g, '')))) {
    errors.push(`Invalid balance amount: ${balance}`);
  }
}

function validateEmployeeRow(
  row: ParsedRow,
  errors: string[],
  warnings: string[],
  seenEmployeeNumbers?: Set<string>,
) {
  const empNumber = row.data['employee_number']?.trim();
  if (empNumber && seenEmployeeNumbers) {
    const normalized = empNumber.toLowerCase();
    if (seenEmployeeNumbers.has(normalized)) {
      errors.push(`Row ${row.rowNumber}: Duplicate employee number "${empNumber}" in import file.`);
    } else {
      seenEmployeeNumbers.add(normalized);
    }
  }

  const salary = row.data['gross_salary'] || row.data['basic_salary'] || row.data['salary'];
  if (salary && isNaN(Number(salary))) {
    errors.push(`Invalid salary "${salary}": must be numeric`);
  } else if (salary && Number(salary) < 0) {
    errors.push('Salary must not be negative');
  }

  const email = row.data['email'];
  if (email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
    warnings.push(`Email format appears invalid: ${email}`);
  }

  const method = row.data['payment_method']?.toLowerCase().replace(/\s+/g, '_');
  if (
    method &&
    ![
      'bank_transfer',
      'mobile_money',
      'airtel_money',
      'tnm_mpamba',
      'cash',
      'cheque',
      'card',
      'other',
    ].includes(method)
  ) {
    warnings.push(
      `Unrecognized payment method "${row.data['payment_method']}", defaulting to bank_transfer`
    );
  }
}

// ── Import Execution ─────────────────────────────────────────────────────────

export async function importChartOfAccounts(
  businessId: string,
  rows: ParsedRow[]
): Promise<ImportResult> {
  const invalidErrors: Array<{ row: number; message: string }> = [];
  for (const row of rows) {
    if (!row.isValid) {
      invalidErrors.push({
        row: row.rowNumber,
        message: row.errors.join('; ') || 'Row failed validation.',
      });
    }
  }
  if (invalidErrors.length > 0) {
    return { success: 0, failed: rows.length, errors: invalidErrors };
  }
  const rpcRows = rows.map((row) => toAccountRpcRow({ ...row.data, row_number: row.rowNumber }, row.rowNumber));
  return submitAccountImport(businessId, rpcRows);
}

export async function importContacts(
  businessId: string,
  rows: ParsedRow[]
): Promise<ImportResult> {
  const invalidErrors: Array<{ row: number; message: string }> = [];
  for (const row of rows) {
    if (!row.isValid) {
      invalidErrors.push({
        row: row.rowNumber,
        message: row.errors.join('; ') || 'Row failed validation.',
      });
    }
  }
  if (invalidErrors.length > 0) {
    return { success: 0, failed: rows.length, errors: invalidErrors };
  }
  const rpcRows = rows.map((row) => toContactRpcRow({ ...row.data, row_number: row.rowNumber }, row.rowNumber));
  return submitContactImport(businessId, rpcRows);
}

export async function importProducts(
  businessId: string,
  rows: ParsedRow[]
): Promise<ImportResult> {
  const invalidErrors: Array<{ row: number; message: string }> = [];
  for (const row of rows) {
    if (!row.isValid) {
      invalidErrors.push({
        row: row.rowNumber,
        message: row.errors.join('; ') || 'Row failed validation.',
      });
    }
  }
  if (invalidErrors.length > 0) {
    return { success: 0, failed: rows.length, errors: invalidErrors };
  }
  const rpcRows = rows.map((row) => toProductRpcRow({ ...row.data, row_number: row.rowNumber }, row.rowNumber));
  return submitProductImport(businessId, rpcRows);
}

export async function importOpeningBalances(
  businessId: string,
  rows: ParsedRow[]
): Promise<ImportResult> {
  const results: ImportResult = { success: 0, failed: 0, errors: [] };

  // Get accounts by code
  const { data: accounts } = await supabase
    .from('accounts')
    .select('id, code')
    .eq('business_id', businessId)
    .is('deleted_at', null);

  const codeToId = new Map((accounts || []).map(a => [a.code, a.id]));

  for (const row of rows) {
    if (!row.isValid) {
      results.failed++;
      results.errors.push({ row: row.rowNumber, message: row.errors.join(', ') });
      continue;
    }

    const code = row.data['account_code']?.trim();
    const accountId = codeToId.get(code);

    if (!accountId) {
      results.failed++;
      results.errors.push({ row: row.rowNumber, message: `Account code ${code} not found` });
      continue;
    }

    const balanceStr = row.data['opening_balance'] || row.data['debit'] || row.data['credit'] || '0';
    const balance = parseFloat(balanceStr.replace(/,/g, '')) || 0;

    // For trial balance import, debit is positive, credit is negative or handled via type
    // For opening_balances import, we use the balance_type to determine sign
    let finalBalance = balance;
    const balanceType = row.data['balance_type']?.toLowerCase();
    const hasCredit = row.data['credit'] && parseFloat(row.data['credit'].replace(/,/g, '')) > 0;
    
    if (balanceType === 'credit' || hasCredit) {
      // For liability/equity/income, credit is natural positive, but opening_balance is stored as natural
      // So we keep positive
      finalBalance = Math.abs(balance);
    }

    const { error } = await supabase
      .from('accounts')
      .update({ opening_balance: finalBalance })
      .eq('id', accountId);

    if (error) {
      results.failed++;
      results.errors.push({ row: row.rowNumber, message: error.message });
    } else {
      results.success++;
    }
  }

  return results;
}

export interface AssetCategory {
  id: string;
  name: string;
  useful_life_years?: number | null;
  depreciation_method?: string | null;
  asset_account_id?: string | null;
  accumulated_dep_account_id?: string | null;
  dep_expense_account_id?: string | null;
}

export async function importFixedAssets(
  businessId: string,
  rows: ParsedRow[],
  _categories?: AssetCategory[],
): Promise<ImportResult> {
  void _categories;
  // Strictly atomic: if ANY row is invalid, insert ZERO assets and never call the RPC.
  const invalidErrors: Array<{ row: number; message: string }> = [];
  for (const row of rows) {
    if (!row.isValid) {
      invalidErrors.push({
        row: row.rowNumber,
        message: row.errors.join('; ') || 'Row failed validation.',
      });
    }
  }
  if (invalidErrors.length > 0) {
    return {
      success: 0,
      failed: rows.length,
      errors: invalidErrors,
    };
  }

  const rpcRows: FixedAssetRpcRow[] = rows.map((row) => ({
    row_number: row.rowNumber,
    asset_number: (row.data['asset_number'] ?? '').trim(),
    name: (row.data['name'] ?? '').trim(),
    category: (row.data['category'] ?? '').trim(),
    branch: (row.data['branch'] ?? '').trim(),
    acquisition_date: (row.data['acquisition_date'] ?? '').trim(),
    acquisition_cost: (row.data['acquisition_cost'] ?? '').trim(),
    residual_value: (row.data['residual_value'] ?? '').trim(),
    useful_life_years: (row.data['useful_life_years'] ?? '').trim(),
    depreciation_method: (row.data['depreciation_method'] ?? '').trim(),
    accumulated_depreciation: (row.data['accumulated_depreciation'] ?? '').trim(),
    location: (row.data['location'] ?? '').trim(),
    serial_number: (row.data['serial_number'] ?? '').trim(),
  }));

  return submitFixedAssetImport(businessId, rpcRows);
}

// ── Template Download ────────────────────────────────────────────────────────

export async function importEmployees(
  businessId: string,
  rows: ParsedRow[],
  options?: { lockedBranchId?: string | null },
): Promise<ImportResult> {
  const results: ImportResult = { success: 0, failed: 0, errors: [] };
  const lockedBranchId = options?.lockedBranchId ?? null;

  // Fetch branches for this business to resolve branch_code
  const { data: branches, error: branchErr } = await supabase
    .from('branches')
    .select('id, code, name')
    .eq('business_id', businessId)
    .is('deleted_at', null);

  if (branchErr) {
    return {
      success: 0,
      failed: rows.length,
      errors: [{ row: 0, message: `Failed to load branches: ${branchErr.message}` }],
    };
  }

  // Fetch departments for this business to resolve cost_centre_code
  const { data: departments, error: deptErr } = await supabase
    .from('departments')
    .select('id, code, name, cost_centre, branch_id')
    .eq('business_id', businessId)
    .is('deleted_at', null);

  if (deptErr) {
    return {
      success: 0,
      failed: rows.length,
      errors: [{ row: 0, message: `Failed to load departments: ${deptErr.message}` }],
    };
  }

  // Build lookup maps (case-insensitive)
  const branchByCode = new Map<string, string>();
  const branchByName = new Map<string, string>();
  for (const b of branches || []) {
    if (b.code) branchByCode.set(b.code.trim().toLowerCase(), b.id);
    if (b.name) branchByName.set(b.name.trim().toLowerCase(), b.id);
  }

  const deptByCostCentre = new Map<string, string>();
  const deptByCode = new Map<string, string>();
  const deptByName = new Map<string, string>();
  for (const d of departments || []) {
    if (d.cost_centre) deptByCostCentre.set(d.cost_centre.trim().toLowerCase(), d.id);
    if (d.code) deptByCode.set(d.code.trim().toLowerCase(), d.id);
    if (d.name) deptByName.set(d.name.trim().toLowerCase(), d.id);
  }

  type EmployeeCandidate = {
    rowNumber: number;
    employeeNumber: string;
    payload: Record<string, unknown>;
  };

  const candidates: EmployeeCandidate[] = [];
  const seenEmployeeNumbers = new Set<string>();
  const today = new Date().toISOString().slice(0, 10);

  for (const row of rows) {
    if (!row.isValid) {
      results.failed++;
      results.errors.push({ row: row.rowNumber, message: row.errors.join(', ') });
      continue;
    }

    const firstName = row.data['first_name']?.trim();
    const lastName = row.data['last_name']?.trim();
    if (!firstName || !lastName) {
      results.failed++;
      results.errors.push({ row: row.rowNumber, message: `Row ${row.rowNumber}: First name and last name are required.` });
      continue;
    }

    const suppliedNumber = row.data['employee_number']?.trim();
    if (!suppliedNumber) {
      results.failed++;
      results.errors.push({
        row: row.rowNumber,
        message: `Row ${row.rowNumber}: Employee number is required.`,
      });
      continue;
    }

    const normalizedNumber = suppliedNumber.toLowerCase();
    if (seenEmployeeNumbers.has(normalizedNumber)) {
      results.failed++;
      results.errors.push({
        row: row.rowNumber,
        message: `Row ${row.rowNumber}: Duplicate employee number "${suppliedNumber}" in import file.`,
      });
      continue;
    }
    seenEmployeeNumbers.add(normalizedNumber);

    // Resolve Branch ID from branch_code or branch
    const branchKey = (row.data['branch_code'] || row.data['branch'] || '').trim().toLowerCase();
    let branchId: string | null = null;
    if (branchKey) {
      branchId = branchByCode.get(branchKey) || branchByName.get(branchKey) || null;
      if (!branchId) {
        results.failed++;
        results.errors.push({
          row: row.rowNumber,
          message: `Branch code or name "${row.data['branch_code'] || row.data['branch']}" not found`,
        });
        continue;
      }
    }

    // Resolve Department ID from cost_centre_code, cost_centre, department_code, or department
    const ccKey = (
      row.data['cost_centre_code'] ||
      row.data['cost_centre'] ||
      row.data['department_code'] ||
      row.data['department'] ||
      ''
    ).trim().toLowerCase();
    let departmentId: string | null = null;
    if (ccKey) {
      departmentId = deptByCostCentre.get(ccKey) || deptByCode.get(ccKey) || deptByName.get(ccKey) || null;
      if (!departmentId) {
        results.failed++;
        results.errors.push({
          row: row.rowNumber,
          message: `Cost centre or department "${row.data['cost_centre_code'] || row.data['department']}" not found`,
        });
        continue;
      }
    }

    // If department has an associated branch and branchId wasn't explicitly set, inherit it
    if (!branchId && departmentId) {
      const matchedDept = (departments || []).find((d) => d.id === departmentId);
      if (matchedDept?.branch_id) {
        branchId = matchedDept.branch_id;
      }
    }

    if (lockedBranchId) {
      if (branchId && branchId !== lockedBranchId) {
        results.failed++;
        results.errors.push({
          row: row.rowNumber,
          message: 'You can only import employees into your assigned branch.',
        });
        continue;
      }
      branchId = lockedBranchId;
    }

    // Enforce CORE-010: once a business has branches, payroll cannot include an employee without one.
    if ((branches || []).length > 0 && !branchId) {
      results.failed++;
      results.errors.push({
        row: row.rowNumber,
        message: 'Assign a branch before importing: this business has branches, and payroll cannot include an employee without one.',
      });
      continue;
    }

    const matchedDept = departmentId
      ? (departments || []).find((d) => d.id === departmentId)
      : undefined;

    const rawSalary = row.data['gross_salary'] || row.data['basic_salary'] || row.data['salary'] || '0';
    const salary = parseFloat(rawSalary);

    let paymentMethod = (row.data['payment_method'] || 'bank_transfer').trim().toLowerCase().replace(/\s+/g, '_');
    const mobileType = (row.data['mobile_money_type'] || '').trim().toLowerCase();
    if (paymentMethod === 'mobile_money' || paymentMethod === 'mobile') {
      if (mobileType.includes('tnm') || mobileType.includes('mpamba')) {
        paymentMethod = 'tnm_mpamba';
      } else {
        paymentMethod = 'airtel_money';
      }
    }
    const validMethods = ['bank_transfer', 'mobile_money', 'airtel_money', 'tnm_mpamba', 'cash', 'cheque', 'card', 'other'];
    if (!validMethods.includes(paymentMethod)) {
      paymentMethod = 'bank_transfer';
    }

    candidates.push({
      rowNumber: row.rowNumber,
      employeeNumber: suppliedNumber,
      payload: {
        business_id: businessId,
        employee_number: suppliedNumber,
        first_name: firstName,
        last_name: lastName,
        job_title: (row.data['job_title'] || row.data['position'] || '').trim() || null,
        email: row.data['email']?.trim() || null,
        phone: row.data['phone']?.trim() || null,
        employment_type: (row.data['employment_type'] || 'permanent').trim().toLowerCase(),
        pay_frequency: (row.data['pay_frequency'] || 'monthly').trim().toLowerCase(),
        gross_salary: isNaN(salary) || salary < 0 ? 0 : salary,
        currency: 'MWK',
        payment_method: paymentMethod,
        bank_name: (row.data['bank_name'] || '').trim() || null,
        bank_account_number: (row.data['bank_account_number'] || row.data['bank_account'] || '').trim() || null,
        mobile_money_type: (row.data['mobile_money_type'] || '').trim() || null,
        mobile_money_number: (row.data['mobile_money_number'] || row.data['mobile_number'] || '').trim() || null,
        start_date: (row.data['start_date'] || row.data['hire_date'] || today).trim(),
        national_id: (row.data['national_id'] || '').trim() || null,
        tpin: (row.data['tpin'] || '').trim() || null,
        branch_id: branchId,
        department_id: departmentId,
        department: (row.data['department'] || '').trim() || matchedDept?.name || null,
        tax_exempt: row.data['tax_exempt']?.toLowerCase() === 'true',
        is_active: row.data['is_active'] === undefined ? true : row.data['is_active'].toLowerCase() !== 'false',
      },
    });
  }

  const succeededRows: number[] = [];
  const translateInsertError = (
    rowNumber: number,
    empNumber: string,
    error: { code?: string; message?: string; status?: number },
  ): string => {
    if (error.code === '23505') {
      return `Row ${rowNumber}: Employee number "${empNumber}" already exists in this business.`;
    }
    if (error.code === '42501' || error.status === 401 || error.code === 'PGRST301') {
      return `Row ${rowNumber}: You do not have permission to import employee "${empNumber}" into this branch or your session has expired.`;
    }
    return `Row ${rowNumber}: ${error.message || 'Failed to import employee.'}`;
  };

  const insertEmployeeBatch = async (
    payloads: Array<Record<string, unknown>>,
  ): Promise<{ error: unknown }> => {
    try {
      const response = await supabase
        .from('employees')
        .insert(payloads as never)
        .select('id');
      return { error: response?.error ?? null };
    } catch (err) {
      return { error: err };
    }
  };

  if (candidates.length === 1) {
    const candidate = candidates[0];
    const { error } = await insertEmployeeBatch([candidate.payload]);
    if (!error) {
      results.success += 1;
      succeededRows.push(candidate.rowNumber);
    } else if (isDeterministicRowFallbackError(error) || isAuthOrPermissionRejection(error)) {
      results.failed += 1;
      results.errors.push({
        row: candidate.rowNumber,
        message: translateInsertError(
          candidate.rowNumber,
          candidate.employeeNumber,
          error as { code?: string; message?: string; status?: number },
        ),
      });
    } else {
      results.outcomeUncertain = true;
      results.uncertainMessage = IMPORT_OUTCOME_UNCERTAIN_MESSAGE;
      results.errors.push({
        row: 0,
        message: IMPORT_OUTCOME_UNCERTAIN_MESSAGE,
      });
    }
  } else if (candidates.length > 1) {
    // Atomic-batch-then-retry: attempt one batch insert on the happy path; if
    // PostgreSQL rejects the batch with an explicitly identified, deterministic
    // row-level data/constraint SQLSTATE (Class 22 / Class 23 constraint codes),
    // retry row-by-row so valid rows commit and failed rows report their exact
    // row numbers. Auth/permission errors (42501 / 401 / PGRST301), generic
    // triggers (P0001), timeouts, network loss, 5xx, or unknown errors NEVER
    // trigger automatic row retries.
    const { error: batchError } = await insertEmployeeBatch(
      candidates.map((candidate) => candidate.payload),
    );

    if (!batchError) {
      results.success += candidates.length;
      succeededRows.push(...candidates.map((candidate) => candidate.rowNumber));
    } else if (isAuthOrPermissionRejection(batchError)) {
      results.failed += candidates.length;
      results.errors.push({
        row: 0,
        message:
          'Import refused: your session may have expired or you do not have permission to import into one or more selected branches. Refresh your session and verify branch access before retrying.',
      });
    } else if (!isDeterministicRowFallbackError(batchError)) {
      results.outcomeUncertain = true;
      results.uncertainMessage = IMPORT_OUTCOME_UNCERTAIN_MESSAGE;
      results.errors.push({
        row: 0,
        message: IMPORT_OUTCOME_UNCERTAIN_MESSAGE,
      });
    } else {
      for (const candidate of candidates) {
        const { error: rowError } = await insertEmployeeBatch([candidate.payload]);
        if (!rowError) {
          results.success += 1;
          succeededRows.push(candidate.rowNumber);
        } else if (isDeterministicRowFallbackError(rowError)) {
          results.failed += 1;
          results.errors.push({
            row: candidate.rowNumber,
            message: translateInsertError(
              candidate.rowNumber,
              candidate.employeeNumber,
              rowError as { code?: string; message?: string; status?: number },
            ),
          });
        } else if (isAuthOrPermissionRejection(rowError)) {
          results.failed += 1;
          results.errors.push({
            row: candidate.rowNumber,
            message: translateInsertError(
              candidate.rowNumber,
              candidate.employeeNumber,
              rowError as { code?: string; message?: string; status?: number },
            ),
          });
          break;
        } else {
          results.outcomeUncertain = true;
          results.uncertainMessage = IMPORT_OUTCOME_UNCERTAIN_MESSAGE;
          results.errors.push({
            row: 0,
            message: IMPORT_OUTCOME_UNCERTAIN_MESSAGE,
          });
          break;
        }
      }
    }
  }

  results.errors.sort((a, b) => a.row - b.row);
  results.succeededRows = succeededRows;
  return results;
}

export function downloadTemplate(entityType: ImportEntityType) {
  const template = IMPORT_TEMPLATES[entityType];
  const csvContent = [
    template.headers.join(','),
    ...template.exampleRows.map(row => 
      template.headers.map(h => `"${String(row[h] ?? '').replace(/"/g, '""')}"`).join(',')
    )
  ].join('\n');

  const blob = new Blob([csvContent], { type: 'text/csv;charset=utf-8;' });
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = `${entityType}_template.csv`;
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

export function downloadAllTemplates() {
  // Create a zip-like collection by downloading each template
  // For simplicity, we'll create a combined README and let user download individually
  // In a real implementation, you'd use JSZip to create a zip file
  Object.keys(IMPORT_TEMPLATES).forEach(entityType => {
    setTimeout(() => downloadTemplate(entityType as ImportEntityType), 100);
  });
}

// ── Generic Import Dispatcher ────────────────────────────────────────────────

export async function executeImport(
  businessId: string,
  entityType: ImportEntityType,
  rows: ParsedRow[],
  options?: { categories?: AssetCategory[] }
): Promise<ImportResult> {
  switch (entityType) {
    case 'chart_of_accounts':
      return importChartOfAccounts(businessId, rows);
    case 'contacts':
      return importContacts(businessId, rows);
    case 'products':
      return importProducts(businessId, rows);
    case 'opening_balances':
    case 'trial_balance':
      return importOpeningBalances(businessId, rows);
    case 'fixed_assets':
      return importFixedAssets(businessId, rows, options?.categories || []);
    case 'employees':
      return importEmployees(businessId, rows);
    default:
      return {
        success: 0,
        failed: rows.length,
        errors: [{ row: 0, message: `Import for ${entityType} not yet implemented` }]
      };
  }
}
