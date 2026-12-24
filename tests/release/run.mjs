import { execFileSync, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdtempSync, mkdirSync, readFileSync, readdirSync, readlinkSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { assertLocalOnly } from './safety.mjs';
import { evidenceExit, suites } from './gate.mjs';
import { isExpectedFailureLegacyDatabaseSource } from './expected-failure-contracts.mjs';
const root = fileURLToPath(new URL('../../', import.meta.url));
const RELEASE_TIMEOUT_MS = 1_680_000; // 28 minutes; CI job budget is 45 minutes.

function assertLoopbackOnlyNetworkNamespace() {
  if (process.getuid?.() === 0) throw new Error('R13 requires a non-root test identity.');
  const current = readlinkSync('/proc/self/ns/net');
  const initial = process.env.R13_PARENT_NETNS;
  if (!/^net:\[\d+\]$/.test(initial ?? '')) throw new Error('R13 wrapper did not provide the caller network namespace identity.');
  if (current === initial) throw new Error('R13 is still in the caller network namespace.');

  const ipJson = (...args) => JSON.parse(execFileSync('ip', ['-j', ...args], { encoding: 'utf8' }));
  const links = ipJson('link', 'show');
  if (links.length !== 1 || links[0]?.ifname !== 'lo') {
    throw new Error('R13 network namespace is not loopback-only.');
  }
  const addresses = ipJson('address', 'show');
  const localAddresses = new Set();
  for (const link of addresses) {
    if (link.ifname !== 'lo') throw new Error('R13 network namespace has a non-loopback address.');
    for (const address of link.addr_info ?? []) {
      localAddresses.add(`${address.family}:${address.local}/${address.prefixlen}`);
    }
  }
  if (localAddresses.size !== 2 || !localAddresses.has('inet:127.0.0.1/8')
      || !localAddresses.has('inet6:::1/128')) {
    throw new Error('R13 network namespace does not expose only IPv4/IPv6 loopback.');
  }
  for (const family of ['-4', '-6']) {
    if (execFileSync('ip', [family, 'route', 'show'], { encoding: 'utf8' }).trim()) {
      throw new Error(`R13 network namespace has a ${family} route.`);
    }
  }
  const networkProof = execFileSync('python3', [resolve(root, 'scripts/ci/verify-r13-netns.py'), initial], {
    encoding: 'utf8', maxBuffer: 1024 * 1024,
  });
  if (!networkProof.includes('configured DNS resolvers returned no response.')) {
    throw new Error('R13 DNS negative control did not produce its required proof.');
  }
}

try {
  assertLocalOnly(process.env, process.argv.slice(2));
  assertLoopbackOnlyNetworkNamespace();
} catch {
  console.error('BLOCKED: R13 requires local-only configuration and a verified loopback-only network namespace; no tests were run.');
  process.exit(2);
}
process.chdir(root);
mkdirSync('.cache/r13', { recursive: true });
const directory = mkdtempSync(resolve('.cache/r13/ledgr-r13-'));
// Child receives no ambient application credentials or remote URLs.
const env = { PATH: process.env.PATH, HOME: process.env.HOME, TMPDIR: process.env.TMPDIR,
  LEDGR_TEST_ENV: 'local', R13_EVIDENCE_DIR: directory, NO_COLOR: '1' };
const child = spawnSync(process.execPath, ['node_modules/vitest/vitest.mjs', 'run', '--config', 'tests/release/vitest.config.ts', '--exclude', 'tests/release/healthcare-*.test.ts'],
  { env, encoding: 'utf8', timeout: RELEASE_TIMEOUT_MS /* 28 minutes; R09.4 browser extraction/build plus full replay headroom */, maxBuffer: 8 * 1024 * 1024 });
const timedOut = child.error?.code === 'ETIMEDOUT';
// Raw framework/application output is intentionally not retained or uploaded.
const outcomes = readdirSync(directory).filter(f => f.endsWith('.json')).flatMap(f => JSON.parse(readFileSync(join(directory, f), 'utf8')));
for (const [source, artifact] of Object.entries(suites)) {
  if (!readdirSync(directory).includes(artifact)) outcomes.push({
    id: `HARNESS.MISSING.${source}`, status: 'BLOCKED', expected: 'Suite produces its full evidence artifact',
    actual: timedOut
      ? `NOT COMPLETED DUE TO TIMEOUT: no evidence artifact was written before the ${RELEASE_TIMEOUT_MS / 60_000}-minute Vitest deadline; the suite may have been pending or still executing when the process stopped.`
      : 'Suite missing or failed during import/setup.',
    executionStatus: timedOut ? 'not_completed_due_to_timeout' : 'incomplete',
    environment: 'local', source: `tests/release/${source}`, remediation: 'R13', customerDataTouched: false, productionVerificationRequired: false,
  });
}
// Historical standalone scripts are represented by the controlled
// legacy-database-ports suite. Any future script omitted from that manifest is
// still BLOCKED explicitly — a missing port can never be mistaken for a pass.
// Deliberately red sources are the sole exception: the expected-failure CI job
// executes them and rejects a pass, setup crash, or wrong failure reason.
const legacySourcesWithEvidence = new Set(outcomes.flatMap((outcome) =>
  [...String(outcome.source ?? '').matchAll(/tests\/database\/([^;\s]+)/g)].map((match) => match[1]),
));
for (const source of readdirSync('tests/database').filter(n=>n.endsWith('.test.js')).sort()) {
  if (isExpectedFailureLegacyDatabaseSource(source)) continue;
  if (legacySourcesWithEvidence.has(source)) continue;
  outcomes.push({
    id:`LEGACY.${source}`,status:'BLOCKED',expected:'Original standalone suite executes portably without broad grants or shared cleanup',
    actual:'Not executed: controlled legacy-port manifest did not produce evidence for this source.',
    environment:'local',source:`tests/database/${source}`,remediation:'R13-LEGACY-PORT',customerDataTouched:false,productionVerificationRequired:false,
  });
}
if (timedOut) outcomes.push({
  id: 'HARNESS.TIMEOUT', status: 'BLOCKED', expected: `Vitest completes within ${RELEASE_TIMEOUT_MS / 60_000} minutes`,
  actual: 'The Vitest subprocess exceeded its explicit deadline. Suite artifacts present in this directory completed; missing artifacts are not counted as passes and are classified NOT COMPLETED DUE TO TIMEOUT.',
  executionStatus: 'timed_out', environment: 'local', source: 'tests/release/run.mjs', remediation: 'R13',
  customerDataTouched: false, productionVerificationRequired: false,
});
else if ((child.error || child.signal || (child.status !== 0 && child.status !== 2))
    && !outcomes.some(r => r.status === 'FAIL')) outcomes.push({
  id: 'HARNESS.EXECUTION', status: 'BLOCKED', expected: 'All release suites execute',
  actual: 'Vitest did not complete successfully; no raw output retained. Check local tooling/configuration.',
  executionStatus: 'incomplete', environment: 'local', source: 'tests/release/vitest.config.ts', remediation: 'R13',
  customerDataTouched: false, productionVerificationRequired: false,
});
if (!outcomes.length) outcomes.push({ id: 'HARNESS.EMPTY', status: 'BLOCKED', environment: 'local',
  expected: 'Nonempty evidence', actual: 'No suites produced evidence', source: 'tests/release/run.mjs', remediation: 'R13', customerDataTouched: false });
for (const r of outcomes) {
  r.layer ??= 'not executed';
  r.customerDataCouldBeAffectedIfDeployed ??= r.remediation !== 'R13';
  r.productionVerificationRequired ??= true;
}
const counts = Object.fromEntries(['PASS','FAIL','BLOCKED','NOT APPLICABLE'].map(s => [s, outcomes.filter(r => r.status === s).length]));
const hashes = directory => readdirSync(directory).filter(f=>/\.(sql|ts|mjs|json)$/.test(f)).sort().map(name=>({name,sha256:createHash('sha256').update(readFileSync(join(directory,name))).digest('hex')}));
const evidence = { environment: 'local', productionVerified: false,
  node: process.version, databaseProfile: 'migration-only public grants; synthetic Auth/Storage; disabled pg_cron/pg_net',
  migrations: hashes('supabase/migrations'), harness: hashes('tests/release'),
  tooling: Object.fromEntries(['vitest','pg','embedded-postgres'].map(n=>[n,JSON.parse(readFileSync(`node_modules/${n}/package.json`,'utf8')).version])),
  commit: spawnSync('git',['rev-parse','HEAD'],{encoding:'utf8'}).stdout.trim(),
  gateExecution: {
    status: timedOut ? 'TIMED_OUT' : child.status === 0 ? 'COMPLETED' : 'EXITED_NONZERO',
    exitCode: child.status,
    signal: child.signal,
    timeoutMs: RELEASE_TIMEOUT_MS,
    timeoutReached: timedOut,
    completedSuiteArtifacts: Object.values(suites).filter((artifact) => readdirSync(directory).includes(artifact)).length,
    missingSuiteArtifacts: Object.values(suites).filter((artifact) => !readdirSync(directory).includes(artifact)).length,
    networkIsolationVerified: true,
    parentNetworkNamespace: process.env.R13_PARENT_NETNS,
    networkNamespace: readlinkSync('/proc/self/ns/net'),
    loopbackTcpPositiveControl: true,
    ipv4AndIpv6EgressNegativeControls: true,
    dnsResolutionNegativeControl: true,
  },
  counts, outcomes: outcomes.sort((a,b) => a.id.localeCompare(b.id)) };
writeFileSync(join(directory, 'evidence.json'), JSON.stringify(evidence, null, 2), { mode: 0o600 });
for (const r of evidence.outcomes) console.log(`${r.status} ${r.id} [${r.remediation}]`);
console.log(JSON.stringify(counts));
console.log(`Sanitized local evidence: ${directory}/evidence.json`);
// Strict evidence gate: BLOCKED never becomes PASS. No expected-failure suppression.
process.exit(evidenceExit(outcomes));
