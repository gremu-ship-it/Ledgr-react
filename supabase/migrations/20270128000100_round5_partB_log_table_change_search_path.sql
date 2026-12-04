-- ============================================================================
-- PREPARED — NOT APPLIED.  ROUND-5 PART B (principal approval 2026-12-04:
-- "Part B, separate file: replace CREATE OR REPLACE with ALTER FUNCTION
-- public.log_table_change() SET search_path. List every unqualified reference
-- in the production body and justify the path. Rollback = RESET.").
-- Recorded 2026-12-04T15:40Z.  Apply after Part A.
--
-- WHY ALTER FUNCTION (not CREATE OR REPLACE): the function BODY IS NOT
-- REWRITTEN.  ALTER FUNCTION ... SET search_path only adds a proconfig entry;
-- the definition stays byte-identical to the production body read on
-- 2026-12-04 (pg_get_functiondef), so there is zero drift risk and the 16
-- attached triggers keep their attachment (no OID change, no re-create).
--
-- ============================================================================
-- UNQUALIFIED REFERENCES IN THE PRODUCTION BODY — COMPLETE ENUMERATION
-- (body source: pg_get_functiondef('public.log_table_change()'), production
-- hsuhuvuxfuufrlejsatw, 2026-12-04; CRLF line endings normalized to LF in
-- this document only — the body itself is untouched by ALTER FUNCTION):
--
--   1. TABLE — `audit_log` (2 references: SELECT ... FROM audit_log for the
--      prev_hash lookup; INSERT INTO audit_log).
--      JUSTIFICATION: resolves through the pinned `public` element of the new
--      search_path to public.audit_log — the only audit_log in the database
--      and the same object the body already resolved to before the pin,
--      because the definer's old default path "$user", public fell through to
--      public (no schema named "postgres" exists for the definer role).
--      Behaviour is identical under the pin.
--   2. TYPES — jsonb, uuid, text, text[], timestamptz, inet (DECLARE block +
--      the ::inet cast).  JUSTIFICATION: catalog types, resolved via
--      pg_catalog, which is implicitly searched first and is now also
--      explicitly pinned.
--   3. FUNCTIONS/OPERATORS — to_jsonb, now, current_setting, COALESCE,
--      array_agg, encode, NULLIF, IS DISTINCT FROM, the || operator, and the
--      ::text / ::inet casts.  JUSTIFICATION: all pg_catalog built-ins;
--      resolution unchanged (pg_catalog first, explicitly present in the pin).
--   4. ALREADY SCHEMA-QUALIFIED (immune to search_path): `extensions.digest`
--      (2 call sites in the v_entry_hash expression) and `auth.uid()` (the
--      user_id insert).  These are the reason the pin lists `public` (for
--      audit_log) — nothing else in the body needs a non-catalog schema.
--   5. NOT NAME RESOLUTION AT ALL: TG_OP, TG_TABLE_NAME, NEW, OLD (trigger
--      plumbing) and the v_* local variables.
--
--   CONCLUSION: under `search_path = public, pg_catalog`, every unqualified
--   reference resolves to exactly the object it resolves to today; the only
--   resolution change is that a hostile schema earlier in the path can no
--   longer be reached (the R4-F2 fix).  The pin adds pg_catalog explicitly by
--   convention; PostgreSQL searches it first regardless.
-- ============================================================================

DO $$
DECLARE
  v_oid    oid;
  v_pinned boolean;
BEGIN
  SELECT p.oid INTO v_oid
  FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
  WHERE n.nspname = 'public' AND p.proname = 'log_table_change'
  LIMIT 1;

  IF v_oid IS NULL THEN
    RAISE NOTICE 'partB: public.log_table_change absent; nothing to do';
    RETURN;
  END IF;

  SELECT EXISTS (
    SELECT 1 FROM unnest(p.proconfig) cfg WHERE cfg = 'search_path=public, pg_catalog'
  ) INTO v_pinned
  FROM pg_proc p WHERE p.oid = v_oid;

  IF v_pinned THEN
    RAISE NOTICE 'partB: log_table_change already pinned to public, pg_catalog; nothing to do';
    RETURN;
  END IF;

  ALTER FUNCTION public.log_table_change() SET search_path = public, pg_catalog;

  -- Post-apply check (Part B)
  IF NOT EXISTS (
    SELECT 1 FROM unnest((SELECT proconfig FROM pg_proc WHERE oid = v_oid)) cfg
    WHERE cfg LIKE 'search_path=public, pg_catalog'
  ) THEN
    RAISE EXCEPTION 'partB post-check FAILED: no search_path pin on log_table_change';
  END IF;
  -- The body must be untouched: SECURITY DEFINER preserved and the attached
  -- triggers (16 on production) still attached to the SAME function OID.
  IF NOT (SELECT prosecdef FROM pg_proc WHERE oid = v_oid) THEN
    RAISE EXCEPTION 'partB post-check FAILED: log_table_change lost SECURITY DEFINER';
  END IF;
  IF (SELECT count(*) FROM pg_trigger t JOIN pg_proc p ON p.oid = t.tgfoid
      WHERE NOT t.tgisinternal AND p.oid = v_oid) = 0 THEN
    RAISE EXCEPTION 'partB post-check FAILED: expected attached triggers on log_table_change but found none';
  END IF;
  RAISE NOTICE 'partB: search_path pinned via ALTER FUNCTION; body, SECURITY DEFINER and attached triggers intact';
END
$$;

-- PART B ROLLBACK — the principal's specified rollback = RESET:
--   ALTER FUNCTION public.log_table_change() RESET search_path;
-- (Restores the unpinned state — i.e. it REVERTS the R4-F2 security fix;
-- execute manually only if the principal reverses the decision.  Post-rollback
-- check: proconfig carries no search_path entry, or the server/role-level
-- setting applies instead.)
--
-- NOTE: if the later adoption migration (20270128000200) is applied WITHOUT
-- Part B having run, its CREATE OR REPLACE of log_table_change already
-- carries SET search_path = public, pg_catalog, so the pinned end-state is
-- reached either way; the two files are order-independent for the pin itself.

-- ============================================================================
-- END OF PART B.  Nothing in this file has been executed against production
-- or staging as of 2026-12-04T15:40Z.
-- ============================================================================