/**
 * Single authoritative service entrypoints for atomic master-data CSV imports
 * (products, contacts, and chart of accounts).
 *
 * Calls `import_products_batch`, `import_contacts_batch`, or
 * `import_accounts_batch` exactly once — never retries automatically — and
 * classifies transport timeouts/disconnections/5xx responses as
 * `status: 'uncertain'` so callers instruct the user to refresh before
 * attempting a controlled retry. Mirrors `fixedAssetImportService.ts`.
 */

import type { SupabaseClient } from '@supabase/supabase-js';
import type { Database, Json } from '@/dal/types/database';
import { isAbortError, supabase } from '@/lib/supabase';
import { createLogger } from '@/lib/logger';
import {
  ACCOUNT_IMPORT_OUTCOME_UNCERTAIN_MESSAGE,
  CONTACT_IMPORT_OUTCOME_UNCERTAIN_MESSAGE,
  PRODUCT_IMPORT_OUTCOME_UNCERTAIN_MESSAGE,
  type AccountRpcRow,
  type ContactRpcRow,
  type MasterDataEntity,
  type MasterDataImportIssue,
  type ProductRpcRow,
} from '@/lib/csv/masterDataImport';

const log = createLogger('masterDataImportService');

export interface MasterDataImportResult {
  status: 'imported' | 'rejected' | 'uncertain';
  success: number;
  failed: number;
  errors: MasterDataImportIssue[];
  insertedIds?: string[];
  outcomeUncertain?: boolean;
  uncertainMessage?: string;
}

export class MasterDataImportError extends Error {
  readonly issues: MasterDataImportIssue[];
  readonly outcomeUncertain: boolean;

  constructor(
    message: string,
    issues: MasterDataImportIssue[] = [],
    outcomeUncertain = false,
  ) {
    super(message);
    this.name = 'MasterDataImportError';
    this.issues = issues;
    this.outcomeUncertain = outcomeUncertain;
  }
}

const ENTITY_CONFIG: Record<
  MasterDataEntity,
  {
    rpcName: 'import_products_batch' | 'import_contacts_batch' | 'import_accounts_batch';
    plural: string;
    uncertainMessage: string;
    duplicateMessage: string;
  }
> = {
  products: {
    rpcName: 'import_products_batch',
    plural: 'products',
    uncertainMessage: PRODUCT_IMPORT_OUTCOME_UNCERTAIN_MESSAGE,
    duplicateMessage:
      'Import rejected: one or more product SKUs already exist in this business. No products were imported.',
  },
  contacts: {
    rpcName: 'import_contacts_batch',
    plural: 'contacts',
    uncertainMessage: CONTACT_IMPORT_OUTCOME_UNCERTAIN_MESSAGE,
    duplicateMessage:
      'Import rejected: a duplicate contact conflicted with an existing record. No contacts were imported.',
  },
  accounts: {
    rpcName: 'import_accounts_batch',
    plural: 'accounts',
    uncertainMessage: ACCOUNT_IMPORT_OUTCOME_UNCERTAIN_MESSAGE,
    duplicateMessage:
      'Import rejected: one or more account codes already exist in this business. No accounts were imported.',
  },
};

const DETERMINISTIC_DATA_CODES = new Set([
  '23502', // not_null_violation
  '23514', // check_violation
  '22023', // invalid_parameter_value
  '22P02', // invalid_text_representation
  '22001', // string_data_right_truncation
  '22003', // numeric_value_out_of_range
  '23503', // foreign_key_violation
]);

function isNetworkOrTimeoutMessage(message: unknown): boolean {
  if (typeof message !== 'string') return false;
  return /failed to fetch|fetch failed|network|timeout|timed out|aborted|load failed|connection/i.test(
    message,
  );
}

function uncertainResult(entity: MasterDataEntity): MasterDataImportResult {
  const msg = ENTITY_CONFIG[entity].uncertainMessage;
  return {
    status: 'uncertain',
    success: 0,
    failed: 0,
    outcomeUncertain: true,
    uncertainMessage: msg,
    errors: [{ row: 0, code: 'OUTCOME_UNCERTAIN', message: msg }],
  };
}

function rejectedResult(
  failedCount: number,
  errors: MasterDataImportIssue[],
): MasterDataImportResult {
  return {
    status: 'rejected',
    success: 0,
    failed: failedCount,
    errors,
  };
}

function classifyRpcError(
  entity: MasterDataEntity,
  error: unknown,
  rowCount: number,
): MasterDataImportResult {
  const cfg = ENTITY_CONFIG[entity];
  if (!error || typeof error !== 'object' || isAbortError(error)) {
    return uncertainResult(entity);
  }

  const candidate = error as { code?: unknown; status?: unknown; message?: unknown };
  const status = typeof candidate.status === 'number' ? candidate.status : undefined;
  const code = typeof candidate.code === 'string' ? candidate.code : undefined;

  if (status === 0 || (status !== undefined && status >= 500)) {
    return uncertainResult(entity);
  }
  if (status === 408 || status === 429) {
    return uncertainResult(entity);
  }
  if (status === 401 || code === 'PGRST301') {
    return rejectedResult(rowCount, [
      {
        row: 0,
        code: 'UNAUTHORIZED',
        message: `Your session has expired. Sign in again and retry — no ${cfg.plural} were imported.`,
      },
    ]);
  }
  if (status === 403 || code === '42501') {
    return rejectedResult(rowCount, [
      {
        row: 0,
        code: 'FORBIDDEN',
        message: `You do not have permission to import ${cfg.plural} for this business.`,
      },
    ]);
  }
  if (code === '23505') {
    return rejectedResult(rowCount, [
      { row: 0, code: '23505', message: cfg.duplicateMessage },
    ]);
  }
  if (code && DETERMINISTIC_DATA_CODES.has(code)) {
    return rejectedResult(rowCount, [
      {
        row: 0,
        code,
        message: `Import rejected: one or more rows failed server-side validation. No ${cfg.plural} were imported.`,
      },
    ]);
  }
  if (code === 'PGRST202') {
    return rejectedResult(rowCount, [
      {
        row: 0,
        code: 'PGRST202',
        message: `The ${cfg.plural} import service is temporarily unavailable. No ${cfg.plural} were imported.`,
      },
    ]);
  }
  if (isNetworkOrTimeoutMessage(candidate.message)) {
    return uncertainResult(entity);
  }
  return uncertainResult(entity);
}

function normalizeServerErrors(raw: unknown): MasterDataImportIssue[] {
  if (!Array.isArray(raw)) return [];
  const out: MasterDataImportIssue[] = [];
  for (const item of raw) {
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

async function submitBatch(
  entity: MasterDataEntity,
  businessId: string,
  rows: ReadonlyArray<object>,
  options?: { client?: SupabaseClient<Database> },
): Promise<MasterDataImportResult> {
  const cfg = ENTITY_CONFIG[entity];
  if (!businessId) {
    return rejectedResult(rows.length, [
      {
        row: 0,
        code: 'NO_BUSINESS',
        message: `No business selected. No ${cfg.plural} were imported.`,
      },
    ]);
  }
  if (rows.length === 0) {
    return rejectedResult(0, [
      { row: 0, code: 'NO_DATA_ROWS', message: `No ${cfg.plural} rows to import.` },
    ]);
  }

  const client = options?.client ?? supabase;
  let response: { data: unknown; error: unknown };
  try {
    response = await client.rpc(cfg.rpcName, {
      p_business_id: businessId,
      p_rows: rows as unknown as Json,
    });
  } catch (err) {
    log.warn(`${cfg.rpcName} transport exception (outcome uncertain)`, {
      name: err instanceof Error ? err.name : 'unknown',
    });
    return uncertainResult(entity);
  }

  if (response.error) {
    const errObj = response.error as { code?: unknown; status?: unknown };
    log.warn(`${cfg.rpcName} RPC error`, {
      code: typeof errObj.code === 'string' ? errObj.code : undefined,
      status: typeof errObj.status === 'number' ? errObj.status : undefined,
    });
    return classifyRpcError(entity, response.error, rows.length);
  }

  const payload = response.data;
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) {
    return uncertainResult(entity);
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
        : [
            {
              row: 0,
              code: 'VALIDATION_FAILED',
              message: `Import rejected. No ${cfg.plural} were imported.`,
            },
          ],
    );
  }

  return uncertainResult(entity);
}

export function submitProductImport(
  businessId: string,
  rows: ReadonlyArray<ProductRpcRow>,
  options?: { client?: SupabaseClient<Database> },
): Promise<MasterDataImportResult> {
  return submitBatch('products', businessId, rows, options);
}

export function submitContactImport(
  businessId: string,
  rows: ReadonlyArray<ContactRpcRow>,
  options?: { client?: SupabaseClient<Database> },
): Promise<MasterDataImportResult> {
  return submitBatch('contacts', businessId, rows, options);
}

export function submitAccountImport(
  businessId: string,
  rows: ReadonlyArray<AccountRpcRow>,
  options?: { client?: SupabaseClient<Database> },
): Promise<MasterDataImportResult> {
  return submitBatch('accounts', businessId, rows, options);
}
