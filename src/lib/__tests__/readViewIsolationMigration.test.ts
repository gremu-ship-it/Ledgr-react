import { describe, expect, it } from 'vitest';
import { readFileSync, readdirSync } from 'node:fs';

const PATH = 'supabase/migrations/20270204000000_read_view_isolation.sql';
const SQL = readFileSync(PATH, 'utf8');

/**
 * Static contract for the read-view isolation migration.
 *
 * The behaviour these statements claim (logged-out refusal, own-organisation
 * rows only, branch scope, and the manufacturing policies still gating writes
 * while login / POS / quick sale keep working) is proved against a real
 * PostgreSQL 17 in tests/database/read_view_isolation.test.js, whose result is
 * gated by tests/release/legacy-database-ports.test.ts. This file only pins the
 * shape so a later edit cannot quietly widen or narrow it.
 *
 * `--` line comments are stripped before the negative assertions so prose that
 * NAMES something is never mistaken for SQL that DOES it.
 */
const CODE = SQL.split('\n')
  .filter((line) => !line.trimStart().startsWith('--'))
  .join('\n');

describe('read-view isolation migration contract (20270204000000)', () => {
  it('is uniquely versioned and sorts after the current production head', () => {
    const versions = readdirSync('supabase/migrations')
      .filter((f) => f.endsWith('.sql'))
      .sort()
      .map((f) => f.split('_')[0]);
    expect(versions.filter((v) => v === '20270204000000')).toHaveLength(1);
    expect(versions.indexOf('20270204000000')).toBe(
      versions.indexOf('20270203000000') + 1,
    );
  });

  it('names all three views and revokes anon + PUBLIC', () => {
    for (const view of ['business_members', 'v_asset_register', 'v_reorder_alerts']) {
      expect(SQL).toContain(`'${view}'`);
    }
    expect(CODE).toMatch(
      /EXECUTE format\('REVOKE ALL ON TABLE public\.%I FROM anon, PUBLIC', v\)/,
    );
  });

  it('removes only the write privileges from authenticated on business_members', () => {
    expect(CODE).toMatch(
      /REVOKE INSERT, UPDATE, DELETE, TRUNCATE ON TABLE public\.business_members FROM authenticated/,
    );
    // SELECT is never revoked from authenticated: the signed-in app reads the
    // view and every manufacturing policy reads it too.
    expect(CODE).not.toMatch(/REVOKE[^;]*FROM authenticated, anon/);
    expect(CODE).not.toMatch(/REVOKE ALL ON TABLE public\.business_members FROM authenticated/);
    // The post-check must not assume the hosted SELECT grant exists: a fresh
    // local database grants authenticated nothing on this view at all.
    expect(CODE).toContain('v_had_select := has_table_privilege');
    expect(CODE).not.toMatch(/IF NOT has_table_privilege\('authenticated', 'public\.business_members', 'SELECT'\)/);
  });

  it('sets security_invoker on all three views and leaves the other views alone', () => {
    expect(CODE).toMatch(/EXECUTE format\('ALTER VIEW public\.%I SET \(security_invoker = true\)', v\)/);
    // Explicitly out of scope for this migration (next PR).
    for (const untouched of ['v_ar_ageing', 'v_trial_balance']) {
      expect(CODE).not.toContain(untouched);
    }
    expect(CODE).not.toMatch(/GRANT /);
  });

  it('does nothing when a view is absent', () => {
    const guards = CODE.match(/to_regclass\(format\('public\.%I', v\)\) IS NULL/g) ?? [];
    expect(guards.length).toBeGreaterThanOrEqual(2);
    expect(CODE).toContain("to_regclass('public.business_members') IS NULL");
  });

  it('carries a rollback block that restores what was measured, not more', () => {
    expect(SQL).toMatch(/-- ROLLBACK/);
    expect(SQL).toContain('ALTER VIEW public.business_members   RESET (security_invoker);');
    // The rollback must not hand back the write privileges this migration removes.
    const rollback = SQL.slice(SQL.indexOf('-- ROLLBACK'));
    expect(rollback).not.toMatch(/GRANT[^;]*INSERT[^;]*ON TABLE public\.business_members/);
  });
});
