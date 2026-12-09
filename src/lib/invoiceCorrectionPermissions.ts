/**
 * Which documents a user is OFFERED a correction control for.
 *
 * This is a display rule, not an authorization decision. The decision that
 * counts is taken server-side in `invoice_void_eligibility`, and the dialog
 * renders whatever that function says — including a refusal for a document
 * that looked correctable here. The two are kept apart so that changing the
 * authority rule in the database cannot be silently bypassed by a stale client.
 *
 * The rule is intentionally permissive on *paid-ness*: a paid invoice may still
 * be correctable, because a Quick Income sale is paid with no payment row. An
 * earlier version derived the control from `canPay`, which excluded `paid`, and
 * that is precisely what removed the button from every Quick Income sale in
 * production.
 */

/** Roles the void command itself accepts. Kept in step with the SQL gate. */
export const VOID_INVOICE_ROLES = ['owner', 'admin', 'accountant'] as const;

export type VoidInvoiceRole = (typeof VOID_INVOICE_ROLES)[number];

export function roleMayVoidInvoices(role: string | null | undefined): boolean {
  if (!role) return false;
  return (VOID_INVOICE_ROLES as readonly string[]).includes(role);
}

/**
 * True when the Void control should be offered for this invoice, ignoring who
 * is looking at it.
 *
 *   * POS invoices are excluded: they are corrected from POS Sales History, and
 *     the server refuses them here with that exact wording. Offering a control
 *     whose only possible outcome is a refusal is a worse experience than not
 *     offering it.
 *   * `void` and credit notes are excluded because the void is definitively
 *     impossible, not merely refused.
 *   * Everything else is offered, INCLUDING `paid`. Paid-ness is the state a
 *     Quick Income sale lives in, so hiding on `paid` removes the control from
 *     exactly the documents that need it.
 */
export function mayOfferInvoiceVoid(invoice: {
  status: string;
  invoice_type?: string | null;
  pos_shift_id: string | null;
}): boolean {
  const status = String(invoice.status ?? '');
  if (status === 'void') return false;
  if (invoice.invoice_type === 'credit_note') return false;
  if (invoice.pos_shift_id) return false;
  return true;
}

/** The two predicates together, which is what both call sites ask. */
export function canOfferInvoiceVoid(
  role: string | null | undefined,
  invoice: {
    status: string;
    invoice_type?: string | null;
    /**
     * Required, not optional, on purpose. It was optional, and the list query
     * did not select the column, so every POS row arrived without it and the
     * check below silently never fired. Making it required means a caller that
     * has not loaded the column fails to compile instead of offering a button
     * the server is certain to refuse.
     */
    pos_shift_id: string | null;
  },
): boolean {
  return roleMayVoidInvoices(role) && mayOfferInvoiceVoid(invoice);
}

/* -------------------------------------------------------------------------
 * Payment reversal
 *
 * A row-backed payment can be reversed independently of voiding the invoice.
 * The two controls answer different questions: "this payment was wrong" versus
 * "this document should never have existed", and the second one is only
 * possible once the first has happened — `void_invoice` refuses a paid invoice
 * precisely because reversing the payment is the supported first step.
 * ---------------------------------------------------------------------- */

/** Roles the reversal command itself accepts. Kept in step with the SQL gate. */
export const REVERSE_PAYMENT_ROLES = ['owner', 'admin', 'accountant'] as const;

export type ReversePaymentRole = (typeof REVERSE_PAYMENT_ROLES)[number];

export function roleMayReverseInvoicePayments(role: string | null | undefined): boolean {
  if (!role) return false;
  return (REVERSE_PAYMENT_ROLES as readonly string[]).includes(role);
}

/**
 * True when the Reverse payment control should be offered, ignoring who is
 * looking at it.
 *
 *   * A partially-paid or paid invoice is the only place a reversal can mean
 *     anything: `draft` has no posted payment, `void` has already been reversed.
 *   * POS invoices are excluded for the same reason the void control excludes
 *     them — a POS sale is corrected from POS Sales History, and the server
 *     refuses a reversal with that exact wording.
 *   * A credit note is excluded: it is not a receivable to be un-paid.
 *
 * This deliberately does NOT try to work out whether a payment row exists or
 * whether its settlement journal is single and unambiguous. Only the server can
 * answer that, and `invoice_payment_reversal_eligibility` is asked once the
 * dialog opens, so a mistake here costs one refusal, not a wrong posting.
 */
export function mayOfferPaymentReversal(invoice: {
  status: string;
  invoice_type?: string | null;
  pos_shift_id: string | null;
}): boolean {
  const status = String(invoice.status ?? '');
  if (status !== 'paid' && status !== 'partially_paid') return false;
  if (invoice.invoice_type === 'credit_note') return false;
  if (invoice.pos_shift_id) return false;
  return true;
}

export function canOfferPaymentReversal(
  role: string | null | undefined,
  invoice: {
    status: string;
    invoice_type?: string | null;
    pos_shift_id: string | null;
  },
): boolean {
  return roleMayReverseInvoicePayments(role) && mayOfferPaymentReversal(invoice);
}
