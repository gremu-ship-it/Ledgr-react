// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';

/**
 * The dialog's job is to show the server's answer and refuse to submit when the
 * server says no. The case that matters most here is the stock refusal: a bill
 * whose goods have already been sold must not be voidable from the UI even
 * though the dialog opened.
 */

const eligibility = vi.hoisted(() => vi.fn());
const voidSupplierBill = vi.hoisted(() => vi.fn());

vi.mock('@/services/supplierBillVoidService', async () => {
  const actual = await vi.importActual<Record<string, unknown>>('@/services/supplierBillVoidService');
  return { ...actual, getSupplierBillVoidEligibility: eligibility, voidSupplierBill };
});
vi.mock('@/services/quickSaveService', () => ({ newSaveClientKey: () => 'key-from-mock' }));
vi.mock('@/lib/supabase', () => ({ supabase: { rpc: vi.fn() } }));

import { VoidSupplierBillModal } from '../VoidSupplierBillModal';

afterEach(() => {
  cleanup();
  eligibility.mockReset();
  voidSupplierBill.mockReset();
});

const base = {
  open: true,
  expenseId: 'bill-1',
  expenseNumber: 'BILL-0007',
  onClose: vi.fn(),
  onVoided: vi.fn(),
};

describe('VoidSupplierBillModal', () => {
  it('asks the server for eligibility on open and shows the refusal verbatim', async () => {
    eligibility.mockResolvedValue({
      eligible: false,
      code: 'void_supplier_bill:stock_consumed',
      reason: 'Stock bought on this bill has already been sold, used or transferred, so the bill cannot be voided.',
      stockToReverse: 10,
    });

    render(<VoidSupplierBillModal {...base} />);

    await waitFor(() => expect(eligibility).toHaveBeenCalledWith('bill-1'));
    expect(await screen.findByText(/This bill cannot be voided/)).toBeTruthy();
    expect(screen.getByText(/already been sold, used or transferred/)).toBeTruthy();
    expect(screen.getByText('void_supplier_bill:stock_consumed')).toBeTruthy();

    const submit = screen.getByRole('button', { name: /Void bill/i });
    expect(submit.hasAttribute('disabled')).toBe(true);
    fireEvent.click(submit);
    expect(voidSupplierBill).not.toHaveBeenCalled();
  });

  it('requires a reason before it will submit', async () => {
    eligibility.mockResolvedValue({
      eligible: true, code: '', reason: '', stockToReverse: 4,
    });

    render(<VoidSupplierBillModal {...base} />);
    await screen.findByText(/4 units will be taken back out of stock/);

    const submit = screen.getByRole('button', { name: /Void bill/i });
    expect(submit.hasAttribute('disabled')).toBe(true);

    fireEvent.change(screen.getByLabelText(/Notes/i), { target: { value: 'Wrong supplier' } });
    await waitFor(() => expect(submit.hasAttribute('disabled')).toBe(false));
  });

  it('submits the chosen reason and the bill id, then reports the result', async () => {
    eligibility.mockResolvedValue({ eligible: true, code: '', reason: '', stockToReverse: 0 });
    voidSupplierBill.mockResolvedValue({
      alreadyProcessed: false,
      purchaseMirrorEntryId: 'j1',
      paymentMirrorEntryId: null,
      stockReversed: 0,
      auditLogId: 5,
    });

    const onVoided = vi.fn();
    render(<VoidSupplierBillModal {...base} onVoided={onVoided} />);
    await waitFor(() => expect(eligibility).toHaveBeenCalled());

    fireEvent.change(screen.getByLabelText(/Notes/i), { target: { value: 'Duplicate' } });
    fireEvent.click(screen.getByLabelText(/Cancelled and refunded/));
    fireEvent.click(screen.getByRole('button', { name: /Void bill/i }));

    await waitFor(() => expect(voidSupplierBill).toHaveBeenCalledTimes(1));
    expect(voidSupplierBill.mock.calls[0][0]).toMatchObject({
      expenseId: 'bill-1',
      reasonCategory: 'cancelled_and_refunded',
      reasonText: 'Duplicate',
      clientKey: 'key-from-mock',
    });
    await waitFor(() => expect(onVoided).toHaveBeenCalled());
  });

  it('shows a server refusal raised at submit time and keeps the dialog open', async () => {
    eligibility.mockResolvedValue({ eligible: true, code: '', reason: '', stockToReverse: 0 });
    const err = new Error('void_supplier_bill:period_closed');
    err.name = 'SupplierBillVoidNotPermittedError';
    voidSupplierBill.mockRejectedValue(err);

    const onVoided = vi.fn();
    render(<VoidSupplierBillModal {...base} onVoided={onVoided} />);
    await waitFor(() => expect(eligibility).toHaveBeenCalled());

    fireEvent.change(screen.getByLabelText(/Notes/i), { target: { value: 'x' } });
    fireEvent.click(screen.getByRole('button', { name: /Void bill/i }));

    await waitFor(() => expect(screen.getByRole('alert')).toBeTruthy());
    expect(screen.getByRole('alert').textContent).toContain('period_closed');
    expect(onVoided).not.toHaveBeenCalled();
  });

  it('renders nothing when closed', () => {
    const { container } = render(<VoidSupplierBillModal {...base} open={false} />);
    expect(container.textContent).toBe('');
    expect(eligibility).not.toHaveBeenCalled();
  });
});

describe('VoidSupplierBillModal — Quick Expense receipt wording', () => {
  it('calls a receipt a receipt, not a bill', async () => {
    eligibility.mockResolvedValue({ eligible: true, code: '', reason: '', stockToReverse: 0 });
    render(<VoidSupplierBillModal {...base} expenseType="receipt" expenseNumber="RCT-0009" />);

    await waitFor(() => expect(eligibility).toHaveBeenCalledWith('bill-1'));
    expect(screen.getByText('Void receipt RCT-0009')).toBeTruthy();
    expect(screen.queryByText(/Void bill RCT-0009/)).toBeNull();
    expect(screen.getByRole('button', { name: /Void receipt/i })).toBeTruthy();
  });

  it('still says bill for a bill', async () => {
    eligibility.mockResolvedValue({ eligible: true, code: '', reason: '', stockToReverse: 0 });
    render(<VoidSupplierBillModal {...base} expenseType="bill" expenseNumber="BILL-0009" />);

    await waitFor(() => expect(eligibility).toHaveBeenCalled());
    expect(screen.getByText('Void bill BILL-0009')).toBeTruthy();
  });

  it('shows the server refusal verbatim for a receipt too', async () => {
    eligibility.mockResolvedValue({
      eligible: false,
      code: 'void_supplier_bill:stock_consumed',
      reason: 'Stock bought on this bill has already been sold, used or transferred, so the bill cannot be voided.',
      stockToReverse: 0,
    });
    render(<VoidSupplierBillModal {...base} expenseType="receipt" />);

    expect(await screen.findByText(/This receipt cannot be voided/)).toBeTruthy();
    expect(screen.getByText('void_supplier_bill:stock_consumed')).toBeTruthy();
    const submit = screen.getByRole('button', { name: /Void receipt/i });
    expect(submit.hasAttribute('disabled')).toBe(true);
  });
});
