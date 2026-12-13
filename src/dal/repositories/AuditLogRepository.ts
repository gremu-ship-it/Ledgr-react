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

/**
 * A full server-side export: every matching row plus the metadata needed to say
 * what the file contains and to prove nothing was dropped.
 *
 * The row count is NOT capped here on purpose. The page previously exported
 * `findByBusiness`'s first page (50 rows) and labelled it with that length, and
 * PostgREST truncates any single response to max_rows (1,000) anyway. The RPC
 * returns the whole filtered set in one statement, with `matches` for the true
 * count and `contentSha256` over every row.
 */
export interface AuditLogExport {
  rows:      AuditLogExportRow[];
  /** The true number of rows matching the filters. Equals rows.length. */
  matches:   number;
  firstId:   number | null;
  lastId:    number | null;
  /** SHA-256 over every exported row, in order. Reproducible from the CSV. */
  contentSha256: string;
}

export interface AuditLogExportRow {
  id:             number;
  occurred_at:    string;
  /** The exact string the checksum hashes; the CSV writes this, not occurred_at. */
  occurred_at_utc: string;
  event_type:     string;
  resource_type:  string;
  resource_id:    string | null;
  resource_ref:   string | null;
  user_id:        string | null;
  user_email:     string | null;
  notes:          string | null;
  entry_hash:     string | null;
  prev_hash:      string | null;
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

  /**
   * Every audit row matching the filters, server-side, with the true count and a
   * checksum over the whole set.
   *
   * Use this for exports; `findByBusiness` is for the on-screen page and is
   * bounded by `limit`. Exporting from `findByBusiness` produces a file of one
   * page that looks complete -- which is the defect this replaces.
   */
  async exportAll(filters: AuditLogFilters): Promise<AuditLogExport> {
    const { data, error } = await (this.client.rpc as unknown as (
      fn: 'export_audit_log',
      args: Record<string, unknown>,
    ) => Promise<{ data: unknown[] | null; error: unknown }>)('export_audit_log', {
      p_business_id:   filters.businessId,
      p_from_date:     filters.fromDate     ?? null,
      p_to_date:       filters.toDate ? `${filters.toDate}T23:59:59.999Z` : null,
      p_user_id:       filters.userId       ?? null,
      p_resource_type: filters.resourceType ?? null,
      p_event_type:    filters.eventType    ?? null,
      p_search:        filters.search       ?? null,
    });

    if (error) throw toRepositoryError('audit_log', error as never);

    const rows = (data ?? []) as Array<Record<string, unknown>>;
    if (rows.length === 0) {
      return { rows: [], matches: 0, firstId: null, lastId: null, contentSha256: '' };
    }
    const head = rows[0];
    return {
      rows: rows.map((r) => ({
        id:              Number(r.id),
        occurred_at:     String(r.occurred_at ?? ''),
        occurred_at_utc: String(r.occurred_at_utc ?? ''),
        event_type:      String(r.event_type ?? ''),
        resource_type:   String(r.resource_type ?? ''),
        resource_id:     (r.resource_id as string | null) ?? null,
        resource_ref:    (r.resource_ref as string | null) ?? null,
        user_id:         (r.user_id as string | null) ?? null,
        user_email:      (r.user_email as string | null) ?? null,
        notes:           (r.notes as string | null) ?? null,
        entry_hash:      (r.entry_hash as string | null) ?? null,
        prev_hash:       (r.prev_hash as string | null) ?? null,
      })),
      matches:       Number(head.matches),
      firstId:       head.first_id === null || head.first_id === undefined ? null : Number(head.first_id),
      lastId:        head.last_id  === null || head.last_id  === undefined ? null : Number(head.last_id),
      contentSha256: String(head.content_sha256 ?? ''),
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