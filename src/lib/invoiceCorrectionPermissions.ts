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
