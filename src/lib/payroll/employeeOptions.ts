/**
 * Option tables for the two employee selects whose database domain is wider than
 * the set a new record may choose.
 *
 * Both columns hold values the forms do not offer, so a controlled <select> that
 * omits them displays the first option while React keeps the real value: the
 * screen misstates the record, and the user cannot tell what saving will do.
 * `enumerationOptions` keeps the current value visible and labelled instead.
 */

/**
 * Employees accept these (employees_employment_type_check). A new record may
 * pick only permanent/contract/casual; part_time and intern exist in data.
 */
export const EMPLOYMENT_TYPE_LABELS: Record<string, string> = {
  permanent: 'payroll.typePermanent',
  contract: 'payroll.typeContract',
  casual: 'payroll.typeCasual',
  part_time: 'payroll.typePartTime',
  intern: 'payroll.typeIntern',
};

/** Offered when creating or editing a record. */
export const EMPLOYMENT_TYPES_OFFERED = ['permanent', 'contract', 'casual'] as const;

/**
 * Members of enum `payment_method`. `mobile_money` is deliberately absent: it is
 * not a member, so choosing it fails the write with 22P02. The two wallet
 * values are what the column actually stores.
 */
export const PAYMENT_METHOD_LABELS: Record<string, string> = {
  bank_transfer: 'payroll.paymentBankTransfer',
  cash: 'payroll.paymentCash',
  airtel_money: 'payroll.paymentAirtelMoney',
  tnm_mpamba: 'payroll.paymentTnmMpamba',
  cheque: 'payroll.paymentCheque',
  card: 'payroll.paymentCard',
  other: 'payroll.paymentOther',
};

/** Offered when creating or editing a record. */
export const PAYMENT_METHODS_OFFERED = ['bank_transfer', 'cash', 'airtel_money', 'tnm_mpamba'] as const;

export interface EnumerationOption {
  value: string;
  labelKey: string;
  /** True when the value is in the column's domain but not in the offered set. */
  legacy: boolean;
}

/**
 * Options for a select, with `current` prepended when it is a legal value the
 * form does not otherwise offer. Preserving it is the point: an edit must not
 * destroy data the form has no control for.
 */
export function enumerationOptions(
  labels: Record<string, string>,
  current: string,
  offered: readonly string[],
): EnumerationOption[] {
  const keepCurrent = current !== '' && Boolean(labels[current]) && !offered.includes(current);
  const values = keepCurrent ? [current, ...offered] : [...offered];
  return values.map((value) => ({
    value,
    labelKey: labels[value] ?? value,
    legacy: !offered.includes(value),
  }));
}
