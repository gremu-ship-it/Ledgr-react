import { runLegacyDatabaseScript } from '../../tests/release/legacy-database-runner.mjs';
import { expectedFailureLegacyContracts } from '../../tests/release/expected-failure-contracts.mjs';

/**
 * Known defects are never silently hidden from release evidence. This job owns
 * the intentionally red probes and fails closed if a probe passes, crashes, or
 * fails for a different reason. A real fix must move the source back into the
 * ordinary release-evidence manifest and remove its contract entry.
 */
let violations = 0;

for (const contract of expectedFailureLegacyContracts) {
  const result = await runLegacyDatabaseScript(contract.source, { timeout: 600_000 });
  const output = `${result.stdout}\n${result.stderr}`;

  if (result.timedOut || result.signal || result.exitCode !== contract.expectedExitCode) {
    console.error(
      `::error::${contract.finding}: ${contract.source} did not fail with expected exit ${contract.expectedExitCode} ` +
      `(exit=${result.exitCode ?? 'null'}, signal=${result.signal ?? 'none'}, timeout=${result.timedOut}).`,
    );
    violations += 1;
    continue;
  }

  if (!contract.expectedOutput.test(output)) {
    console.error(`::error::${contract.finding}: ${contract.source} failed, but not for the required audit-verifier reason.`);
    violations += 1;
    continue;
  }

  console.log(`OK [red-for-right-reason]: ${contract.finding} (${contract.source})`);
}

if (violations) {
  console.error(`Expected-failure contract violations: ${violations}.`);
  process.exit(1);
}

console.log(`All ${expectedFailureLegacyContracts.length} expected-failure contract(s) failed for their required reason.`);
