/**
 * Pure, unified fixed-asset CSV parsing & validation contract (no DOM or
 * Supabase imports).
 *
 * Shared by:
 *   - `/assets` (`ImportFixedAssetsModal`)
 *   - `/import`, `/data-import`, `/onboarding/import` (`DataImportPage`)
 *   - `IMPORT_TEMPLATES.fixed_assets` & `downloadTemplate('fixed_assets')`
 *   - `dataImportService` / `nativeCsvParser` / `nativeCsvImportService`
 *   - Unit and disposable-PostgreSQL release tests
 *
 * Rules mirrored in `public.import_fixed_assets_batch(uuid, jsonb)`:
 *   - Exact 1-based physical source-file row numbers (preserving offsets across
 *     blank lines and quoted multi-line fields, stripping a leading UTF-8 BOM).
 *   - Never invents a category, guesses today's acquisition_date, generates an
 *     asset_number from a timestamp, truncates a comma-formatted MWK amount, or
 *     silently defaults an unknown branch.
 *   - Land and non-depreciable categories remain non-depreciable.
 *   - Strictly atomic: any file-level or row-level error blocks the whole batch.
 */

import { resolveBranchScope } from '@/lib/branch/branchScope';
import {
  isAssetDepreciable,
  isLandCategoryName,
  resolveAssetAccountLinks,
} from '@/lib/fixedAssetAccounts';

export const FIXED_ASSET_IMPORT_MAX_ROWS = 1000;
export const FIXED_ASSET_IMPORT_MAX_AMOUNT_STR = '999999999999999.99';
export const FIXED_ASSET_IMPORT_MAX_USEFUL_LIFE = 200;

export const FIXED_ASSET_IMPORT_HEADERS = [
  'asset_number',
  'name',
  'category',
  'branch',
  'acquisition_date',
  'acquisition_cost',
  'residual_value',
  'useful_life_years',
  'depreciation_method',
  'accumulated_depreciation',
  'location',
  'serial_number',
] as const;

export type FixedAssetImportHeader = (typeof FIXED_ASSET_IMPORT_HEADERS)[number];

export const FIXED_ASSET_REQUIRED_HEADERS = [
  'asset_number',
  'name',
  'category',
  'acquisition_date',
  'acquisition_cost',
] as const;

export const FIXED_ASSET_EXAMPLE_ROWS: Record<string, string>[] = [
  {
    asset_number: 'FA-001',
    name: 'Office Laptop',
    category: 'Computer Equipment',
    branch: 'Head Office',
    acquisition_date: '2025-06-01',
    acquisition_cost: '1500000',
    residual_value: '0',
    useful_life_years: '3',
    depreciation_method: 'straight_line',
    accumulated_depreciation: '0',
    location: 'Main Office',
    serial_number: 'SN-0001',
  },
];

export const FIXED_ASSET_IMPORT_OUTCOME_UNCERTAIN_MESSAGE =
  'Import outcome uncertain because the connection was lost or the request timed out. Do not resubmit immediately — refresh the asset register first to check whether the batch was saved before attempting a controlled retry.';

const CANONICAL_HEADER_SET = new Set<string>(FIXED_ASSET_IMPORT_HEADERS);

export const VALID_DEPRECIATION_METHODS = [
  'straight_line',
  'reducing_balance',
  'units_of_production',
  'sum_of_years_digits',
] as const;

export type FixedAssetDepreciationMethod = (typeof VALID_DEPRECIATION_METHODS)[number];

const VALID_DEPRECIATION_METHOD_SET = new Set<string>(VALID_DEPRECIATION_METHODS);
const NON_DEPRECIABLE_METHOD_VALUES = new Set([
  '',
  'none',
  'non_depreciable',
  'not_depreciable',
  'not_depreciated',
  'straight_line',
]);

const ASCII_TRIM_RE = /^[ \t\r\n\f\v]+|[ \t\r\n\f\v]+$/g;
const ISO_DATE_RE = /^(\d{4})-(\d{2})-(\d{2})$/;
const MWK_PREFIX_RE = /^(?:MWK|MK)[ \t\r\n\f\v]*/i;
const STRICT_AMOUNT_RE = /^(?:\d{1,3}(?:,\d{3})+|\d+)(?:\.\d{1,6})?$/;
const POSITIVE_INT_RE = /^[1-9]\d{0,2}$/;

function trimCell(value: unknown): string {
  if (value == null) return '';
  return String(value).replace(ASCII_TRIM_RE, '');
}

function safeLabel(value: string): string {
  let out = '';
  for (let i = 0; i < value.length && out.length < 60; i++) {
    const code = value.charCodeAt(i);
    if (code >= 0x20 && code !== 0x7f) out += value[i];
  }
  return out;
}

export function normalizeAssetNumber(value: string): string {
  return trimCell(value).toLowerCase();
}

export interface FixedAssetImportIssue {
  /** Exact 1-based physical source-file line number, or 0 for file/batch-level errors. */
  row: number;
  message: string;
  code?: string;
}

export interface ParsedFixedAssetRawRow {
  /** Exact 1-based physical line number where this record begins in the CSV file. */
  rowNumber: number;
  data: Record<string, string>;
  columnCount: number;
  hasExtraNonEmptyColumns: boolean;
}

export interface ParsedFixedAssetCsv {
  headerRowNumber: number | null;
  headers: string[];
  rows: ParsedFixedAssetRawRow[];
  parseErrors: FixedAssetImportIssue[];
}

/**
 * RFC 4180 CSV parser that tracks exact 1-based physical source-file line
 * numbers across blank lines, CRLF/LF/CR endings, UTF-8 BOMs, and embedded
 * newlines inside quoted fields.
 */
export function parseFixedAssetCsv(csvText: string): ParsedFixedAssetCsv {
  const text = csvText.charCodeAt(0) === 0xfeff ? csvText.slice(1) : csvText;
  const parseErrors: FixedAssetImportIssue[] = [];
  const rawRecords: Array<{ lineNumber: number; fields: string[] }> = [];

  let fields: string[] = [];
  let field = '';
  let inQuotes = false;
  let fieldStarted = false;
  let quoteClosed = false;
  let physicalLine = 1;
  let recordStartLine = 1;

  const flushRecord = () => {
    fields.push(field);
    const hasContent = fields.some((cell) => trimCell(cell).length > 0);
    if (hasContent) {
      rawRecords.push({ lineNumber: recordStartLine, fields });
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
      } else {
        if (ch === '\r') {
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
      }
      continue;
    }

    if (ch === '"' && !fieldStarted && trimCell(field) === '') {
      if (fields.length === 0 && field === '') recordStartLine = physicalLine;
      field = '';
      inQuotes = true;
      fieldStarted = true;
      quoteClosed = false;
    } else if (ch === '"') {
      parseErrors.push({
        row: recordStartLine,
        code: 'MALFORMED_QUOTE',
        message: 'Unexpected double quote in CSV field. Check quoting on this line.',
      });
      field += ch;
      fieldStarted = true;
    } else if (ch === ',') {
      if (fields.length === 0 && !fieldStarted) recordStartLine = physicalLine;
      fields.push(field);
      field = '';
      fieldStarted = false;
      quoteClosed = false;
    } else if (ch === '\r' || ch === '\n') {
      if (ch === '\r' && next === '\n') i++;
      if (fields.length > 0 || fieldStarted || field.length > 0) {
        flushRecord();
      }
      physicalLine++;
      recordStartLine = physicalLine;
    } else {
      if (quoteClosed && !/[ \t]/.test(ch)) {
        parseErrors.push({
          row: recordStartLine,
          code: 'MALFORMED_QUOTE',
          message: 'Unexpected characters after closing quote in CSV field.',
        });
      }
      if (fields.length === 0 && !fieldStarted) recordStartLine = physicalLine;
      field += ch;
      if (!/[ \t]/.test(ch)) fieldStarted = true;
    }
  }

  if (inQuotes) {
    parseErrors.push({
      row: recordStartLine,
      code: 'UNCLOSED_QUOTE',
      message: 'Unclosed double quote in CSV file.',
    });
  } else if (fields.length > 0 || fieldStarted || field.length > 0) {
    flushRecord();
  }

  if (rawRecords.length === 0) {
    return { headerRowNumber: null, headers: [], rows: [], parseErrors };
  }

  const headerRecord = rawRecords[0];
  const headers = headerRecord.fields.map((h) => trimCell(h).toLowerCase());
  const rows: ParsedFixedAssetRawRow[] = rawRecords.slice(1).map((rec) => {
    const data: Record<string, string> = {};
    for (let i = 0; i < headers.length; i++) {
      const key = headers[i];
      if (!key) continue;
      if (!(key in data)) {
        data[key] = trimCell(rec.fields[i] ?? '');
      }
    }
    const extraFields = rec.fields.slice(headers.length);
    return {
      rowNumber: rec.lineNumber,
      data,
      columnCount: rec.fields.length,
      hasExtraNonEmptyColumns: extraFields.some((cell) => trimCell(cell).length > 0),
    };
  });

  return {
    headerRowNumber: headerRecord.lineNumber,
    headers,
    rows,
    parseErrors,
  };
}

/**
 * Parses a decimal string into a canonical trimmed form without commas or
 * currency prefix, preserving exact decimal digits (no float truncation).
 */
export function parseStrictMwkAmount(raw: string): string | null {
  const trimmed = trimCell(raw);
  if (!trimmed) return null;
  const stripped = trimmed.replace(MWK_PREFIX_RE, '');
  if (!STRICT_AMOUNT_RE.test(stripped)) return null;
  return stripped.replace(/,/g, '');
}

function toScaledBigInt(value: string, scale: number): bigint {
  const [intPart, fracPart = ''] = value.split('.');
  const padded = fracPart.padEnd(scale, '0');
  return BigInt(intPart + padded);
}

function decimalScale(a: string, b: string): number {
  const fa = a.includes('.') ? a.split('.')[1].length : 0;
  const fb = b.includes('.') ? b.split('.')[1].length : 0;
  return Math.max(fa, fb);
}

export function compareDecimalStrings(a: string, b: string): -1 | 0 | 1 {
  const scale = decimalScale(a, b);
  const ba = toScaledBigInt(a, scale);
  const bb = toScaledBigInt(b, scale);
  if (ba < bb) return -1;
  if (ba > bb) return 1;
  return 0;
}

export function subtractDecimalStrings(a: string, b: string): string {
  const scale = decimalScale(a, b);
  const diff = toScaledBigInt(a, scale) - toScaledBigInt(b, scale);
  const negative = diff < 0n;
  const abs = negative ? -diff : diff;
  const digits = abs.toString().padStart(scale + 1, '0');
  const formatted =
    scale === 0 ? digits : `${digits.slice(0, digits.length - scale)}.${digits.slice(digits.length - scale)}`;
  return negative ? `-${formatted}` : formatted;
}

export function isValidStrictIsoDate(raw: string): boolean {
  const trimmed = trimCell(raw);
  const match = ISO_DATE_RE.exec(trimmed);
  if (!match) return false;
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  if (year < 1900 || year > 2100 || month < 1 || month > 12 || day < 1 || day > 31) {
    return false;
  }
  const dt = new Date(Date.UTC(year, month - 1, day));
  return (
    dt.getUTCFullYear() === year &&
    dt.getUTCMonth() === month - 1 &&
    dt.getUTCDate() === day
  );
}

export function normalizeDepreciationMethodInput(raw: string): string {
  return trimCell(raw).toLowerCase().replace(/[\s-]+/g, '_');
}

export interface FixedAssetCategoryRef {
  id: string;
  name: string;
  is_active?: boolean;
  is_depreciable?: boolean | null;
  depreciation_method?: string | null;
  useful_life_years?: number | null;
  mra_depreciation_rate?: number | null;
  asset_account_id?: string | null;
  accumulated_dep_account_id?: string | null;
  dep_expense_account_id?: string | null;
}

export interface FixedAssetBranchRef {
  id: string;
  name: string;
  code?: string | null;
  is_active?: boolean;
  deleted_at?: string | null;
}

export interface FixedAssetImportContext {
  categories: FixedAssetCategoryRef[];
  branches: FixedAssetBranchRef[];
  role: string | null | undefined;
  membershipBranchId: string | null | undefined;
  existingAssetNumbers?: Iterable<string>;
}

/** Row shape sent to `public.import_fixed_assets_batch(uuid, jsonb)`. */
export interface FixedAssetRpcRow {
  row_number: number;
  asset_number: string;
  name: string;
  category: string;
  branch: string;
  acquisition_date: string;
  acquisition_cost: string;
  residual_value: string;
  useful_life_years: string;
  depreciation_method: string;
  accumulated_depreciation: string;
  location: string;
  serial_number: string;
}

export interface ValidatedFixedAssetRow {
  rowNumber: number;
  data: Record<string, string>;
  errors: string[];
  isValid: boolean;
  /** Resolved preview values (present when `isValid` is true). */
  resolved?: {
    assetNumber: string;
    name: string;
    categoryId: string;
    categoryName: string;
    isDepreciable: boolean;
    branchId: string | null;
    branchLabel: string;
    acquisitionDate: string;
    acquisitionCost: string;
    residualValue: string;
    accumulatedDepreciation: string;
    depreciationMethod: FixedAssetDepreciationMethod;
    usefulLifeYears: number | null;
    depreciationRate: number | null;
    location: string | null;
    serialNumber: string | null;
    assetAccountId: string | null;
    accumulatedDepAccountId: string | null;
    depExpenseAccountId: string | null;
  };
  rpcRow: FixedAssetRpcRow;
}

export interface FixedAssetValidationResult {
  headers: string[];
  headerRowNumber: number | null;
  totalRows: number;
  validRows: ValidatedFixedAssetRow[];
  invalidRows: ValidatedFixedAssetRow[];
  rows: ValidatedFixedAssetRow[];
  fileErrors: FixedAssetImportIssue[];
  allErrors: FixedAssetImportIssue[];
  canImport: boolean;
}

function buildRpcRow(rowNumber: number, data: Record<string, string>): FixedAssetRpcRow {
  return {
    row_number: rowNumber,
    asset_number: trimCell(data.asset_number),
    name: trimCell(data.name),
    category: trimCell(data.category),
    branch: trimCell(data.branch),
    acquisition_date: trimCell(data.acquisition_date),
    acquisition_cost: trimCell(data.acquisition_cost),
    residual_value: trimCell(data.residual_value),
    useful_life_years: trimCell(data.useful_life_years),
    depreciation_method: trimCell(data.depreciation_method),
    accumulated_depreciation: trimCell(data.accumulated_depreciation),
    location: trimCell(data.location),
    serial_number: trimCell(data.serial_number),
  };
}

function validateHeaders(parsed: ParsedFixedAssetCsv): FixedAssetImportIssue[] {
  const issues: FixedAssetImportIssue[] = [];
  const headerRow = parsed.headerRowNumber ?? 1;
  if (parsed.headerRowNumber === null || parsed.headers.length === 0) {
    issues.push({
      row: 0,
      code: 'EMPTY_FILE',
      message: 'The CSV file is empty. Download the Fixed Assets CSV template and add your assets.',
    });
    return issues;
  }

  const seen = new Set<string>();
  const duplicates = new Set<string>();
  const unknown: string[] = [];
  for (const h of parsed.headers) {
    if (!h) continue;
    if (seen.has(h)) duplicates.add(h);
    seen.add(h);
    if (!CANONICAL_HEADER_SET.has(h)) unknown.push(h);
  }

  if (duplicates.size > 0) {
    issues.push({
      row: headerRow,
      code: 'DUPLICATE_HEADERS',
      message: `Duplicate column header(s): ${Array.from(duplicates).join(', ')}.`,
    });
  }

  const missing = FIXED_ASSET_REQUIRED_HEADERS.filter((req) => !seen.has(req));
  if (missing.length > 0) {
    issues.push({
      row: headerRow,
      code: 'MISSING_HEADERS',
      message: `Missing required column(s): ${missing.join(', ')}. Download the Fixed Assets CSV template and use its exact headers.`,
    });
  }

  if (unknown.length > 0) {
    issues.push({
      row: headerRow,
      code: 'UNKNOWN_HEADERS',
      message: `Unrecognized column(s): ${unknown.map(safeLabel).join(', ')}. Use only the columns from the Fixed Assets CSV template.`,
    });
  }

  return issues;
}

/**
 * Full client-side validation mirroring `public.import_fixed_assets_batch`.
 * The database command always re-validates authoritatively on submit.
 */
export function validateFixedAssetCsv(
  parsed: ParsedFixedAssetCsv,
  context: FixedAssetImportContext,
): FixedAssetValidationResult {
  const fileErrors: FixedAssetImportIssue[] = [...parsed.parseErrors, ...validateHeaders(parsed)];

  const branchScope = resolveBranchScope(context.role, context.membershipBranchId);
  const activeBranches = context.branches.filter(
    (b) => b.is_active !== false && b.deleted_at == null,
  );
  const lockedBranch = branchScope.lockedBranchId
    ? activeBranches.find((b) => b.id === branchScope.lockedBranchId) ?? null
    : null;

  if (branchScope.missingRequiredAssignment) {
    fileErrors.push({
      row: 0,
      code: 'BRANCH_ASSIGNMENT_REQUIRED',
      message: 'Your account requires a branch assignment before importing fixed assets. Ask an administrator to assign your branch.',
    });
  } else if (branchScope.isBranchBound && !lockedBranch) {
    fileErrors.push({
      row: 0,
      code: 'BRANCH_UNAVAILABLE',
      message: 'Your assigned branch is inactive or unavailable. Ask an administrator to update your branch assignment.',
    });
  }

  if (parsed.headerRowNumber !== null && parsed.rows.length === 0) {
    fileErrors.push({
      row: 0,
      code: 'NO_DATA_ROWS',
      message: 'No asset rows found in the CSV file.',
    });
  }

  if (parsed.rows.length > FIXED_ASSET_IMPORT_MAX_ROWS) {
    fileErrors.push({
      row: 0,
      code: 'TOO_MANY_ROWS',
      message: `A single import may contain at most ${FIXED_ASSET_IMPORT_MAX_ROWS.toLocaleString()} fixed assets.`,
    });
  }

  const activeCategories = context.categories.filter((c) => c.is_active !== false);
  const categoriesByNorm = new Map<string, FixedAssetCategoryRef[]>();
  for (const cat of activeCategories) {
    const key = trimCell(cat.name).toLowerCase();
    const list = categoriesByNorm.get(key) ?? [];
    list.push(cat);
    categoriesByNorm.set(key, list);
  }

  const branchesByKey = new Map<string, FixedAssetBranchRef[]>();
  const addBranchKey = (rawKey: string | null | undefined, branch: FixedAssetBranchRef) => {
    const key = trimCell(rawKey).toLowerCase();
    if (!key) return;
    const list = branchesByKey.get(key) ?? [];
    if (!list.some((existing) => existing.id === branch.id)) {
      list.push(branch);
      branchesByKey.set(key, list);
    }
  };
  for (const branch of activeBranches) {
    addBranchKey(branch.name, branch);
    addBranchKey(branch.code, branch);
  }

  const existingSet = new Set<string>();
  if (context.existingAssetNumbers) {
    for (const num of context.existingAssetNumbers) {
      const norm = normalizeAssetNumber(num);
      if (norm) existingSet.add(norm);
    }
  }

  const seenNumbers = new Map<string, number>();
  const rows: ValidatedFixedAssetRow[] = [];
  const validRows: ValidatedFixedAssetRow[] = [];
  const invalidRows: ValidatedFixedAssetRow[] = [];

  for (const rawRow of parsed.rows) {
    const { rowNumber, data } = rawRow;
    const errors: string[] = [];

    if (rawRow.hasExtraNonEmptyColumns) {
      errors.push(
        `Too many columns (found ${rawRow.columnCount}, expected ${parsed.headers.length}). Wrap values containing commas (such as amounts like "1,250,000") in double quotes.`,
      );
    }

    const assetNumber = trimCell(data.asset_number);
    const name = trimCell(data.name);
    const categoryRaw = trimCell(data.category);
    const branchRaw = trimCell(data.branch);
    const dateRaw = trimCell(data.acquisition_date);
    const costRaw = trimCell(data.acquisition_cost);
    const residualRaw = trimCell(data.residual_value);
    const accumRaw = trimCell(data.accumulated_depreciation);
    const lifeRaw = trimCell(data.useful_life_years);
    const methodRaw = trimCell(data.depreciation_method);
    const location = trimCell(data.location) || null;
    const serialNumber = trimCell(data.serial_number) || null;

    // 1. asset_number
    if (!assetNumber) {
      errors.push('Asset number is required.');
    } else {
      const norm = normalizeAssetNumber(assetNumber);
      const firstSeen = seenNumbers.get(norm);
      if (firstSeen !== undefined) {
        errors.push(`Duplicate asset number "${safeLabel(assetNumber)}" (first appears on row ${firstSeen}).`);
      } else {
        seenNumbers.set(norm, rowNumber);
        if (existingSet.has(norm)) {
          errors.push(`Asset number "${safeLabel(assetNumber)}" already exists in this business.`);
        }
      }
    }

    // 2. name
    if (!name) {
      errors.push('Asset name is required.');
    }

    // 3. category
    let matchedCategory: FixedAssetCategoryRef | null = null;
    let isDepreciable = true;
    let assetAccountId: string | null = null;
    let accumulatedDepAccountId: string | null = null;
    let depExpenseAccountId: string | null = null;

    if (!categoryRaw) {
      errors.push('Category is required.');
    } else {
      const matches = categoriesByNorm.get(categoryRaw.toLowerCase()) ?? [];
      if (matches.length === 0) {
        errors.push(`Category "${safeLabel(categoryRaw)}" was not found or is inactive.`);
      } else if (matches.length > 1) {
        errors.push(
          `Category "${safeLabel(categoryRaw)}" matches multiple active categories. Resolve duplicate category names before importing.`,
        );
      } else {
        const candidate = matches[0];
        isDepreciable = isAssetDepreciable({}, candidate);
        const links = resolveAssetAccountLinks({}, candidate);
        if (links.missing.length > 0) {
          errors.push(
            `Category "${safeLabel(candidate.name)}" is missing active required GL account(s): ${links.missing.join(', ')}. Configure them in the Categories tab before importing.`,
          );
        } else {
          matchedCategory = candidate;
          assetAccountId = links.assetAccountId;
          accumulatedDepAccountId = isDepreciable ? links.accumulatedDepAccountId : null;
          depExpenseAccountId = isDepreciable ? links.depExpenseAccountId : null;
        }
      }
    }

    // 4. branch (DEC-03)
    let branchId: string | null = null;
    let branchLabel = 'Organisation-wide';
    if (branchScope.isBranchBound) {
      if (lockedBranch) {
        if (!branchRaw) {
          errors.push(`Branch is required for your account (${safeLabel(lockedBranch.name)}).`);
        } else {
          const norm = branchRaw.toLowerCase();
          const matchesLocked =
            trimCell(lockedBranch.name).toLowerCase() === norm ||
            (Boolean(lockedBranch.code) && trimCell(lockedBranch.code).toLowerCase() === norm);
          if (matchesLocked) {
            branchId = lockedBranch.id;
            branchLabel = lockedBranch.code
              ? `${lockedBranch.name} (${lockedBranch.code})`
              : lockedBranch.name;
          } else {
            errors.push(`Branch "${safeLabel(branchRaw)}" was not found or you do not have access to it.`);
          }
        }
      }
    } else if (!branchScope.missingRequiredAssignment && branchRaw) {
      const matches = branchesByKey.get(branchRaw.toLowerCase()) ?? [];
      if (matches.length === 0) {
        errors.push(`Branch "${safeLabel(branchRaw)}" was not found or you do not have access to it.`);
      } else if (matches.length > 1) {
        errors.push(`Branch "${safeLabel(branchRaw)}" is ambiguous. Use a distinct branch code or name.`);
      } else {
        branchId = matches[0].id;
        branchLabel = matches[0].code
          ? `${matches[0].name} (${matches[0].code})`
          : matches[0].name;
      }
    }

    // 5. acquisition_date
    if (!dateRaw) {
      errors.push('Acquisition date is required (use YYYY-MM-DD).');
    } else if (!ISO_DATE_RE.test(dateRaw)) {
      errors.push('Invalid acquisition date. Use YYYY-MM-DD format (e.g. 2025-06-01).');
    } else if (!isValidStrictIsoDate(dateRaw)) {
      errors.push('Invalid acquisition date. Enter a valid calendar date between 1900-01-01 and 2100-12-31.');
    }

    // 6. acquisition_cost
    let acquisitionCost: string | null = null;
    if (!costRaw) {
      errors.push('Acquisition cost is required.');
    } else {
      const parsedCost = parseStrictMwkAmount(costRaw);
      if (parsedCost === null) {
        errors.push('Invalid acquisition cost. Enter a positive MWK amount (e.g. 1,250,000.00).');
      } else if (compareDecimalStrings(parsedCost, '0') <= 0) {
        errors.push('Acquisition cost must be greater than 0.');
      } else if (compareDecimalStrings(parsedCost, FIXED_ASSET_IMPORT_MAX_AMOUNT_STR) > 0) {
        errors.push('Acquisition cost exceeds the maximum supported amount.');
      } else {
        acquisitionCost = parsedCost;
      }
    }

    // 7. residual_value
    let residualValue: string | null = '0';
    if (residualRaw) {
      const parsedResidual = parseStrictMwkAmount(residualRaw);
      if (parsedResidual === null) {
        residualValue = null;
        errors.push('Invalid residual value. Enter a non-negative MWK amount.');
      } else if (compareDecimalStrings(parsedResidual, FIXED_ASSET_IMPORT_MAX_AMOUNT_STR) > 0) {
        residualValue = null;
        errors.push('Residual value exceeds the maximum supported amount.');
      } else {
        residualValue = parsedResidual;
      }
    }

    // 8. accumulated_depreciation
    let accumulatedDepreciation: string | null = '0';
    if (accumRaw) {
      const parsedAccum = parseStrictMwkAmount(accumRaw);
      if (parsedAccum === null) {
        accumulatedDepreciation = null;
        errors.push('Invalid accumulated depreciation. Enter a non-negative MWK amount.');
      } else if (compareDecimalStrings(parsedAccum, FIXED_ASSET_IMPORT_MAX_AMOUNT_STR) > 0) {
        accumulatedDepreciation = null;
        errors.push('Accumulated depreciation exceeds the maximum supported amount.');
      } else {
        accumulatedDepreciation = parsedAccum;
      }
    }

    if (acquisitionCost !== null && residualValue !== null && compareDecimalStrings(residualValue, acquisitionCost) > 0) {
      errors.push('Residual value cannot exceed acquisition cost.');
    }

    if (matchedCategory && accumulatedDepreciation !== null) {
      if (!isDepreciable && compareDecimalStrings(accumulatedDepreciation, '0') > 0) {
        errors.push(
          `Accumulated depreciation must be 0 for non-depreciable category "${safeLabel(matchedCategory.name)}".`,
        );
      } else if (
        isDepreciable &&
        acquisitionCost !== null &&
        residualValue !== null &&
        compareDecimalStrings(residualValue, acquisitionCost) <= 0
      ) {
        const depreciableAmount = subtractDecimalStrings(acquisitionCost, residualValue);
        if (compareDecimalStrings(accumulatedDepreciation, depreciableAmount) > 0) {
          errors.push(
            'Accumulated depreciation cannot exceed depreciable amount (acquisition cost minus residual value).',
          );
        }
      }
    }

    // 9. depreciation_method & useful_life_years
    let depreciationMethod: FixedAssetDepreciationMethod = 'straight_line';
    let methodValid = false;
    let usefulLifeYears: number | null = null;
    let depreciationRate: number | null = null;

    if (matchedCategory) {
      if (!isDepreciable) {
        const normMethod = normalizeDepreciationMethodInput(methodRaw);
        if (NON_DEPRECIABLE_METHOD_VALUES.has(normMethod)) {
          depreciationMethod = 'straight_line';
        } else {
          errors.push(
            `Non-depreciable category "${safeLabel(matchedCategory.name)}" cannot use a depreciation method. Leave depreciation_method blank.`,
          );
        }

        if (lifeRaw === '' || lifeRaw === '0') {
          usefulLifeYears = null;
        } else {
          errors.push(
            `Useful life must be blank for non-depreciable category "${safeLabel(matchedCategory.name)}".`,
          );
        }
      } else {
        const rawMethod = methodRaw
          ? normalizeDepreciationMethodInput(methodRaw)
          : normalizeDepreciationMethodInput(matchedCategory.depreciation_method ?? '');
        if (VALID_DEPRECIATION_METHOD_SET.has(rawMethod)) {
          depreciationMethod = rawMethod as FixedAssetDepreciationMethod;
          methodValid = true;
        } else {
          errors.push(
            'Invalid depreciation method. Use straight_line, reducing_balance, units_of_production, or sum_of_years_digits.',
          );
        }

        const categoryRate =
          typeof matchedCategory.mra_depreciation_rate === 'number' &&
          Number.isFinite(matchedCategory.mra_depreciation_rate) &&
          matchedCategory.mra_depreciation_rate > 0
            ? matchedCategory.mra_depreciation_rate
            : null;

        if (lifeRaw !== '') {
          if (POSITIVE_INT_RE.test(lifeRaw) && Number(lifeRaw) <= FIXED_ASSET_IMPORT_MAX_USEFUL_LIFE) {
            usefulLifeYears = Number(lifeRaw);
          } else {
            errors.push(`Useful life (years) must be a whole number between 1 and ${FIXED_ASSET_IMPORT_MAX_USEFUL_LIFE}.`);
          }
        } else if (matchedCategory.useful_life_years != null) {
          const catLife = Number(matchedCategory.useful_life_years);
          if (
            Number.isInteger(catLife) &&
            catLife >= 1 &&
            catLife <= FIXED_ASSET_IMPORT_MAX_USEFUL_LIFE
          ) {
            usefulLifeYears = catLife;
          } else {
            errors.push(`Useful life (years) must be a whole number between 1 and ${FIXED_ASSET_IMPORT_MAX_USEFUL_LIFE}.`);
          }
        } else if (methodValid && depreciationMethod === 'reducing_balance' && categoryRate !== null) {
          usefulLifeYears = null;
        } else if (methodValid) {
          errors.push(
            `Useful life (years) is required for ${depreciationMethod.replace(/_/g, ' ')} depreciation.`,
          );
        }

        if (methodValid && depreciationMethod === 'reducing_balance' && categoryRate !== null) {
          depreciationRate = categoryRate;
        }
      }
    }

    const canResolve =
      errors.length === 0 &&
      matchedCategory !== null &&
      acquisitionCost !== null &&
      residualValue !== null &&
      accumulatedDepreciation !== null;
    const isValid = canResolve;
    const rpcRow = buildRpcRow(rowNumber, data);

    const validatedRow: ValidatedFixedAssetRow = {
      rowNumber,
      data,
      errors,
      isValid,
      rpcRow,
      ...(errors.length === 0 &&
      matchedCategory !== null &&
      acquisitionCost !== null &&
      residualValue !== null &&
      accumulatedDepreciation !== null
        ? {
            resolved: {
              assetNumber,
              name,
              categoryId: matchedCategory.id,
              categoryName: matchedCategory.name,
              isDepreciable,
              branchId,
              branchLabel,
              acquisitionDate: dateRaw,
              acquisitionCost,
              residualValue,
              accumulatedDepreciation,
              depreciationMethod,
              usefulLifeYears,
              depreciationRate,
              location,
              serialNumber,
              assetAccountId,
              accumulatedDepAccountId,
              depExpenseAccountId,
            },
          }
        : {}),
    };

    rows.push(validatedRow);
    if (isValid) validRows.push(validatedRow);
    else invalidRows.push(validatedRow);
  }

  const allErrors: FixedAssetImportIssue[] = [
    ...fileErrors,
    ...invalidRows.flatMap((row) =>
      row.errors.map((message) => ({ row: row.rowNumber, message })),
    ),
  ];

  return {
    headers: parsed.headers,
    headerRowNumber: parsed.headerRowNumber,
    totalRows: rows.length,
    validRows,
    invalidRows,
    rows,
    fileErrors,
    allErrors,
    canImport: fileErrors.length === 0 && invalidRows.length === 0 && validRows.length > 0,
  };
}

/**
 * Pure structural validation for callers without reference categories/branches
 * (e.g. `validateAndMapCsvRows(..., 'fixed_assets')` and standalone
 * `validateRows(..., 'fixed_assets')`). Never fabricates defaults, never
 * truncates comma-formatted amounts, and never guesses dates or asset numbers.
 */
export function validateFixedAssetRowStructure(
  data: Record<string, string>,
): { errors: string[]; mapped: Record<string, unknown> } {
  const errors: string[] = [];
  const assetNumber = trimCell(data.asset_number);
  const name = trimCell(data.name);
  const category = trimCell(data.category);
  const branch = trimCell(data.branch);
  const dateRaw = trimCell(data.acquisition_date);
  const costRaw = trimCell(data.acquisition_cost);
  const residualRaw = trimCell(data.residual_value);
  const accumRaw = trimCell(data.accumulated_depreciation);
  const lifeRaw = trimCell(data.useful_life_years);
  const methodRaw = trimCell(data.depreciation_method);
  const location = trimCell(data.location);
  const serialNumber = trimCell(data.serial_number);
  const isLand = isLandCategoryName(category);

  if (!assetNumber) errors.push('Asset number is required.');
  if (!name) errors.push('Asset name is required.');
  if (!category) errors.push('Category is required.');

  if (!dateRaw) {
    errors.push('Acquisition date is required (use YYYY-MM-DD).');
  } else if (!ISO_DATE_RE.test(dateRaw) || !isValidStrictIsoDate(dateRaw)) {
    errors.push('Invalid acquisition date. Use YYYY-MM-DD format (e.g. 2025-06-01).');
  }

  let parsedCost: string | null = null;
  if (!costRaw) {
    errors.push('Acquisition cost is required.');
  } else {
    const candidate = parseStrictMwkAmount(costRaw);
    if (candidate === null || compareDecimalStrings(candidate, '0') <= 0) {
      errors.push('Invalid acquisition cost. Enter a positive MWK amount (e.g. 1,250,000.00).');
    } else if (compareDecimalStrings(candidate, FIXED_ASSET_IMPORT_MAX_AMOUNT_STR) > 0) {
      errors.push('Acquisition cost exceeds the maximum supported amount.');
    } else {
      parsedCost = candidate;
    }
  }

  let parsedResidual = '0';
  if (residualRaw) {
    const candidate = parseStrictMwkAmount(residualRaw);
    if (candidate === null) {
      errors.push('Invalid residual value. Enter a non-negative MWK amount.');
    } else {
      parsedResidual = candidate;
      if (parsedCost !== null && compareDecimalStrings(candidate, parsedCost) > 0) {
        errors.push('Residual value cannot exceed acquisition cost.');
      }
    }
  }

  let parsedAccum = '0';
  if (accumRaw) {
    const candidate = parseStrictMwkAmount(accumRaw);
    if (candidate === null) {
      errors.push('Invalid accumulated depreciation. Enter a non-negative MWK amount.');
    } else {
      parsedAccum = candidate;
      if (isLand && compareDecimalStrings(candidate, '0') > 0) {
        errors.push('Accumulated depreciation must be 0 for non-depreciable category "Land".');
      } else if (parsedCost !== null && compareDecimalStrings(parsedResidual, parsedCost) <= 0) {
        const depreciable = subtractDecimalStrings(parsedCost, parsedResidual);
        if (compareDecimalStrings(candidate, depreciable) > 0) {
          errors.push(
            'Accumulated depreciation cannot exceed depreciable amount (acquisition cost minus residual value).',
          );
        }
      }
    }
  }

  if (methodRaw) {
    const norm = normalizeDepreciationMethodInput(methodRaw);
    if (isLand) {
      if (!NON_DEPRECIABLE_METHOD_VALUES.has(norm)) {
        errors.push('Non-depreciable category "Land" cannot use a depreciation method. Leave depreciation_method blank.');
      }
    } else if (!VALID_DEPRECIATION_METHOD_SET.has(norm)) {
      errors.push(
        'Invalid depreciation method. Use straight_line, reducing_balance, units_of_production, or sum_of_years_digits.',
      );
    }
  }

  let parsedLife: number | null = null;
  if (lifeRaw) {
    if (isLand) {
      if (lifeRaw !== '0') {
        errors.push('Useful life must be blank for non-depreciable category "Land".');
      }
    } else if (POSITIVE_INT_RE.test(lifeRaw) && Number(lifeRaw) <= FIXED_ASSET_IMPORT_MAX_USEFUL_LIFE) {
      parsedLife = Number(lifeRaw);
    } else {
      errors.push(`Useful life (years) must be a whole number between 1 and ${FIXED_ASSET_IMPORT_MAX_USEFUL_LIFE}.`);
    }
  }

  return {
    errors,
    mapped: {
      asset_number: assetNumber,
      name,
      category,
      branch,
      acquisition_date: dateRaw,
      acquisition_cost: parsedCost ?? costRaw,
      residual_value: parsedResidual,
      useful_life_years: parsedLife == null ? '' : String(parsedLife),
      depreciation_method: methodRaw ? normalizeDepreciationMethodInput(methodRaw) : '',
      accumulated_depreciation: parsedAccum,
      location,
      serial_number: serialNumber,
    },
  };
}

/** Format a canonical decimal string (e.g. "1250000.50") for preview display. */
export function formatPreviewMwk(canonicalDecimal: string): string {
  const [intPart, fracPart = ''] = canonicalDecimal.split('.');
  const grouped = intPart.replace(/\B(?=(\d{3})+(?!\d))/g, ',');
  const decimals = fracPart.length >= 2 ? fracPart.slice(0, 2) : fracPart.padEnd(2, '0');
  return `MWK ${grouped}.${decimals}`;
}
