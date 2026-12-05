/*
 * Deliberately red current-contract probes.
 *
 * These sources do not belong in release-evidence BLOCKED accounting because a
 * separate CI contract runs them and requires their known defect signal. If a
 * source starts passing, fails during setup, or fails for another reason, that
 * contract fails closed and the source must be reclassified deliberately.
 */
export const expectedFailureLegacyContracts = Object.freeze([
  Object.freeze({
    source: 'workflow_accounting.test.js',
    finding: 'CORE-005',
    expectedExitCode: 1,
    expectedOutput: /FAIL audit chain :: verify_audit_chain marked \d+\/\d+ rows invalid \([^)]*\)/i,
  }),
]);

export const expectedFailureLegacyDatabaseSources = Object.freeze(
  expectedFailureLegacyContracts.map(({ source }) => source),
);

export function isExpectedFailureLegacyDatabaseSource(source) {
  return expectedFailureLegacyDatabaseSources.includes(source);
}
