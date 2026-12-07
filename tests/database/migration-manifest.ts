/**
 * Applied-migration immutability check, shared by the standalone script and the
 * vitest suite.
 *
 * A migration at or below production's recorded head has already been applied.
 * Editing it does not re-run it: the file changes and the database does not.
 * The file then describes a state that never existed, and every test that reads
 * the file (drift checks, body-hash comparisons, grant inventories) starts
 * asserting a fiction rather than the truth.
 *
 * This has already happened in this repository. 20270205000000 shipped WITHOUT
 * its caller guard in #405 and gained one in #406. Production and staging both
 * recorded it as applied and both kept the unguarded body, so neither
 * environment can tell you which version is which.
 *
 * The manifest pins sha256 per file and is regenerated only when production's
 * head advances because a NEW migration was applied.
 */
import { createHash } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

const HEAD_PATTERN = /^\d{14}$/;
const SHA256_PATTERN = /^[0-9a-f]{64}$/;

export type ManifestEntry = { file: string; sha256: string };
export type Manifest = {
  productionHead: string;
  migrations: ManifestEntry[];
};

export type ManifestResult = {
  checked: number;
  failures: string[];
};

const root = process.env.LEDGR_REPO_ROOT || process.cwd();

export function runImmutableMigrationManifest(options: {
  manifestPath?: string;
  migrationsDirectory?: string;
  /** Directory listing of the migrations folder; enables the unlisted-file check. */
  listFiles?: () => string[];
} = {}): ManifestResult {
  const manifestPath = options.manifestPath
    ?? process.env.LEDGR_MIGRATION_MANIFEST
    ?? join(root, 'supabase', 'migrations.manifest.json');
  const migrationsDirectory = options.migrationsDirectory
    ?? process.env.LEDGR_MIGRATIONS_DIR
    ?? join(root, 'supabase', 'migrations');

  const failures: string[] = [];
  const manifest = JSON.parse(readFileSync(manifestPath, 'utf8')) as Manifest;
  const head = String(manifest.productionHead ?? '');
  const entries = manifest.migrations ?? [];

  if (!HEAD_PATTERN.test(head)) {
    failures.push(`productionHead is not a 14-digit version: ${head}`);
  }
  if (entries.length === 0) {
    failures.push('manifest has no entries');
  }

  const malformed = entries.filter((entry) => !SHA256_PATTERN.test(entry.sha256 ?? ''));
  if (malformed.length) {
    failures.push(`manifest entries with a malformed sha256: ${malformed.map((e) => e.file).join(', ')}`);
  }

  const missing = entries.filter((entry) => !existsSync(join(migrationsDirectory, entry.file)));
  if (missing.length) {
    failures.push(
      `applied migration files were removed or renamed: ${missing.map((e) => e.file).join(', ')}. `
      + 'Removing a migration from the tree does not un-apply it.',
    );
  }

  // The core invariant.
  const changed: string[] = [];
  for (const entry of entries) {
    const file = join(migrationsDirectory, entry.file);
    if (!existsSync(file)) continue;
    const actual = createHash('sha256').update(readFileSync(file)).digest('hex');
    if (actual !== entry.sha256) {
      changed.push(`${entry.file} (pinned ${entry.sha256.slice(0, 12)}, actual ${actual.slice(0, 12)})`);
    }
  }
  if (changed.length) {
    failures.push(
      `${changed.length} applied migration(s) edited after being applied: ${changed.join('; ')}. `
      + 'A fix to an applied migration must be a NEW migration.',
    );
  }

  // An unlisted file at or below the head is a migration added below history
  // rather than above it, which production has already passed by.
  if (options.listFiles) {
    const unlisted = unlistedAppliedMigrations(options.listFiles(), manifest);
    if (unlisted.length) {
      failures.push(
        `migration(s) dated at or below production head ${head} are missing from the manifest: `
        + `${unlisted.join(', ')}. New migrations must sort ABOVE the head.`,
      );
    }
  }

  const aboveHead = entries.filter((entry) => entry.file.split('_')[0] > head).map((entry) => entry.file);
  if (aboveHead.length) {
    failures.push(
      `manifest pins migrations above head ${head}: ${aboveHead.join(', ')}. `
      + 'Those are not applied yet and are still free to change.',
    );
  }

  return { checked: entries.length, failures };
}

/**
 * Files present on disk at or below the head but absent from the manifest.
 * Kept separate because it needs a directory listing.
 */
export function unlistedAppliedMigrations(
  files: string[],
  manifest: Manifest,
): string[] {
  const listed = new Set(manifest.migrations.map((entry) => entry.file));
  return files
    .filter((name) => name.endsWith('.sql'))
    .filter((name) => (name.split('_')[0] ?? '') <= manifest.productionHead)
    .filter((name) => !listed.has(name));
}
