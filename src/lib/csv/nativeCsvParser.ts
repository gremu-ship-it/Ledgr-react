/**
 * Zero-dependency CSV ingestion for the in-feature upload buttons.
 *
 * Delegates `fixed_assets` to `fixedAssetImport.ts` and `products`, `contacts`,
 * and `accounts` to `masterDataImport.ts` so every entry point (in-page modal,
 * `/import` hub, and downloaded templates) shares one canonical schema,
 * required-column check, and strictly atomic validation contract.
 */

import {
  FIXED_ASSET_REQUIRED_HEADERS,
  validateFixedAssetRowStructure,
} from '@/lib/csv/fixedAssetImport';
import {
  parseMasterDataCsv,
  validateMasterDataBatch,
  type MasterDataEntity,
} from '@/lib/csv/masterDataImport';

export interface CsvInvalidRow {
  rowNumber: number;
  data: Record<string, string>;
  errors: string[];
}

export interface CsvParseResult<T> {
  validRows: T[];
  invalidRows: CsvInvalidRow[];
  totalRows: number;
  fileErrors: string[];
  missingHeaders: string[];
}

export type EntityImportType = 'products' | 'fixed_assets' | 'contacts' | 'accounts';

function isMasterDataEntity(entityType: EntityImportType): entityType is MasterDataEntity {
  return entityType === 'products' || entityType === 'contacts' || entityType === 'accounts';
}

/**
 * Fast zero-dependency CSV string parser handling quotes, escaped quotes, and
 * newlines inside quoted fields.
 */
export function parseRawCsv(csvText: string): string[][] {
  const rows: string[][] = [];
  let currentRow: string[] = [];
  let currentField = '';
  let inQuotes = false;
  // Spreadsheet exports (and UTF-8 BOMs) must not become part of header 1.
  const text = csvText.charCodeAt(0) === 0xfeff ? csvText.slice(1) : csvText;

  for (let i = 0; i < text.length; i++) {
    const char = text[i];
    const nextChar = text[i + 1];

    if (inQuotes) {
      if (char === '"' && nextChar === '"') {
        currentField += '"';
        i++; // skip escaped quote
      } else if (char === '"') {
        inQuotes = false;
      } else {
        currentField += char;
      }
    } else {
      if (char === '"') {
        inQuotes = true;
      } else if (char === ',') {
        currentRow.push(currentField.trim());
        currentField = '';
      } else if (char === '\r') {
        // ignore carriage return
      } else if (char === '\n') {
        currentRow.push(currentField.trim());
        if (currentRow.some((field) => field.length > 0)) {
          rows.push(currentRow);
        }
        currentRow = [];
        currentField = '';
      } else {
        currentField += char;
      }
    }
  }

  if (currentField || currentRow.length > 0) {
    currentRow.push(currentField.trim());
    if (currentRow.some((field) => field.length > 0)) {
      rows.push(currentRow);
    }
  }

  return rows;
}

/**
 * Parses and validates raw CSV text while preserving exact 1-based physical
 * source-file row numbers (across blank lines and multi-line quoted fields)
 * and surfacing RFC 4180 parse errors (unclosed quotes, extra non-empty cells).
 */
export function parseAndValidateCsvText(
  csvText: string,
  entityType: EntityImportType,
): CsvParseResult<Record<string, unknown>> {
  if (isMasterDataEntity(entityType)) {
    const parsed = parseMasterDataCsv(csvText);
    const batch = validateMasterDataBatch(parsed.rawHeaders, parsed.rows, entityType, {
      parseErrors: parsed.parseErrors,
    });
    return {
      validRows: batch.validRows.map((r) => r.mapped),
      invalidRows: batch.invalidRows.map((r) => ({
        rowNumber: r.rowNumber,
        data: r.data,
        errors: r.errors,
      })),
      totalRows: batch.totalRows,
      fileErrors: batch.fileErrors,
      missingHeaders: batch.missingHeaders,
    };
  }

  const rows = parseRawCsv(csvText);
  return validateAndMapCsvRows(rows[0] ?? [], rows.slice(1), entityType);
}

/**
 * Validates parsed CSV rows against the canonical target entity schema.
 * Enforces header-level required-column validation as well as per-row rules.
 */
export function validateAndMapCsvRows(
  headers: string[],
  dataRows: string[][],
  entityType: EntityImportType,
): CsvParseResult<Record<string, unknown>> {
  if (isMasterDataEntity(entityType)) {
    const normalizedHeaders = headers.map((h) => h.trim().toLowerCase());
    const inputRows = dataRows.map((row, index) => {
      const data: Record<string, string> = {};
      for (let i = 0; i < normalizedHeaders.length; i++) {
        const key = normalizedHeaders[i];
        if (!key) continue;
        if (!Object.prototype.hasOwnProperty.call(data, key)) {
          data[key] = (row[i] ?? '').trim();
        }
      }
      let hasExtraNonEmptyColumns = false;
      for (let i = normalizedHeaders.length; i < row.length; i++) {
        if ((row[i] ?? '').trim() !== '') {
          hasExtraNonEmptyColumns = true;
          break;
        }
      }
      return {
        rowNumber: index + 2,
        data,
        hasExtraNonEmptyColumns,
      };
    });

    const batch = validateMasterDataBatch(headers, inputRows, entityType);
    return {
      validRows: batch.validRows.map((r) => r.mapped),
      invalidRows: batch.invalidRows.map((r) => ({
        rowNumber: r.rowNumber,
        data: r.data,
        errors: r.errors,
      })),
      totalRows: batch.totalRows,
      fileErrors: batch.fileErrors,
      missingHeaders: batch.missingHeaders,
    };
  }

  // fixed_assets: preserve PR #463 behaviour plus header-level required check.
  const normalizedHeaders = headers.map((header) =>
    header.trim().toLowerCase().replace(/[^a-z0-9_]/g, '_'),
  );
  const headerSet = new Set(normalizedHeaders.filter(Boolean));
  const missingHeaders = FIXED_ASSET_REQUIRED_HEADERS.filter((req) => !headerSet.has(req));
  const fileErrors =
    missingHeaders.length > 0
      ? [`Missing required column(s): ${missingHeaders.join(', ')}.`]
      : [];

  const validRows: Record<string, unknown>[] = [];
  const invalidRows: CsvInvalidRow[] = [];

  dataRows.forEach((row, index) => {
    const rowObj: Record<string, string> = {};
    normalizedHeaders.forEach((header, i) => {
      if (header) rowObj[header] = row[i] || '';
    });
    const { errors, mapped } = validateFixedAssetRowStructure(rowObj);
    if (errors.length > 0) {
      invalidRows.push({ rowNumber: index + 2, data: rowObj, errors });
    } else {
      validRows.push({ ...mapped, row_number: index + 2 });
    }
  });

  return {
    validRows,
    invalidRows,
    totalRows: dataRows.length,
    fileErrors,
    missingHeaders,
  };
}
