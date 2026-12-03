import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

/**
 * Contract check for excluded (red-by-default) healthcare audit tests in
 * `tests/audit/healthcare/`. Ensures every excluded defect spec still fails
 * strictly on its expected defect assertion (never crashing from import/syntax
 * errors, and never silently passing without being promoted into `vitest.config.ts`).
 */

const EXPECTED_EXCLUDED_FAILURES = [
  {
    file: 'DEF-02.rbac-escalation-and-rls.test.ts',
    expectedFailures: [
      {
        titleIncludes: 'triage_write on patient_visits_write',
        errorMatches: /AssertionError:.*patient_visits_write/,
      },
      {
        titleIncludes: 'non-clinical accountant',
        errorMatches: /AssertionError:.*'accountant'/,
      },
    ],
  },
  {
    file: 'DEF-03.multi-site-branch-isolation.test.ts',
    expectedFailures: [
      {
        titleIncludes: 'defines branch_id on healthcare operational tables',
        errorMatches: /AssertionError:.*branch_id/,
      },
      {
        titleIncludes: 'populates branch_id when creating an invoice',
        errorMatches: /AssertionError:.*branch_id/,
      },
    ],
  },
  {
    file: 'DEF-04a.swallowed-gl-and-period-lock.test.ts',
    expectedFailures: [
      {
        titleIncludes: 'rejects finalization instead of swallowing',
        errorMatches: /AssertionError: expected true to be false/,
      },
    ],
  },
  {
    file: 'DEF-04b.create-invoice-bypass-and-duplicate-guard.test.ts',
    expectedFailures: [
      {
        titleIncludes: 'routes visit invoice creation through repos.invoice.createWithLines',
        errorMatches: /AssertionError:.*repos\\?\.invoice\\?\.createWithLines/,
      },
    ],
  },
  {
    file: 'DEF-04e.batch-receipt-swallowed-error.test.ts',
    expectedFailures: [
      {
        titleIncludes: 'awaits syncBatchReceiptToStockAndGl',
        errorMatches: /AssertionError:.*syncBatchReceiptToStockAndGl/,
      },
    ],
  },
  {
    file: 'DEF-06a.appointment-checkin-schema-and-flow.test.ts',
    expectedFailures: [
      {
        titleIncludes: 'provides Cancel and Reschedule appointment controls',
        errorMatches: /AssertionError:.*reschedule/i,
      },
    ],
  },
  {
    file: 'DEF-06b.phi-in-reminder-urls.test.ts',
    expectedFailures: [
      {
        titleIncludes: 'omits patient name from WhatsApp and SMS invite URLs',
        errorMatches: /AssertionError:.*Chisomo Phiri/,
      },
      {
        titleIncludes: 'avoids embedding patient name and appointment details',
        errorMatches: /AssertionError:.*first_name/,
      },
    ],
  },
  {
    file: 'DEF-09.bill-prescribed-vs-dispensed.test.ts',
    expectedFailures: [
      {
        titleIncludes: 'bills only quantity_dispensed',
        errorMatches: /AssertionError: expected 11000 to be 400/,
      },
    ],
  },
  {
    file: 'DEF-10a.consultation-allergy-non-blocking.test.ts',
    expectedFailures: [
      {
        titleIncludes: 'blocks saving/prescribing when allergyWarnings',
        errorMatches: /AssertionError:.*allergyConfirmed/,
      },
    ],
  },
  {
    file: 'DEF-10b.consultation-signed-note-immutability.test.ts',
    expectedFailures: [
      {
        titleIncludes: 'defines signed lock status columns',
        errorMatches: /AssertionError:.*signed\|addendum\|locked/,
      },
    ],
  },
  {
    file: 'DEF-10c.verified-lab-overwrite.test.ts',
    expectedFailures: [
      {
        titleIncludes: 'throws when attempting to overwrite a verified lab result',
        errorMatches: /promise resolved .* instead of rejecting/,
      },
    ],
  },
  {
    file: 'DEF-10d.missing-clinical-audit-triggers.test.ts',
    expectedFailures: [
      {
        titleIncludes: 'attaches trg_audit_* triggers',
        errorMatches: /AssertionError:.*trg_audit_patients/,
      },
    ],
  },
  {
    file: 'DEF-12.backup-omits-healthcare-tables.test.ts',
    expectedFailures: [
      {
        titleIncludes: 'exports patients, patient_visits, clinical_consultations',
        errorMatches: /AssertionError:.*patients/,
      },
    ],
  },
  {
    file: 'DEF-13.patient-edit-and-checkin-redirect.test.ts',
    expectedFailures: [
      {
        titleIncludes: 'exposes an updatePatient edit flow',
        errorMatches: /AssertionError:.*updatePatient/,
      },
    ],
  },
  {
    file: 'DEF-14.db-rls-hardening-baseline.test.ts',
    expectedFailures: [
      {
        titleIncludes: 'enables FORCE ROW LEVEL SECURITY',
        errorMatches: /AssertionError:.*FORCE/,
      },
    ],
  },
];

const repoRoot = path.resolve(import.meta.dirname, '../..');
const auditDir = path.join(repoRoot, 'tests/audit/healthcare');
const rootVitestConfig = fs.readFileSync(path.join(repoRoot, 'vitest.config.ts'), 'utf8');

const allAuditFiles = fs
  .readdirSync(auditDir)
  .filter((name) => name.endsWith('.test.ts'))
  .sort();

const expectedExcludedSet = new Set(EXPECTED_EXCLUDED_FAILURES.map((entry) => entry.file));

// Ensure every audit test file is either explicitly included in vitest.config.ts
// OR explicitly listed in EXPECTED_EXCLUDED_FAILURES (zero untracked files).
for (const file of allAuditFiles) {
  const inRootConfig = rootVitestConfig.includes(`tests/audit/healthcare/${file}`);
  const inExcludedList = expectedExcludedSet.has(file);
  if (inRootConfig && inExcludedList) {
    console.error(`ERROR: ${file} is BOTH included in vitest.config.ts and in EXPECTED_EXCLUDED_FAILURES.`);
    process.exit(1);
  }
  if (!inRootConfig && !inExcludedList) {
    console.error(`ERROR: ${file} is neither in vitest.config.ts nor in EXPECTED_EXCLUDED_FAILURES.`);
    process.exit(1);
  }
}

const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ledgr-audit-contract-'));
const outputFile = path.join(tmpDir, 'vitest-excluded.json');

try {
  const targetFiles = EXPECTED_EXCLUDED_FAILURES.map(
    (entry) => `tests/audit/healthcare/${entry.file}`,
  );
  const run = spawnSync(
    process.platform === 'win32' ? 'npx.cmd' : 'npx',
    [
      'vitest',
      'run',
      '--config',
      'tests/audit/healthcare/vitest.config.ts',
      '--reporter=json',
      `--outputFile=${outputFile}`,
      ...targetFiles,
    ],
    { cwd: repoRoot, encoding: 'utf8', stdio: 'pipe' },
  );

  if (!fs.existsSync(outputFile)) {
    console.error('Vitest did not produce JSON report:', run.stdout, run.stderr);
    process.exit(1);
  }

  const report = JSON.parse(fs.readFileSync(outputFile, 'utf8'));
  const byBaseName = new Map(
    (report.testResults ?? []).map((suite) => [path.basename(suite.name), suite]),
  );

  let contractViolations = 0;
  for (const spec of EXPECTED_EXCLUDED_FAILURES) {
    const suite = byBaseName.get(spec.file);
    if (!suite) {
      console.error(`FAIL [missing]: ${spec.file} did not appear in Vitest output.`);
      contractViolations += 1;
      continue;
    }
    if (suite.status === 'passed') {
      console.error(
        `FAIL [unexpected-pass]: ${spec.file} now passes! Move it into vitest.config.ts and remove it from EXPECTED_EXCLUDED_FAILURES.`,
      );
      contractViolations += 1;
      continue;
    }
    const assertions = suite.assertionResults ?? [];
    if (assertions.length === 0) {
      console.error(`FAIL [suite-crash]: ${spec.file} failed before running assertions: ${suite.message ?? ''}`);
      contractViolations += 1;
      continue;
    }
    for (const expected of spec.expectedFailures) {
      const match = assertions.find((a) => a.title.includes(expected.titleIncludes));
      if (!match) {
        console.error(`FAIL [missing-assertion]: ${spec.file} missing "${expected.titleIncludes}".`);
        contractViolations += 1;
        continue;
      }
      if (match.status !== 'failed') {
        console.error(
          `FAIL [unexpected-pass]: ${spec.file} assertion "${match.title}" passed (expected red-by-default).`,
        );
        contractViolations += 1;
        continue;
      }
      const firstLine = (match.failureMessages?.[0] ?? '').split('\n')[0] ?? '';
      if (!expected.errorMatches.test(firstLine)) {
        console.error(
          `FAIL [wrong-reason]: ${spec.file} assertion "${match.title}" failed with "${firstLine}", expected ${expected.errorMatches}`,
        );
        contractViolations += 1;
        continue;
      }
    }
    console.log(`OK [red-for-right-reason]: ${spec.file}`);
  }

  if (contractViolations > 0) {
    console.error(`\nExcluded healthcare audit contract failed with ${contractViolations} violation(s).`);
    process.exit(1);
  }
  console.log(`\nAll ${EXPECTED_EXCLUDED_FAILURES.length} excluded audit specs failed strictly for expected defect reasons.`);
} finally {
  fs.rmSync(tmpDir, { recursive: true, force: true });
}
