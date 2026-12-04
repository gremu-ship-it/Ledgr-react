/**
 * Hand-maintained convenience layer on top of the Supabase-generated schema.
 *
 * This file is NEVER touched by `supabase gen types` — only database.generated.ts
 * is. Regenerate that file as often as you like; nothing here will be wiped out.
 *
 * Contains:
 *  - Friendly type aliases for enum values (Currency, AccountType, TaxCode, etc.)
 *  - Row/InsertDto/UpdateDto/TableName helpers for the repository layer
 *
 * If you add a new enum column to the schema, add its alias here after
 * regenerating database.generated.ts — this file won't pick it up automatically.
 */
import type { Database as GeneratedDatabase } from './database.generated'

/**
 * The generated schema augmented only where `20250101000000_base_schema.sql`
 * omitted live-DB defaults (`[CONVENTION]` columns) or PostgreSQL views report
 * non-null columns as nullable in `pg_attribute`.
 *
 * Healthcare tables, views, functions, and enums are NOT overridden here —
 * every healthcare type resolves straight from `database.generated.ts`.
 */
type OverrideRow<T, Patch> = Omit<T, keyof Patch> & Patch;
type PublicSchema = GeneratedDatabase['public'];

type PatchedTables = Omit<
  PublicSchema['Tables'],
  | 'accounts'
  | 'budgets'
  | 'contacts'
  | 'invoice_lines'
  | 'insurance_providers'
  | 'prescriptions'
  | 'products'
> & {
  accounts: Omit<PublicSchema['Tables']['accounts'], 'Insert'> & {
    Insert: Omit<
      PublicSchema['Tables']['accounts']['Insert'],
      'is_bank_account' | 'opening_balance'
    > & {
      is_bank_account?: boolean;
      opening_balance?: number;
    };
  };
  budgets: Omit<PublicSchema['Tables']['budgets'], 'Row' | 'Insert' | 'Update'> & {
    Row: OverrideRow<PublicSchema['Tables']['budgets']['Row'], { status: 'draft' | 'active' | 'closed' }>;
    Insert: OverrideRow<
      PublicSchema['Tables']['budgets']['Insert'],
      { status?: 'draft' | 'active' | 'closed' }
    >;
    Update: OverrideRow<
      PublicSchema['Tables']['budgets']['Update'],
      { status?: 'draft' | 'active' | 'closed' }
    >;
  };
  contacts: Omit<PublicSchema['Tables']['contacts'], 'Insert'> & {
    Insert: Omit<PublicSchema['Tables']['contacts']['Insert'], 'wht_exempt'> & {
      wht_exempt?: boolean;
    };
  };
  invoice_lines: Omit<PublicSchema['Tables']['invoice_lines'], 'Insert'> & {
    Insert: Omit<PublicSchema['Tables']['invoice_lines']['Insert'], 'discount_percent'> & {
      discount_percent?: number;
    };
  };
  // HEALTH-004 Tier-1 (20270130000000_insurance_provider_contact_link.sql):
  // providers carry the AR contact (public.contacts) their payer invoices are
  // issued to; provisioned and synced by insuranceService.
  insurance_providers: Omit<
    PublicSchema['Tables']['insurance_providers'],
    'Row' | 'Insert' | 'Update'
  > & {
    Row: OverrideRow<
      PublicSchema['Tables']['insurance_providers']['Row'],
      { contact_id: string | null }
    >;
    Insert: OverrideRow<
      PublicSchema['Tables']['insurance_providers']['Insert'],
      { contact_id?: string | null }
    >;
    Update: OverrideRow<
      PublicSchema['Tables']['insurance_providers']['Update'],
      { contact_id?: string | null }
    >;
  };
  // DEF-10a server-side safety guard (20270129000000_healthcare_prescription_safety_guard.sql):
  // the four audit columns are server-owned; the client supplies only the override
  // justification (the actor is stamped by the trigger from auth.uid()).
  prescriptions: Omit<
    PublicSchema['Tables']['prescriptions'],
    'Row' | 'Insert' | 'Update'
  > & {
    Row: OverrideRow<
      PublicSchema['Tables']['prescriptions']['Row'],
      {
        safety_confirmed_by: string | null;
        safety_confirmed_at: string | null;
        safety_override_reason: string | null;
        safety_warnings: string | null;
      }
    >;
    Insert: OverrideRow<
      PublicSchema['Tables']['prescriptions']['Insert'],
      {
        safety_confirmed_by?: string | null;
        safety_confirmed_at?: string | null;
        safety_override_reason?: string | null;
        safety_warnings?: string | null;
      }
    >;
    Update: OverrideRow<
      PublicSchema['Tables']['prescriptions']['Update'],
      {
        safety_confirmed_by?: string | null;
        safety_confirmed_at?: string | null;
        safety_override_reason?: string | null;
        safety_warnings?: string | null;
      }
    >;
  };
  products: Omit<PublicSchema['Tables']['products'], 'Insert'> & {
    Insert: Omit<
      PublicSchema['Tables']['products']['Insert'],
      'purchase_tax_code' | 'sales_tax_code'
    > & {
      purchase_tax_code?: PublicSchema['Tables']['products']['Insert']['purchase_tax_code'];
      sales_tax_code?: PublicSchema['Tables']['products']['Insert']['sales_tax_code'];
    };
  };
};

type PatchedViews = Omit<
  PublicSchema['Views'],
  'v_partner_client_activity' | 'v_partner_client_usage'
> & {
  v_partner_client_activity: Omit<PublicSchema['Views']['v_partner_client_activity'], 'Row'> & {
    Row: {
      business_id: string;
      business_name: string;
      event_at: string;
      event_id: string;
      event_type: string;
      partner_id: string;
      status: string;
      title: string;
    };
  };
  v_partner_client_usage: Omit<PublicSchema['Views']['v_partner_client_usage'], 'Row'> & {
    Row: OverrideRow<
      PublicSchema['Views']['v_partner_client_usage']['Row'],
      {
        business_id: string;
        business_name: string;
        partner_id: string;
        status: string;
      }
    >;
  };
};

export type Database = Omit<GeneratedDatabase, 'public'> & {
  public: Omit<PublicSchema, 'Tables' | 'Views'> & {
    Tables: PatchedTables;
    Views: PatchedViews;
  };
};

// ---------------------------------------------------------------------------
// Enum convenience aliases — exact members from live DB enum table
// ---------------------------------------------------------------------------
/**
 * DB: was currency_code enum, now text FK -> currencies.code (150+ values).
 * This alias covers only the 8 "primary" currencies pinned in the UI
 * (see currencies.is_primary) for convenience in code that only ever
 * deals with those. For anything accepting an arbitrary currency, use
 * a plain string validated against currencies.code instead.
 */
export type PrimaryCurrency = 'MWK' | 'ZMW' | 'TZS' | 'MZN' | 'USD' | 'EUR' | 'GBP' | 'ZAR';
/** @deprecated Use PrimaryCurrency or a plain string. Kept for existing call sites. */
export type Currency = PrimaryCurrency | 'KES' | 'UGX';
/** DB: account_type */
export type AccountType = 'asset' | 'liability' | 'equity' | 'income' | 'expense';
/** DB: account_subtype — exact 16 members */
export type AccountSubtype =
  | 'current_asset'
  | 'contra_ar'
  | 'non_current_asset'
  | 'fixed_asset'
  | 'current_liability'
  | 'non_current_liability'
  | 'share_capital'
  | 'retained_earnings'
  | 'reserves'
  | 'revenue'
  | 'other_income'
  | 'cost_of_sales'
  | 'operating_expense'
  | 'finance_cost'
  | 'tax_expense'
  | 'depreciation_amortisation';
/**
 * DB: tax_code — exact 10 members.
 * Use lowercase underscore values; uppercase aliases (VAT, WHT, etc.) do NOT exist in the DB.
 */
export type TaxCode =
  | 'vat_standard'   // Standard-rated VAT — 17.5% in Malawi
  | 'vat_zero'       // Zero-rated VAT — 0%
  | 'vat_exempt'     // VAT-exempt supply
  | 'paye'           // Pay As You Earn
  | 'tpr_pension'    // TPR Pension — 10% employer / 5% employee
  | 'wht_15'         // Withholding Tax 15%
  | 'wht_20'         // Withholding Tax 20%
  | 'wht_10'         // Withholding Tax 10%
  | 'cit'            // Corporate Income Tax
  | 'fbt'            // Fringe Benefits Tax
  | 'none';          // No tax / not applicable (schema DEFAULT)
/** DB: payment_method */
export type PaymentMethod =
  | 'cash'
  | 'bank_transfer'
  | 'cheque'
  | 'airtel_money'
  | 'tnm_mpamba'
  | 'card'
  | 'other';
export type BusinessUserRole =
  | 'owner'
  | 'admin'
  | 'accountant'
  | 'payroll_manager'
  | 'supervisor'
  | 'data_entry'
  | 'inventory_manager'
  | 'sales_clerk'
  | 'auditor'
  | 'viewer'
  | 'purchasing_officer'
  | 'warehouse_worker'
  | 'sales_manager'
  | 'customer_service_rep'
  | 'tax_compliance_officer'
  | 'treasury_manager'
  | 'asset_manager'
  | 'board_member'
  | 'branch_manager'
  | 'cashier'
  | 'manager'
  | 'stock_clerk';
/**
 * DB: invoice_status — exact 7 members.
 * 'partial' → 'partially_paid', 'viewed' does NOT exist, 'credit_note' is a status value.
 */
export type InvoiceStatus =
  | 'draft'
  | 'sent'
  | 'partially_paid'
  | 'paid'
  | 'overdue'
  | 'void'
  | 'credit_note';
/** DB: depreciation_method — exact 4 members. */
export type DepreciationMethod =
  | 'straight_line'
  | 'reducing_balance'
  | 'units_of_production'
  | 'sum_of_years_digits';
/**
 * DB: asset_status — exact 5 members.
 * 'written_off' and 'under_maintenance' do NOT exist.
 * Correct values: 'fully_depreciated', 'impaired', 'under_construction'.
 */
export type AssetStatus =
  | 'active'
  | 'disposed'
  | 'fully_depreciated'
  | 'impaired'
  | 'under_construction';
/**
 * DB: stock_movement_type — the labels the migrations actually ship.
 * 'adjustment' and 'transfer' do NOT exist.
 * Correct values use directional suffixes: _in / _out.
 *
 * `issue_out` (20261020500000) and `construction_return_in` (20261024000000) are
 * additive labels; the previous comment claimed "exact 10 members" while omitting
 * `issue_out`, so this union had already drifted from the database.
 */
export type StockMovementType =
  | 'purchase'
  | 'sale'
  | 'adjustment_in'
  | 'adjustment_out'
  | 'transfer_in'
  | 'transfer_out'
  | 'return_in'
  | 'return_out'
  | 'opening_balance'
  | 'write_off'
  | 'issue_out'
  | 'construction_return_in';
/**
 * DB: payroll_status — exact 4 members.
 * 'cancelled' does NOT exist; correct value is 'void'.
 */
export type PayrollRunStatus = 'draft' | 'approved' | 'paid' | 'void';
/** DB: journal_status */
export type JournalEntryStatus = 'draft' | 'posted' | 'reversed';
/**
 * DB: loans.status — text column, documented allowed values.
 * Mirrors the convention used by other status unions in this file.
 */
export type LoanStatus = 'active' | 'paid_off' | 'defaulted' | 'cancelled';
/** DB: share_transactions.transaction_type — text column. */
export type ShareTransactionType = 'issue' | 'buyback';

// ---------------------------------------------------------------------------
// Row / InsertDto / UpdateDto helpers
// ---------------------------------------------------------------------------
type PublicTables = Database['public']['Tables']
type PublicViews = Database['public']['Views']

/** Writable tables only — views have no Insert/Update. */
export type TableName = keyof PublicTables
/** Read-only views (v_ar_ageing, v_asset_register, v_cash_flow, v_reorder_alerts, v_trial_balance, v_partner_client_usage, v_partner_peer_businesses). */
export type ViewName = keyof PublicViews

/** Row works for both tables and views, since views are read-only but still queryable. */
export type Row<T extends TableName | ViewName> = T extends TableName
  ? PublicTables[T]['Row']
  : T extends ViewName
    ? PublicViews[T]['Row']
    : never

/** Insert/Update only make sense for tables — views can't be written to. */
export type InsertDto<T extends TableName> = PublicTables[T]['Insert']
export type UpdateDto<T extends TableName> = PublicTables[T]['Update']

// `Database` (the merged type) is exported at its definition above, so
// existing `import { Database } from '.../database'` call sites keep working.
// Re-export Json, which lives only in the generated file.
export type { Json } from './database.generated'