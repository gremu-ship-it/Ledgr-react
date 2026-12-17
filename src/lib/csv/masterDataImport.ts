/**
 * Pure, unified master-data CSV parsing & validation contract for products,
 * contacts, and chart of accounts (no DOM or Supabase imports).
 *
 * Shared by:
 *   - In-page `CsvImportModal` (`/products`, `/contacts`, `/accounts`)
 *   - `/import` hub (`DataImportPage`)
 *   - `IMPORT_TEMPLATES.{products,contacts,chart_of_accounts}` & `downloadTemplate`
 *   - `nativeCsvParser` / `nativeCsvImportService` / `dataImportService`
 *   - Unit and PostgreSQL 17 release tests
 *
 * Rules mirrored authoritatively in migration
 * `20270306000000_atomic_master_data_imports.sql`:
 *   - `public.import_products_batch(uuid, jsonb)`
 *   - `public.import_contacts_batch(uuid, jsonb)`
 *   - `public.import_accounts_batch(uuid, jsonb)`
 *
 * Canonical headers only — never silently alias `selling_price` -> `sale_price`,
 * `type` -> `contact_type`, or `revenue` -> `income`, never coerce invalid
 * numbers to `0`, never coerce `supplier` to `customer`, never fabricate
 * `barcode = sku`, and never send `NULL` for `products.purchase_price`.
 */

export type MasterDataEntity = 'products' | 'contacts' | 'accounts';

export const MASTER_DATA_IMPORT_MAX_ROWS = 1000;
const MAX_AMOUNT_INT = '999999999999999';
const MAX_AMOUNT_FRAC = '990000';

// ── Enum / vocabulary constants matching PostgreSQL schema ──────────────────

export const VALID_CURRENCY_CODES = [
  'MWK',
  'USD',
  'EUR',
  'GBP',
  'ZAR',
  'ZMW',
  'TZS',
  'KES',
  'UGX',
] as const;

export const VALID_TAX_CODES = [
  'vat_standard',
  'vat_zero',
  'vat_exempt',
  'paye',
  'wht_15',
  'wht_20',
  'wht_10',
  'cit',
  'fbt',
  'none',
  'tpr_pension',
] as const;

export const VALID_PRODUCT_TYPES = [
  'raw_material',
  'wip',
  'finished_good',
  'trading_good',
  'product',
  'service',
  'goods',
  'inventory',
] as const;

export const VALID_CONTACT_TYPES = ['customer', 'supplier', 'both'] as const;

export const VALID_ACCOUNT_TYPES = [
  'asset',
  'liability',
  'equity',
  'income',
  'expense',
] as const;

export const VALID_ACCOUNT_SUBTYPES = [
  'current_asset',
  'non_current_asset',
  'fixed_asset',
  'current_liability',
  'non_current_liability',
  'share_capital',
  'retained_earnings',
  'reserves',
  'revenue',
  'other_income',
  'cost_of_sales',
  'operating_expense',
  'finance_cost',
  'tax_expense',
  'depreciation_amortisation',
  'contra_ar',
] as const;

const CURRENCY_SET = new Set<string>(VALID_CURRENCY_CODES);
const TAX_CODE_SET = new Set<string>(VALID_TAX_CODES);
const PRODUCT_TYPE_SET = new Set<string>(VALID_PRODUCT_TYPES);
const CONTACT_TYPE_SET = new Set<string>(VALID_CONTACT_TYPES);
const ACCOUNT_TYPE_SET = new Set<string>(VALID_ACCOUNT_TYPES);
const ACCOUNT_SUBTYPE_SET = new Set<string>(VALID_ACCOUNT_SUBTYPES);

// ── Canonical template definitions ──────────────────────────────────────────

export const PRODUCT_IMPORT_HEADERS = [
  'name',
  'sku',
  'description',
  'product_type',
  'unit_of_measure',
  'sale_price',
  'purchase_price',
  'track_inventory',
  'category',
  'sales_tax_code',
  'purchase_tax_code',
] as const;

export const PRODUCT_REQUIRED_HEADERS = ['name'] as const;

export const PRODUCT_UNSUPPORTED_OPENING_HEADERS = [
  'opening_quantity',
  'opening_cost',
] as const;

export const PRODUCT_EXAMPLE_ROWS: Record<string, string>[] = [
  {
    name: 'Maize Flour 50kg',
    sku: 'MF-50',
    description: 'Premium maize flour',
    product_type: 'trading_good',
    unit_of_measure: 'bag',
    sale_price: '25000',
    purchase_price: '20000',
    track_inventory: 'true',
    category: '',
    sales_tax_code: 'vat_standard',
    purchase_tax_code: 'vat_standard',
  },
  {
    name: 'Consulting Service',
    sku: 'CONS-001',
    description: 'Business consulting',
    product_type: 'service',
    unit_of_measure: 'hour',
    sale_price: '50000',
    purchase_price: '0',
    track_inventory: 'false',
    category: '',
    sales_tax_code: 'vat_standard',
    purchase_tax_code: 'vat_standard',
  },
];

export const CONTACT_IMPORT_HEADERS = [
  'name',
  'contact_type',
  'trading_name',
  'email',
  'phone',
  'address_line1',
  'city',
  'country',
  'tpin',
  'vat_number',
  'currency',
  'credit_limit',
  'credit_terms_days',
] as const;

export const CONTACT_REQUIRED_HEADERS = ['name', 'contact_type'] as const;

export const CONTACT_EXAMPLE_ROWS: Record<string, string>[] = [
  {
    name: 'Acme Corp',
    contact_type: 'customer',
    trading_name: 'Acme',
    email: 'info@acme.com',
    phone: '+265 999 000 001',
    address_line1: 'Plot 123',
    city: 'Blantyre',
    country: 'Malawi',
    tpin: '12345678',
    vat_number: '',
    currency: 'MWK',
    credit_limit: '1000000',
    credit_terms_days: '30',
  },
  {
    name: 'Supplies Ltd',
    contact_type: 'supplier',
    trading_name: '',
    email: 'orders@supplies.com',
    phone: '+265 999 000 002',
    address_line1: 'Area 47',
    city: 'Lilongwe',
    country: 'Malawi',
    tpin: '',
    vat_number: '',
    currency: 'MWK',
    credit_limit: '0',
    credit_terms_days: '14',
  },
];

export const ACCOUNT_IMPORT_HEADERS = [
  'code',
  'name',
  'description',
  'account_type',
  'account_subtype',
  'normal_balance',
  'parent_code',
  'opening_balance',
  'currency',
] as const;

export const ACCOUNT_REQUIRED_HEADERS = ['code', 'name', 'account_type'] as const;

export const ACCOUNT_EXAMPLE_ROWS: Record<string, string>[] = [
  {
    code: '1195',
    name: 'Petty Cash — Branch',
    description: 'Branch petty cash float',
    account_type: 'asset',
    account_subtype: 'current_asset',
    normal_balance: 'debit',
    parent_code: '1100',
    opening_balance: '0',
    currency: 'MWK',
  },
  {
    code: '4195',
    name: 'Other Service Income',
    description: 'Miscellaneous advisory fees',
    account_type: 'income',
    account_subtype: 'revenue',
    normal_balance: 'credit',
    parent_code: '4100',
    opening_balance: '0',
    currency: 'MWK',
  },
];

export const PRODUCT_IMPORT_OUTCOME_UNCERTAIN_MESSAGE =
  'Import outcome uncertain because the connection was lost or the request timed out. Do not resubmit immediately — refresh your products list first to check whether the batch was saved before retrying.';

export const CONTACT_IMPORT_OUTCOME_UNCERTAIN_MESSAGE =
  'Import outcome uncertain because the connection was lost or the request timed out. Do not resubmit immediately — refresh your contacts list first to check whether the batch was saved before retrying.';

export const ACCOUNT_IMPORT_OUTCOME_UNCERTAIN_MESSAGE =
  'Import outcome uncertain because the connection was lost or the request timed out. Do not resubmit immediately — refresh your Chart of Accounts first to check whether the batch was saved before retrying.';

const ENTITY_HEADER_META: Record<
  MasterDataEntity,
  { headers: readonly string[]; required: readonly string[]; label: string }
> = {
  products: {
    headers: PRODUCT_IMPORT_HEADERS,
    required: PRODUCT_REQUIRED_HEADERS,
    label: 'products',
  },
  contacts: {
    headers: CONTACT_IMPORT_HEADERS,
    required: CONTACT_REQUIRED_HEADERS,
    label: 'contacts',
  },
  accounts: {
    headers: ACCOUNT_IMPORT_HEADERS,
    required: ACCOUNT_REQUIRED_HEADERS,
    label: 'accounts',
  },
};

// ── Shared types ────────────────────────────────────────────────────────────

export interface MasterDataImportIssue {
  /** Exact 1-based physical source-file line number, or 0 for file/batch errors. */
  row: number;
  message: string;
  code?: string;
}

export interface ProductRpcRow {
  row_number: number;
  name: string;
  sku: string;
  description: string;
  product_type: string;
  unit_of_measure: string;
  sale_price: string;
  purchase_price: string;
  track_inventory: string;
  category: string;
  sales_tax_code: string;
  purchase_tax_code: string;
}

export interface ContactRpcRow {
  row_number: number;
  name: string;
  contact_type: string;
  trading_name: string;
  email: string;
  phone: string;
  address_line1: string;
  city: string;
  country: string;
  tpin: string;
  vat_number: string;
  currency: string;
  credit_limit: string;
  credit_terms_days: string;
}

export interface AccountRpcRow {
  row_number: number;
  code: string;
  name: string;
  description: string;
  account_type: string;
  account_subtype: string;
  normal_balance: string;
  parent_code: string;
  opening_balance: string;
  currency: string;
}

export interface ParsedMasterDataRecord {
  rowNumber: number;
  fields: string[];
}

export interface ParsedMasterDataCsv {
  headers: string[];
  rawHeaders: string[];
  headerRowNumber: number | null;
  rows: Array<{
    rowNumber: number;
    data: Record<string, string>;
    hasExtraNonEmptyColumns: boolean;
  }>;
  parseErrors: MasterDataImportIssue[];
}

export interface HeaderValidationResult {
  normalizedHeaders: string[];
  missingHeaders: string[];
  unknownHeaders: string[];
  duplicateHeaders: string[];
  fileErrors: string[];
}

export interface ValidatedMasterDataRow {
  rowNumber: number;
  data: Record<string, string>;
  mapped: Record<string, unknown>;
  errors: string[];
  isValid: boolean;
}

export interface MasterDataBatchValidation {
  headers: string[];
  missingHeaders: string[];
  fileErrors: string[];
  rows: ValidatedMasterDataRow[];
  validRows: ValidatedMasterDataRow[];
  invalidRows: ValidatedMasterDataRow[];
  totalRows: number;
  hasErrors: boolean;
}

// ── Pure helpers ────────────────────────────────────────────────────────────

const ASCII_TRIM_RE = /^[ \t\r\n\f\v]+|[ \t\r\n\f\v]+$/g;
const MWK_PREFIX_RE = /^(?:MWK|MK)[ \t\r\n\f\v]*/i;
const STRICT_NONNEG_AMOUNT_RE = /^(?:\d{1,3}(?:,\d{3})+|\d+)(?:\.\d{1,6})?$/;
const STRICT_SIGNED_AMOUNT_RE = /^-?(?:\d{1,3}(?:,\d{3})+|\d+)(?:\.\d{1,6})?$/;
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const ACCOUNT_CODE_RE = /^[A-Za-z0-9._-]{1,50}$/;
const WHOLE_NUMBER_RE = /^[0-9]{1,4}$/;

export function asciiTrim(value: unknown): string {
  if (value == null) return '';
  return String(value).replace(ASCII_TRIM_RE, '');
}

export function normalizeHeaderKey(header: unknown): string {
  return asciiTrim(header).toLowerCase();
}

export function normalizeLookupKey(value: unknown): string {
  return asciiTrim(value).toLowerCase();
}

function safeLabel(value: string): string {
  let out = '';
  for (let i = 0; i < value.length && out.length < 60; i++) {
    const code = value.charCodeAt(i);
    if (code >= 0x20 && code !== 0x7f) out += value[i];
  }
  return out;
}

/** Exact string comparison for non-negative normalized decimal `int(.frac)?`. */
function exceedsMaxAmount(unsignedNormalized: string): boolean {
  const [rawInt = '0', rawFrac = ''] = unsignedNormalized.split('.');
  const strippedInt = rawInt.replace(/^0+/, '') || '0';
  if (strippedInt.length !== MAX_AMOUNT_INT.length) {
    return strippedInt.length > MAX_AMOUNT_INT.length;
  }
  if (strippedInt !== MAX_AMOUNT_INT) {
    return strippedInt > MAX_AMOUNT_INT;
  }
  const paddedFrac = rawFrac.padEnd(6, '0');
  return paddedFrac > MAX_AMOUNT_FRAC;
}

function parseStrictDecimal(
  raw: string,
  opts: { allowNegative?: boolean },
): { ok: true; normalized: string } | { ok: false; reason: 'format' | 'range' } {
  const cleaned = asciiTrim(raw).replace(MWK_PREFIX_RE, '');
  const re = opts.allowNegative ? STRICT_SIGNED_AMOUNT_RE : STRICT_NONNEG_AMOUNT_RE;
  if (!re.test(cleaned)) {
    return { ok: false, reason: 'format' };
  }
  const noCommas = cleaned.replace(/,/g, '');
  const negative = noCommas.startsWith('-');
  const unsigned = negative ? noCommas.slice(1) : noCommas;
  if (exceedsMaxAmount(unsigned)) {
    return { ok: false, reason: 'range' };
  }
  return { ok: true, normalized: noCommas };
}

function parseStrictBoolean(raw: string): boolean | null {
  switch (asciiTrim(raw).toLowerCase()) {
    case 'true':
    case 'yes':
    case '1':
      return true;
    case 'false':
    case 'no':
    case '0':
      return false;
    default:
      return null;
  }
}

// ── RFC 4180 CSV parser preserving exact physical line numbers ──────────────

export function parseMasterDataCsv(csvText: string): ParsedMasterDataCsv {
  const text = csvText.charCodeAt(0) === 0xfeff ? csvText.slice(1) : csvText;
  const parseErrors: MasterDataImportIssue[] = [];
  const rawRecords: ParsedMasterDataRecord[] = [];

  let fields: string[] = [];
  let field = '';
  let inQuotes = false;
  let fieldStarted = false;
  let quoteClosed = false;
  let physicalLine = 1;
  let recordStartLine = 1;

  const flushRecord = () => {
    fields.push(field);
    if (fields.some((cell) => asciiTrim(cell).length > 0)) {
      rawRecords.push({ rowNumber: recordStartLine, fields });
    }
    fields = [];
    field = '';
    fieldStarted = false;
    quoteClosed = false;
  };

  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    const next = text[i + 1];

    if (inQuotes) {
      if (ch === '"' && next === '"') {
        field += '"';
        i++;
      } else if (ch === '"') {
        inQuotes = false;
        quoteClosed = true;
      } else if (ch === '\r') {
        if (next === '\n') {
          field += '\n';
          i++;
        } else {
          field += '\n';
        }
        physicalLine++;
      } else if (ch === '\n') {
        field += '\n';
        physicalLine++;
      } else {
        field += ch;
      }
      continue;
    }

    if (ch === '"') {
      if (!fieldStarted && asciiTrim(field) === '') {
        inQuotes = true;
        fieldStarted = true;
        field = '';
        if (fields.length === 0) recordStartLine = physicalLine;
      } else {
        parseErrors.push({
          row: recordStartLine,
          code: 'MALFORMED_QUOTE',
          message: 'Unexpected quote character inside an unquoted CSV field.',
        });
        field += ch;
      }
    } else if (ch === ',') {
      if (!fieldStarted && fields.length === 0) recordStartLine = physicalLine;
      fields.push(field);
      field = '';
      fieldStarted = false;
      quoteClosed = false;
    } else if (ch === '\r' || ch === '\n') {
      if (!fieldStarted && fields.length === 0) recordStartLine = physicalLine;
      if (ch === '\r' && next === '\n') i++;
      flushRecord();
      physicalLine++;
      recordStartLine = physicalLine;
    } else {
      if (quoteClosed) {
        if (ch !== ' ' && ch !== '\t') {
          parseErrors.push({
            row: recordStartLine,
            code: 'MALFORMED_QUOTE',
            message: 'Unexpected text immediately after a closing quote.',
          });
        }
        continue;
      }
      if (!fieldStarted) {
        if (fields.length === 0) recordStartLine = physicalLine;
        fieldStarted = true;
      }
      field += ch;
    }
  }

  if (inQuotes) {
    parseErrors.push({
      row: recordStartLine,
      code: 'UNCLOSED_QUOTE',
      message: 'Unclosed quoted field before end of file.',
    });
  }

  if (fieldStarted || fields.length > 0 || field.length > 0) {
    flushRecord();
  }

  if (rawRecords.length === 0) {
    return {
      headers: [],
      rawHeaders: [],
      headerRowNumber: null,
      rows: [],
      parseErrors,
    };
  }

  const headerRec = rawRecords[0];
  const rawHeaders = headerRec.fields.map((h) => asciiTrim(h));
  const headers = rawHeaders.map((h) => h.toLowerCase());
  const rows = rawRecords.slice(1).map((rec) => {
    const data: Record<string, string> = {};
    for (let i = 0; i < headers.length; i++) {
      const key = headers[i];
      if (!key) continue;
      if (!Object.prototype.hasOwnProperty.call(data, key)) {
        data[key] = asciiTrim(rec.fields[i] ?? '');
      }
    }
    let hasExtraNonEmptyColumns = false;
    for (let i = headers.length; i < rec.fields.length; i++) {
      if (asciiTrim(rec.fields[i] ?? '') !== '') {
        hasExtraNonEmptyColumns = true;
        break;
      }
    }
    return {
      rowNumber: rec.rowNumber,
      data,
      hasExtraNonEmptyColumns,
    };
  });

  return {
    headers,
    rawHeaders,
    headerRowNumber: headerRec.rowNumber,
    rows,
    parseErrors,
  };
}

// ── Header validation ───────────────────────────────────────────────────────

export function validateMasterDataHeaders(
  rawHeaders: readonly string[],
  entity: MasterDataEntity,
): HeaderValidationResult {
  const meta = ENTITY_HEADER_META[entity];
  const allowed = new Set<string>(meta.headers);
  const normalizedHeaders = rawHeaders.map((h) => normalizeHeaderKey(h));
  const nonEmpty = normalizedHeaders.filter((h) => h.length > 0);
  const fileErrors: string[] = [];

  if (nonEmpty.length === 0) {
    return {
      normalizedHeaders,
      missingHeaders: [...meta.required],
      unknownHeaders: [],
      duplicateHeaders: [],
      fileErrors: ['CSV file is missing a header row.'],
    };
  }

  const seen = new Set<string>();
  const duplicateSet = new Set<string>();
  const unknownHeaders: string[] = [];
  const openingHeaders: string[] = [];

  for (const h of nonEmpty) {
    if (seen.has(h)) {
      duplicateSet.add(h);
      continue;
    }
    seen.add(h);
    if (!allowed.has(h)) {
      if (
        entity === 'products' &&
        (PRODUCT_UNSUPPORTED_OPENING_HEADERS as readonly string[]).includes(h)
      ) {
        openingHeaders.push(h);
      } else {
        unknownHeaders.push(h);
      }
    }
  }

  const duplicateHeaders = Array.from(duplicateSet);
  const missingHeaders = meta.required.filter((req) => !seen.has(req));

  if (missingHeaders.length > 0) {
    fileErrors.push(`Missing required column(s): ${missingHeaders.join(', ')}.`);
  }
  if (duplicateHeaders.length > 0) {
    fileErrors.push(`Duplicate column header(s): ${duplicateHeaders.join(', ')}.`);
  }
  if (openingHeaders.length > 0) {
    fileErrors.push(
      `Unsupported opening stock column(s): ${openingHeaders.join(', ')}. Remove them and record opening stock separately with a warehouse location and journal.`,
    );
  }
  if (unknownHeaders.length > 0) {
    fileErrors.push(
      `Unrecognised column(s): ${unknownHeaders.join(', ')}. Download the official ${meta.label} CSV template for canonical headers.`,
    );
  }

  return {
    normalizedHeaders,
    missingHeaders,
    unknownHeaders,
    duplicateHeaders,
    fileErrors,
  };
}

// ── Per-row structure validators ────────────────────────────────────────────

export function validateProductRowStructure(row: Record<string, string>): {
  errors: string[];
  mapped: Record<string, unknown>;
} {
  const errors: string[] = [];
  const name = asciiTrim(row.name);
  const sku = asciiTrim(row.sku);
  const description = asciiTrim(row.description);
  const productTypeRaw = asciiTrim(row.product_type);
  const uom = asciiTrim(row.unit_of_measure) || 'each';
  const saleRaw = asciiTrim(row.sale_price);
  const purchaseRaw = asciiTrim(row.purchase_price);
  const trackRaw = asciiTrim(row.track_inventory);
  const category = asciiTrim(row.category);
  const salesTaxRaw = asciiTrim(row.sales_tax_code).toLowerCase();
  const purchaseTaxRaw = asciiTrim(row.purchase_tax_code).toLowerCase();
  const openingQtyRaw = asciiTrim(row.opening_quantity);
  const openingCostRaw = asciiTrim(row.opening_cost);

  if (openingQtyRaw !== '' || openingCostRaw !== '') {
    errors.push(
      'Opening stock cannot be imported via the Products CSV. Remove opening_quantity/opening_cost and record opening stock separately with a warehouse location and journal.',
    );
  }

  if (!name) {
    errors.push('Product name is required.');
  } else if (name.length > 255) {
    errors.push('Product name must be 255 characters or fewer.');
  }

  if (sku.length > 100) {
    errors.push('SKU must be 100 characters or fewer.');
  }
  if (description.length > 2000) {
    errors.push('Description must be 2,000 characters or fewer.');
  }
  if (uom.length > 50) {
    errors.push('Unit of measure must be 50 characters or fewer.');
  }

  let productType = 'trading_good';
  if (productTypeRaw !== '') {
    const normalized = productTypeRaw.toLowerCase().replace(/[\s-]+/g, '_');
    if (!PRODUCT_TYPE_SET.has(normalized)) {
      errors.push(
        'product_type must be one of: trading_good, service, product, goods, inventory, raw_material, wip, finished_good.',
      );
    } else {
      productType = normalized;
    }
  }

  let salePrice = '0';
  if (saleRaw !== '') {
    const parsed = parseStrictDecimal(saleRaw, { allowNegative: false });
    if (!parsed.ok) {
      errors.push(
        parsed.reason === 'range'
          ? 'sale_price exceeds the maximum supported amount.'
          : 'sale_price must be a non-negative number (up to 6 decimal places).',
      );
    } else {
      salePrice = parsed.normalized;
    }
  }

  let purchasePrice = '0';
  if (purchaseRaw !== '') {
    const parsed = parseStrictDecimal(purchaseRaw, { allowNegative: false });
    if (!parsed.ok) {
      errors.push(
        parsed.reason === 'range'
          ? 'purchase_price exceeds the maximum supported amount.'
          : 'purchase_price must be a non-negative number (up to 6 decimal places).',
      );
    } else {
      purchasePrice = parsed.normalized;
    }
  }

  let trackInventory = false;
  if (trackRaw !== '') {
    const parsed = parseStrictBoolean(trackRaw);
    if (parsed === null) {
      errors.push('track_inventory must be true or false (yes/no/1/0 also accepted).');
    } else {
      trackInventory = parsed;
    }
  }

  let salesTaxCode = 'none';
  if (salesTaxRaw !== '') {
    if (!TAX_CODE_SET.has(salesTaxRaw)) {
      errors.push(
        'sales_tax_code is not a recognised Ledgr tax code (e.g. none, vat_standard, vat_zero, vat_exempt).',
      );
    } else {
      salesTaxCode = salesTaxRaw;
    }
  }

  let purchaseTaxCode = 'none';
  if (purchaseTaxRaw !== '') {
    if (!TAX_CODE_SET.has(purchaseTaxRaw)) {
      errors.push(
        'purchase_tax_code is not a recognised Ledgr tax code (e.g. none, vat_standard, vat_zero, vat_exempt).',
      );
    } else {
      purchaseTaxCode = purchaseTaxRaw;
    }
  }

  return {
    errors,
    mapped: {
      name,
      sku: sku || null,
      description: description || null,
      product_type: productType,
      unit_of_measure: uom,
      sale_price: salePrice,
      purchase_price: purchasePrice,
      track_inventory: trackInventory,
      category: category || null,
      sales_tax_code: salesTaxCode,
      purchase_tax_code: purchaseTaxCode,
    },
  };
}

export function validateContactRowStructure(row: Record<string, string>): {
  errors: string[];
  mapped: Record<string, unknown>;
} {
  const errors: string[] = [];
  const name = asciiTrim(row.name);
  const contactTypeRaw = asciiTrim(row.contact_type).toLowerCase();
  const tradingName = asciiTrim(row.trading_name);
  const email = asciiTrim(row.email);
  const phone = asciiTrim(row.phone);
  const addressLine1 = asciiTrim(row.address_line1);
  const city = asciiTrim(row.city);
  const country = asciiTrim(row.country) || 'Malawi';
  const tpin = asciiTrim(row.tpin);
  const vatNumber = asciiTrim(row.vat_number);
  const currencyRaw = asciiTrim(row.currency).toUpperCase();
  const creditLimitRaw = asciiTrim(row.credit_limit);
  const termsRaw = asciiTrim(row.credit_terms_days);

  if (!name) {
    errors.push('Contact name is required.');
  } else if (name.length > 255) {
    errors.push('Contact name must be 255 characters or fewer.');
  }

  if (!contactTypeRaw) {
    errors.push('contact_type is required (customer, supplier, or both).');
  } else if (contactTypeRaw === 'employee') {
    errors.push(
      'contact_type cannot be "employee". Use customer, supplier, or both (import staff via Payroll -> Employees).',
    );
  } else if (!CONTACT_TYPE_SET.has(contactTypeRaw)) {
    errors.push('contact_type must be customer, supplier, or both.');
  }

  if (email !== '' && (email.length > 255 || !EMAIL_RE.test(email))) {
    errors.push('email must be a valid email address.');
  }

  if (currencyRaw !== '' && !CURRENCY_SET.has(currencyRaw)) {
    errors.push('currency must be one of: MWK, USD, EUR, GBP, ZAR, ZMW, TZS, KES, UGX.');
  }

  let creditLimit = '0';
  if (creditLimitRaw !== '') {
    const parsed = parseStrictDecimal(creditLimitRaw, { allowNegative: false });
    if (!parsed.ok) {
      errors.push(
        parsed.reason === 'range'
          ? 'credit_limit exceeds the maximum supported amount.'
          : 'credit_limit must be a non-negative number (up to 6 decimal places).',
      );
    } else {
      creditLimit = parsed.normalized;
    }
  }

  let creditTermsDays = '30';
  if (termsRaw !== '') {
    if (!WHOLE_NUMBER_RE.test(termsRaw) || Number(termsRaw) > 3650) {
      errors.push('credit_terms_days must be a whole number between 0 and 3650.');
    } else {
      creditTermsDays = String(Number(termsRaw));
    }
  }

  if (
    tradingName.length > 255 ||
    phone.length > 100 ||
    addressLine1.length > 500 ||
    city.length > 120 ||
    country.length > 120 ||
    tpin.length > 100 ||
    vatNumber.length > 100
  ) {
    errors.push('One or more optional text fields exceed their maximum length.');
  }

  return {
    errors,
    mapped: {
      name,
      contact_type: contactTypeRaw,
      trading_name: tradingName || null,
      email: email || null,
      phone: phone || null,
      address_line1: addressLine1 || null,
      city: city || null,
      country,
      tpin: tpin || null,
      vat_number: vatNumber || null,
      currency: currencyRaw || null,
      credit_limit: creditLimit,
      credit_terms_days: creditTermsDays,
    },
  };
}

export function validateAccountRowStructure(row: Record<string, string>): {
  errors: string[];
  mapped: Record<string, unknown>;
} {
  const errors: string[] = [];
  const code = asciiTrim(row.code);
  const name = asciiTrim(row.name);
  const description = asciiTrim(row.description);
  const typeRaw = asciiTrim(row.account_type).toLowerCase();
  const subtypeRaw = asciiTrim(row.account_subtype).toLowerCase();
  const normalRaw = asciiTrim(row.normal_balance).toLowerCase();
  const parentCode = asciiTrim(row.parent_code);
  const openingRaw = asciiTrim(row.opening_balance);
  const currencyRaw = asciiTrim(row.currency).toUpperCase();

  if (!code) {
    errors.push('Account code is required.');
  } else if (!ACCOUNT_CODE_RE.test(code)) {
    errors.push(
      'Account code must be 1–50 characters using letters, numbers, dots, dashes, or underscores.',
    );
  }

  if (!name) {
    errors.push('Account name is required.');
  } else if (name.length > 255) {
    errors.push('Account name must be 255 characters or fewer.');
  }

  if (description.length > 2000) {
    errors.push('Description must be 2,000 characters or fewer.');
  }

  if (!typeRaw) {
    errors.push('account_type is required (asset, liability, equity, income, or expense).');
  } else if (typeRaw === 'revenue') {
    errors.push(
      'account_type must be "income" instead of "revenue" (set account_subtype to "revenue" if needed).',
    );
  } else if (!ACCOUNT_TYPE_SET.has(typeRaw)) {
    errors.push('account_type must be asset, liability, equity, income, or expense.');
  }

  if (subtypeRaw !== '' && !ACCOUNT_SUBTYPE_SET.has(subtypeRaw)) {
    errors.push('account_subtype is not a recognised Ledgr account subtype.');
  }

  let normalBalance = '';
  if (normalRaw === '') {
    if (ACCOUNT_TYPE_SET.has(typeRaw)) {
      normalBalance = typeRaw === 'asset' || typeRaw === 'expense' ? 'debit' : 'credit';
    }
  } else if (normalRaw === 'debit' || normalRaw === 'credit') {
    normalBalance = normalRaw;
  } else {
    errors.push('normal_balance must be debit or credit.');
  }

  let openingBalance = '0';
  if (openingRaw !== '') {
    const parsed = parseStrictDecimal(openingRaw, { allowNegative: true });
    if (!parsed.ok) {
      errors.push(
        parsed.reason === 'range'
          ? 'opening_balance exceeds the maximum supported amount.'
          : 'opening_balance must be a valid number (up to 6 decimal places).',
      );
    } else {
      openingBalance = parsed.normalized;
    }
  }

  if (currencyRaw !== '' && !CURRENCY_SET.has(currencyRaw)) {
    errors.push('currency must be one of: MWK, USD, EUR, GBP, ZAR, ZMW, TZS, KES, UGX.');
  }

  return {
    errors,
    mapped: {
      code,
      name,
      description: description || null,
      account_type: typeRaw,
      account_subtype: subtypeRaw || null,
      normal_balance: normalBalance || null,
      parent_code: parentCode || null,
      opening_balance: openingBalance,
      currency: currencyRaw || null,
    },
  };
}

// ── Full batch validation (headers + rows + cross-row invariants) ───────────

export interface ValidateBatchOptions {
  /** Normalized (lowercase, trimmed) existing account codes or product SKUs. */
  existingKeys?: ReadonlySet<string>;
  /** Extra parse errors (e.g. unclosed quotes) to surface at file level. */
  parseErrors?: readonly MasterDataImportIssue[];
}

export function validateMasterDataBatch(
  rawHeaders: readonly string[],
  inputRows: ReadonlyArray<{
    rowNumber: number;
    data: Record<string, string>;
    hasExtraNonEmptyColumns?: boolean;
  }>,
  entity: MasterDataEntity,
  options?: ValidateBatchOptions,
): MasterDataBatchValidation {
  const headerCheck = validateMasterDataHeaders(rawHeaders, entity);
  const fileErrors = [...headerCheck.fileErrors];
  for (const err of options?.parseErrors ?? []) {
    fileErrors.push(err.row > 0 ? `Row ${err.row}: ${err.message}` : err.message);
  }

  const label = ENTITY_HEADER_META[entity].label;
  if (inputRows.length === 0 && headerCheck.normalizedHeaders.some((h) => h.length > 0)) {
    fileErrors.push(`No ${label} rows found to import.`);
  } else if (inputRows.length > MASTER_DATA_IMPORT_MAX_ROWS) {
    fileErrors.push(
      `A single import may contain at most ${MASTER_DATA_IMPORT_MAX_ROWS.toLocaleString()} ${label} (found ${inputRows.length.toLocaleString()}).`,
    );
  }

  const existingKeys = options?.existingKeys;
  const seenKeys = new Map<string, number>();
  const batchParent = new Map<string, string>();
  const rows: ValidatedMasterDataRow[] = [];

  for (const item of inputRows) {
    const normalizedData: Record<string, string> = {};
    for (const [k, v] of Object.entries(item.data)) {
      const nk = normalizeHeaderKey(k);
      if (nk) normalizedData[nk] = asciiTrim(v);
    }

    const rowErrors: string[] = [];
    if (item.hasExtraNonEmptyColumns) {
      rowErrors.push('Row contains extra values beyond the header columns.');
    }

    let mapped: Record<string, unknown>;
    if (entity === 'products') {
      const res = validateProductRowStructure(normalizedData);
      rowErrors.push(...res.errors);
      mapped = { ...res.mapped, row_number: item.rowNumber };
      const sku = normalizedData.sku ?? '';
      if (sku !== '') {
        const norm = normalizeLookupKey(sku);
        const first = seenKeys.get(norm);
        if (first !== undefined) {
          rowErrors.push(
            `Duplicate SKU "${safeLabel(sku)}" in file (first appears on row ${first}).`,
          );
        } else {
          seenKeys.set(norm, item.rowNumber);
          if (existingKeys?.has(norm)) {
            rowErrors.push(`SKU "${safeLabel(sku)}" already exists in this business.`);
          }
        }
      }
    } else if (entity === 'contacts') {
      const res = validateContactRowStructure(normalizedData);
      rowErrors.push(...res.errors);
      mapped = { ...res.mapped, row_number: item.rowNumber };
    } else {
      const res = validateAccountRowStructure(normalizedData);
      rowErrors.push(...res.errors);
      mapped = { ...res.mapped, row_number: item.rowNumber };
      const code = normalizedData.code ?? '';
      const parentCode = normalizedData.parent_code ?? '';
      if (code !== '') {
        const norm = normalizeLookupKey(code);
        const first = seenKeys.get(norm);
        if (first !== undefined) {
          rowErrors.push(
            `Duplicate account code "${safeLabel(code)}" in file (first appears on row ${first}).`,
          );
        } else {
          seenKeys.set(norm, item.rowNumber);
          if (parentCode !== '') {
            batchParent.set(norm, normalizeLookupKey(parentCode));
          }
          if (existingKeys?.has(norm)) {
            rowErrors.push(`Account code "${safeLabel(code)}" already exists in this business.`);
          }
        }
      }
    }

    rows.push({
      rowNumber: item.rowNumber,
      data: normalizedData,
      mapped,
      errors: rowErrors,
      isValid: rowErrors.length === 0,
    });
  }

  // Second pass for accounts: verify parent_code references & detect cycles.
  if (entity === 'accounts') {
    for (const row of rows) {
      const code = row.data.code ?? '';
      const parentCode = row.data.parent_code ?? '';
      if (!parentCode) continue;
      const codeNorm = normalizeLookupKey(code);
      const parentNorm = normalizeLookupKey(parentCode);
      const parentLabel = safeLabel(parentCode);

      if (codeNorm && parentNorm === codeNorm) {
        row.errors.push(`Account "${parentLabel}" cannot reference itself as parent_code.`);
        row.isValid = false;
        continue;
      }

      if (existingKeys && !existingKeys.has(parentNorm) && !seenKeys.has(parentNorm)) {
        row.errors.push(
          `parent_code "${parentLabel}" does not exist in this business or in this import file.`,
        );
        row.isValid = false;
        continue;
      }

      if (codeNorm && seenKeys.has(parentNorm)) {
        const visited = new Set<string>([codeNorm]);
        let cursor: string | undefined = parentNorm;
        while (cursor && seenKeys.has(cursor)) {
          if (visited.has(cursor)) {
            row.errors.push(`parent_code "${parentLabel}" creates a circular parent hierarchy.`);
            row.isValid = false;
            break;
          }
          visited.add(cursor);
          cursor = batchParent.get(cursor);
        }
      }
    }
  }

  const validRows = rows.filter((r) => r.isValid);
  const invalidRows = rows.filter((r) => !r.isValid);

  return {
    headers: headerCheck.normalizedHeaders,
    missingHeaders: headerCheck.missingHeaders,
    fileErrors,
    rows,
    validRows,
    invalidRows,
    totalRows: rows.length,
    hasErrors: fileErrors.length > 0 || invalidRows.length > 0,
  };
}

// ── RPC row payload builders ────────────────────────────────────────────────

function toRowNumber(value: unknown, fallback: number): number {
  return typeof value === 'number' && Number.isInteger(value) && value > 0 ? value : fallback;
}

export function toProductRpcRow(
  row: Record<string, unknown>,
  fallbackRowNumber: number,
): ProductRpcRow & { opening_quantity?: string; opening_cost?: string } {
  const track =
    typeof row.track_inventory === 'boolean'
      ? String(row.track_inventory)
      : asciiTrim(row.track_inventory);
  const out: ProductRpcRow & { opening_quantity?: string; opening_cost?: string } = {
    row_number: toRowNumber(row.row_number, fallbackRowNumber),
    name: asciiTrim(row.name),
    sku: asciiTrim(row.sku),
    description: asciiTrim(row.description),
    product_type: asciiTrim(row.product_type),
    unit_of_measure: asciiTrim(row.unit_of_measure),
    sale_price: asciiTrim(row.sale_price),
    purchase_price: asciiTrim(row.purchase_price),
    track_inventory: track,
    category: asciiTrim(row.category),
    sales_tax_code: asciiTrim(row.sales_tax_code),
    purchase_tax_code: asciiTrim(row.purchase_tax_code),
  };
  const oq = asciiTrim(row.opening_quantity);
  const oc = asciiTrim(row.opening_cost);
  if (oq !== '') out.opening_quantity = oq;
  if (oc !== '') out.opening_cost = oc;
  return out;
}

export function toContactRpcRow(
  row: Record<string, unknown>,
  fallbackRowNumber: number,
): ContactRpcRow {
  return {
    row_number: toRowNumber(row.row_number, fallbackRowNumber),
    name: asciiTrim(row.name),
    contact_type: asciiTrim(row.contact_type),
    trading_name: asciiTrim(row.trading_name),
    email: asciiTrim(row.email),
    phone: asciiTrim(row.phone),
    address_line1: asciiTrim(row.address_line1),
    city: asciiTrim(row.city),
    country: asciiTrim(row.country),
    tpin: asciiTrim(row.tpin),
    vat_number: asciiTrim(row.vat_number),
    currency: asciiTrim(row.currency),
    credit_limit: asciiTrim(row.credit_limit),
    credit_terms_days: asciiTrim(row.credit_terms_days),
  };
}

export function toAccountRpcRow(
  row: Record<string, unknown>,
  fallbackRowNumber: number,
): AccountRpcRow {
  return {
    row_number: toRowNumber(row.row_number, fallbackRowNumber),
    code: asciiTrim(row.code),
    name: asciiTrim(row.name),
    description: asciiTrim(row.description),
    account_type: asciiTrim(row.account_type),
    account_subtype: asciiTrim(row.account_subtype),
    normal_balance: asciiTrim(row.normal_balance),
    parent_code: asciiTrim(row.parent_code),
    opening_balance: asciiTrim(row.opening_balance),
    currency: asciiTrim(row.currency),
  };
}
