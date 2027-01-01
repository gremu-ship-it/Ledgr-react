/**
 * Controlled launcher for selected historical standalone database scripts.
 *
 * It deliberately does not retrofit a release verdict onto legacy assertions.
 * The launcher gives one script at a time an owned local directory and an
 * ephemeral loopback port, and executes CommonJS sources through a transient
 * `.cjs` copy so the repository-wide ESM package setting cannot suppress them
 * before their own setup reaches the database.
 */
import { spawnSync } from 'node:child_process';
import { copyFileSync, existsSync, mkdirSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, join, resolve } from 'node:path';
import { createServer } from 'node:net';
import { randomUUID } from 'node:crypto';
import getEmbeddedPostgresPaths from './embedded-postgres-paths.cjs';
import { assertLocalOnly } from './safety.mjs';
import { isExpectedFailureLegacyDatabaseSource } from './expected-failure-contracts.mjs';

const root = resolve(new URL('../../', import.meta.url).pathname);
const legacyDirectory = join(root, 'tests/database');
const migrationDirectory = join(root, 'supabase/migrations');

// The embedded PostgreSQL package deliberately ships no Supabase-only
// pg_cron/pg_net extensions. Every legacy replay needs these local API stubs
// before migrations can be applied. Keep this in the controlled runner rather
// than relying on an earlier test having leaked files into node_modules.
export const localPlatformExtensionStubs = {
  'pg_cron.control': "comment='local stub'\ndefault_version='1.0'\nrelocatable=true\n",
  'pg_cron--1.0.sql': `create schema if not exists cron;
create sequence if not exists cron.jobid_seq;
create table if not exists cron.job (
  jobid bigint primary key default nextval('cron.jobid_seq'),
  schedule text not null,
  command text not null,
  nodename text default 'localhost',
  nodeport integer default 5432,
  database text default current_database(),
  username text default current_user,
  active boolean default true,
  jobname text
);
create unique index if not exists cron_job_name_user_uniq on cron.job (jobname, username) where jobname is not null;
create or replace function cron.schedule(name text, schedule text, command text) returns bigint language plpgsql as $$
declare v bigint;
begin
  select jobid into v from cron.job where jobname=$1 and username=current_user;
  if v is null then
    insert into cron.job (jobname, schedule, command, username, active) values ($1, $2, $3, current_user, true) returning jobid into v;
  else
    update cron.job set schedule=$2, command=$3 where jobid=v;
  end if;
  return v;
end $$;
create or replace function cron.alter_job(job_id bigint, schedule text default null, command text default null, database text default null, username text default null, active boolean default null) returns void language sql as $$
  update cron.job set schedule=coalesce($2,schedule), command=coalesce($3,command), database=coalesce($4,database), username=coalesce($5,username), active=coalesce($6,active) where jobid=$1
$$;
create or replace function cron.unschedule(job_name text) returns boolean language plpgsql as $$ begin delete from cron.job where jobname=$1 and username=current_user; return found; end $$;
create or replace function cron.unschedule(job_id bigint) returns boolean language plpgsql as $$ begin delete from cron.job where jobid=$1; return found; end $$;
`,
  'pg_net.control': "comment='local stub'\ndefault_version='1.0'\nrelocatable=true\n",
  'pg_net--1.0.sql': `create schema if not exists net;
create type net.http_response as (status integer, message text, body text);
create or replace function net.http_post(url text, headers jsonb default '{}', body jsonb default '{}', timeout_milliseconds integer default 5000) returns net.http_response language sql stable as $$ select null::integer, null::text, null::text $$;
`,
};

export function hydrateLocalPlatformExtensionStubs(
  extensionDirectory = getEmbeddedPostgresPaths().extensionDirectory,
) {
  mkdirSync(extensionDirectory, { recursive: true });
  for (const [name, contents] of Object.entries(localPlatformExtensionStubs)) {
    const path = join(extensionDirectory, name);
    // Never replace a real packaged extension; only fill the known local gap.
    if (!existsSync(path)) writeFileSync(path, contents);
  }
}

function port() {
  return new Promise((resolvePort, reject) => {
    const server = createServer();
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const selected = server.address().port;
      server.close((error) => error ? reject(error) : resolvePort(selected));
    });
  });
}

function safeName(name) {
  if (!/^[a-z0-9_]+\.test\.js$/i.test(name)) throw new Error('Invalid historical database test name.');
  const source = join(legacyDirectory, name);
  if (!existsSync(source)) throw new Error('Historical database test not found.');
  return source;
}

/**
 * @param {string} name basename in tests/database
 * @param {{ timeout?: number }} options
 */
export function isCommonJsSource(source) {
  // ESM suites may use createRequire() for a dependency while still relying on
  // static imports and import.meta.url. A require() token alone is not enough
  // to classify them as CommonJS: copying one to .cjs makes Node reject import.
  const hasStaticEsmSyntax = /^\s*(?:import\s+(?!\()|export\s+)/m.test(source);
  return !hasStaticEsmSyntax && /\brequire\s*\(/.test(source);
}

export async function runLegacyDatabaseScript(name, { timeout = 600_000 } = {}) {
  assertLocalOnly();
  const source = safeName(name);
  const owner = randomUUID();
  const directory = mkdtempSync(join(tmpdir(), 'ledgr-r13-legacy-'));
  const marker = join(directory, '.r13-owner');
  // Only CommonJS sources need a transient .cjs copy: the repository package
  // is ESM, while their historical `require` calls must still resolve this
  // checkout's dependencies. ESM sources run in place so `import.meta.url`
  // continues to resolve their sibling assets correctly.
  const runnerDirectory = join(root, '.cache', 'r13', 'legacy-cjs');
  const isCommonJs = isCommonJsSource(readFileSync(source, 'utf8'));
  let runner = source;
  if (isCommonJs) {
    mkdirSync(runnerDirectory, { recursive: true, mode: 0o700 });
    runner = join(runnerDirectory, `ledgr-r13-${owner}-${basename(name, '.js')}.cjs`);
    copyFileSync(source, runner);
  }
  const dataDirectory = join(directory, 'data');
  writeFileSync(marker, owner, { mode: 0o600 });
  const ports = new Set();
  while (ports.size < 3) ports.add(await port());
  const [selectedPort, secondaryPort, tertiaryPort] = [...ports];
  const extensionDirectory = getEmbeddedPostgresPaths().extensionDirectory;
  const extensionNames = ['pg_cron.control', 'pg_cron--1.0.sql', 'pg_net.control', 'pg_net--1.0.sql'];
  const extensionSnapshot = extensionNames.map((name) => {
    const path = join(extensionDirectory, name);
    return { name, existed: existsSync(path), contents: existsSync(path) ? readFileSync(path) : null };
  });
  hydrateLocalPlatformExtensionStubs(extensionDirectory);
  const env = {
    PATH: process.env.PATH,
    HOME: process.env.HOME,
    TMPDIR: process.env.TMPDIR,
    LEDGR_TEST_ENV: 'local',
    LEDGR_REPO_ROOT: root,
    LEDGR_EMBEDDED_POSTGRES_PATHS: join(root, 'tests/release/embedded-postgres-paths.cjs'),
    LEDGR_LEGACY_PORT: String(selectedPort),
    LEDGR_LEGACY_PORT_SECOND: String(secondaryPort),
    LEDGR_LEGACY_PORT_THIRD: String(tertiaryPort),
    LEDGR_LEGACY_DATA_DIR: dataDirectory,
    LEDGR_MIGRATIONS_DIR: migrationDirectory,
    // Absolute path to the test-only platform shim. Historical CommonJS suites
    // are copied to a transient .cjs outside tests/database, so a relative
    // require would not resolve; an absolute path always does, from ESM too.
    LEDGR_PLATFORM_SHIM: join(root, 'tests/release/legacy-platform-shim.cjs'),
    LEDGR_MIGRATION_REPLAY_HOOK: join(root, 'tests/release/migration-replay-compatibility.cjs'),
    // Absolute path to the ONE production-shape definition. CommonJS suites are
    // copied to a transient .cjs outside tests/database, so a relative require
    // would resolve from the wrong place; the same reason as the shim above.
    LEDGR_LIVE_SHAPE_MODULE: join(root, 'tests/support/production-shape.cjs'),
    // The production column shape (uuid where the repository has text). This is
    // the ONE variable a port needs forwarded, because a suite cannot set it for
    // itself: the replay changes column types before the first unreleased
    // migration, and a suite that applied it late would test neither shape
    // honestly. Absent means the default (repository) shape.
    // The shape is default-on, so the ONE thing that must be forwarded is the
    // exception. LEDGR_R13_LIVE_UUID_SHAPE is still forwarded for the historical
    // command ports that gate their own SQL on it.
    ...(process.env.LEDGR_R13_REPO_SHAPE === '1' ? { LEDGR_R13_REPO_SHAPE: '1' } : {}),
    ...(process.env.LEDGR_CWBD_REPO_BODY === '1' ? { LEDGR_CWBD_REPO_BODY: '1' } : {}),
    ...(process.env.LEDGR_R13_LIVE_UUID_SHAPE === '1'
      ? { LEDGR_R13_LIVE_UUID_SHAPE: '1' }
      : {}),
  };
  try {
    const result = spawnSync(process.execPath, [runner], {
      cwd: root,
      env,
      encoding: 'utf8',
      timeout,
      maxBuffer: 4 * 1024 * 1024,
    });
    return {
      name,
      exitCode: result.status,
      signal: result.signal,
      timedOut: Boolean(result.error?.code === 'ETIMEDOUT'),
      // Caller deliberately consumes only status/controlled summary assertions,
      // never raw framework output as release evidence.
      stdout: result.stdout ?? '',
      stderr: result.stderr ?? '',
    };
  } finally {
    // A historical script may leave a child postgres process behind on error.
    // Its data directory is unique/owned; ask pg_ctl to stop it before cleanup.
    const pgCtl = getEmbeddedPostgresPaths().pgCtl;
    if (existsSync(join(dataDirectory, 'postmaster.pid')) && existsSync(pgCtl)) {
      spawnSync(pgCtl, ['-D', dataDirectory, '-m', 'immediate', 'stop'], { cwd: root, stdio: 'ignore', timeout: 15_000 });
    }
    if (existsSync(marker) && readFileSync(marker, 'utf8').trim() === owner) {
      rmSync(directory, { recursive: true, force: true });
    }
    if (isCommonJs) rmSync(runner, { force: true });
    for (const snapshot of extensionSnapshot) {
      const path = join(extensionDirectory, snapshot.name);
      if (snapshot.existed) writeFileSync(path, snapshot.contents);
      else rmSync(path, { force: true });
    }
  }
}

/**
 * Ordinary release evidence excludes sources owned by the red-for-right-reason
 * contract job. Those sources are still run locally by that job; they cannot
 * disappear from CI merely because they are not counted as BLOCKED evidence.
 */
export const legacyDatabaseScripts = ({ includeExpectedFailureContracts = false } = {}) => readdirSync(legacyDirectory)
  .filter((name) => name.endsWith('.test.js'))
  .filter((name) => includeExpectedFailureContracts || !isExpectedFailureLegacyDatabaseSource(name))
  .sort();

/**
 * CLI: `node tests/release/legacy-database-runner.mjs <name.test.js>`.
 *
 * Exists so CI can execute one port in a second profile through the same
 * controlled launcher, rather than a second copy of its bootstrap. Exit code is
 * the port's: 0 only when every assertion passed.
 */
if (process.argv[1] && resolve(process.argv[1]) === resolve(new URL(import.meta.url).pathname)) {
  const [, , name] = process.argv;
  if (!name) {
    console.error('usage: legacy-database-runner.mjs <name.test.js>');
    process.exit(2);
  }
  const result = await runLegacyDatabaseScript(name);
  if (result.stdout) process.stdout.write(result.stdout);
  if (result.stderr) process.stderr.write(result.stderr);
  process.exit(result.exitCode === 0 ? 0 : 1);
}
