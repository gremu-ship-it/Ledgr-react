import type { SupabaseClient } from '@supabase/supabase-js';
import type { BusinessMembership } from '@/types';
import type { Database, Row } from '../types/database';
import { BaseRepository } from './BaseRepository';
import { NotFoundError, toRepositoryError } from '../errors/RepositoryError';

export class BusinessRepository extends BaseRepository<'businesses'> {
  constructor(client: SupabaseClient<Database>) {
    super(client, 'businesses');
  }

  /**
   * FIX [findById override]: BaseRepository.findById does not filter deleted_at.
   * A soft-deleted business would be returned by the generic method.
   * This override adds .is('deleted_at', null) so callers always receive
   * only live businesses.
   */
  override async findById(id: string): Promise<Row<'businesses'>> {
    const { data, error } = await this.client
      .from('businesses')
      .select('*')
      .eq('id', id)
      .is('deleted_at', null)
      .maybeSingle();
    if (error) throw toRepositoryError('businesses', error);
    if (!data) throw new NotFoundError('businesses', id);
    return data;
  }

  /**
   * Fetch all active businesses the current user belongs to.
   * Filters pushed DB-side via !inner join — no in-memory filtering.
   */
  /**
   * Fetch all active businesses the current user belongs to.
   *
   * When `partnerId` is supplied the listing is scoped to that partner's
   * clients instead — used by the partner admin portal, where RLS already
   * restricts the caller to partners they administer.
   */
  async findByUser(userId: string, partnerId?: string): Promise<Row<'businesses'>[]> {
    if (partnerId) {
      const { data, error } = await this.client
        .from('partner_clients')
        .select('business:businesses!inner(*)')
        .eq('partner_id', partnerId)
        .eq('businesses.is_active', true)
        .is('businesses.deleted_at', null);
      if (error) throw toRepositoryError('businesses', error);
      type JoinRow = { business: Row<'businesses'> | Row<'businesses'>[] | null };
      return ((data ?? []) as JoinRow[])
        .map((row) => (Array.isArray(row.business) ? row.business[0] : row.business))
        .filter((b): b is Row<'businesses'> => b !== null && b !== undefined);
    }
    const { data, error } = await this.client
      .from('business_users')
      .select('business:businesses!inner(*)')
      .eq('user_id', userId)
      .eq('is_active', true)
      .eq('businesses.is_active', true)
      .is('businesses.deleted_at', null);
    if (error) throw toRepositoryError('businesses', error);
    type JoinRow = { business: Row<'businesses'> | Row<'businesses'>[] | null };
    return (data ?? [])
      .map((row) => {
        const joined = (row as JoinRow).business;
        return Array.isArray(joined) ? joined[0] : joined;
      })
      .filter((b): b is Row<'businesses'> => b !== null && b !== undefined);
  }

  /**
   * Fetch a business with the user's role.
   * Checks business_users.is_active to match the RLS current_user_business_role() helper.
   */
  async findWithRole(
    businessId: string,
    userId: string,
  ): Promise<{ business: Row<'businesses'>; role: Row<'business_users'>['role'] } | null> {
    const business = await this.findById(businessId);
    const { data, error } = await this.client
      .from('business_users')
      .select('role')
      .eq('business_id', businessId)
      .eq('user_id', userId)
      .eq('is_active', true)
      .maybeSingle();
    if (error) throw toRepositoryError('businesses', error);
    if (!data) return null;
    const role = (data as { role: Row<'business_users'>['role'] }).role;
    return { business, role };
  }

  /**
   * Reserve the next document number for a business.
   *
   * Delegates to the `reserve_next_document_number` RPC rather than doing a
   * read-then-write here, for two reasons:
   *
   *  1. Permissions. Advancing a counter used to require UPDATE on the whole
   *     businesses row, which RLS restricts to owner/admin. Every other writer
   *     role — supervisor, sales_clerk, data_entry — got zero matched rows,
   *     and BaseRepository.update() reports that as
   *     `businesses with id "…" was not found`, naming a business that exists
   *     and is readable. The RPC is SECURITY DEFINER and checks
   *     can_write_business_data / can_write_payroll instead, so a writer can
   *     raise an invoice without also being able to rename the company.
   *
   *  2. Concurrency. Read-then-write let two simultaneous users observe the
   *     same counter and reserve the same number. The RPC's
   *     `UPDATE … RETURNING` is atomic.
   */
  private async reserveDocumentNumber(
    businessId: string,
    kind: 'invoice' | 'expense' | 'payroll',
  ): Promise<string> {
    const { data, error } = await this.client.rpc('reserve_next_document_number', {
      p_business_id: businessId,
      p_kind: kind,
    });
    if (error) throw toRepositoryError('businesses', error);
    if (!data) throw new NotFoundError('businesses', businessId);
    return data as string;
  }

  /**
   * Replace the business operating-model selection.
   *
   * Goes through a SECURITY DEFINER RPC rather than a table UPDATE because the
   * RPC validates the vocabulary, restricts the write to an owner/admin and
   * writes the audit entry with the old and new selection. The generated
   * Database types predate migration 20261027000000, so the adapter is typed
   * explicitly here instead of being cast to `any`.
   */
  async updateOperatingModels(
    businessId: string,
    operatingModels: readonly string[],
  ): Promise<string[]> {
    const client = this.client as unknown as {
      rpc: (
        fn: 'update_business_operating_models',
        args: { p_business_id: string; p_operating_models: string[] },
      ) => Promise<{ data: string[] | null; error: { message?: string } | null }>;
    };
    const { data, error } = await client.rpc('update_business_operating_models', {
      p_business_id: businessId,
      p_operating_models: [...operatingModels],
    });
    if (error) throw toRepositoryError('businesses', error);
    return data ?? [];
  }

  /**
   * One-time, idempotent Construction bootstrap: "Main Site" branch, its stock
   * location and the twelve procurement capability grants for the nominated
   * owner. Safe to call again; a second call inserts nothing.
   */
  async provisionConstructionDefaults(businessId: string, ownerUserId: string): Promise<void> {
    const client = this.client as unknown as {
      rpc: (
        fn: 'provision_construction_defaults',
        args: { p_business_id: string; p_owner_user_id: string },
      ) => Promise<{ error: { message?: string } | null }>;
    };
    const { error } = await client.rpc('provision_construction_defaults', {
      p_business_id: businessId,
      p_owner_user_id: ownerUserId,
    });
    if (error) throw toRepositoryError('businesses', error);
  }

  /**
   * One-time, idempotent Manufacturing bootstrap: the production branch, its
   * three typed stores (Raw Materials Store, Production Floor, Finished Goods
   * Store) and the manufacturing.bom.manage grant for the nominated owner. Safe
   * to call again; a second call inserts nothing.
   */
  async provisionManufacturingDefaults(businessId: string, ownerUserId: string): Promise<void> {
    const client = this.client as unknown as {
      rpc: (
        fn: 'provision_manufacturing_defaults',
        args: { p_business_id: string; p_owner_user_id: string },
      ) => Promise<{ error: { message?: string } | null }>;
    };
    const { error } = await client.rpc('provision_manufacturing_defaults', {
      p_business_id: businessId,
      p_owner_user_id: ownerUserId,
    });
    if (error) throw toRepositoryError('businesses', error);
  }

  /** Idempotently provisions the Manufacturing-only WIP Inventory account. */
  async provisionManufacturingCoaAccounts(businessId: string): Promise<void> {
    const client = this.client as unknown as {
      rpc: (
        fn: 'provision_manufacturing_coa_accounts',
        args: { p_business_id: string },
      ) => Promise<{ error: { message?: string } | null }>;
    };
    const { error } = await client.rpc('provision_manufacturing_coa_accounts', {
      p_business_id: businessId,
    });
    if (error) throw toRepositoryError('businesses', error);
  }

  /** Idempotently provisions the Construction-only Retention Receivable account. */
  async provisionConstructionCoaAccounts(businessId: string): Promise<void> {
    const client = this.client as unknown as {
      rpc: (
        fn: 'provision_construction_coa_accounts',
        args: { p_business_id: string },
      ) => Promise<{ error: { message?: string } | null }>;
    };
    const { error } = await client.rpc('provision_construction_coa_accounts', {
      p_business_id: businessId,
    });
    if (error) throw toRepositoryError('businesses', error);
  }

  async reserveNextInvoiceNumber(businessId: string): Promise<string> {
    return this.reserveDocumentNumber(businessId, 'invoice');
  }

  async reserveNextExpenseNumber(businessId: string): Promise<string> {
    return this.reserveDocumentNumber(businessId, 'expense');
  }

  async reserveNextPayrollNumber(businessId: string): Promise<string> {
    return this.reserveDocumentNumber(businessId, 'payroll');
  }

  async findUserProfile(userId: string) {
    const { data, error } = await this.client
      .from('user_profiles')
      .select('*')
      .eq('id', userId)
      .maybeSingle();

    if (error) {
      throw toRepositoryError('user_profiles', error);
    }

    return data;
  }

  /**
   * UPDATED: Uses !inner join + select * to get the full business shape,
   * and filters deleted/inactive businesses DB-side to avoid RLS circular
   * dependency issues where only id+name were previously selected.
   */
  async findMembershipsWithRole(userId: string): Promise<BusinessMembership[]> {
    let { data, error } = await this.client
      .from('business_users')
      .select(`
        role,
        clinical_role,
        branch_id,
        is_active,
        business:businesses!inner (
          *
        )
      `)
      .eq('user_id', userId)
      .eq('is_active', true)
      .eq('businesses.is_active', true)
      .is('businesses.deleted_at', null);

    // Graceful fallback if deployed against a DB predating migration 20270112000000
    if (error && (error.code === '42703' || String(error.message ?? '').includes('clinical_role'))) {
      const retry = await this.client
        .from('business_users')
        .select(`
          role,
          is_active,
          business:businesses!inner (
            *
          )
        `)
        .eq('user_id', userId)
        .eq('is_active', true)
        .eq('businesses.is_active', true)
        .is('businesses.deleted_at', null);
      data = retry.data as typeof data;
      error = retry.error;
    }

    if (error) {
      throw toRepositoryError('business_users', error);
    }

    type MembershipRow = {
      role: string;
      clinical_role?: string | null;
      branch_id?: string | null;
      business: Row<'businesses'> | Row<'businesses'>[];
    };
    const memberships = (data ?? [])
      .map((row: MembershipRow) => {
        const business = Array.isArray(row.business) ? row.business[0] : row.business;
        return { role: row.role, clinical_role: row.clinical_role ?? null, branch_id: row.branch_id ?? null, business };
      })
      .filter((m): m is { role: string; clinical_role: string | null; branch_id: string | null; business: Row<'businesses'> } =>
        Boolean(m.business?.id && m.business.name),
      );

    return memberships as unknown as BusinessMembership[];
  }
}