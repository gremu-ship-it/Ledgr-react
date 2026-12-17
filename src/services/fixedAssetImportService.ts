/**
 * Single authoritative service entrypoint for fixed-asset CSV import.
 *
 * Calls `public.import_fixed_assets_batch(uuid, jsonb)` exactly once — never
 * retries automatically — and classifies transport timeouts/disconnections as
 * `status: 'uncertain'` so callers instruct the user to refresh the asset
 * register before attempting a controlled retry.
 */

import type { SupabaseClient } from '@supabase/supabase-js';
import type { Database, Json } from '@/dal/types/database';
import { isAbortError, supabase } from '@/lib/supabase';
import { createLogger } from '@/lib/logger';
import {
  FIXED_ASSET_IMPORT_OUTCOME_UNCERTAIN_MESSAGE,
  type FixedAssetImportIssue,
  type FixedAssetRpcRow,
} from '@/lib/csv/fixedAssetImport';

export { FIXED_ASSET_IMPORT_OUTCOME_UNCERTAIN_MESSAGE };

const log = createLogger('fixedAssetImportService');

export interface FixedAssetImportResult {
  status: 'imported' | 'rejected' | 'uncertain';
  success: number;
  failed: number;
  errors: FixedAssetImportIssue[];
  insertedIds?: string[];
  outcomeUncertain?: boolean;
  uncertainMessage?: string;
}

const DETERMINISTIC_DATA_CODES = new Set([
  '23502', // not_null_violation
  '23514', // check_violation
  '22023', // invalid_parameter_value
  '22P02', // invalid_text_representation
  '22001', // string_data_right_truncation
  '22003', // numeric_value_out_of_range
  '22007', // invalid_datetime_format
  '22008', // datetime_field_overflow
]);

function uncertainResult(): FixedAssetImportResult {
  return {
    status: 'uncertain',
    success: 0,
    failed: 0,
    outcomeUncertain: true,
    uncertainMessage: FIXED_ASSET_IMPORT_OUTCOME_UNCERTAIN_MESSAGE,
    errors: [
      {
        row: 0,
        code: 'OUTCOME_UNCERTAIN',
        message: FIXED_ASSET_IMPORT_OUTCOME_UNCERTAIN_MESSAGE,
      },
    ],
  };
}

function rejectedResult(
  failedCount: number,
  errors: FixedAssetImportIssue[],
): FixedAssetImportResult {
  return {
    status: 'rejected',
    success: 0,
    failed: failedCount,
    errors,
  };
}

function isNetworkOrTimeoutMessage(message: unknown): boolean {
  if (typeof message !== 'string') return false;
  return /failed to fetch|fetch failed|network|timeout|timed out|aborted|load failed|connection/i.test(
    message,
  );
}

function classifyRpcError(
  error: unknown,
  rowCount: number,
): FixedAssetImportResult {
  if (!error || typeof error !== 'object') {
    return uncertainResult();
  }
  if (isAbortError(error)) {
    return uncertainResult();
  }

  const candidate = error as {
    code?: unknown;
    status?: unknown;
    message?: unknown;
  };
  const status = typeof candidate.status === 'number' ? candidate.status : undefined;
  const code = typeof candidate.code === 'string' ? candidate.code : undefined;

  if (status === 0 || (status !== undefined && status >= 500)) {
    return uncertainResult();
  }
  if (!code && isNetworkOrTimeoutMessage(candidate.message)) {
    return uncertainResult();
  }
  if (
    code === '57014' || // query_canceled / statement timeout
    (code && (code.startsWith('08') || code.startsWith('53') || code.startsWith('57')))
  ) {
    return uncertainResult();
  }

  if (code === 'PGRST202' || code === 'PGRST204' || status === 404) {
    return rejectedResult(rowCount, [
      {
        row: 0,
        code: 'IMPORT_UNAVAILABLE',
        message:
          'Fixed-asset import is temporarily unavailable because the required server update is not yet active. No assets were imported.',
      },
    ]);
  }

  if (code === '42501' || code === 'PGRST301' || status === 401 || status === 403) {
    return rejectedResult(rowCount, [
      {
        row: 0,
        code: 'PERMISSION_DENIED',
        message:
          'Import refused: your session may have expired or you do not have permission to import fixed assets for this business or branch. No assets were imported.',
      },
    ]);
  }

  if (code === '23505') {
    return rejectedResult(rowCount, [
      {
        row: 0,
        code: 'DUPLICATE_ASSET_NUMBER',
        message:
          'Import rejected: one or more asset numbers already exist in this business. Refresh the asset register and try again. No assets were imported.',
      },
    ]);
  }

  if (code === '23503') {
    return rejectedResult(rowCount, [
      {
        row: 0,
        code: 'REFERENCE_UNAVAILABLE',
        message:
          'Import rejected: a referenced category, branch, or GL account is no longer available. Refresh and try again. No assets were imported.',
      },
    ]);
  }

  if (code && DETERMINISTIC_DATA_CODES.has(code)) {
    return rejectedResult(rowCount, [
      {
        row: 0,
        code: 'VALIDATION_FAILED',
        message:
          'Import rejected: one or more asset values failed database validation. No assets were imported.',
      },
    ]);
  }

  // Unknown error or generic server exception: never claim "nothing was saved".
  return uncertainResult();
}

function normalizeServerErrors(rawErrors: unknown): FixedAssetImportIssue[] {
  if (!Array.isArray(rawErrors)) return [];
  const out: FixedAssetImportIssue[] = [];
  for (const item of rawErrors) {
    if (!item || typeof item !== 'object') continue;
    const rec = item as { row?: unknown; message?: unknown; code?: unknown };
    const row =
      typeof rec.row === 'number' && Number.isInteger(rec.row) && rec.row >= 0 ? rec.row : 0;
    const message =
      typeof rec.message === 'string' && rec.message.trim().length > 0
        ? rec.message.trim()
        : 'Row failed validation.';
    const code = typeof rec.code === 'string' ? rec.code : undefined;
    out.push({ row, message, ...(code ? { code } : {}) });
  }
  out.sort((a, b) => a.row - b.row);
  return out;
}

/**
 * Submits a validated batch of fixed-asset rows to the authoritative atomic
 * PostgreSQL command. Never retries automatically.
 */
export async function submitFixedAssetImport(
  businessId: string,
  rows: FixedAssetRpcRow[],
  options?: { client?: SupabaseClient<Database> },
): Promise<FixedAssetImportResult> {
  if (!businessId) {
    return rejectedResult(rows.length, [
      { row: 0, code: 'NO_BUSINESS', message: 'No business selected. No assets were imported.' },
    ]);
  }
  if (rows.length === 0) {
    return rejectedResult(0, [
      { row: 0, code: 'NO_DATA_ROWS', message: 'No asset rows to import.' },
    ]);
  }

  const client = options?.client ?? supabase;

  let response: { data: unknown; error: unknown };
  try {
    response = await client.rpc('import_fixed_assets_batch', {
      p_business_id: businessId,
      p_rows: rows as unknown as Json,
    });
  } catch (err) {
    log.warn('Fixed-asset import transport exception (outcome uncertain)', {
      name: err instanceof Error ? err.name : 'unknown',
    });
    return uncertainResult();
  }

  if (response.error) {
    const errObj = response.error as { code?: unknown; status?: unknown };
    log.warn('Fixed-asset import RPC error', {
      code: typeof errObj.code === 'string' ? errObj.code : undefined,
      status: typeof errObj.status === 'number' ? errObj.status : undefined,
    });
    return classifyRpcError(response.error, rows.length);
  }

  const payload = response.data;
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) {
    return uncertainResult();
  }

  const record = payload as {
    status?: unknown;
    inserted_count?: unknown;
    inserted_ids?: unknown;
    errors?: unknown;
  };

  if (record.status === 'imported' && typeof record.inserted_count === 'number') {
    const insertedIds = Array.isArray(record.inserted_ids)
      ? record.inserted_ids.filter((id): id is string => typeof id === 'string')
      : [];
    return {
      status: 'imported',
      success: record.inserted_count,
      failed: 0,
      insertedIds,
      errors: [],
    };
  }

  if (record.status === 'rejected') {
    const errors = normalizeServerErrors(record.errors);
    return rejectedResult(
      rows.length,
      errors.length > 0
        ? errors
        : [{ row: 0, code: 'VALIDATION_FAILED', message: 'Import rejected. No assets were imported.' }],
    );
  }

  return uncertainResult();
}
