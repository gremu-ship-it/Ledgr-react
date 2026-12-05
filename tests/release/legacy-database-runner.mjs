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
import { assertLocalOnly } from './safety.mjs';

const root = resolve(new URL('../../', import.meta.url).pathname);
const legacyDirectory = join(root, 'tests/database');
const migrationDirectory = join(root, 'supabase/migrations');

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
  const isCommonJs = /\brequire\(/.test(readFileSync(source, 'utf8'));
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
  const extensionDirectory = join(root, 'node_modules/@embedded-postgres/linux-x64/native/share/postgresql/extension');
  const extensionNames = ['pg_cron.control', 'pg_cron--1.0.sql', 'pg_net.control', 'pg_net--1.0.sql'];
  const extensionSnapshot = extensionNames.map((name) => {
    const path = join(extensionDirectory, name);
    return { name, existed: existsSync(path), contents: existsSync(path) ? readFileSync(path) : null };
  });
  const env = {
    PATH: process.env.PATH,
    HOME: process.env.HOME,
    TMPDIR: process.env.TMPDIR,
    LEDGR_TEST_ENV: 'local',
    LEDGR_LEGACY_PORT: String(selectedPort),
    LEDGR_LEGACY_PORT_SECOND: String(secondaryPort),
    LEDGR_LEGACY_PORT_THIRD: String(tertiaryPort),
    LEDGR_LEGACY_DATA_DIR: dataDirectory,
    LEDGR_MIGRATIONS_DIR: migrationDirectory,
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
    const pgCtl = join(root, 'node_modules/@embedded-postgres/linux-x64/native/bin/pg_ctl');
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

export const legacyDatabaseScripts = () => readdirSync(legacyDirectory)
  .filter((name) => name.endsWith('.test.js')).sort();
