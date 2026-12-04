-- ============================================================================
-- PREPARED — NOT APPLIED — GATED.  ROUND-6 / Stage-1 item 2, principal
-- decision 2026-12-04: "put the drops in a separate file outside
-- supabase/migrations, gated on the restore drill."
--
-- GATE: this file MUST NOT be copied into supabase/migrations/ (nor applied
-- to any cloud) until the principal records the DEF-12 restore drill.  The
-- 20270128000200 adoption migration in the corpus creates only the KEEPER
-- trigger per table and drops nothing; the redundant triggers below are
-- dropped here, and only here.
--
-- WHAT IT DROPS (5 redundant triggers; exact prod definitions verified
-- 2026-12-04, all AFTER INSERT OR DELETE OR UPDATE, FOR EACH ROW,
-- tgenabled='O', function public.log_table_change()):
--   expenses:         audit_expenses        (keeper kept: trg_audit_expenses)
--   invoices:         audit_invoices        (keeper kept: trg_audit_invoices)
--   journal_entries:  audit_journal_entries (keeper kept: trg_audit_journal_entries)
--   payroll_runs:     audit_payroll_runs    (keeper kept: trg_audit_payroll_runs)
--   employees:        audit_employees       (keeper kept: the repo's in-band
--                       trg_audit_employees → log_employee_audit_event, from
--                       20261220000000 — a DIFFERENT function; prod currently
--                       fires both, i.e. double employee audit rows in two
--                       shapes, until this file is released)
--   Why these five (round-6 record §5, accepted): the four are byte-identical
--   same-function pairs — keeping trg_audit_X matches the repo naming
--   convention and the names the adoption creates on a fresh database, and
--   one continuing writer preserves hash-chain validity; employees keeps the
--   repo-owned, verifier-tested in-band contract.
--
-- ZERO DATA EFFECT: NO audit_log rows are deleted — historical duplicates
-- (round-5 §2e: expenses 2,244 · invoices 1,575 · journal_entries 4,602 ·
-- payroll_runs 21) are retained; only FUTURE writes stop doubling.
--
-- APP-SIDE NOTE (recorded for follow-up, not changed here):
--   src/dal/repositories/PayrollRepository.ts (~line 162) documents its
--   reliance on the out-of-band audit_employees trigger.  After this drop,
--   the behaviour it relies on (a DB trigger covers employee UPDATE
--   auditing) still holds via the in-band trg_audit_employees, but the
--   comment's trigger NAME goes stale.
--
-- GUARANTEES: every drop guarded (skip-if-absent → the file is a verified
-- no-op on a repo-built database, where none of the five exists); post-apply
-- checks RAISE on mismatch; idempotent; no object outside the five is
-- touched.  Requires the 20270128000200 adoption to have been applied
-- (keeper names must exist) — on production they pre-exist regardless.
-- ============================================================================

-- ── 1. Guarded drops ─────────────────────────────────────────────────────────
DO $$
DECLARE
  r record;
BEGIN
  FOR r IN
    SELECT * FROM (VALUES
      ('expenses',        'audit_expenses'),
      ('invoices',        'audit_invoices'),
      ('journal_entries', 'audit_journal_entries'),
      ('payroll_runs',    'audit_payroll_runs'),
      ('employees',       'audit_employees')
    ) AS v(tbl, trg)
  LOOP
    IF EXISTS (
      SELECT 1 FROM pg_trigger t JOIN pg_class c ON c.oid = t.tgrelid
      WHERE NOT t.tgisinternal AND c.relname = r.tbl AND t.tgname = r.trg
    ) THEN
      EXECUTE format('DROP TRIGGER %I ON public.%I', r.trg, r.tbl);
      RAISE NOTICE 'dedup: dropped redundant trigger %.% (keeper kept; no rows touched)', r.tbl, r.trg;
    ELSE
      RAISE NOTICE 'dedup: %.% absent; nothing to drop', r.tbl, r.trg;
    END IF;
  END LOOP;
END
$$;

-- ── 2. Post-apply checks (any mismatch aborts the whole migration) ──────────
DO $$
DECLARE
  d text[] := ARRAY[
    'audit_expenses|expenses', 'audit_invoices|invoices', 'audit_journal_entries|journal_entries',
    'audit_payroll_runs|payroll_runs', 'audit_employees|employees'
  ];
  k text[] := ARRAY[
    'trg_audit_expenses|expenses', 'trg_audit_invoices|invoices',
    'trg_audit_journal_entries|journal_entries', 'trg_audit_payroll_runs|payroll_runs'
  ];
  x text;
BEGIN
  FOREACH x IN ARRAY d LOOP
    IF EXISTS (
      SELECT 1 FROM pg_trigger tg JOIN pg_class c ON c.oid = tg.tgrelid
      WHERE NOT tg.tgisinternal AND c.relname = split_part(x, '|', 2) AND tg.tgname = split_part(x, '|', 1)
    ) THEN
      RAISE EXCEPTION 'dedup post-check FAILED: redundant trigger % still present on %', split_part(x,'|',1), split_part(x,'|',2);
    END IF;
  END LOOP;

  FOREACH x IN ARRAY k LOOP
    IF NOT EXISTS (
      SELECT 1 FROM pg_trigger tg JOIN pg_class c ON c.oid = tg.tgrelid
      WHERE NOT tg.tgisinternal AND c.relname = split_part(x, '|', 2) AND tg.tgname = split_part(x, '|', 1)
    ) THEN
      RAISE EXCEPTION 'dedup post-check FAILED: keeper trigger % missing on %', split_part(x,'|',1), split_part(x,'|',2);
    END IF;
  END LOOP;

  -- Soft check: the employees keeper is the repo's in-band trigger (created by
  -- 20261220000000, present on production and on any full-corpus build).  It
  -- is NOT created by this file, so a minimal stub without it gets a NOTICE,
  -- not an abort.
  IF NOT EXISTS (
    SELECT 1 FROM pg_trigger tg JOIN pg_class c ON c.oid = tg.tgrelid
    WHERE NOT tg.tgisinternal AND c.relname = 'employees' AND tg.tgname = 'trg_audit_employees'
  ) THEN
    RAISE NOTICE 'dedup: trg_audit_employees not present on this database (expected on prod / full-corpus builds; the repo migration owns it)';
  ELSE
    RAISE NOTICE 'dedup: employees keeper trg_audit_employees intact';
  END IF;

  -- exactly one log_table_change trigger on each of the four pair tables now
  IF EXISTS (
    SELECT 1
    FROM pg_trigger tg JOIN pg_class c ON c.oid = tg.tgrelid
    JOIN pg_proc p ON p.oid = tg.tgfoid
    WHERE NOT tg.tgisinternal AND p.proname = 'log_table_change' AND p.pronamespace = 'public'::regnamespace
      AND c.relname IN ('expenses','invoices','journal_entries','payroll_runs')
    GROUP BY c.relname HAVING count(*) > 1
  ) THEN
    RAISE EXCEPTION 'dedup post-check FAILED: a pair table still carries more than one log_table_change trigger';
  END IF;

  RAISE NOTICE 'dedup post-checks PASSED: 5 redundant triggers gone, 4 keepers intact, single audit writer per pair table';
END
$$;

-- ── ROLLBACK (commented — manual only; restores the EXACT prod definitions,
--    i.e. deliberately re-creates the doubled state; run only if the
--    principal reverses the dedup after the restore drill) ──────────────────
-- CREATE TRIGGER audit_expenses        AFTER INSERT OR DELETE OR UPDATE ON public.expenses        FOR EACH ROW EXECUTE FUNCTION public.log_table_change();
-- CREATE TRIGGER audit_invoices        AFTER INSERT OR DELETE OR UPDATE ON public.invoices        FOR EACH ROW EXECUTE FUNCTION public.log_table_change();
-- CREATE TRIGGER audit_journal_entries AFTER INSERT OR DELETE OR UPDATE ON public.journal_entries FOR EACH ROW EXECUTE FUNCTION public.log_table_change();
-- CREATE TRIGGER audit_payroll_runs    AFTER INSERT OR DELETE OR UPDATE ON public.payroll_runs    FOR EACH ROW EXECUTE FUNCTION public.log_table_change();
-- CREATE TRIGGER audit_employees       AFTER INSERT OR DELETE OR UPDATE ON public.employees       FOR EACH ROW EXECUTE FUNCTION public.log_table_change();

-- ============================================================================
-- END OF DEDUP MIGRATION.  Gated on the DEF-12 restore drill.  Nothing in
-- this file has been executed against production or staging as of
-- 2026-12-04.
-- ============================================================================