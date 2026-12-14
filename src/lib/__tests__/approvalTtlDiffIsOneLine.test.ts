/**
 * 20270226000000 changes ONE LINE in each minting function.
 *
 * That is a claim about the migration, and claims about migrations decay: the
 * next person to touch either function could restructure the surrounding body
 * while leaving the TTL arithmetic correct, and the migration would then be
 * doing far more than its header says. The blast radius of a security change
 * is something a reviewer has to be able to trust without reading 200 lines.
 *
 * So the claim is asserted rather than documented. For each function, the body
 * this migration installs is compared against the body that is applied
 * (and, on production, running) today. Exactly one line may differ: the line
 * that computed the lifetime.
 *
 * What this does NOT assert: that the two bodies are otherwise semantically
 * equivalent. It asserts the textual property, which is the one the header
 * claims and the one a reviewer relies on.
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

const MIGRATIONS = join(process.cwd(), 'supabase', 'migrations');

/** The body between a function's dollar-quote delimiters, as pg_proc stores it. */
function bodyOf(file: string, fn: string): string[] {
  const text = readFileSync(join(MIGRATIONS, file), 'utf8').replace(/\r/g, '');
  const start = text.indexOf(`create or replace function public.${fn}(`);
  expect(start, `${fn} not found in ${file}`).toBeGreaterThan(-1);
  const lines = text.slice(start).split('\n');
  const open = lines.findIndex((l) => l.trim().startsWith('as $'));
  const close = lines.findIndex((l, i) => i > open && ['$$;', '$fn$;'].includes(l.trim()));
  return lines.slice(open + 1, close);
}

const CASES = [
  {
    fn: 'request_pos_approval',
    // The migration that last defined it, which is what production runs.
    applied: '20270224000000_cwbd_to_production_fifteen_roles.sql',
    // The line the change is allowed to touch.
    ttlFragment: 'minutes',
  },
  {
    fn: 'request_pos_price_override',
    applied: '20261013000000_owner_decisions_price_override_branch_stock.sql',
    ttlFragment: 'minutes',
  },
];

const NEW = '20270226000000_approval_token_cap_thirty_minutes.sql';

describe('20270226000000 changes one line per minting function', () => {
  for (const { fn, applied, ttlFragment } of CASES) {
    it(`${fn}: exactly one line changes, and it is the lifetime`, () => {
      const before = bodyOf(applied, fn);
      const after = bodyOf(NEW, fn);

      expect(after.length, `${fn}: line count must not change`).toBe(before.length);

      const changed: Array<{ index: number; before: string; after: string }> = [];
      for (let i = 0; i < before.length; i++) {
        if (before[i] !== after[i]) changed.push({ index: i, before: before[i], after: after[i] });
      }

      expect(changed, `${fn}: changed lines`).toHaveLength(1);
      const [line] = changed;
      // The one changed line computes the lifetime, on both sides of the edit.
      expect(line.before).toContain(ttlFragment);
      expect(line.after).toContain(ttlFragment);
      // The old ceiling is gone; the policy function is what replaces it.
      expect(line.before).toContain('240');
      expect(line.after).not.toContain('240');
      expect(line.after).toContain('_ledgr_approval_ttl_minutes');
    });
  }

  it('neither body keeps a 240-minute ceiling anywhere', () => {
    for (const { fn } of CASES) {
      const body = bodyOf(NEW, fn).join('\n');
      expect(body).not.toMatch(/least\s*\([^)]*240/);
    }
  });

  it('both bodies consult the shared policy function exactly once', () => {
    for (const { fn } of CASES) {
      const matches = bodyOf(NEW, fn).join('\n').match(/_ledgr_approval_ttl_minutes/g) ?? [];
      expect(matches, fn).toHaveLength(1);
    }
  });
});
