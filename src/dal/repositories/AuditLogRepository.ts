import type { SupabaseClient } from '@supabase/supabase-js';
import type { Database, Row } from '../types/database';
import { toRepositoryError } from '../errors/RepositoryError';

export interface AuditLogEntry extends Row<'audit_log'> {
  entry_hash:     string | null;
  prev_hash:      string | null;
  chain_valid?:   boolean;
}

export interface AuditLogFilters {
  businessId:    string;
  fromDate?:     string;
  toDate?:       string;
  userId?:       string;
  resourceType?: string;
  eventType?:    string;
  search?:       string;
  limit?:        number;
  offset?:       number;
}

export interface ChainVerificationResult {
  id:            number;
  occurred_at:   string;
  resource_type: string;
  resource_id:   string | null;
  event_type:    string;
  entry_hash:    string | null;
  prev_hash:     string | null;
  chain_valid:   boolean;
}

export class AuditLogRepository {
  private readonly client: SupabaseClient<Database>;

  constructor(client: SupabaseClient<Database>) {
    this.client = client;
  }

  async findByBusiness(filters: AuditLogFilters): Promise<{
    data: AuditLogEntry[];
    count: number;
  }> {
    const limit  = filters.limit  ?? 50;
    const offset = filters.offset ?? 0;

    let query = this.client
      .from('audit_log')
      .select('*', { count: 'exact' })
      .eq('business_id', filters.businessId)
      .order('occurred_at', { ascending: false })
      .range(offset, offset + limit - 1);

    if (filters.fromDate)     query = query.gte('occurred_at', filters.fromDate);
    if (filters.toDate)       query = query.lte('occurred_at', filters.toDate + 'T23:59:59Z');
    if (filters.userId)       query = query.eq('user_id', filters.userId);
    if (filters.resourceType) query = query.eq('resource_type', filters.resourceType);
    if (filters.eventType)    query = query.eq('event_type', filters.eventType);

    if (filters.search) {
      query = query.or(
        `resource_ref.ilike.%${filters.search}%,` +
        `notes.ilike.%${filters.search}%,` +
        `user_email.ilike.%${filters.search}%`,
      );
    }

    const { data, error, count } = await query;
    if (error) throw toRepositoryError('audit_log', error);

    return {
      data: (data ?? []) as AuditLogEntry[],
      count: count ?? 0,
    };
  }

  async verifyChain(
    businessId: string,
    resourceType?: string,
  ): Promise<ChainVerificationResult[]> {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const { data, error } = await (this.client.rpc as any)(
      'verify_audit_chain',
      {
        p_business_id:   businessId,
        p_resource_type: resourceType ?? null,
      },
    );
    if (error) throw toRepositoryError('audit_log', error);
    return (data ?? []) as ChainVerificationResult[];
  }

  async getDistinctUsers(businessId: string): Promise<{ user_id: string; user_email: string | null }[]> {
    const { data, error } = await this.client
      .from('audit_log')
      .select('user_id, user_email')
      .eq('business_id', businessId)
      .not('user_id', 'is', null)
      .order('user_email', { ascending: true });

    if (error) throw toRepositoryError('audit_log', error);

    // Deduplicate by user_id
    const seen = new Set<string>();
    return (data ?? []).filter((row) => {
      if (!row.user_id || seen.has(row.user_id)) return false;
      seen.add(row.user_id);
      return true;
    }) as { user_id: string; user_email: string | null }[];
  }

  /**
   * Every event_type present in this business's audit rows.
   *
   * The Action filter used to be a hardcoded list of four values, which meant a
   * row of any other shape — pos_sale, pos_refund, pos_void, period_locked,
   * period_unlocked, the employee_* family, the healthcare events — could be
   * read but never filtered for: selecting "All actions" and paging was the only
   * way to find one. Reading the values from the data is what keeps the filter
   * complete as writers are added, which no fixed list can do.
   *
   * Read the same way getDistinctResourceTypes reads resource_type: one column,
   * deduplicated here. PostgREST has no DISTINCT, and a grouped view would have
   * to be a migration.
   */
  /**
   * Every event_type present in this business's audit rows.
   *
   * The Action filter used to be a hardcoded list of four values, so a row of
   * any other shape — pos_sale, pos_refund, pos_void, period_locked,
   * period_unlocked, the employee_* family, the healthcare events — could be
   * read but never filtered for.
   *
   * This calls a function rather than reading the column, and that is the whole
   * point. `.select('event_type')` has no DISTINCT — PostgREST does not have
   * one — so it transfers every matching row, and `max_rows` (1000 in
   * supabase/config.toml) silently cuts the result off. Measured on production:
   * the busiest business holds 19,924 audit rows carrying 9 event types, and
   * the first 1000 rows carry 6. A row-fetching implementation drops `UPDATE`
   * and `journal_entry_reversed` from the filter — two of the four values the
   * old hardcoded list did offer — and leaves 7,740 rows unfilterable, with
   * nothing in the UI to show it.
   *
   * The function is `security invoker`, so the caller's own RLS applies, and it
   * refuses with 42501 rather than returning an empty array when the caller may
   * not read that audit log — an empty list must keep meaning "no audit rows",
   * never "not allowed".
   *
   * getDistinctResourceTypes and getDistinctUsers below still read columns and
   * carry the same ceiling; they are follow-ups, not part of this change.
   */
  async getDistinctEventTypes(businessId: string): Promise<string[]> {
    const { data, error } = await this.client.rpc('list_audit_event_types', {
      p_business_id: businessId,
    });

    if (error) throw toRepositoryError('audit_log', error);

    return (data ?? []) as string[];
  }

  async getDistinctResourceTypes(businessId: string): Promise<string[]> {
    const { data, error } = await this.client
      .from('audit_log')
      .select('resource_type')
      .eq('business_id', businessId)
      .order('resource_type', { ascending: true });

    if (error) throw toRepositoryError('audit_log', error);

    const seen = new Set<string>();
    return (data ?? [])
      .map((r) => r.resource_type)
      .filter((t): t is string => {
        if (!t || seen.has(t)) return false;
        seen.add(t);
        return true;
      });
  }
}