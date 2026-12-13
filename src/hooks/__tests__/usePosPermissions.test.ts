// @vitest-environment jsdom
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { renderHook } from '@testing-library/react';
import { usePosPermissions } from '../usePosPermissions';
import { useAppStore } from '@/store/useAppStore';
import { isPathAllowedForRole, getHomePathForRole } from '../usePermissions';

// Mock react-query
vi.mock('@tanstack/react-query', () => ({
  useQuery: vi.fn().mockReturnValue({
    data: {
      max_cashier_discount_percent: 10,
      max_manager_discount_percent: 25,
      cash_variance_threshold: 500,
      enabled_payment_methods: ['cash', 'airtel_money', 'tnm_mpamba', 'bank_transfer', 'credit_sale'],
      require_manager_approval_discount: true,
      require_manager_approval_void: true,
      require_manager_approval_refund: true,
      require_manager_approval_price_override: true,
      allow_negative_stock_sales: false,
      default_tax_rate: 16.5,
    },
  }),
}));

describe('usePosPermissions & Role-Based Access Control', () => {
  beforeEach(() => {
    useAppStore.setState({
      currentUser: { id: 'user-1', email: 'cashier@ledgr.test', fullName: 'John Banda' } as never,
      currentBusiness: {
        role: 'cashier',
        business: { id: 'biz-001', name: 'Test Business' },
      } as never,
    });
  });

  it('correctly restricts cashier permissions: no cost visibility, no owner analytics, capped discount', () => {
    useAppStore.setState({
      currentBusiness: {
        role: 'cashier',
        business: { id: 'biz-001', name: 'Test Business' },
      } as never,
    });

    const { result } = renderHook(() => usePosPermissions());

    expect(result.current.role).toBe('cashier');
    expect(result.current.canViewCosts).toBe(false);
    expect(result.current.canViewOwnerAnalytics).toBe(false);
    expect(result.current.canEditSettings).toBe(false);
    expect(result.current.canVoidSale).toBe(false);
    expect(result.current.canRefundSale).toBe(false);
    expect(result.current.maxAllowedDiscount).toBe(10);
  });

  it('correctly grants manager permissions: cost visibility, owner analytics, void/refund authorization', () => {
    useAppStore.setState({
      currentBusiness: {
        role: 'manager',
        business: { id: 'biz-001', name: 'Test Business' },
      } as never,
    });

    const { result } = renderHook(() => usePosPermissions());

    expect(result.current.role).toBe('manager');
    expect(result.current.canViewCosts).toBe(true);
    expect(result.current.canViewOwnerAnalytics).toBe(true);
    expect(result.current.canEditSettings).toBe(true);
    expect(result.current.canVoidSale).toBe(true);
    expect(result.current.canRefundSale).toBe(true);
    expect(result.current.maxAllowedDiscount).toBe(25);
  });

  it('correctly grants owner full permissions', () => {
    useAppStore.setState({
      currentBusiness: {
        role: 'owner',
        business: { id: 'biz-001', name: 'Test Business' },
      } as never,
    });

    const { result } = renderHook(() => usePosPermissions());

    expect(result.current.role).toBe('owner');
    expect(result.current.canViewCosts).toBe(true);
    expect(result.current.canViewOwnerAnalytics).toBe(true);
    expect(result.current.canEditSettings).toBe(true);
    expect(result.current.canVoidSale).toBe(true);
    expect(result.current.canRefundSale).toBe(true);
    expect(result.current.maxAllowedDiscount).toBe(100);
  });

  it('F15: settings flags are read-only display — a stored `false` can no longer enable direct void/refund for non-tier roles', async () => {
    const rq = await import('@tanstack/react-query');
    (rq.useQuery as unknown as import('vitest').Mock).mockReturnValue({
      data: {
        max_cashier_discount_percent: 10,
        require_manager_approval_void: false, // rogue stored flag must be ignored
        require_manager_approval_refund: false,
      },
    });
    useAppStore.setState({
      currentBusiness: { role: 'cashier', business: { id: 'biz-001', name: 'Test Business' } } as never,
    });

    const { result } = renderHook(() => usePosPermissions());

    expect(result.current.canVoidSale).toBe(false);
    expect(result.current.canRefundSale).toBe(false);
    expect(result.current.requireApprovalVoid).toBe(true);
    expect(result.current.requireApprovalRefund).toBe(true);
  });

  // The server rule, asserted here so the button and the door agree:
  //   owner, admin, manager  -> direct void/refund, no token
  //   cashier, sales_clerk, sales_manager, branch_manager, customer_service_rep
  //                          -> till role: needs a manager approval token
  //   everything else        -> refused
  // The server side is _ledgr_correction_preflight (see
  // tests/database/pos_under_fifteen_role_body.test.js, which proves the
  // accountant and viewer cases are 42501 and never consume the token).
  it('agrees with the server: only owner/admin/manager void or refund directly', () => {
    const direct = ['owner', 'admin', 'manager'];
    const tokenRequired = ['cashier', 'sales_clerk', 'sales_manager', 'branch_manager', 'customer_service_rep'];
    const refused = ['accountant', 'viewer', 'auditor', 'board_member', 'payroll_manager', 'data_entry', 'supervisor', 'inventory_manager'];

    for (const role of direct) {
      useAppStore.setState({ currentBusiness: { role, business: { id: 'biz-001', name: 'T' } } as never });
      const { result } = renderHook(() => usePosPermissions());
      expect(`${role}:${result.current.canVoidSale}`).toBe(`${role}:true`);
      expect(`${role}:${result.current.canRefundSale}`).toBe(`${role}:true`);
    }
    for (const role of tokenRequired) {
      useAppStore.setState({ currentBusiness: { role, business: { id: 'biz-001', name: 'T' } } as never });
      const { result } = renderHook(() => usePosPermissions());
      // No direct button: the UI must send them through the approval request.
      expect(`${role}:${result.current.canVoidSale}`).toBe(`${role}:false`);
      expect(`${role}:${result.current.canRefundSale}`).toBe(`${role}:false`);
    }
    for (const role of refused) {
      useAppStore.setState({ currentBusiness: { role, business: { id: 'biz-001', name: 'T' } } as never });
      const { result } = renderHook(() => usePosPermissions());
      expect(`${role}:${result.current.canVoidSale}`).toBe(`${role}:false`);
      expect(`${role}:${result.current.canRefundSale}`).toBe(`${role}:false`);
    }
  });

  it('sales_manager and branch_manager are NOT the direct tier even though isManager is true', () => {
    for (const role of ['sales_manager', 'branch_manager']) {
      useAppStore.setState({ currentBusiness: { role, business: { id: 'biz-001', name: 'T' } } as never });
      const { result } = renderHook(() => usePosPermissions());
      // isManager still governs discounts/overrides ...
      expect(`${role}:manager=${result.current.isManager}`).toBe(`${role}:manager=true`);
      // ... but not void/refund authority.
      expect(`${role}:void=${result.current.canVoidSale}`).toBe(`${role}:void=false`);
      expect(`${role}:refund=${result.current.canRefundSale}`).toBe(`${role}:refund=false`);
    }
  });

  it('enforces route permissions and home paths for cashier, manager, and stock clerk', () => {
    // Cashier routes
    expect(isPathAllowedForRole('cashier', '/pos')).toBe(true);
    expect(isPathAllowedForRole('cashier', '/accounts')).toBe(false);
    expect(isPathAllowedForRole('cashier', '/reports/trial-balance')).toBe(false);
    expect(isPathAllowedForRole('cashier', '/tax')).toBe(false);
    expect(getHomePathForRole('cashier')).toBe('/pos');

    // Manager routes
    expect(isPathAllowedForRole('manager', '/pos')).toBe(true);
    expect(isPathAllowedForRole('manager', '/dashboard')).toBe(true);
    expect(isPathAllowedForRole('manager', '/invoices')).toBe(true);
    expect(isPathAllowedForRole('manager', '/tax')).toBe(false);
    expect(getHomePathForRole('manager')).toBe('/pos');

    // Stock Clerk routes
    expect(isPathAllowedForRole('stock_clerk', '/products')).toBe(true);
    expect(isPathAllowedForRole('stock_clerk', '/warehouse')).toBe(true);
    expect(isPathAllowedForRole('stock_clerk', '/transfers')).toBe(true);
    expect(isPathAllowedForRole('stock_clerk', '/pos')).toBe(false);
    expect(isPathAllowedForRole('stock_clerk', '/accounts')).toBe(false);
    expect(getHomePathForRole('stock_clerk')).toBe('/products');
  });
});
