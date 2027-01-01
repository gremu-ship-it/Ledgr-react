import { defineConfig } from 'vitest/config';
import path from 'node:path';

export default defineConfig({
  plugins: [
    {
      name: 'virtual-pwa-register-stub',
      resolveId(id) {
        if (id === 'virtual:pwa-register') return '\0virtual:pwa-register';
        return null;
      },
      load(id) {
        if (id === '\0virtual:pwa-register') {
          return 'export function registerSW() { return async () => {}; }';
        }
        return null;
      },
    },
  ],
  resolve: {
    alias: {
      '@': path.resolve(__dirname, './src'),
    },
  },
  test: {
    environment: 'node',
    include: [
      'src/**/*.test.ts',
      'src/**/*.test.tsx',
      'tests/audit/healthcare/DEF-01.record-invoice-payment-uuid.test.ts',
      'tests/audit/healthcare/DEF-02.rbac-escalation-and-rls.test.ts',
      'tests/audit/healthcare/DEF-03.multi-site-branch-isolation.test.ts',
      'tests/audit/healthcare/DEF-04a.swallowed-gl-and-period-lock.test.ts',
      'tests/audit/healthcare/DEF-04b.create-invoice-bypass-and-duplicate-guard.test.ts',
      'tests/audit/healthcare/DEF-04c.insurance-draft-and-settlement-sync.test.ts',
      'tests/audit/healthcare/DEF-04d.non-atomic-inpatient-adt.test.ts',
      'tests/audit/healthcare/DEF-04e.batch-receipt-swallowed-error.test.ts',
      'tests/audit/healthcare/DEF-05.sw-phi-cache-policy.test.ts',
      'tests/audit/healthcare/DEF-06a.appointment-checkin-schema-and-flow.test.ts',
      'tests/audit/healthcare/DEF-06b.phi-in-reminder-urls.test.ts',
      'tests/audit/healthcare/DEF-07.dashboard-commission-schema-drift.test.ts',
      'tests/audit/healthcare/DEF-08.ai-context-schema-drift.test.ts',
      'tests/audit/healthcare/DEF-09.bill-prescribed-vs-dispensed.test.ts',
      'tests/audit/healthcare/DEF-10a.consultation-allergy-non-blocking.test.ts',
      'tests/audit/healthcare/DEF-10b.consultation-signed-note-immutability.test.ts',
      'tests/audit/healthcare/DEF-10c.verified-lab-overwrite.test.ts',
      'tests/audit/healthcare/DEF-10d.missing-clinical-audit-triggers.test.ts',
      'tests/audit/healthcare/DEF-11.medical-inventory-realtime-table.test.ts',
      'tests/audit/healthcare/DEF-12.backup-omits-healthcare-tables.test.ts',
      'tests/audit/healthcare/DEF-13.patient-edit-and-checkin-redirect.test.ts',
      'tests/audit/healthcare/DEF-14.db-rls-hardening-baseline.test.ts',
      'tests/audit/healthcare/RECON-01.worked-reconciliation-and-vertical-isolation.test.ts',
      'tests/database/phase10_integrity.test.js',
      'tests/database/phase10_remediation.test.js',
      'tests/database/quick_save_rpc_source_uuid.test.js',
      'tests/database/backfill_reconcile_inventory.test.js',
      'tests/database/migration_immutability.test.ts',
    ],
    globals: false,
  },
});
