// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';

/**
 * The Reverse payment dialog.
 *
 * Same contract as VoidInvoiceModal: ask the server, show its answer verbatim,
 * and never submit past a refusal. The two tests that matter most are the
 * refusal one (a POS or bank-reconciled payment must not be reversible from the
 * UI even though the dialog is open) and the guided-step one (after a reversal
 * the dialog offers the void, which is the second half of "reverse the payment,
 * then void the invoice").
 */

const eligibility = vi.hoisted(() => vi.fn());
const reverse = vi.hoisted(() => vi.fn());

vi.mock('@/services/invoicePaymentReversalService', async () => {
  const actual = await vi.importActual<Record<string, unknown>>(
    '@/services/invoicePaymentReversalService',
  );
  return { ...actual, getPaymentReversalEligibility: eligibility, reverseInvoicePayment: reverse };
});
vi.mock('@/services/quickSaveService', () => ({ newSaveClientKey: () => 'key-from-mock' }));
vi.mock('@/lib/supabase', () => ({ supabase: { rpc: vi.fn() } }));

import { ReversePaymentModal } from '../ReversePaymentModal';

afterEach(() => {
  cleanup();
  eligibility.mockReset();
  reverse.mockReset();
});

const base = {
  open: true,
  invoiceId: 'invoice-1',
  invoiceNumber: 'INV-0007',
  onClose: vi.fn(),
  onReversed: vi.fn(),
  onRequestVoid: vi.fn(),
};

const eligible = {
  eligible: true,
  code: '',
  reason: '',
  paymentId: 'pay-1',
  amountPaidAfter: 0,
  statusAfter: 'sent',
};

describe('ReversePaymentModal', () => {
  it('asks the server for eligibility on open and shows the refusal verbatim', async () => {
    eligibility.mockResolvedValue({
      eligible: false,
      code: 'reverse_invoice_payment:bank_reconciled',
      reason: 'This payment appears on a reconciled bank statement; unreconcile it first.',
      paymentId: null,
      amountPaidAfter: 0,
      statusAfter: '',
    });

    render(<ReversePaymentModal {...base} />);

    await waitFor(() => expect(eligibility).toHaveBeenCalledWith('invoice-1'));
    expect(await screen.findByText(/This payment cannot be reversed/)).toBeTruthy();
    expect(screen.getByText(/unreconcile it first/)).toBeTruthy();
    expect(screen.getByText('reverse_invoice_payment:bank_reconciled')).toBeTruthy();

    // The refusal cannot be clicked past.
    const submit = screen.getByRole('button', { name: /^Reverse payment$/i });
    expect(submit.hasAttribute('disabled')).toBe(true);
    fireEvent.click(submit);
    expect(reverse).not.toHaveBeenCalled();
  });

  it('requires notes before an eligible payment can be submitted', async () => {
    eligibility.mockResolvedValue(eligible);
    render(<ReversePaymentModal {...base} />);

    await waitFor(() => expect(eligibility).toHaveBeenCalled());
    const submit = screen.getByRole('button', { name: /^Reverse payment$/i });
    expect(submit.hasAttribute('disabled')).toBe(true);

    fireEvent.change(screen.getByLabelText(/Notes/i), { target: { value: 'Bounced cheque' } });
    await waitFor(() => expect(submit.hasAttribute('disabled')).toBe(false));
  });

  it('states what the invoice would owe afterwards, from the server’s own numbers', async () => {
    eligibility.mockResolvedValue({ ...eligible, amountPaidAfter: 40, statusAfter: 'partially_paid' });
    render(<ReversePaymentModal {...base} />);

    expect(await screen.findByText(/40\.00\s+would still be paid/i)).toBeTruthy();
    expect(screen.getByText(/return to partially_paid/)).toBeTruthy();
  });

  it('submits once with a stable client key and reports the result', async () => {
    eligibility.mockResolvedValue(eligible);
    reverse.mockResolvedValue({
      alreadyProcessed: false,
      invoicePaymentId: 'pay-1',
      reversalJournalEntryId: 'je-9',
      amountReversed: 45,
      amountPaidAfter: 0,
      statusAfter: 'sent',
      auditLogId: 12,
    });

    render(<ReversePaymentModal {...base} />);
    await waitFor(() => expect(eligibility).toHaveBeenCalled());

    fireEvent.change(screen.getByLabelText(/Notes/i), { target: { value: 'Bounced cheque' } });
    const submit = screen.getByRole('button', { name: /^Reverse payment$/i });
    await waitFor(() => expect(submit.hasAttribute('disabled')).toBe(false));
    fireEvent.click(submit);

    await waitFor(() => expect(reverse).toHaveBeenCalledTimes(1));
    expect(reverse.mock.calls[0][0]).toMatchObject({
      invoiceId: 'invoice-1',
      reasonCategory: 'bank_error',
      reasonText: 'Bounced cheque',
      clientKey: 'key-from-mock',
    });
    await waitFor(() => expect(base.onReversed).toHaveBeenCalled());
    expect(await screen.findByText(/Payment reversed\./)).toBeTruthy();
  });

  it('offers the void as the guided second step once the reversal is posted', async () => {
    eligibility.mockResolvedValue(eligible);
    reverse.mockResolvedValue({
      alreadyProcessed: false,
      invoicePaymentId: 'pay-1',
      reversalJournalEntryId: 'je-9',
      amountReversed: 45,
      amountPaidAfter: 0,
      statusAfter: 'sent',
      auditLogId: 12,
    });

    render(<ReversePaymentModal {...base} />);
    await waitFor(() => expect(eligibility).toHaveBeenCalled());

    fireEvent.change(screen.getByLabelText(/Notes/i), { target: { value: 'Bounced cheque' } });
    const submit = screen.getByRole('button', { name: /^Reverse payment$/i });
    await waitFor(() => expect(submit.hasAttribute('disabled')).toBe(false));
    fireEvent.click(submit);

    const next = await screen.findByRole('button', { name: /Void invoice next/i });
    // The submit is gone, so the reversal cannot be posted twice from this dialog.
    expect(screen.queryByRole('button', { name: /^Reverse payment$/i })).toBeNull();
    fireEvent.click(next);
    expect(base.onRequestVoid).toHaveBeenCalledTimes(1);
  });

  it('keeps the dialog open and shows the server wording when the command refuses', async () => {
    eligibility.mockResolvedValue(eligible);
    const { PaymentReversalNotPermittedError } = await import(
      '@/services/invoicePaymentReversalService'
    );
    reverse.mockRejectedValue(
      new PaymentReversalNotPermittedError(
        'reverse_invoice_payment:period_closed',
        'period_closed',
      ),
    );

    render(<ReversePaymentModal {...base} />);
    await waitFor(() => expect(eligibility).toHaveBeenCalled());

    fireEvent.change(screen.getByLabelText(/Notes/i), { target: { value: 'Bounced cheque' } });
    const submit = screen.getByRole('button', { name: /^Reverse payment$/i });
    await waitFor(() => expect(submit.hasAttribute('disabled')).toBe(false));
    fireEvent.click(submit);

    expect(await screen.findByRole('alert')).toBeTruthy();
    expect(screen.getByText('reverse_invoice_payment:period_closed')).toBeTruthy();
    expect(screen.queryByText(/Payment reversed\./)).toBeNull();
    expect(base.onReversed).not.toHaveBeenCalled();
  });

  it('renders nothing when closed and does not call the server', () => {
    const { container } = render(<ReversePaymentModal {...base} open={false} />);
    expect(container.firstChild).toBeNull();
    expect(eligibility).not.toHaveBeenCalled();
  });
});
