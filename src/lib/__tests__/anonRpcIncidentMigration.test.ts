import { describe, expect, it } from 'vitest';
import { readFileSync, readdirSync } from 'node:fs';

const PATH = 'supabase/migrations/20270205000000_set_user_business_access_incident.sql';
const SQL = readFileSync(PATH, 'utf8');

/**
 * Static contract for the 2026-12-06 anon-RPC incident migration.
 *
 * The behaviour these statements claim (anon, PUBLIC and authenticated all
 * refused on both functions; service_role and platform admins still executing;
 * sign-up, invitation acceptance, login and the partner read path unaffected)
 * is proved against a real PostgreSQL 17 in tests/database/anon_rpc_incident.test.js,
 * gated by tests/release/legacy-database-ports.test.ts. This file pins the shape
 * so a later edit cannot quietly reopen what was closed.
 *
 * `--` line comments are stripped before the negative assertions, so prose that
 * NAMES something is never mistaken for SQL that DOES it.
 */
const CODE = SQL.split('\n')
  .filter((line) => !line.trimStart().startsWith('--'))
  .join('\n');

describe('anon RPC incident migration contract (20270205000000)', () => {
  it('is uniquely versioned and sorts after the current production head', () => {
    const versions = readdirSync('supabase/migrations')
      .filter((f) => f.endsWith('.sql'))
      .sort()
      .map((f) => f.split('_')[0]);
    expect(versions.filter((v) => v === '20270205000000')).toHaveLength(1);
    expect(versions.indexOf('20270205000000')).toBe(
      versions.indexOf('20270204000000') + 1,
    );
  });

  it('revokes anon EXECUTE on both functions and never grants it back', () => {
    for (const fn of [
      'public.set_user_business_access(TEXT, UUID[], TEXT, BOOLEAN)',
      'public.diagnose_user_login(TEXT)',
    ]) {
      expect(CODE).toContain(`REVOKE EXECUTE ON FUNCTION ${fn}`);
    }
    // REVOKE ... FROM anon must appear for each; a bare FROM PUBLIC is not enough.
    expect(CODE).toMatch(
      /REVOKE EXECUTE ON FUNCTION public\.set_user_business_access\(TEXT, UUID\[\], TEXT, BOOLEAN\)\s*\n?\s*FROM anon/i,
    );
    expect(CODE).toMatch(
      /REVOKE EXECUTE ON FUNCTION public\.diagnose_user_login\(TEXT\)\s*\n?\s*FROM anon/i,
    );
    // No GRANT to anon, ever. service_role grants are expected and allowed.
    expect(CODE).not.toMatch(/GRANT\s+EXECUTE[^;]*\bTO\b[^;]*\banon\b/i);
    expect(CODE).not.toMatch(/GRANT\s+EXECUTE[^;]*\bTO\s+PUBLIC\b/i);
  });

  it('keeps service_role able to execute both functions', () => {
    expect(CODE).toMatch(
      /GRANT\s+EXECUTE ON FUNCTION public\.set_user_business_access\(TEXT, UUID\[\], TEXT, BOOLEAN\)\s*\n?\s*TO service_role/i,
    );
    expect(CODE).toMatch(
      /GRANT\s+EXECUTE ON FUNCTION public\.diagnose_user_login\(TEXT\)\s*\n?\s*TO service_role/i,
    );
  });

  it('guards the bodies on session_user, never on current_user', () => {
    // current_user inside SECURITY DEFINER is the function owner (postgres),
    // so a current_user check is a no-op that always passes. This assertion
    // exists because the first draft of this migration made exactly that
    // mistake and the database test caught it.
    const codeLines = CODE.split('\n').filter((l) => !l.trimStart().startsWith('--'));
    const body = codeLines.join('\n');
    expect(body).toMatch(/IF session_user <> 'postgres'/);
    expect(body).not.toMatch(/current_user/);
    // 20270205000000 is pinned to its AS-APPLIED bytes by the manifest, and
    // those bytes guard on auth.role(), not on the GUC directly. Asserting the
    // GUC here would describe a file state that never ran: an earlier version of
    // this assertion did exactly that, and only passed because the file had been
    // edited in place -- the failure mode this work exists to close.
    //
    // The role resolution is still single-source here on purpose. Production now
    // carries the three-way coalesce (GUC, claims JSON, auth.jwt()), delivered by
    // 20270207000001; that is where the richer form belongs, and asserting it
    // against THIS file is what created the conflict that broke main.
    expect(body).toMatch(/auth\.role\(\)/);
    expect(body).not.toMatch(/auth\.jwt\(\)/);
    expect(body).toMatch(/public\.is_platform_admin\(auth\.uid\(\)\)/);
    // Both functions carry the guard.
    expect((body.match(/IF session_user <> 'postgres'/g) || [])).toHaveLength(2);
    // And it is the first statement, before any argument validation.
    const setIdx = body.indexOf('set_user_business_access is restricted');
    const validationIdx = body.indexOf('p_business_ids must contain at least one business id');
    expect(setIdx).toBeGreaterThan(-1);
    expect(validationIdx).toBeGreaterThan(setIdx);
  });

  it('recreates both functions as SECURITY DEFINER with a pinned search_path', () => {
    expect((CODE.match(/SECURITY DEFINER/g) || []).length).toBe(2);
    expect((CODE.match(/SET search_path TO 'public'/g) || []).length).toBe(2);
    expect(CODE).toContain('CREATE OR REPLACE FUNCTION public.set_user_business_access(');
    expect(CODE).toContain('CREATE OR REPLACE FUNCTION public.diagnose_user_login(');
  });

  it('carries a post-check that fails if anon can still execute', () => {
    expect(CODE).toMatch(/has_function_privilege\('anon', v_fn, 'EXECUTE'\)/);
    expect(CODE).toMatch(/has_function_privilege\('service_role', v_fn, 'EXECUTE'\)/);
    expect(CODE).toMatch(/RAISE EXCEPTION/);
  });

  it('rides along the latent anon revoke on the two untouched views only', () => {
    expect(CODE).toContain("ARRAY['v_ar_ageing', 'v_trial_balance']");
    // The scope boundary from the previous PR must not be re-widened here.
    for (const other of ['v_asset_register', 'v_reorder_alerts', 'business_members']) {
      expect(CODE).not.toContain(other);
    }
  });

  it('documents the rollback and does not silently widen to other functions', () => {
    expect(SQL).toContain('ROLLBACK');
    // Only the two incident functions are touched, never the eight _ledgr_*
    // internals or the trigger-only helpers: those are PUBLIC-reachable, so a
    // REVOKE ... FROM anon alone would be theatre.
    expect(CODE).not.toContain('_ledgr_');
    expect(CODE).not.toContain('handle_new_user');
    expect(CODE).not.toContain('seed_new_business');
  });
});
