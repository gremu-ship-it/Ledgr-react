import { describe, expect, it } from 'vitest';
import { readFileSync, readdirSync } from 'node:fs';

/**
 * Invariant for NEW migrations: nothing shipped from here on may grant EXECUTE
 * to anon, and nothing may assume the platform's default privilege still hands
 * EXECUTE to PUBLIC.
 *
 * This is a static check over the migration corpus, not a database check — the
 * database side (anon really cannot execute anything) is proved in
 * tests/database/anon_execute_sweep.test.js. This one catches the mistake at
 * review time, which is when it is cheap.
 *
 * Scope: every migration with a version >= 20270206000000 (the sweep). Earlier
 * files are historical and are deliberately not rewritten. 20270205000000 is
 * included because it is the incident migration and must never regress.
 */
const SWEEP_FROM = '20270206000000';
const ALSO_CHECKED = ['20270205000000', '20270204000000'];

const files = readdirSync('supabase/migrations')
  .filter((f) => f.endsWith('.sql'))
  .sort();

const versionOf = (f: string) => f.split('_')[0];

/**
 * SQL only, upper-cased for matching: `--` line comments AND single-quoted
 * string literals are stripped. Without the literal stripping, an error message
 * like 'post-check FAILED: anon can still execute' reads as a GRANT to anon —
 * that exact false positive fired on the first run of this test.
 */
function sqlOf(file: string): string {
  return readFileSync(`supabase/migrations/${file}`, 'utf8')
    .split('\n')
    .filter((l) => !l.trimStart().startsWith('--'))
    .join('\n')
    .replace(/'(?:[^']|'')*'/g, "''")
    .toUpperCase();
}

const inScope = files.filter(
  (f) => versionOf(f) >= SWEEP_FROM || ALSO_CHECKED.includes(versionOf(f)),
);

describe('new migrations cannot re-grant anon or PUBLIC (§invariant)', () => {
  it('has migrations in scope to check', () => {
    expect(inScope.length).toBeGreaterThan(0);
    expect(files.some((f) => versionOf(f) === SWEEP_FROM)).toBe(true);
  });

  it.each(inScope)('%s never grants EXECUTE to anon, except via the declared allowlist', (file) => {
    const raw = readFileSync(`supabase/migrations/${file}`, 'utf8');
    // The sweep names its allowlist in one place as a text[] of signatures and
    // grants anon from that array. That is the only permitted anon grant, so a
    // file that grants anon directly is a failure unless it is the sweep and
    // the grant is the allowlist loop.
    const declaresAllowlist = raw.includes('_anon_sweep_allowlist')
      && raw.includes("GRANT EXECUTE ON FUNCTION public.%I(%s) TO anon");
    const sql = sqlOf(file);
    if (declaresAllowlist) {
      expect(sql).not.toMatch(/GRANT\s+EXECUTE[^;]*\bTO\b[^;]*\bANON\b(?!...)/);
      // still no ALL-grant to anon, and no default-privilege grant
      expect(sql).not.toMatch(/GRANT\s+ALL[^;]*\bTO\b[^;]*\bANON\b/);
      return;
    }
    // GRANT EXECUTE ... TO anon — but a REVOKE line naming anon is fine, so the
    // patterns are anchored on GRANT.
    expect(sql).not.toMatch(/GRANT\s+EXECUTE[^;]*\bTO\b[^;]*\bANON\b/);
    expect(sql).not.toMatch(/GRANT\s+ALL[^;]*\bTO\b[^;]*\bANON\b/);
    expect(sql).not.toMatch(/GRANT\s+EXECUTE[^;]*\bTO\s+PUBLIC\b/);
    expect(sql).not.toMatch(/GRANT\s+ALL[^;]*\bTO\s+PUBLIC\b/);
  });

  it.each(inScope)('%s never re-grants default function EXECUTE to anon', (file) => {
    const sql = sqlOf(file);
    expect(sql).not.toMatch(
      /ALTER\s+DEFAULT\s+PRIVILEGES[^;]*GRANT\s+EXECUTE\s+ON\s+FUNCTIONS[^;]*\bANON\b/,
    );
    expect(sql).not.toMatch(
      /ALTER\s+DEFAULT\s+PRIVILEGES[^;]*GRANT\s+EXECUTE\s+ON\s+FUNCTIONS[^;]*\bPUBLIC\b/,
    );
  });

  it('declares the allowlist as data and never as an implicit name match', () => {
    const raw = readFileSync(
      `supabase/migrations/${SWEEP_FROM}_revoke_anon_execute_all_functions.sql`,
      'utf8',
    );
    expect(raw).toContain('_anon_sweep_allowlist');
    // signature-matched, so an overload added later is not silently allowlisted
    expect(raw).toContain('to_regprocedure');
    // The extracted window is the function body only (from its CREATE to its
    // COMMENT), so header prose describing what is NOT allowlisted does not
    // register as an allowlist entry.
    const allow = raw.slice(raw.indexOf('CREATE OR REPLACE FUNCTION public._anon_sweep_allowlist()'),
                            raw.indexOf('COMMENT ON FUNCTION public._anon_sweep_allowlist'));
    expect(allow).not.toMatch(/create_business_with_owner|seed_new_business|run_ai_anomaly_scan/);
    // The allowlist is DERIVED from the catalog, not a list of names in prose:
    // it must read pg_policy and must not contain a hand-written signature
    // array. A transcribed list is how the earlier version shipped six
    // functions that no anon-applicable policy reaches.
    expect(allow).toContain('pg_policy');
    expect(allow).toContain("p.polcmd IN ('r', '*')");
    // No hand-written signature literals. (The regex skips the function's own
    // CREATE line, which necessarily contains 'public._anon_sweep_allowlist('.)
    expect(allow.split('\n').filter(l => !l.includes('CREATE OR REPLACE FUNCTION')).join('\n'))
      .not.toMatch(/'public\.[a-z_]+\(/);
    // ...and the sweep only ever removes privilege.
    expect(raw).toMatch(/v_allow := \(NOT r\.is_trigger\)\s*\n\s*AND r\.anon_had/);
  });

  it('the sweep migration closes anon for both direct grants and PUBLIC', () => {
    const file = `${SWEEP_FROM}_revoke_anon_execute_all_functions.sql`;
    // The revokes are built with format() inside a DO loop, so they live inside
    // string literals — asserted on the raw text, deliberately. The stripped
    // form is asserted for the non-dynamic statements below.
    const raw = readFileSync(`supabase/migrations/${file}`, 'utf8');
    // PUBLIC and anon are revoked separately: PUBLIC first, then the snapshot
    // restore of the six non-anon roles, then anon. Revoking them together
    // dropped PUBLIC before the restore could see who had depended on it.
    expect(raw).toContain("REVOKE EXECUTE ON FUNCTION public.%I(%s) FROM PUBLIC");
    expect(raw).toContain("REVOKE EXECUTE ON FUNCTION public.%I(%s) FROM anon");
    // The restore must be driven off pg_roles, not a fixed list. A hand-written
    // list of six restored only half of the twelve non-superuser roles that
    // reach these functions through PUBLIC alone (measured on production:
    // pgbouncer, supabase_admin, supabase_etl_admin, supabase_functions_admin,
    // supabase_privileged_role, supabase_realtime_admin,
    // supabase_replication_admin and cli_login_postgres were missed).
    expect(raw).toMatch(/CROSS JOIN pg_roles r/);
    expect(raw).toContain('_anon_sweep_role_grants');
    expect(raw).toMatch(/FOR g IN\s*\n\s*SELECT rg\.rolname/);
    // ...and no role name may be granted by hand in the loop body.
    const sweep = raw.slice(raw.indexOf('DO $sweep$'), raw.indexOf('$sweep$;'));
    expect(sweep).not.toMatch(/TO (supabase_auth_admin|supabase_storage_admin|authenticator|dashboard_user|pgbouncer)\b/);
    // The pre-sweep grants must survive the migration, or there is no rollback.
    expect(raw).toContain('ledgr_private.function_execute_rollback');
    // trigger functions additionally lose authenticated
    expect(raw).toContain("REVOKE EXECUTE ON FUNCTION public.%I(%s) FROM authenticated");
    const sql = sqlOf(file);
    expect(sql).toContain('REVOKE EXECUTE ON FUNCTION');
    // Default privileges for postgres only, as decided.
    expect(sql).toMatch(/ALTER DEFAULT PRIVILEGES FOR ROLE POSTGRES IN SCHEMA PUBLIC/);
    // ...and it says why supabase_admin is out of scope.
    expect(raw.toLowerCase()).toContain('supabase_admin');
  });

  it('no migration in scope makes a function anon-executable via ALTER FUNCTION', () => {
    for (const file of inScope) {
      const sql = sqlOf(file);
      expect(sql, file).not.toMatch(/ALTER\s+FUNCTION[^;]*\bOWNER\s+TO\s+ANON\b/);
    }
  });
});
