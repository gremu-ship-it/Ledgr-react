// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';

const state = vi.hoisted(() => ({
  role: 'owner' as string,
  operatingModels: ['HEALTHCARE'] as string[],
  members: [] as Array<Record<string, unknown>>,
  activeLinks: [] as Array<Record<string, unknown>>,
  invocations: [] as Array<{ fn: string; body: Record<string, unknown> }>,
}));

vi.mock('@/store/useAppStore', () => ({
  useAppStore: (selector: (s: Record<string, unknown>) => unknown) =>
    selector({
      currentBusiness: {
        role: state.role,
        business: {
          id: 'biz-clinic-1',
          operating_models: state.operatingModels,
          plan_tier: 'enterprise',
        },
      },
      currentUser: { id: 'user-owner', email: 'owner@clinic.test' },
    }),
}));

vi.mock('@/lib/logger', () => ({
  createLogger: () => ({
    debug: () => {},
    info: () => {},
    warn: () => {},
    error: () => {},
  }),
}));

vi.mock('@/lib/errorHandler', () => ({ handleError: () => {} }));

vi.mock('@/lib/edgeFunctionErrors', () => ({
  invokeFunction: async (fn: string, body: Record<string, unknown>) => {
    state.invocations.push({ fn, body });
    if (fn === 'create-invite-link') {
      return { data: { invite_url: 'https://ledgr.test/accept-invitation?token=tok-1' }, failure: null };
    }
    return { data: { message: 'Member added.', login: null }, failure: null };
  },
}));

vi.mock('@/lib/supabase', () => ({
  supabase: {
    functions: {
      invoke: async () => ({ data: { members: state.members }, error: null }),
    },
    from: (table: string) => {
      if (table === 'business_invitations') {
        return {
          select: () => ({
            is: () => ({ gt: () => ({ eq: async () => ({ data: state.activeLinks, error: null }) }) }),
          }),
        };
      }
      return {
        select: () => ({ eq: async () => ({ data: [], error: null }) }),
        update: () => ({ eq: () => ({ eq: async () => ({ error: null }) }) }),
      };
    },
  },
}));

import { TeamManagementPage } from '../TeamManagementPage';

afterEach(() => {
  cleanup();
  state.role = 'owner';
  state.operatingModels = ['HEALTHCARE'];
  state.members = [];
  state.activeLinks = [];
  state.invocations = [];
});

describe('TeamManagementPage — Healthcare Clinical Roles', () => {
  it('offers clinical role selection on Direct Add, auto-sets base role, shows access preview, and sends clinical_role', async () => {
    render(<TeamManagementPage />);

    const clinicalSelect = await screen.findByLabelText('Invite clinical role');
    expect(screen.getByRole('option', { name: 'Doctor / Clinician' })).toBeTruthy();
    expect(screen.getByRole('option', { name: 'Pharmacist' })).toBeTruthy();
    expect(screen.getByRole('option', { name: 'Billing & Insurance Clerk' })).toBeTruthy();

    // Selecting Doctor / Clinician updates the clinic access preview and sends clinical_role = 'clinician'
    fireEvent.change(clinicalSelect, { target: { value: 'clinician' } });
    expect(screen.getByText(/Doctor \/ Clinician — Specific Clinic Access/i)).toBeTruthy();
    expect(screen.getByText(/Writes SOAP Notes & Orders/i)).toBeTruthy();

    fireEvent.change(screen.getByPlaceholderText('colleague@business.mw'), {
      target: { value: 'dr.banda@clinic.test' },
    });
    fireEvent.click(screen.getByRole('button', { name: /add member/i }));

    await waitFor(() =>
      expect(state.invocations.some((c) => c.fn === 'invite-team-member')).toBe(true),
    );
    const call = state.invocations.find((c) => c.fn === 'invite-team-member')!;
    expect(call.body.email).toBe('dr.banda@clinic.test');
    expect(call.body.role).toBe('supervisor');
    expect(call.body.clinical_role).toBe('clinician');
  });

  it('sends clinical_role when generating a shareable invite link and auto-selects accountant for billing clerk', async () => {
    render(<TeamManagementPage />);

    fireEvent.click(await screen.findByRole('button', { name: /shareable invite link/i }));
    const linkClinicalSelect = await screen.findByLabelText('Invite link clinical role');
    fireEvent.change(linkClinicalSelect, { target: { value: 'billing_clerk' } });

    expect(screen.getByText(/Billing & Insurance Clerk — Specific Clinic Access/i)).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: /generate link/i }));

    await waitFor(() =>
      expect(state.invocations.some((c) => c.fn === 'create-invite-link')).toBe(true),
    );
    const call = state.invocations.find((c) => c.fn === 'create-invite-link')!;
    expect(call.body.role).toBe('accountant');
    expect(call.body.clinical_role).toBe('billing_clerk');
  });

  it('displays clinical role badges on active shareable links, member selectors, and the clinical role permissions matrix', async () => {
    state.members = [
      {
        id: 'bu-owner',
        user_id: 'user-owner',
        role: 'owner',
        clinical_role: 'medical_director',
        is_active: true,
        invited_at: null,
        accepted_at: null,
        email: 'owner@clinic.test',
        full_name: 'Dr. Owner',
      },
      {
        id: 'bu-nurse',
        user_id: 'user-nurse',
        role: 'supervisor',
        clinical_role: 'nurse',
        is_active: true,
        invited_at: null,
        accepted_at: null,
        email: 'nurse@clinic.test',
        full_name: 'Grace Phiri',
      },
    ];
    state.activeLinks = [
      {
        id: 'inv-1',
        business_id: 'biz-clinic-1',
        email: 'lab@clinic.test',
        role: 'supervisor',
        clinical_role: 'lab_tech',
        token: 'tok-lab',
        invited_by: 'user-owner',
        invited_at: new Date().toISOString(),
        expires_at: new Date(Date.now() + 86400000).toISOString(),
        accepted_at: null,
        accepted_by: null,
      },
    ];

    render(<TeamManagementPage />);

    expect(await screen.findByLabelText('Clinical role for Dr. Owner')).toBeTruthy();
    expect(screen.getByLabelText('Clinical role for Grace Phiri')).toBeTruthy();
    expect(screen.getByText('Clinical role permissions')).toBeTruthy();
    // Badge on active link row for lab_tech
    expect(screen.getAllByText('Lab Technician').length).toBeGreaterThanOrEqual(2);
  });

  it('hides clinical role UI for non-healthcare businesses', async () => {
    state.operatingModels = ['RETAIL'];

    render(<TeamManagementPage />);

    await waitFor(() => expect(screen.getByRole('button', { name: /add member/i })).toBeTruthy());
    expect(screen.queryByLabelText('Invite clinical role')).toBeNull();
    expect(screen.queryByText('Clinical role permissions')).toBeNull();
  });
});
