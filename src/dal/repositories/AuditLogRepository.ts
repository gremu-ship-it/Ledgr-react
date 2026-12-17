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
 * WHY THIS IS PAGED, AND WHY IT REFUSES. PostgREST caps any single response at
 * max_rows (supabase/config.toml: 1,000) — including a stored procedure's result
 * set. A one-shot "return every row" export therefore silently hands a
 * 20,000-row business 1,000 rows. That is the defect this replaces: the page
 * used to export one page of 50 and title it with that number.
 *
 * So the repository calls export_audit_log_head for the truth (count, id span,
 * SHA-256 over every matching row), downloads the rows in keyset pages bounded
 * by that head's watermark, and only returns when BOTH hold:
 *
 *   rows.length === matches, and
 *   the digest recomputed over exactly those rows === contentSha256.
 *
 * Otherwise it throws — the page writes no file — because an incomplete export
 * that looks complete is worse than no export.
 */
export interface AuditLogExport {
  rows:      AuditLogExportRow[];
  /** The true number of rows matching the filters. Guaranteed === rows.length. */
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

/**
 * The exact bytes the checksum covers, for one row. MUST stay byte-identical to
 * public._ledgr_audit_export_row_line in migration 20270225000000: the whole
 * completeness check is "recompute this and compare". Fields joined by U+0001,
 * nulls as '', id numeric, timestamp the canonical UTC microsecond string.
 */
export function canonicalExportRowLine(row: AuditLogExportRow): string {
  const f = (v: string | null | undefined): string => (v === null || v === undefined ? '' : String(v));
  return [
    String(row.id),
    f(row.occurred_at_utc),
    f(row.event_type),
    f(row.resource_type),
    f(row.resource_id),
    f(row.user_id),
    f(row.entry_hash),
  ].join('\u0001');
}

/** SHA-256 (lowercase hex) over rows joined by newline, in order. */
export async function exportContentSha256(rows: AuditLogExportRow[]): Promise<string> {
  const bytes = new TextEncoder().encode(rows.map(canonicalExportRowLine).join('\n'));
  const digest = await crypto.subtle.digest('SHA-256', bytes);
  return Array.from(new Uint8Array(digest))
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('');
}

/**
 * Thrown when the download did not turn out to be the export the server
 * declared. The page shows `.message` and writes nothing.
 */
/**
 * Rows per export page. Below PostgREST's max_rows (1,000) so a page can never
 * be clipped in transit; export_audit_log_page refuses anything above 1,000.
 */
const PAGE_SIZE = 500;

export class AuditExportIncompleteError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'AuditExportIncompleteError';
  }
}

export type AuditVerificationStatus =
  | 'canonical_verified'
  | 'legacy_verified'
  | 'invalid'
  | 'unclassifiable';

export interface ChainVerificationResult {
  id:                  number;
  occurred_at:         string;
  resource_type:       string;
  resource_id:         string | null;
  event_type:          string;
  entry_hash:          string | null;
  prev_hash:           string | null;
  chain_valid:         boolean;
  verification_status?: AuditVerificationStatus;
}

export interface ChainVerificationSummary {
  total:              number;
  canonicalVerified:  number;
  legacyVerified:     number;
  invalid:            number;
  unclassifiable:     number;
  verifiedTotal:      number;
  violationsTotal:    number;
}

export function resolveVerificationStatus(
  result: Pick<ChainVerificationResult, 'chain_valid' | 'verification_status'>,
): AuditVerificationStatus {
  if (result.verification_status) return result.verification_status;
  return result.chain_valid ? 'canonical_verified' : 'invalid';
}

export function summarizeChainVerification(
  rows: ChainVerificationResult[],
): ChainVerificationSummary {
  let canonicalVerified = 0;
  let legacyVerified = 0;
  let invalid = 0;
  let unclassifiable = 0;

  for (const row of rows) {
    const status = resolveVerificationStatus(row);
    if (status === 'canonical_verified') canonicalVerified += 1;
    else if (status === 'legacy_verified') legacyVerified += 1;
    else if (status === 'unclassifiable') unclassifiable += 1;
    else invalid += 1;
  }

  return {
    total: rows.length,
    canonicalVerified,
    legacyVerified,
    invalid,
    unclassifiable,
    verifiedTotal: canonicalVerified + legacyVerified,
    violationsTotal: invalid + unclassifiable,
  };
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
  /**
   * Download a complete, verified export. Throws rather than return a partial
   * one: the caller writes a file only when this resolves.
   *
   * Export pages are downloaded in keyset order (id ascending) inside the head's
   * watermark. If the count or the digest disagrees with the head, this throws
   * AuditExportIncompleteError and nothing is returned to write.
   */
  async exportAll(filters: AuditLogFilters): Promise<AuditLogExport> {
    const params = {
      p_business_id:   filters.businessId,
      p_from_date:     filters.fromDate     ?? null,
      p_to_date:       filters.toDate ? `${filters.toDate}T23:59:59.999Z` : null,
      p_user_id:       filters.userId       ?? null,
      p_resource_type: filters.resourceType ?? null,
      p_event_type:    filters.eventType    ?? null,
      p_search:        filters.search       ?? null,
    };
    const rpc = this.client.rpc as unknown as (
      fn: string,
      args: Record<string, unknown>,
    ) => Promise<{ data: unknown[] | null; error: unknown }>;

    // 1. The head: one row, whatever the log size, so max_rows cannot clip it.
    const headRes = await rpc('export_audit_log_head', params);
    if (headRes.error) throw toRepositoryError('audit_log', headRes.error as never);

    const headRow = (headRes.data ?? [])[0] as Record<string, unknown> | undefined;
    if (!headRow) {
      throw new AuditExportIncompleteError(
        'The server did not describe the export. Nothing was downloaded.',
      );
    }
    const matches       = Number(headRow.matches);
    const contentSha256 = String(headRow.content_sha256 ?? '');
    const firstId       = headRow.first_id === null || headRow.first_id === undefined
      ? null : Number(headRow.first_id);
    const lastId        = headRow.last_id === null || headRow.last_id === undefined
      ? null : Number(headRow.last_id);

    if (!Number.isFinite(matches) || matches < 0) {
      throw new AuditExportIncompleteError(
        'The server returned an unusable export count. Nothing was downloaded.',
      );
    }
    if (matches === 0) {
      return { rows: [], matches: 0, firstId: null, lastId: null, contentSha256: '' };
    }

    // 2. The pages. PAGE_SIZE is below max_rows (1,000) with margin, and the
    //    function refuses anything above 1,000, so the transport cannot clip a
    //    page even silently.
    const rows: AuditLogExportRow[] = [];
    let afterId: number | null = null;
    // One extra page is allowed past the expected count so that "the server
    // returned MORE rows than it declared" is detected rather than looped on.
    const maxPages = Math.ceil(matches / PAGE_SIZE) + 1;

    for (let page = 0; page < maxPages; page++) {
      const pageRes = await rpc('export_audit_log_page', {
        ...params,
        p_after_id: afterId,
        p_up_to_id: lastId,
        p_limit:    PAGE_SIZE,
      });
      if (pageRes.error) throw toRepositoryError('audit_log', pageRes.error as never);

      const batch = (pageRes.data ?? []) as Array<Record<string, unknown>>;
      if (batch.length === 0) break;

      for (const r of batch) {
        rows.push({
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
        });
      }

      // Order is the digest's contract, and keyset paging depends on it too.
      const last = Number(batch[batch.length - 1].id);
      if (batch.length < PAGE_SIZE) break;
      if (afterId !== null && last <= afterId) {
        throw new AuditExportIncompleteError(
          'The export stopped advancing. Nothing was downloaded — the file would have been incomplete.',
        );
      }
      afterId = last;
    }

    // 3. The two independent completeness checks. Either failing means no file.
    if (rows.length !== matches) {
      throw new AuditExportIncompleteError(
        `The export holds ${rows.length} of ${matches} entries the server declared. `
        + 'Nothing was downloaded — the file would have been incomplete.',
      );
    }
    const recomputed = await exportContentSha256(rows);
    if (recomputed !== contentSha256) {
      throw new AuditExportIncompleteError(
        'The exported entries do not match the checksum the server declared. '
        + 'Nothing was downloaded — the file would have been incomplete.',
      );
    }

    return { rows, matches, firstId, lastId, contentSha256 };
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