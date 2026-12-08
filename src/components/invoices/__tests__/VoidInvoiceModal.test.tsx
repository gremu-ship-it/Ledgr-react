// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';

/**
 * The dialog's job is to show the server's answer and refuse to submit when the
 * server says no. These tests pin that, including the case that matters most:
 * an invoice that eligibility refuses must not be voidable from the UI even
 * though the dialog is open.
 */

const eligibility = vi.hoisted(() => vi.fn());
const voidInvoice = vi.hoisted(() => vi.fn());

vi.mock('@/services/invoiceVoidService', async () => {
  const actual = await vi.importActual<Record<string, unknown>>('@/services/invoiceVoidService');
  return { ...actual, getInvoiceVoidEligibility: eligibility, voidInvoice };
});
vi.mock('@/services/quickSaveService', () => ({ newSaveClientKey: () => 'key-from-mock' }));

vi.mock('@/lib/supabase', () => ({ supabase: { rpc: vi.fn() } }));

import { VoidInvoiceModal } from '../VoidInvoiceModal';

afterEach(() => {
  cleanup();
  eligibility.mockReset();
  voidInvoice.mockReset();
});

const base = {
  open: true,
  invoiceId: 'invoice-1',
  invoiceNumber: 'INV-0007',
  onClose: vi.fn(),
  onVoided: vi.fn(),
};

describe('VoidInvoiceModal', () => {
  it('asks the server for eligibility on open and shows the refusal verbatim', async () => {
    eligibility.mockResolvedValue({
      eligible: false,
      code: 'INVOICE_VOID_PAID_ROWS',
      reason: 'This invoice has recorded payments; reverse the payment first.',
      stockToReturn: 0,
    });

    render(<VoidInvoiceModal {...base} />);

    await waitFor(() => expect(eligibility).toHaveBeenCalledWith('invoice-1'));
    expect(await screen.findByText(/This invoice cannot be voided/)).toBeTruthy();
    expect(screen.getByText(/reverse the payment first/)).toBeTruthy();
    expect(screen.getByText('INVOICE_VOID_PAID_ROWS')).toBeTruthy();

    // The submit button stays disabled, so the refusal cannot be clicked past.
    const submit = screen.getByRole('button', { name: /Void invoice/i });
    expect(submit.hasAttribute('disabled')).toBe(true);
    fireEvent.click(submit);
    expect(voidInvoice).not.toHaveBeenCalled();
  });

  it('requires notes before an eligible invoice can be submitted', async () => {
    eligibility.mockResolvedValue({ eligible: true, code: '', reason: '', stockToReturn: 2 });

    render(<VoidInvoiceModal {...base} />);

    await waitFor(() => expect(eligibility).toHaveBeenCalled());
    const submit = screen.getByRole('button', { name: /Void invoice/i });
    expect(submit.hasAttribute('disabled')).toBe(true);

    fireEvent.change(screen.getByLabelText(/Notes/i), { target: { value: 'Wrong customer' } });
    await waitFor(() => expect(submit.hasAttribute('disabled')).toBe(false));
  });

  it('reports the stock reversal it is about to make, from the server’s number', async () => {
    eligibility.mockResolvedValue({ eligible: true, code: '', reason: '', stockToReturn: 5 });
    render(<VoidInvoiceModal {...base} />);
    expect(await screen.findByText(/5 units will\s+return to stock/i)).toBeTruthy();
  });

  it('submits once with a stable client key and reports the result', async () => {
    eligibility.mockResolvedValue({ eligible: true, code: '', reason: '', stockToReturn: 1 });
    voidInvoice.mockResolvedValue({
      alreadyProcessed: false,
      saleMirrorEntryId: 'j1',
      receiptMirrorEntryId: 'j2',
      cogsMirrorEntryId: null,
      stockReturned: 1,
      auditLogId: 5,
    });

    render(<VoidInvoiceModal {...base} />);
    await waitFor(() => expect(eligibility).toHaveBeenCalled());

    fireEvent.change(screen.getByLabelText(/Notes/i), { target: { value: 'Duplicate entry' } });
    const submit = screen.getByRole('button', { name: /Void invoice/i });
    await waitFor(() => expect(submit.hasAttribute('disabled')).toBe(false));
    fireEvent.click(submit);

    await waitFor(() => expect(voidInvoice).toHaveBeenCalledTimes(1));
    expect(voidInvoice.mock.calls[0][0]).toMatchObject({
      invoiceId: 'invoice-1',
      reasonCategory: 'entered_in_error',
      reasonText: 'Duplicate entry',
      clientKey: 'key-from-mock',
    });
    await waitFor(() => expect(base.onVoided).toHaveBeenCalled());
  });

  it('renders nothing when closed and does not call the server', () => {
    const { container } = render(<VoidInvoiceModal {...base} open={false} />);
    expect(container.firstChild).toBeNull();
    expect(eligibility).not.toHaveBeenCalled();
  });
});
