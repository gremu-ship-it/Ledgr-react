// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const { searchPatientsMock, checkInPatientMock, findOpenVisitTodayMock } = vi.hoisted(() => ({
  searchPatientsMock: vi.fn(),
  checkInPatientMock: vi.fn(),
  findOpenVisitTodayMock: vi.fn(),
}));

vi.mock('react-i18next', () => ({
  useTranslation: () => ({
    // Keys double as the visible text so assertions can target them directly.
    t: (key: string) => key,
    i18n: { language: 'en' },
  }),
}));

vi.mock('@/services/healthcareService', () => ({
  searchPatients: searchPatientsMock,
}));

vi.mock('@/services/clinicalFlowService', () => ({
  checkInPatient: checkInPatientMock,
  findOpenVisitToday: findOpenVisitTodayMock,
}));

vi.mock('@/hooks/useHealthcareBranchSelection', () => ({
  useHealthcareBranchSelection: () => ({ branches: [], branchId: 'branch-1', requiresSelection: false, locked: false, isLoading: false, error: null, setBranchId: vi.fn() }),
}));

import { AddToQueueModal } from '../AddToQueueModal';

const PATIENT_A = {
  id: 'p-1',
  business_id: 'biz-1',
  mrn: 'MRN-0001',
  first_name: 'Grace',
  last_name: 'Banda',
  date_of_birth: '1990-05-05',
  phone: '0999 111 222',
  billing_type: 'cash',
};
const PATIENT_B = {
  id: 'p-2',
  business_id: 'biz-1',
  mrn: 'MRN-0002',
  first_name: 'Chisomo',
  last_name: 'Phiri',
  date_of_birth: '1978-11-02',
  phone: null,
  billing_type: 'cash',
};
const VISIT = {
  id: 'visit-1',
  business_id: 'biz-1',
  patient_id: 'p-1',
  visit_number: 'VST-0001',
  visit_date: '2026-12-04',
  visit_type: 'in_person',
  stage: 'registered',
  queue_token: 'Q-001',
  patient: PATIENT_A,
};

function renderModal(onAdded = vi.fn(), onClose = vi.fn()) {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  render(
    <QueryClientProvider client={queryClient}>
      <AddToQueueModal businessId="biz-1" onClose={onClose} onAdded={onAdded} />
    </QueryClientProvider>,
  );
  return { onAdded, onClose };
}

function submitButton(): HTMLButtonElement {
  return screen.getByRole('button', { name: 'healthcare.addToQueue.checkIn' });
}

describe('AddToQueueModal', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    searchPatientsMock.mockResolvedValue([PATIENT_A, PATIENT_B]);
    findOpenVisitTodayMock.mockResolvedValue(null);
    checkInPatientMock.mockResolvedValue(VISIT);
  });

  afterEach(() => {
    cleanup();
  });

  it('lists the registry, checks the selected patient in and reports the new visit', async () => {
    const { onAdded, onClose } = renderModal();

    await waitFor(() => {
      expect(screen.getByText('Grace Banda')).toBeTruthy();
    });
    expect(screen.getByText('Chisomo Phiri')).toBeTruthy();
    // Nothing is selectable-checked-in before a patient is chosen.
    expect(submitButton().disabled).toBe(true);

    fireEvent.click(screen.getByRole('button', { name: /Grace Banda/ }));

    // The submit button stays disabled while the duplicate-check-in probe runs.
    await waitFor(() => {
      expect(findOpenVisitTodayMock).toHaveBeenCalledWith('biz-1', 'p-1');
      expect(submitButton().disabled).toBe(false);
    });
    fireEvent.click(submitButton());

    await waitFor(() => {
      expect(checkInPatientMock).toHaveBeenCalledWith('biz-1', { patientId: 'p-1', branchId: 'branch-1' });
      expect(onAdded).toHaveBeenCalledWith(VISIT);
    });
    expect(onClose).not.toHaveBeenCalled();
  });

  it('passes the typed search term to the registry query', async () => {
    renderModal();

    await waitFor(() => {
      expect(screen.getByText('Grace Banda')).toBeTruthy();
    });
    fireEvent.change(screen.getByRole('searchbox'), { target: { value: 'phiri' } });

    await waitFor(() => {
      expect(searchPatientsMock).toHaveBeenCalledWith('biz-1', 'phiri');
    });
  });

  it('blocks a duplicate check-in when the patient already has an open visit today', async () => {
    findOpenVisitTodayMock.mockResolvedValue({
      id: 'visit-open',
      business_id: 'biz-1',
      patient_id: 'p-1',
      visit_number: 'VST-0009',
      visit_date: '2026-12-04',
      visit_type: 'in_person',
      stage: 'triaged',
      queue_token: 'Q-003',
      patient: PATIENT_A,
    });
    const { onAdded } = renderModal();

    await waitFor(() => {
      expect(screen.getByText('Grace Banda')).toBeTruthy();
    });
    fireEvent.click(screen.getByRole('button', { name: /Grace Banda/ }));

    await waitFor(() => {
      expect(screen.getByRole('alert')).toBeTruthy();
    });
    expect(screen.getByRole('alert').textContent).toContain(
      'healthcare.addToQueue.alreadyInQueue',
    );
    expect(submitButton().disabled).toBe(true);

    fireEvent.click(submitButton());
    expect(checkInPatientMock).not.toHaveBeenCalled();
    expect(onAdded).not.toHaveBeenCalled();
  });

  it('surfaces a failed check-in without reporting a visit', async () => {
    checkInPatientMock.mockRejectedValue(new Error('Could not allocate a visit or queue number'));
    const { onAdded } = renderModal();

    await waitFor(() => {
      expect(screen.getByText('Grace Banda')).toBeTruthy();
    });
    fireEvent.click(screen.getByRole('button', { name: /Grace Banda/ }));
    await waitFor(() => {
      expect(findOpenVisitTodayMock).toHaveBeenCalled();
      expect(submitButton().disabled).toBe(false);
    });
    fireEvent.click(submitButton());

    await waitFor(() => {
      expect(
        screen.getByText('Could not allocate a visit or queue number'),
      ).toBeTruthy();
    });
    expect(onAdded).not.toHaveBeenCalled();
  });
});