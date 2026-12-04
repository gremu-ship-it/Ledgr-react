import { defineConfig } from 'vitest/config';
import path from 'node:path';

/**
 * Gate A qualification probes — standalone config (NOT part of the release
 * gate; product `tests/` and `vitest.config.ts` are untouched per the
 * no-fixes-during-qualification rule). Boots the same disposable embedded
 * PostgreSQL 17 fixture as the release harness (full migration replay) and
 * executes the two NEW-work journey legs of Gate A.1:
 *   L1 POS held-order lifecycle (R-04 gap: zero held-order coverage)
 *   L2 Manufacturing output → sale COGS tie at production cost (R-04 gap)
 *
 * Run: LEDGR_TEST_ENV=local npx vitest run --config qualification/probes/vitest.config.ts
 */
export default defineConfig({
  resolve: {
    alias: { '@': path.resolve(__dirname, '../../src') },
  },
  test: {
    environment: 'node',
    include: ['qualification/probes/*.test.ts'],
    globals: false,
    testTimeout: 300000,
    hookTimeout: 600000,
  },
});