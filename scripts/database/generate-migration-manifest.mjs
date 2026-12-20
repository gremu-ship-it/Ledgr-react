#!/usr/bin/env node
/**
 * Regenerate supabase/migrations.manifest.json from the migration files in this
 * checkout. The production head and migration count must come from a read-only
 * query of supabase_migrations.schema_migrations; this script never connects to
 * a database and never edits migration SQL.
 *
 * Example:
 *   npm run database:migration-manifest:generate -- \
 *     --production-head 20270321000000 --expected-count 297 --source-ref main
 */
import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const repoRoot = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const migrationsDirectory = join(repoRoot, 'supabase', 'migrations');
const manifestPath = join(repoRoot, 'supabase', 'migrations.manifest.json');
const HEAD_PATTERN = /^\d{14}$/;
const MIGRATION_FILE_PATTERN = /^(\d{8}|\d{14})_.+\.sql$/;

const manifestComment = [
  "Hash manifest of every migration at or below production's recorded head",
  '(supabase_migrations.schema_migrations max(version)).',
  '',
  'A migration that has already been applied must never change: editing the',
  'file does not re-run it, so the file silently stops describing the database',
  '-- and drift tests that read the file start asserting a fiction.',
  '',
  "Regenerate ONLY when production's head advances because a NEW migration was",
  'applied. If this test fails without a new head, something was edited that',
  'should have been a new migration instead. See',
  'tests/database/migration_immutability.test.ts.',
];

function usage() {
  return [
    'Usage: npm run database:migration-manifest:generate -- --production-head <14-digit-version> --expected-count <count> [--source-ref <git-ref>]',
    '',
    'Read-only Supabase SQL (run in SQL Editor first):',
    '  SELECT max(version)::text AS production_head, count(*)::int AS migration_count',
    '  FROM supabase_migrations.schema_migrations;',
    '',
    'The script hashes every local migration at or below production_head and',
    'refuses to write unless its count matches migration_count.',
  ].join('\n');
}

function parseArgs(argv) {
  const options = { sourceRef: 'HEAD', help: false };
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index];
    if (arg === '--help' || arg === '-h') {
      options.help = true;
      continue;
    }
    if (!['--production-head', '--expected-count', '--source-ref'].includes(arg)) {
      throw new Error(`Unknown option: ${arg}`);
    }
    const value = argv[index + 1];
    if (!value || value.startsWith('--')) {
      throw new Error(`Missing value for ${arg}`);
    }
    const key = {
      '--production-head': 'productionHead',
      '--expected-count': 'expectedCount',
      '--source-ref': 'sourceRef',
    }[arg];
    options[key] = value;
    index += 1;
  }
  return options;
}

function gitRevision(ref) {
  return execFileSync('git', ['rev-parse', '--short=7', ref], {
    cwd: repoRoot,
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
  }).trim();
}

function assertMigrationTreeMatchesSourceRef(ref) {
  const trackedChanges = execFileSync('git', ['diff', '--name-only', ref, '--', 'supabase/migrations'], {
    cwd: repoRoot,
    encoding: 'utf8',
  }).trim();
  const worktreeChanges = execFileSync('git', [
    'status', '--porcelain', '--untracked-files=all', '--', 'supabase/migrations',
  ], {
    cwd: repoRoot,
    encoding: 'utf8',
  }).trim();
  if (trackedChanges || worktreeChanges) {
    throw new Error(
      `supabase/migrations differs from source ref ${ref}; commit or clean the migration tree, `
      + 'or select a ref that matches the files being hashed.',
    );
  }
}

function generate(options) {
  const { productionHead, expectedCount, sourceRef } = options;
  if (!HEAD_PATTERN.test(productionHead ?? '')) {
    throw new Error('--production-head must be a 14-digit migration version from production.');
  }
  if (!/^\d+$/.test(expectedCount ?? '')) {
    throw new Error('--expected-count must be the migration_count returned by the read-only production query.');
  }
  if (!sourceRef) {
    throw new Error('--source-ref must name the Git ref whose migration files are being recorded.');
  }
  const revision = gitRevision(sourceRef);
  assertMigrationTreeMatchesSourceRef(sourceRef);

  const sqlFiles = readdirSync(migrationsDirectory)
    .filter((file) => file.endsWith('.sql'))
    .sort();
  const malformed = sqlFiles.filter((file) => !MIGRATION_FILE_PATTERN.test(file));
  if (malformed.length) {
    throw new Error(`Migration files with an unsupported name: ${malformed.join(', ')}`);
  }

  const byVersion = new Map();
  for (const file of sqlFiles) {
    const version = MIGRATION_FILE_PATTERN.exec(file)[1];
    const previous = byVersion.get(version) ?? [];
    previous.push(file);
    byVersion.set(version, previous);
  }
  const duplicates = [...byVersion.entries()]
    .filter(([, files]) => files.length > 1)
    .map(([version, files]) => `${version}: ${files.join(', ')}`);
  if (duplicates.length) {
    throw new Error(`Duplicate migration version(s) cannot be recorded: ${duplicates.join('; ')}`);
  }

  const migrations = sqlFiles
    .filter((file) => MIGRATION_FILE_PATTERN.exec(file)[1] <= productionHead)
    .map((file) => ({
      file,
      sha256: createHash('sha256').update(readFileSync(join(migrationsDirectory, file))).digest('hex'),
    }));
  const expected = Number(expectedCount);
  if (migrations.length !== expected) {
    throw new Error(
      `Local migration count at or below production head ${productionHead} is ${migrations.length}, `
      + `but production reports ${expected}. Refusing to write the manifest.`,
    );
  }

  return {
    comment: manifestComment,
    productionHead,
    generatedFrom: `${sourceRef} @ ${revision} (production head ${productionHead}, recorded from supabase_migrations.schema_migrations)`,
    migrations,
  };
}

try {
  const options = parseArgs(process.argv.slice(2));
  if (options.help) {
    console.log(usage());
  } else {
    const manifest = generate(options);
    writeFileSync(manifestPath, `${JSON.stringify(manifest, null, 2)}\n`);
    console.log(
      `generate-migration-manifest: wrote ${manifestPath} `
      + `(productionHead=${manifest.productionHead}, migrations=${manifest.migrations.length}, generatedFrom=${manifest.generatedFrom})`,
    );
  }
} catch (error) {
  console.error(`generate-migration-manifest: ${error.message}`);
  process.exitCode = 1;
}
