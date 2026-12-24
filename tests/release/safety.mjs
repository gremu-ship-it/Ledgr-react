import { resolve, dirname, basename } from 'node:path';
import { readFile, rm, realpath } from 'node:fs/promises';

export function assertLocalOnly(env = process.env, args = []) {
  if (args.length || (env.LEDGR_TEST_ENV && env.LEDGR_TEST_ENV !== 'local')) {
    throw new Error('R13 supports local disposable environments only; remote/production execution refused.');
  }
  // Refuse ambient database/Supabase URLs, hosts, and credentials even though
  // run.mjs also starts Vitest with a strict environment allowlist. The local
  // fixture always creates its own ephemeral loopback database and synthetic
  // API values; caller-supplied destinations are never a supported input.
  const externalConfig = new Set([
    'DATABASE_URL', 'R13_DATABASE_URL', 'R13_SUPABASE_URL',
    'PGHOST', 'PGHOSTADDR', 'PGPORT', 'PGDATABASE', 'PGUSER', 'PGPASSWORD', 'PGSERVICE', 'PGSERVICEFILE',
    'POSTGRES_URL', 'POSTGRES_PRISMA_URL', 'POSTGRES_URL_NON_POOLING',
    'SUPABASE_URL', 'SUPABASE_DB_URL', 'SUPABASE_API_URL', 'SUPABASE_ANON_KEY',
    'SUPABASE_SERVICE_ROLE_KEY', 'SUPABASE_ACCESS_TOKEN', 'SUPABASE_DB_PASSWORD', 'SUPABASE_JWT_SECRET',
    'VITE_SUPABASE_URL', 'VITE_SUPABASE_ANON_KEY', 'VITE_SUPABASE_SERVICE_ROLE_KEY',
    'NEXT_PUBLIC_SUPABASE_URL', 'NEXT_PUBLIC_SUPABASE_ANON_KEY',
  ]);
  const syntheticAppConfig = {
    VITE_SUPABASE_URL: 'https://r13.invalid',
    VITE_SUPABASE_ANON_KEY: 'r13-synthetic-public-key',
  };
  for (const name of Object.keys(env)) {
    const key = name.toUpperCase();
    if (!externalConfig.has(key) || !env[name]) continue;
    if (syntheticAppConfig[key] === env[name]) continue;
    throw new Error('External database/Supabase configuration refused (value withheld).');
  }
}

export async function removeOwnedDirectory(directory, parent, nonce) {
  const actual = await realpath(directory);
  if (dirname(actual) !== await realpath(parent) || !basename(actual).startsWith('ledgr-r13-')) {
    throw new Error('Cleanup refused: directory is not an owned R13 child.');
  }
  if (await readFile(resolve(actual, '.r13-owner'), 'utf8') !== nonce) {
    throw new Error('Cleanup refused: ownership marker mismatch.');
  }
  await rm(actual, { recursive: true });
}
