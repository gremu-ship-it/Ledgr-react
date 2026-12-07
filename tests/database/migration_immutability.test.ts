/*
 * Applied-migration immutability is a repository invariant, not an environment
 * behaviour: it needs no PostgreSQL and must fail fast on every run rather than
 * only inside a 252-migration replay.
 *
 * The manifest is supabase/migrations.manifest.json. The reasoning, and the
 * incident that motivated it, live in tests/database/migration-manifest.ts.
 */
import { readdirSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { runImmutableMigrationManifest } from './migration-manifest';

const MIGRATIONS = join(process.cwd(), 'supabase', 'migrations');

describe('applied migrations are immutable', () => {
  it('every migration at or below production head matches the manifest', () => {
    const result = runImmutableMigrationManifest({
      listFiles: () => readdirSync(MIGRATIONS),
    });
    expect(result.failures, `\n${result.failures.join('\n')}\n`).toEqual([]);
    expect(result.checked).toBeGreaterThan(200);
  });
});
