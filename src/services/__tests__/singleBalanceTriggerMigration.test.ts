/**
 * Contract for 20261010000000_eagle_nova_manure_balance_repair.sql.
 *
 * The single balance writer lives in 20261009000000_r06_single_stock_balance_writer.sql.
 * This historical one-off repair migration was superseded and reduced to a
 * structural no-op shell. It must remain a no-op and must not install or drop
 * triggers or mutate inventory_balances.
 */
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

const sql = readFileSync(
  path.resolve(
    process.cwd(),
    'supabase/migrations/20261010000000_eagle_nova_manure_balance_repair.sql',
  ),
  'utf8',
);

describe('20261010000000 superseded balance repair shell', () => {
  it('contains only a structural no-op block with no tenant-specific data or DML', () => {
    expect(sql).toMatch(/do\s+\$\$\s+begin\s+null;\s+end\s+\$\$;/i);
    expect(sql).not.toMatch(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i);
    expect(sql).not.toMatch(/\bupdate\s+public\.inventory_balances\b/i);
  });

  it('does not write quantity_available or touch the balance trigger', () => {
    expect(sql).not.toMatch(/quantity_available\s*=/);
    expect(sql).not.toMatch(/drop\s+trigger/i);
    expect(sql).not.toMatch(/create\s+trigger/i);
  });
});
