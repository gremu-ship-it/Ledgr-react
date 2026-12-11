import { afterEach, describe, expect, it, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { PLANS, PLAN_TIER_ORDER, computePriceMWK, hasCapability, normalizePlanTier, planRequiredFor } from '../plans';
import { UsageService } from '../UsageService';
import { NAV_SECTIONS, isItemLocked, navItemForPath, planMeetsMin, planRequiredForItem } from '@/components/layout/navConfig';

const source = (path: string) => readFileSync(resolve(__dirname, '../../../..', path), 'utf8');

afterEach(() => vi.restoreAllMocks());

describe('Starter pricing and access', () => {
  it('adds a 200-transaction tier between Free and Growth for MK 50,000/month', () => {
    expect(PLAN_TIER_ORDER).toEqual(['free', 'starter', 'growth', 'pro', 'enterprise']);
    expect(normalizePlanTier('starter')).toBe('starter');
    expect(normalizePlanTier('unknown')).toBe('free');
    expect(PLANS.starter.transactionLimit).toBe(200);
    expect(computePriceMWK('starter', 'monthly')).toBe(50_000);
    // No annual discount was specified for the new tier.
    expect(computePriceMWK('starter', 'annual')).toBe(600_000);
    expect(planMeetsMin('starter', 'free')).toBe(true);
    expect(planMeetsMin('starter', 'growth')).toBe(false);
    expect(planMeetsMin('growth', 'starter')).toBe(true);
  });

  it('keeps all capabilities cumulative without changing existing limits or prices', () => {
    PLAN_TIER_ORDER.slice(1).forEach((tier, index) => {
      for (const capability of PLANS[PLAN_TIER_ORDER[index]].capabilities) {
        expect(hasCapability(tier, capability)).toBe(true);
      }
    });
    expect(['free', 'growth', 'pro', 'enterprise'].map((tier) => {
      const plan = PLANS[normalizePlanTier(tier)];
      return [plan.priceMWK, plan.transactionLimit];
    })).toEqual([[0, 50], [100000, 500], [200000, 2000], [500000, null]]);
  });

  it('leaves Finance unlocked for Free and locks all other business-module navigation', () => {
    for (const section of NAV_SECTIONS) {
      // Construction is an Enterprise module. Overview, Finance, and Support
      // remain available on Free; operational modules (including Planning and FX)
      // retain their existing plan gates.
      const available = ['overview', 'finance', 'support'].some((name) => section.labelKey.endsWith(`.${name}`));
      for (const item of section.items) {
        const expectedLocked = item.path === '/reports/fx-revaluation'
          || (item.minPlan != null && item.minPlan !== 'free')
          ? true
          : !available;
        expect(isItemLocked(item, 'free'), item.path).toBe(expectedLocked);
      }
    }
  });

  it.each(['/products', '/warehouse', '/transfers', '/accounts', '/tax', '/assets', '/capital'])(
    'unlocks %s starting at Starter', (path) => {
      const item = navItemForPath(path)!;
      expect(item).toBeDefined();
      expect(isItemLocked(item, 'free')).toBe(true);
      expect(isItemLocked(item, 'starter')).toBe(false);
      expect(planRequiredForItem(item)?.tier).toBe('starter');
    },
  );

  it.each([
    '/reports/trial-balance',
    '/reports/profit-loss',
    '/reports/balance-sheet',
    '/reports/cash-flow',
    '/reports/changes-in-equity',
    '/reports/revenue-breakdown',
    '/reports/branch-performance',
    '/reports/fx-revaluation',
    '/reports/budgets',
    '/reports/depreciation',
  ])(
    'keeps %s on Growth', (path) => {
      const item = navItemForPath(path)!;
      expect(item).toBeDefined();
      expect(isItemLocked(item, 'starter')).toBe(true);
      expect(isItemLocked(item, 'growth')).toBe(false);
      expect(planRequiredForItem(item)?.tier).toBe('growth');
    },
  );

  it.each(['/journals', '/periods', '/audit', '/bank-reconciliation/accounts', '/bank-reconciliation/statements', '/contacts', '/branches', '/departments', '/ai'])(
    'keeps %s on its existing higher tier', (path) => {
      expect(isItemLocked(navItemForPath(path)!, 'starter')).toBe(true);
    },
  );

  it('is binary for Construction: Free/Trial locks it, Enterprise unlocks it', () => {
    const item = navItemForPath('/construction')!;
    expect(item).toBeDefined();
    // Construction has no intermediate tiers: Free/Trial is the locked upsell
    // state and Enterprise is the only unlock.
    expect(isItemLocked(item, 'free')).toBe(true);
    expect(hasCapability('free', 'construction')).toBe(false);
    expect(isItemLocked(item, 'enterprise')).toBe(false);
    expect(hasCapability('enterprise', 'construction')).toBe(true);
    expect(planRequiredFor('construction')?.tier).toBe('enterprise');
    expect(planRequiredForItem(item)?.tier).toBe('enterprise');

    const subcontractors = navItemForPath('/construction/subcontractors')!;
    expect(subcontractors).toBeDefined();
    expect(isItemLocked(subcontractors, 'free')).toBe(true);
    expect(isItemLocked(subcontractors, 'enterprise')).toBe(false);
    expect(planRequiredForItem(subcontractors)?.tier).toBe('enterprise');
  });

  it('recommends the cheapest eligible tier for locked features', () => {
    expect(planRequiredFor('inventory')?.tier).toBe('starter');
    expect(planRequiredFor('core_accounting')?.tier).toBe('starter');
    expect(planRequiredFor('accounting_organisation')?.tier).toBe('growth');
    expect(planRequiredFor('bank_reconciliation')?.tier).toBe('growth');
    expect(planRequiredFor('ai_insights')?.tier).toBe('pro');
  });

  it.each([
    [199, true, 1], [200, false, 0], [201, false, 0], [0, true, 200],
  ])('enforces Starter usage at %i transactions', async (count, canCreate, remaining) => {
    const service = new UsageService();
    // Usage is the month's document count (invoices + expenses + payroll
    // runs), which is what the plan limit is enforced against.
    vi.spyOn(service, 'getCurrentMonthTransactionCount').mockResolvedValue(Number(count));
    const stats = await service.getUsageStats('business-id', 'starter');
    expect(stats).toMatchObject({ limit: 200, canCreate, remaining, isUnlimited: false });
  });
});

describe('plan catalogue integration parity', () => {
  it('keeps the public website prices, limits and new features in sync', () => {
    const website = source('website/src/data/pricing.ts');
    expect([...website.matchAll(/tier: '([^']+)',/g)].map((match) => match[1])).toEqual(PLAN_TIER_ORDER);
    for (const tier of PLAN_TIER_ORDER) {
      const block = website.split(`tier: '${tier}',`)[1].split('\n  },')[0];
      const plan = PLANS[tier];
      expect(block).toContain(`name: '${plan.name}'`);
      for (const field of ['priceMWK', 'annualDiscount', 'transactionLimit'] as const) {
        const value = block.match(new RegExp(`${field}: ([\\d_]+|null)`))?.[1].replaceAll('_', '');
        expect(value, `${tier}.${field}`).toBe(String(plan[field]));
      }
      if (tier === 'free' || tier === 'starter') {
        for (const feature of plan.features) expect(block).toContain(`'${feature}'`);
      }
    }
  });

  it('accepts Starter for checkout and manual activation and prices it server-side', () => {
    const checkout = source('supabase/functions/initiate-subscription-payment/index.ts');
    expect(checkout).toContain('starter: 50_000');
    expect(checkout).toContain('starter: 0');
    for (const name of ['initiate-subscription-payment', 'grant-manual-subscription']) {
      expect(source(`supabase/functions/${name}/index.ts`)).toContain("v === 'starter'");
    }
  });

  it('migrates persisted tiers, upgrade ranks and the quick-save usage guard', () => {
    const sql = source('supabase/migrations/20260919000000_add_starter_plan.sql');
    expect(sql).toContain("check (plan_tier in ('free', 'starter', 'growth', 'pro', 'enterprise'))");
    expect(sql).toContain("check (target_plan_tier in ('starter', 'growth', 'pro', 'enterprise'))");
    PLAN_TIER_ORDER.forEach((tier, index) => {
      expect(sql).toContain(`when '${tier}' then ${index}`);
    });
    const usage = sql.slice(sql.indexOf('function public._ledgr_assert_usage_limit'));
    for (const tier of PLAN_TIER_ORDER) {
      expect(usage).toContain(`when '${tier}' then ${PLANS[tier].transactionLimit}`);
    }
    expect(usage).toContain('if v_usage >= v_limit then');
    expect(usage).toContain('security definer');
    expect(usage).toContain('set search_path = public');
  });

  it('gates the remaining inventory URLs and the four core-accounting pages', () => {
    const app = source('src/App.tsx');
    expect(app.match(/featureKey="inventory" capability="inventory"/g)).toHaveLength(3);
    for (const name of ['Chart of Accounts', 'Tax', 'Assets', 'Capital']) {
      expect(app).toContain(`capability="core_accounting" featureName="${name}"`);
    }
    for (const path of [
      '/reports/trial-balance',
      '/reports/profit-loss',
      '/reports/balance-sheet',
      '/reports/cash-flow',
      '/reports/changes-in-equity',
      '/reports/revenue-breakdown',
      '/reports/branch-performance',
    ]) {
      expect(app).toContain(`path="${path}"`);
    }
    for (const name of ['Journals', 'Period Management', 'Audit Log', 'Contacts', 'Branches', 'Departments']) {
      expect(app).toContain(`capability="accounting_organisation" featureName="${name}"`);
    }
    expect(app).toContain('basePath="/payroll" fallback="/payroll/employees"');
    expect(app).toContain('<Route path="/payroll/tax-config" element={');
    // The accounting_organisation gate for pay runs lives on the live routes
    // now: the legacy PayrollPage was unreachable since #307 and has been
    // removed, so asserting on its source proved nothing.
    for (const path of ['/payroll/pay-runs', '/payroll/pay-runs/new', '/payroll/leave']) {
      expect(app).toContain(`path="${path}"`);
    }
    expect(app.match(/featureKey="payroll" capability="accounting_organisation"/g)?.length).toBeGreaterThanOrEqual(3);
  });

  it('keeps Construction Enterprise-gated and removes the obsolete inventory page route', () => {
    const app = source('src/App.tsx');
    const navigation = source('src/components/layout/navConfig.ts');

    expect(app).not.toContain('InventoryPage');
    expect(app).toContain('path="/construction/*"');
    expect(app).toContain('minPlan="enterprise" featureName={t(\'navigation.items.constructionWorkspace\')}');
    expect(app).toContain('<CapabilityGate capability="construction">');
    expect(navigation).toContain("path: '/construction'");
    expect(navItemForPath('/construction')?.minPlan).toBe('enterprise');
    expect(navItemForPath('/construction')?.requiresOrgCapability).toBe('construction');
  });

  it('requires Enterprise for every current vertical nav item, route, and page', () => {
    const app = source('src/App.tsx');
    const construction = NAV_SECTIONS.find((section) => section.labelKey === 'nav.construction.title')!;
    const manufacturing = NAV_SECTIONS.find((section) => section.labelKey === 'navigation.sections.manufacturing')!;
    const verticalSections = [construction, manufacturing];

    for (const section of verticalSections) {
      expect(section.minPlan).toBe('enterprise');
      for (const item of section.items) {
        expect(item.minPlan).toBe('enterprise');
        for (const tier of ['free', 'starter', 'growth', 'pro'] as const) {
          expect(isItemLocked(item, tier, section.minPlan)).toBe(true);
        }
        expect(isItemLocked(item, 'enterprise', section.minPlan)).toBe(false);
      }
    }

    const routePaths = [
      '/construction/subcontractors',
      '/construction/*',
      '/manufacturing',
      '/manufacturing/bom',
      '/manufacturing/bom/new',
      '/manufacturing/bom/:id',
      '/manufacturing/bom/:id/edit',
      '/manufacturing/production',
      '/manufacturing/production/new',
      '/manufacturing/production/:id',
      '/manufacturing/runs',
      '/manufacturing/routings',
      '/manufacturing/work-centres',
    ];
    for (const path of routePaths) {
      const start = app.indexOf(`path="${path}"`);
      expect(start, `${path} route exists`).toBeGreaterThanOrEqual(0);
      const route = app.slice(start, app.indexOf('/>', start));
      expect(route).toContain('PlanGate minPlan="enterprise"');
      expect(route).toContain('CapabilityGate');
    }

    const aliasStart = app.indexOf('path="/manufacturing/dashboard"');
    expect(aliasStart, 'legacy dashboard alias exists').toBeGreaterThanOrEqual(0);
    const aliasRoute = app.slice(aliasStart, app.indexOf('/>', aliasStart));
    expect(aliasRoute).toContain('<ManufacturingDashboardRedirect');
    expect(app).toContain("import { ManufacturingDashboardRedirect } from '@/routes/ManufacturingDashboardRedirect'");

    // The outer RoleRoute encloses both vertical route sets; PlanGate is also
    // inside each page component so direct component rendering stays protected.
    const roleGate = app.indexOf('<Route element={<RoleRoute />}>');
    const constructionRoute = app.indexOf('path="/construction/*"');
    expect(roleGate).toBeGreaterThanOrEqual(0);
    expect(roleGate).toBeLessThan(constructionRoute);
    for (const filename of [
      'src/pages/construction/ConstructionWorkspacePage.tsx',
      'src/pages/manufacturing/ManufacturingDashboardPage.tsx',
      'src/pages/manufacturing/BomListPage.tsx',
      'src/pages/manufacturing/BomEditorPage.tsx',
      'src/pages/manufacturing/BomDetailPage.tsx',
      'src/pages/manufacturing/WorkOrderListPage.tsx',
      'src/pages/manufacturing/WorkOrderCreatePage.tsx',
      'src/pages/manufacturing/WorkOrderDetailPage.tsx',
      'src/pages/manufacturing/WorkCentresPage.tsx',
      'src/pages/manufacturing/RoutingsPage.tsx',
      'src/pages/manufacturing/ProductionRunsPage.tsx',
    ]) {
      expect(source(filename)).toContain('<PlanGate minPlan="enterprise"');
    }
  });
});
