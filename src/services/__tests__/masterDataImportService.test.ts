import { describe, expect, it, vi } from 'vitest';
import type { SupabaseClient } from '@supabase/supabase-js';
import type { Database } from '@/dal/types/database';
import {
  ACCOUNT_IMPORT_OUTCOME_UNCERTAIN_MESSAGE,
  CONTACT_IMPORT_OUTCOME_UNCERTAIN_MESSAGE,
  PRODUCT_IMPORT_OUTCOME_UNCERTAIN_MESSAGE,
  toAccountRpcRow,
  toContactRpcRow,
  toProductRpcRow,
} from '@/lib/csv/masterDataImport';
import {
  submitAccountImport,
  submitContactImport,
  submitProductImport,
} from '@/services/masterDataImportService';

function mockClient(rpcImpl: ReturnType<typeof vi.fn>): SupabaseClient<Database> {
  return { rpc: rpcImpl } as unknown as SupabaseClient<Database>;
}

describe('masterDataImportService', () => {
  it('calls the exact RPC once on success and returns inserted counts/ids', async () => {
    const rpc = vi.fn().mockResolvedValue({
      data: { status: 'imported', inserted_count: 1, inserted_ids: ['id-1'] },
      error: null,
    });
    const res = await submitProductImport('biz-1', [toProductRpcRow({ name: 'Sugar' }, 2)], {
      client: mockClient(rpc),
    });
    expect(rpc).toHaveBeenCalledTimes(1);
    expect(rpc.mock.calls[0][0]).toBe('import_products_batch');
    expect(res).toEqual({
      status: 'imported',
      success: 1,
      failed: 0,
      insertedIds: ['id-1'],
      errors: [],
    });
  });

  it('never retries and classifies thrown transport/abort errors and HTTP 0/5xx as uncertain', async () => {
    const abortErr = Object.assign(new Error('Aborted'), { name: 'AbortError' });
    const rpcAbort = vi.fn().mockRejectedValue(abortErr);
    const r1 = await submitProductImport('biz-1', [toProductRpcRow({ name: 'Sugar' }, 2)], {
      client: mockClient(rpcAbort),
    });
    expect(rpcAbort).toHaveBeenCalledTimes(1);
    expect(r1.status).toBe('uncertain');
    expect(r1.outcomeUncertain).toBe(true);
    expect(r1.uncertainMessage).toBe(PRODUCT_IMPORT_OUTCOME_UNCERTAIN_MESSAGE);

    const rpc504 = vi.fn().mockResolvedValue({ data: null, error: { status: 504, message: 'timeout' } });
    const r2 = await submitContactImport(
      'biz-1',
      [toContactRpcRow({ name: 'Acme', contact_type: 'customer' }, 2)],
      { client: mockClient(rpc504) },
    );
    expect(rpc504).toHaveBeenCalledTimes(1);
    expect(r2.status).toBe('uncertain');
    expect(r2.uncertainMessage).toBe(CONTACT_IMPORT_OUTCOME_UNCERTAIN_MESSAGE);

    const rpc0 = vi.fn().mockResolvedValue({ data: null, error: { status: 0 } });
    const r3 = await submitAccountImport(
      'biz-1',
      [toAccountRpcRow({ code: '1195', name: 'Cash', account_type: 'asset' }, 2)],
      { client: mockClient(rpc0) },
    );
    expect(rpc0).toHaveBeenCalledTimes(1);
    expect(r3.status).toBe('uncertain');
    expect(r3.uncertainMessage).toBe(ACCOUNT_IMPORT_OUTCOME_UNCERTAIN_MESSAGE);
  });

  it('redacts deterministic 401/403/23505 PostgREST errors as rejected with zero rows saved', async () => {
    const rpc23505 = vi.fn().mockResolvedValue({
      data: null,
      error: { code: '23505', message: 'Key (business_id, sku)=(...) already exists' },
    });
    const res = await submitProductImport('biz-1', [toProductRpcRow({ name: 'A', sku: 'X' }, 2)], {
      client: mockClient(rpc23505),
    });
    expect(res.status).toBe('rejected');
    expect(res.failed).toBe(1);
    expect(res.errors[0].message).not.toContain('Key (business_id');

    const rpc42501 = vi.fn().mockResolvedValue({ data: null, error: { code: '42501', status: 403 } });
    const res403 = await submitAccountImport(
      'biz-1',
      [toAccountRpcRow({ code: '1195', name: 'Cash', account_type: 'asset' }, 2)],
      { client: mockClient(rpc42501) },
    );
    expect(res403.status).toBe('rejected');
    expect(res403.errors[0].code).toBe('FORBIDDEN');
  });
});
