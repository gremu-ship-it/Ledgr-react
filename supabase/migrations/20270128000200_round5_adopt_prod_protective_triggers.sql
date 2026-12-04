-- ============================================================================
-- CORPUS MIGRATION — Stage-1 item 2 (principal directive 2026-12-04:
-- "Adopt the production-only protective triggers, one audit trigger per
-- table").  Originally prepared (not applied) under round-5 item 4 /
-- round-6 §4.1 as 20270128000200_round5_adopt_prod_protective_triggers_
-- prepared.sql; promoted to supabase/migrations/ under the same version
-- number (renamed without the _prepared suffix) so the release suite
-- replays it and the principal's PR ordering holds: Part A (…000000) <
-- Part B (…000100) < ip_address-nullable (…000150) < THIS (…000200).
-- NOT applied to any cloud as of 2026-12-04.  This is the ADOPTION
-- migration: it makes the repo the source of truth for the protective
-- trigger estate that exists ONLY on production (round-4 §3.3 / round-5
-- §2d), plus ONE audit trigger per table.
--
-- NO-OP ON PRODUCTION (principal's wording: "The adoption creates only
-- the keeper trigger per table and is a no-op on production"): all 9
-- functions already exist on prod (CREATE OR REPLACE is definitionally
-- identical once Part B has pinned log_table_change — body byte-identical,
-- pin identical — so no behavioural change), and all 19 trigger names
-- already exist on prod (census 2026-12-04) → every guarded CREATE skips.
-- On a fresh repo-built database the same statements CREATE the estate,
-- so repo-built == production afterwards.
--
-- AUDIT-TRIGGER CENSUS (repo side, performed BEFORE this file was written,
-- per the principal's directive — "state which audit triggers the repo
-- already creates on those tables and which function they call, so the
-- repo-built database does not log twice"):
--   * The repo creates EXACTLY ONE audit trigger across all twelve
--     audited tables: trg_audit_employees (AFTER INSERT OR UPDATE OR
--     DELETE) → public.log_employee_audit_event, from
--     20261220000000_audit_triggers_and_verifier_fix.sql (redefined
--     20261222000000_fix_employee_audit_resource_id_type.sql).
--   * The repo creates NO audit trigger on the other eleven tables
--     (accounts, business_users, businesses, fixed_assets, expenses,
--     invoices, journal_entries, journal_lines, payroll_employee_lines,
--     payroll_runs, tax_configurations).  Their existing repo triggers are
--     non-audit guards/syncs (quota, period-lock, approval guards,
--     updated_at, payroll-component sync, membership guard) — none writes
--     audit_log.
--   * No repo migration defines or references log_table_change; the other
--     audit_log writers are RPCs (update_business_operating_models,
--     log_manual_audit_event) or a trigger on healthcare tables only
--     (log_healthcare_audit_event).
--   ⇒ Adding the eleven keeper log_table_change triggers here (employees
--     deliberately EXCLUDED — its keeper is the repo's in-band
--     trg_audit_employees) yields exactly ONE audit writer per table on a
--     repo-built database.  No double logging.
--
-- PROVENANCE: every function body and trigger definition below is VERBATIM
-- from production (hsuhuvuxfuufrlejsatw) pg_get_functiondef /
-- pg_get_triggerdef reads, 2026-12-04 (session read-only).  CRLF line
-- endings in the prod bodies are normalized to LF here — semantically
-- identical.  On production, CREATE OR REPLACE with an identical body and
-- guarded CREATE TRIGGERs are no-ops; on a fresh repo-built database they
-- create the objects, so repo-built == production afterwards.
--
-- SCOPE — the 9 protective functions adopted here:
--   log_table_change                      (audit hash-chain writer; 16 prod triggers)
--   prevent_audit_log_modification        (audit_log immutability)
--   prevent_base_currency_change          (IAS 21 functional-currency lock)
--   prevent_posted_line_edit              (posted journal line freeze)
--   prevent_stock_movement_modification   (stock movement immutability)
--   check_journal_balance                 (balanced-posting + posted-edit freeze)
--   check_period_open                     (no posting into closed periods)
--   fn_check_no_drafts_before_closing     (no period close with drafts; stamps closed_at/by)
--   fn_check_period_not_locked            (no edits into locked periods)
--
-- EXCLUSIONS (stated, per scope discipline):
--   * handle_new_user (@ auth.users, on_auth_user_created) — NOT protective:
--     a functional signup hook (creates the user_profiles row).  Adopting it
--     would change signup behaviour and requires the user_profiles contract;
--     excluded from this migration.  Principal may commission separately.
--   * rls_auto_enable (EVENT trigger ensure_rls) — protective in intent but
--     an event trigger that would auto-ENABLE RLS on every public table any
--     future migration creates, mid-replay, before that table's policies
--     exist.  Blast radius across the whole migration corpus and every later
--     migration; deferred to a separate decision + migration with its own
--     suite evidence.  NOT included here.
--
-- DE-DUPLICATION — SEPARATE FILE, SEPARATE GATE (principal decision
-- 2026-12-04: "put the drops in a separate file outside
-- supabase/migrations, gated on the restore drill"):
--   This migration DROPS NOTHING.  The five redundant triggers are dropped
--   only by qualification/prepared-migrations/
--   20270128000400_round6_dedup_audit_triggers_prepared.sql, which stays
--   OUTSIDE the migration corpus and GATED until the principal records the
--   DEF-12 restore drill.
--   KEEP/DROP decisions (round-6 record §5, accepted): KEEP trg_audit_X on
--   the four doubled tables (expenses, invoices, journal_entries,
--   payroll_runs — byte-identical same-function pairs; trg_audit_X matches
--   the repo naming convention and the names created here); KEEP the repo's
--   in-band trg_audit_employees (→ log_employee_audit_event) and drop the
--   out-of-band audit_employees (→ log_table_change) in the gated file.
--   NO audit_log rows are deleted — the gated drops affect future writes
--   only (round-5 §2e historical duplicates: expenses 2,244 · invoices
--   1,575 · journal_entries 4,602 · payroll_runs 21 — retained).
--   REMAINING DIFFERENCE RECORDED (principal's instruction): UNTIL the
--   gated dedup is released, PRODUCTION fires TWO audit triggers on four
--   tables (audit_X + trg_audit_X on expenses, invoices, journal_entries,
--   payroll_runs) and TWO audit triggers via two different functions on
--   employees (out-of-band audit_employees → log_table_change + in-band
--   trg_audit_employees → log_employee_audit_event).  A repo-built database
--   never has that doubling (this migration creates only the keeper per
--   table).  App-side note: src/dal/repositories/PayrollRepository.ts
--   (~line 162) documents its reliance on the out-of-band audit_employees
--   trigger; after the gated dedup the BEHAVIOUR it relies on (a DB trigger
--   covers employee UPDATE auditing) still holds via the in-band trigger,
--   but the comment's trigger name goes stale — recorded for follow-up.
--
-- DEPENDENCIES: log_table_change calls extensions.digest (pgcrypto in the
-- extensions schema — present on Supabase prod and in the release harness
-- bootstrap.sql) and auth.uid() (platform).  prevent_posted_line_edit uses
-- the journal_status enum (repo base_schema).  fn_check_no_drafts_before_
-- closing assigns auth.uid() to accounting_periods.closed_by — repo column
-- is text, prod is uuid; assignment uuid↔text verified working on PG 17.10
-- in both directions (local test 2026-12-04), so the verbatim body runs on
-- both.  The schema-type drift itself is recorded as an observation, not
-- fixed here.
--
-- GUARANTEES: every statement guarded (skip-if-present / skip-if-absent);
-- idempotent (safe re-apply); post-apply checks RAISE on mismatch (the whole
-- migration aborts in one transaction); THIS FILE DROPS NOTHING (the five
-- redundant duplicate triggers are the gated separate file's scope) and
-- deletes no data of any kind.  Requires 20270128000150 (audit_log.ip_address
-- nullable) to have applied first — it does (version order) — so the adopted
-- log_table_change triggers do not raise 23502 on repo-built databases.
--
-- SUITE: executed against a local embedded PG 17.10 database shaped like a
-- fresh repo-built schema — qualification/artifacts/
-- r5-round5b-validation.mjs, scenario S2 (23/23 PASS overall, incl.
-- functional firing of every adopted guard); results in
-- qualification/artifacts/R5-round5b-validation.log (failures reported
-- verbatim per the principal's directive; expected server-side ERROR logs
-- for the intentionally-raised guard firings are in
-- R5-round5b-validation.server.log).
-- ============================================================================

-- ── 1. Functions (verbatim prod bodies; log_table_change carries the Part-B
--       search_path pin so the adopted end-state is pinned on every cloud) ──

CREATE OR REPLACE FUNCTION public.log_table_change()
  RETURNS trigger
  LANGUAGE plpgsql
  SECURITY DEFINER
  SET search_path = public, pg_catalog
AS $fn$
DECLARE
  v_old          jsonb    := NULL;
  v_new          jsonb    := NULL;
  v_resource_id  uuid     := NULL;
  v_business_id  uuid     := NULL;
  v_resource_ref text     := NULL;
  v_changed      text[]   := NULL;
  v_prev_hash    text     := NULL;
  v_entry_hash   text;
  v_now          timestamptz := now();
  v_ip           text;
  v_session_id   text;
  v_user_agent   text;
BEGIN
  IF TG_OP = 'INSERT' THEN
    v_new         := to_jsonb(NEW);
    v_resource_id := (NEW).id;
  ELSIF TG_OP = 'UPDATE' THEN
    v_old         := to_jsonb(OLD);
    v_new         := to_jsonb(NEW);
    v_resource_id := (NEW).id;

    SELECT array_agg(key)
    INTO v_changed
    FROM (
      SELECT key
      FROM jsonb_each(v_new)
      WHERE v_new->key IS DISTINCT FROM v_old->key
    ) t;

  ELSIF TG_OP = 'DELETE' THEN
    v_old         := to_jsonb(OLD);
    v_resource_id := (OLD).id;
  END IF;

  -- businesses is the one table where the row IS the business,
  -- rather than belonging to one via a business_id FK.
  IF TG_TABLE_NAME = 'businesses' THEN
    v_business_id := COALESCE((NEW).id, (OLD).id);
  ELSE
    v_business_id := COALESCE((NEW).business_id, (OLD).business_id);
  END IF;

  v_resource_ref := COALESCE(
    v_new->>'invoice_number',
    v_new->>'entry_number',
    v_new->>'expense_number',
    v_new->>'run_number',
    v_new->>'transfer_number',
    v_new->>'asset_number',
    v_new->>'name',
    v_old->>'invoice_number',
    v_old->>'entry_number',
    v_old->>'expense_number',
    v_old->>'run_number',
    v_old->>'transfer_number',
    v_old->>'asset_number',
    v_old->>'name'
  );

  v_ip         := NULLIF(current_setting('app.client_ip', true), '');
  v_session_id := NULLIF(current_setting('app.session_id', true), '');
  v_user_agent := NULLIF(current_setting('app.user_agent', true), '');

  SELECT entry_hash INTO v_prev_hash
  FROM audit_log
  WHERE business_id   = v_business_id
    AND resource_type = TG_TABLE_NAME
  ORDER BY occurred_at DESC, id DESC
  LIMIT 1;

  v_entry_hash := encode(
    extensions.digest(
      COALESCE(v_prev_hash, 'GENESIS') ||
      '|' || COALESCE(v_resource_id::text, '') ||
      '|' || TG_OP ||
      '|' || COALESCE(v_new::text, '') ||
      '|' || v_now::text,
      'sha256'
    ),
    'hex'
  );

  INSERT INTO audit_log (
    business_id, user_id, event_type, resource_type,
    resource_id, resource_ref, old_values, new_values,
    changed_fields, occurred_at, entry_hash, prev_hash,
    ip_address, session_id, user_agent
  ) VALUES (
    v_business_id,
    auth.uid(),
    TG_OP,
    TG_TABLE_NAME,
    v_resource_id,
    v_resource_ref,
    v_old,
    v_new,
    v_changed,
    v_now,
    v_entry_hash,
    v_prev_hash,
    v_ip::inet,
    v_session_id,
    v_user_agent
  );

  RETURN COALESCE(NEW, OLD);
END;
$fn$;

CREATE OR REPLACE FUNCTION public.prevent_audit_log_modification()
  RETURNS trigger
  LANGUAGE plpgsql
AS $fn$
BEGIN
    RAISE EXCEPTION 'Audit log is immutable and append-only.';
END;
$fn$;

CREATE OR REPLACE FUNCTION public.prevent_base_currency_change()
  RETURNS trigger
  LANGUAGE plpgsql
AS $fn$
begin
  if old.base_currency is distinct from new.base_currency then
    raise exception
      'base_currency (functional currency) cannot be changed after business creation. '
      'This is required by IAS 21 — the functional currency is determined once and '
      'is fixed for the life of the entity in this system.';
  end if;
  return new;
end;
$fn$;

CREATE OR REPLACE FUNCTION public.prevent_posted_line_edit()
  RETURNS trigger
  LANGUAGE plpgsql
AS $fn$
DECLARE v_status journal_status;
BEGIN
    SELECT status INTO v_status FROM journal_entries WHERE id = OLD.journal_entry_id;
    IF v_status = 'posted' THEN
        RAISE EXCEPTION 'Cannot modify lines of posted journal entry.';
    END IF;
    RETURN NEW;
END;
$fn$;

CREATE OR REPLACE FUNCTION public.prevent_stock_movement_modification()
  RETURNS trigger
  LANGUAGE plpgsql
AS $fn$
BEGIN
    RAISE EXCEPTION 'Stock movements are immutable. Create a reversal movement instead.';
END;
$fn$;

CREATE OR REPLACE FUNCTION public.check_journal_balance()
  RETURNS trigger
  LANGUAGE plpgsql
AS $fn$
DECLARE
    v_debit_sum  NUMERIC(20,4);
    v_credit_sum NUMERIC(20,4);
BEGIN
    -- Only check when status transitions to 'posted'
    IF NEW.status = 'posted' AND (OLD.status IS DISTINCT FROM 'posted') THEN
        SELECT
            COALESCE(SUM(amount) FILTER (WHERE is_debit = TRUE), 0),
            COALESCE(SUM(amount) FILTER (WHERE is_debit = FALSE), 0)
        INTO v_debit_sum, v_credit_sum
        FROM journal_lines
        WHERE journal_entry_id = NEW.id;

        IF v_debit_sum = 0 AND v_credit_sum = 0 THEN
            RAISE EXCEPTION 'Journal entry % has no lines.', NEW.entry_number;
        END IF;

        IF ROUND(v_debit_sum, 2) <> ROUND(v_credit_sum, 2) THEN
            RAISE EXCEPTION
                'Journal entry % is unbalanced: debits=% credits=%',
                NEW.entry_number, v_debit_sum, v_credit_sum;
        END IF;

        -- Set posted_at timestamp
        NEW.posted_at := NOW();
    END IF;

    -- Prevent editing a posted entry
    IF OLD.status = 'posted' AND NEW.status <> 'reversed' THEN
        RAISE EXCEPTION
            'Cannot modify posted journal entry %. Create a reversal instead.',
            OLD.entry_number;
    END IF;

    RETURN NEW;
END;
$fn$;

CREATE OR REPLACE FUNCTION public.check_period_open()
  RETURNS trigger
  LANGUAGE plpgsql
AS $fn$
DECLARE v_closed BOOLEAN;
BEGIN
    IF NEW.status = 'posted' THEN
        SELECT is_closed INTO v_closed
        FROM accounting_periods
        WHERE business_id = NEW.business_id
          AND period_start <= NEW.entry_date
          AND period_end   >= NEW.entry_date;
        IF v_closed IS TRUE THEN
            RAISE EXCEPTION
                'Cannot post to closed accounting period containing %.', NEW.entry_date;
        END IF;
    END IF;
    RETURN NEW;
END;
$fn$;

CREATE OR REPLACE FUNCTION public.fn_check_no_drafts_before_closing()
  RETURNS trigger
  LANGUAGE plpgsql
AS $fn$
declare
  draft_count integer;
begin
  if old.is_closed = false and new.is_closed = true then
    select count(*) into draft_count
    from journal_entries
    where business_id = new.business_id
      and status = 'draft'
      and entry_date between new.period_start and new.period_end;

    if draft_count > 0 then
      raise exception
        'Cannot lock period "%": % draft journal entr% still exist in this date range. Post or delete them first.',
        new.name, draft_count, (case when draft_count = 1 then 'y exists' else 'ies exist' end)
        using errcode = 'P0001';
    end if;

    new.closed_at := now();
    new.closed_by := auth.uid();
  end if;

  if old.is_closed = true and new.is_closed = false then
    new.closed_at := null;
    new.closed_by := null;
  end if;

  return new;
end;
$fn$;

CREATE OR REPLACE FUNCTION public.fn_check_period_not_locked()
  RETURNS trigger
  LANGUAGE plpgsql
AS $fn$
begin
  if tg_op = 'UPDATE' then
    if new.entry_date is not distinct from old.entry_date
       and new.status is not distinct from old.status then
      return new;
    end if;

    -- Allow marking an entry as reversed even when its entry_date falls
    -- within a locked period. This is metadata linking to a correcting
    -- entry elsewhere — it does not post new financial activity into the
    -- locked period itself, so it must not be blocked the way an actual
    -- edit to amounts/accounts/date would be.
    if new.status = 'reversed'
       and old.entry_date is not distinct from new.entry_date then
      return new;
    end if;
  end if;

  if exists (
    select 1
    from accounting_periods
    where business_id = new.business_id
      and is_closed = true
      and new.entry_date between period_start and period_end
  ) then
    raise exception
      'Cannot post or modify a journal entry dated %: this date falls within a locked accounting period. Reverse the original entry instead of editing it.',
      new.entry_date
      using errcode = 'P0001';
  end if;

  return new;
end;
$fn$;

-- ── 2. Guarded trigger creation (skip-if-present by name).  On production
--       every name below already exists → all skips; on a fresh repo-built
--       database all are created → repo-built == production afterwards. ─────
DO $$
DECLARE
  r record;
BEGIN
  FOR r IN
    SELECT * FROM (VALUES
      -- log_table_change audit chain (11; employees intentionally absent —
      -- the in-band trg_audit_employees / log_employee_audit_event covers it)
      ('accounts',                'audit_accounts',                  'AFTER',  'INSERT OR DELETE OR UPDATE', 'log_table_change'),
      ('business_users',          'audit_business_users',            'AFTER',  'INSERT OR DELETE OR UPDATE', 'log_table_change'),
      ('businesses',              'trg_audit_businesses',            'AFTER',  'INSERT OR DELETE OR UPDATE', 'log_table_change'),
      ('fixed_assets',            'audit_fixed_assets',              'AFTER',  'INSERT OR DELETE OR UPDATE', 'log_table_change'),
      ('expenses',                'trg_audit_expenses',              'AFTER',  'INSERT OR DELETE OR UPDATE', 'log_table_change'),
      ('invoices',                'trg_audit_invoices',              'AFTER',  'INSERT OR DELETE OR UPDATE', 'log_table_change'),
      ('journal_entries',         'trg_audit_journal_entries',       'AFTER',  'INSERT OR DELETE OR UPDATE', 'log_table_change'),
      ('journal_lines',           'trg_audit_journal_lines',         'AFTER',  'INSERT OR DELETE OR UPDATE', 'log_table_change'),
      ('payroll_employee_lines',  'trg_audit_payroll_employee_lines','AFTER',  'INSERT OR DELETE OR UPDATE', 'log_table_change'),
      ('payroll_runs',            'trg_audit_payroll_runs',          'AFTER',  'INSERT OR DELETE OR UPDATE', 'log_table_change'),
      ('tax_configurations',      'trg_audit_tax_configurations',    'AFTER',  'INSERT OR DELETE OR UPDATE', 'log_table_change'),
      -- other protective triggers (8)
      ('audit_log',               'trg_audit_log_immutable',         'BEFORE', 'DELETE OR UPDATE',           'prevent_audit_log_modification'),
      ('businesses',              'trg_prevent_base_currency_change','BEFORE', 'UPDATE',                     'prevent_base_currency_change'),
      ('journal_lines',           'trg_prevent_posted_line_edit',    'BEFORE', 'DELETE OR UPDATE',           'prevent_posted_line_edit'),
      ('stock_movements',         'trg_stock_immutable',             'BEFORE', 'DELETE OR UPDATE',           'prevent_stock_movement_modification'),
      ('journal_entries',         'trg_journal_balance',             'BEFORE', 'UPDATE',                     'check_journal_balance'),
      ('journal_entries',         'trg_check_period_open',           'BEFORE', 'INSERT OR UPDATE',           'check_period_open'),
      ('journal_entries',         'trg_check_period_not_locked',     'BEFORE', 'INSERT OR UPDATE',           'fn_check_period_not_locked'),
      ('accounting_periods',      'trg_check_no_drafts_before_closing','BEFORE','UPDATE',                    'fn_check_no_drafts_before_closing')
    ) AS v(tbl, trg, timing, events, fn)
  LOOP
    IF EXISTS (
      SELECT 1 FROM pg_trigger t JOIN pg_class c ON c.oid = t.tgrelid
      WHERE NOT t.tgisinternal AND c.relname = r.tbl AND t.tgname = r.trg
    ) THEN
      RAISE NOTICE 'adopt: trigger %.% already present; skip', r.tbl, r.trg;
    ELSE
      EXECUTE format(
        'CREATE TRIGGER %I %s %s ON public.%I FOR EACH ROW EXECUTE FUNCTION public.%s()',
        r.trg, r.timing, r.events, r.tbl, r.fn
      );
      RAISE NOTICE 'adopt: created trigger %.% (% % → %())', r.tbl, r.trg, r.timing, r.events, r.fn;
    END IF;
  END LOOP;
END
$$;

-- ── 3. Post-apply checks (any mismatch aborts the whole migration) ──────────
DO $$
DECLARE
  f text[] := ARRAY[
    'log_table_change', 'prevent_audit_log_modification', 'prevent_base_currency_change',
    'prevent_posted_line_edit', 'prevent_stock_movement_modification',
    'check_journal_balance', 'check_period_open',
    'fn_check_no_drafts_before_closing', 'fn_check_period_not_locked'
  ];
  t text[] := ARRAY[
    'audit_accounts|accounts', 'audit_business_users|business_users', 'trg_audit_businesses|businesses',
    'audit_fixed_assets|fixed_assets', 'trg_audit_expenses|expenses', 'trg_audit_invoices|invoices',
    'trg_audit_journal_entries|journal_entries', 'trg_audit_journal_lines|journal_lines',
    'trg_audit_payroll_employee_lines|payroll_employee_lines', 'trg_audit_payroll_runs|payroll_runs',
    'trg_audit_tax_configurations|tax_configurations',
    'trg_audit_log_immutable|audit_log', 'trg_prevent_base_currency_change|businesses',
    'trg_prevent_posted_line_edit|journal_lines', 'trg_stock_immutable|stock_movements',
    'trg_journal_balance|journal_entries', 'trg_check_period_open|journal_entries',
    'trg_check_period_not_locked|journal_entries', 'trg_check_no_drafts_before_closing|accounting_periods'
  ];
  x text;
  v_count int;
BEGIN
  FOREACH x IN ARRAY f LOOP
    IF to_regprocedure('public.' || x || '()') IS NULL THEN
      RAISE EXCEPTION 'adopt post-check FAILED: function public.% missing', x;
    END IF;
  END LOOP;

  FOREACH x IN ARRAY t LOOP
    IF NOT EXISTS (
      SELECT 1 FROM pg_trigger tg JOIN pg_class c ON c.oid = tg.tgrelid
      WHERE NOT tg.tgisinternal AND c.relname = split_part(x, '|', 2) AND tg.tgname = split_part(x, '|', 1)
    ) THEN
      RAISE EXCEPTION 'adopt post-check FAILED: trigger % on % missing', split_part(x,'|',1), split_part(x,'|',2);
    END IF;
  END LOOP;

  -- At least one log_table_change trigger per audited table.  NOTE: this
  -- deliberately does NOT require exactly one — until the GATED dedup file
  -- (restore-drill gated) is released, production legitimately carries two
  -- on expenses/invoices/journal_entries/payroll_runs (audit_X + trg_audit_X)
  -- plus the cross-function pair on employees; a repo-built database has
  -- exactly one per table (this migration creates only the keeper).  The
  -- 11 tables below are the adoption's audit set (employees' keeper is the
  -- repo's in-band trg_audit_employees, not a log_table_change trigger), so
  -- >= 11 distinct tables passes on both shapes (prod has 12).
  SELECT count(DISTINCT c.relname) INTO v_count
  FROM pg_trigger tg JOIN pg_class c ON c.oid = tg.tgrelid
  JOIN pg_proc p ON p.oid = tg.tgfoid
  WHERE NOT tg.tgisinternal AND p.proname = 'log_table_change'
    AND p.pronamespace = 'public'::regnamespace;
  IF v_count < 11 THEN
    RAISE EXCEPTION 'adopt post-check FAILED: only % table(s) carry a log_table_change trigger (expected >= 11)', v_count;
  END IF;

  -- log_table_change pinned + SECURITY DEFINER; the eight others NOT SD (prod shape)
  IF NOT EXISTS (SELECT 1 FROM unnest((SELECT proconfig FROM pg_proc WHERE oid = 'public.log_table_change()'::regprocedure)) cfg WHERE cfg = 'search_path=public, pg_catalog') THEN
    RAISE EXCEPTION 'adopt post-check FAILED: log_table_change not pinned';
  END IF;
  IF NOT (SELECT prosecdef FROM pg_proc WHERE oid = 'public.log_table_change()'::regprocedure) THEN
    RAISE EXCEPTION 'adopt post-check FAILED: log_table_change lost SECURITY DEFINER';
  END IF;
  FOREACH x IN ARRAY ARRAY['prevent_audit_log_modification','prevent_base_currency_change','prevent_posted_line_edit','prevent_stock_movement_modification','check_journal_balance','check_period_open','fn_check_no_drafts_before_closing','fn_check_period_not_locked'] LOOP
    IF (SELECT prosecdef FROM pg_proc WHERE oid = ('public.' || x || '()')::regprocedure) THEN
      RAISE EXCEPTION 'adopt post-check FAILED: public.% unexpectedly SECURITY DEFINER (prod shape is plain)', x;
    END IF;
  END LOOP;

  RAISE NOTICE 'adopt post-checks PASSED: 9 functions, 19 keeper triggers, >=1 log_table_change per audited table, pin + SD shape intact (duplicates on prod remain until the gated dedup — by design)';
END
$$;

-- ── ROLLBACK (commented — manual only) ──────────────────────────────────────
-- NOTE: this migration drops nothing, so there is no de-duplication rollback
-- here; the gated dedup file carries its own.  Full adoption rollback
-- (tears the adopted estate back down — drops only objects THIS migration
-- created; on production it would drop the out-of-band originals too, so on
-- prod a rollback must instead leave the pre-existing objects unpinned/
-- unadopted — principal decision; execute manually only):
-- DROP TRIGGER IF EXISTS trg_audit_log_immutable ON public.audit_log;
-- DROP TRIGGER IF EXISTS trg_prevent_base_currency_change ON public.businesses;
-- DROP TRIGGER IF EXISTS trg_prevent_posted_line_edit ON public.journal_lines;
-- DROP TRIGGER IF EXISTS trg_stock_immutable ON public.stock_movements;
-- DROP TRIGGER IF EXISTS trg_journal_balance ON public.journal_entries;
-- DROP TRIGGER IF EXISTS trg_check_period_open ON public.journal_entries;
-- DROP TRIGGER IF EXISTS trg_check_period_not_locked ON public.journal_entries;
-- DROP TRIGGER IF EXISTS trg_check_no_drafts_before_closing ON public.accounting_periods;
-- DROP TRIGGER IF EXISTS audit_accounts ON public.accounts;
-- DROP TRIGGER IF EXISTS audit_business_users ON public.business_users;
-- DROP TRIGGER IF EXISTS trg_audit_businesses ON public.businesses;
-- DROP TRIGGER IF EXISTS audit_fixed_assets ON public.fixed_assets;
-- DROP TRIGGER IF EXISTS trg_audit_expenses ON public.expenses;
-- DROP TRIGGER IF EXISTS trg_audit_invoices ON public.invoices;
-- DROP TRIGGER IF EXISTS trg_audit_journal_entries ON public.journal_entries;
-- DROP TRIGGER IF EXISTS trg_audit_journal_lines ON public.journal_lines;
-- DROP TRIGGER IF EXISTS trg_audit_payroll_employee_lines ON public.payroll_employee_lines;
-- DROP TRIGGER IF EXISTS trg_audit_payroll_runs ON public.payroll_runs;
-- DROP TRIGGER IF EXISTS trg_audit_tax_configurations ON public.tax_configurations;
-- (then, only if no other object references them:)
-- DROP FUNCTION IF EXISTS public.log_table_change();
-- DROP FUNCTION IF EXISTS public.prevent_audit_log_modification();
-- DROP FUNCTION IF EXISTS public.prevent_base_currency_change();
-- DROP FUNCTION IF EXISTS public.prevent_posted_line_edit();
-- DROP FUNCTION IF EXISTS public.prevent_stock_movement_modification();
-- DROP FUNCTION IF EXISTS public.check_journal_balance();
-- DROP FUNCTION IF EXISTS public.check_period_open();
-- DROP FUNCTION IF EXISTS public.fn_check_no_drafts_before_closing();
-- DROP FUNCTION IF EXISTS public.fn_check_period_not_locked();
-- NOTE: on production, log_table_change PRE-EXISTED this migration (out-of-band);
-- a full rollback there must also decide whether to drop the pre-existing
-- function/triggers or leave them unpinned-unadopted — principal decision.

-- ============================================================================
-- END OF ADOPTION MIGRATION.  Nothing in this file has been executed against
-- production or staging as of 2026-12-04T15:45Z.  Apply order: after Part A
-- and Part B; independent of the drop-15 migration.
-- ============================================================================