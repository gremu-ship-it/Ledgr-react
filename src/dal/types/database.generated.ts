// Generated deterministically from supabase/migrations via scripts/database/generate-db-types.mjs

export type Json =
  | string
  | number
  | boolean
  | null
  | { [key: string]: Json | undefined }
  | Json[]

export type Database = {
  graphql_public: {
    Tables: {
      [_ in never]: never
    }
    Views: {
      [_ in never]: never
    }
    Functions: {
      graphql: {
        Args: {
          extensions?: Json
          operationName?: string
          query?: string
          variables?: Json
        }
        Returns: Json
      }
    }
    Enums: {
      [_ in never]: never
    }
    CompositeTypes: {
      [_ in never]: never
    }
  }
  public: {
    Tables: {
      accounting_period_events: {
        Row: {
          action: string
          actor: string | null
          business_id: string
          created_at: string
          id: number
          period_id: string
          reason: string
        }
        Insert: {
          action: string
          actor?: string | null
          business_id: string
          created_at?: string
          id?: number
          period_id: string
          reason: string
        }
        Update: {
          action?: string
          actor?: string | null
          business_id?: string
          created_at?: string
          id?: number
          period_id?: string
          reason?: string
        }
        Relationships: [
          {
            foreignKeyName: "accounting_period_events_business_id_fkey"
            columns: ["business_id"]
            isOneToOne: false
            referencedRelation: "businesses"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "accounting_period_events_period_id_fkey"
            columns: ["period_id"]
            isOneToOne: false
            referencedRelation: "accounting_periods"
            referencedColumns: ["id"]
          },
        ]
      }
      accounting_periods: {
        Row: {
          business_id: string
          closed_at: string | null
          closed_by: string | null
          created_at: string
          id: string
          is_closed: boolean
          name: string
          period_end: string
          period_start: string
          updated_at: string
        }
        Insert: {
          business_id: string
          closed_at?: string | null
          closed_by?: string | null
          created_at?: string
          id?: string
          is_closed: boolean
          name: string
          period_end: string
          period_start: string
          updated_at?: string
        }
        Update: {
          business_id?: string
          closed_at?: string | null
          closed_by?: string | null
          created_at?: string
          id?: string
          is_closed?: boolean
          name?: string
          period_end?: string
          period_start?: string
          updated_at?: string
        }
        Relationships: [
          {
            foreignKeyName: "accounting_periods_business_id_fkey"
            columns: ["business_id"]
            isOneToOne: false
            referencedRelation: "businesses"
            referencedColumns: ["id"]
          },
        ]
      }
      accounts: {
        Row: {
          account_subtype: Database["public"]["Enums"]["account_subtype"] | null
          account_type: Database["public"]["Enums"]["account_type"]
          bank_account_number: string | null
          bank_branch: string | null
          bank_name: string | null
          branch_id: string | null
          business_id: string
          code: string
          created_at: string
          currency: string
          deleted_at: string | null
          department_id: string | null
          description: string | null
          id: string
          is_active: boolean
          is_bank_account: boolean
          is_group: boolean
          is_system: boolean
          mobile_money_number: string | null
          mobile_money_type: string | null
          name: string
          normal_balance: string
          notes: string | null
          opening_balance: number
          opening_balance_date: string | null
          parent_id: string | null
          tax_code: Database["public"]["Enums"]["tax_code"] | null
          updated_at: string
        }
        Insert: {
          account_subtype?: Database["public"]["Enums"]["account_subtype"] | null
          account_type: Database["public"]["Enums"]["account_type"]
          bank_account_number?: string | null
          bank_branch?: string | null
          bank_name?: string | null
          branch_id?: string | null
          business_id: string
          code: string
          created_at?: string
          currency: string
          deleted_at?: string | null
          department_id?: string | null
          description?: string | null
          id?: string
          is_active?: boolean
          is_bank_account: boolean
          is_group: boolean
          is_system: boolean
          mobile_money_number?: string | null
          mobile_money_type?: string | null
          name: string
          normal_balance: string
          notes?: string | null
          opening_balance: number
          opening_balance_date?: string | null
          parent_id?: string | null
          tax_code?: Database["public"]["Enums"]["tax_code"] | null
          updated_at?: string
        }
        Update: {
          account_subtype?: Database["public"]["Enums"]["account_subtype"] | null
          account_type?: Database["public"]["Enums"]["account_type"]
          bank_account_number?: string | null
          bank_branch?: string | null
          bank_name?: string | null
          branch_id?: string | null
          business_id?: string
          code?: string
          created_at?: string
          currency?: string
          deleted_at?: string | null
          department_id?: string | null
          description?: string | null
          id?: string
          is_active?: boolean
          is_bank_account?: boolean
          is_group?: boolean
          is_system?: boolean
          mobile_money_number?: string | null
          mobile_money_type?: string | null
          name?: string
          normal_balance?: string
          notes?: string | null
          opening_balance?: number
          opening_balance_date?: string | null
          parent_id?: string | null
          tax_code?: Database["public"]["Enums"]["tax_code"] | null
          updated_at?: string
        }
        Relationships: [
          {
            foreignKeyName: "accounts_branch_id_fkey"
            columns: ["branch_id"]
            isOneToOne: false
            referencedRelation: "branches"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "accounts_business_id_fkey"
            columns: ["business_id"]
            isOneToOne: false
            referencedRelation: "businesses"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "accounts_currency_fkey"
            columns: ["currency"]
            isOneToOne: false
            referencedRelation: "currencies"
            referencedColumns: ["code"]
          },
          {
            foreignKeyName: "accounts_department_id_fkey"
            columns: ["department_id"]
            isOneToOne: false
            referencedRelation: "departments"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "accounts_parent_id_fkey"
            columns: ["parent_id"]
            isOneToOne: false
            referencedRelation: "accounts"
            referencedColumns: ["id"]
          },
        ]
      }
      ai_anomaly_logs: {
        Row: {
          business_id: string
          category: string
          created_at: string
          description: string
          id: string
          is_resolved: boolean
          metadata: Json
          resolved_at: string | null
          resolved_by: string | null
          severity: string
          source_id: string | null
          source_table: string | null
          title: string
        }
        Insert: {
          business_id: string
          category: string
          created_at?: string
          description: string
          id?: string
          is_resolved?: boolean
          metadata?: Json
          resolved_at?: string | null
          resolved_by?: string | null
          severity: string
          source_id?: string | null
          source_table?: string | null
          title: string
        }
        Update: {
          business_id?: string
          category?: string
          created_at?: string
          description?: string
          id?: string
          is_resolved?: boolean
          metadata?: Json
          resolved_at?: string | null
          resolved_by?: string | null
          severity?: string
          source_id?: string | null
          source_table?: string | null
          title?: string
        }
        Relationships: [
          {
            foreignKeyName: "ai_anomaly_logs_business_id_fkey"
            columns: ["business_id"]
            isOneToOne: false
            referencedRelation: "businesses"
            referencedColumns: ["id"]
          },
        ]
      }
      ai_financial_summaries: {
        Row: {
          business_id: string
          created_at: string
          executive_summary: string
          health_score: number
          id: string
          key_risks: Json
          metrics: Json
          period_end: string
          period_start: string
          recommendations: Json
        }
        Insert: {
          business_id: string
          created_at?: string
          executive_summary: string
          health_score: number
          id?: string
          key_risks?: Json
          metrics?: Json
          period_end: string
          period_start: string
          recommendations?: Json
        }
        Update: {
          business_id?: string
          created_at?: string
          executive_summary?: string
          health_score?: number
          id?: string
          key_risks?: Json
          metrics?: Json
          period_end?: string
          period_start?: string
          recommendations?: Json
        }
        Relationships: [
          {
            foreignKeyName: "ai_financial_summaries_business_id_fkey"
            columns: ["business_id"]
            isOneToOne: false
            referencedRelation: "businesses"
            referencedColumns: ["id"]
          },
        ]
      }
      ai_insights_usage: {
        Row: {
          count: number
          user_id: string
          window_start: string
        }
        Insert: {
          count?: number
          user_id: string
          window_start: string
        }
        Update: {
          count?: number
          user_id?: string
          window_start?: string
        }
        Relationships: []
      }
      api_keys: {
        Row: {
          business_id: string
          created_at: string
          created_by: string | null
          id: string
          key_hash: string
          key_prefix: string
          last_used_at: string | null
          name: string
          revoked_at: string | null
        }
        Insert: {
          business_id: string
          created_at?: string
          created_by?: string | null
          id?: string
          key_hash: string
          key_prefix: string
          last_used_at?: string | null
          name: string
          revoked_at?: string | null
        }
        Update: {
          business_id?: string
          created_at?: string
          created_by?: string | null
          id?: string
          key_hash?: string
          key_prefix?: string
          last_used_at?: string | null
          name?: string
          revoked_at?: string | null
        }
        Relationships: [
          {
            foreignKeyName: "api_keys_business_id_fkey"
            columns: ["business_id"]
            isOneToOne: false
            referencedRelation: "businesses"
            referencedColumns: ["id"]
          },
        ]
      }
      api_usage: {
        Row: {
          api_key: string | null
          api_key_id: string | null
          count: number | null
          created_at: string | null
          id: string
          window_start: string | null
        }
        Insert: {
          api_key?: string | null
          api_key_id?: string | null
          count?: number | null
          created_at?: string | null
          id?: string
          window_start?: string | null
        }
        Update: {
          api_key?: string | null
          api_key_id?: string | null
          count?: number | null
          created_at?: string | null
          id?: string
          window_start?: string | null
        }
        Relationships: [
          {
            foreignKeyName: "api_usage_api_key_id_fkey"
            columns: ["api_key_id"]
            isOneToOne: false
            referencedRelation: "api_keys"
            referencedColumns: ["id"]
          },
        ]
      }
      approval_history: {
        Row: {
          acted_at: string
          acted_by: string
          action: string
          comments: string | null
          id: number
          request_id: string
          step_order: number
        }
        Insert: {
          acted_at?: string
          acted_by: string
          action: string
          comments?: string | null
          id?: number
          request_id: string
          step_order: number
        }
        Update: {
          acted_at?: string
          acted_by?: string
          action?: string
          comments?: string | null
          id?: number
          request_id?: string
          step_order?: number
        }
        Relationships: [
          {
            foreignKeyName: "approval_history_request_id_fkey"
            columns: ["request_id"]
            isOneToOne: false
            referencedRelation: "approval_requests"
            referencedColumns: ["id"]
          },
        ]
      }
      approval_request_steps: {
        Row: {
          description: string | null
          request_id: string
          required_role: Database["public"]["Enums"]["user_role"]
          step_order: number
        }
        Insert: {
          description?: string | null
          request_id: string
          required_role: Database["public"]["Enums"]["user_role"]
          step_order: number
        }
        Update: {
          description?: string | null
          request_id?: string
          required_role?: Database["public"]["Enums"]["user_role"]
          step_order?: number
        }
        Relationships: [
          {
            foreignKeyName: "approval_request_steps_request_id_fkey"
            columns: ["request_id"]
            isOneToOne: false
            referencedRelation: "approval_requests"
            referencedColumns: ["id"]
          },
        ]
      }
      approval_requests: {
        Row: {
          business_id: string
          completed_at: string | null
          current_step: number
          document_id: string
          document_snapshot: Json
          document_type: string
          id: string
          requested_at: string
          requested_by: string
          status: string
          workflow_id: string
        }
        Insert: {
          business_id: string
          completed_at?: string | null
          current_step?: number
          document_id: string
          document_snapshot: Json
          document_type: string
          id?: string
          requested_at?: string
          requested_by: string
          status?: string
          workflow_id: string
        }
        Update: {
          business_id?: string
          completed_at?: string | null
          current_step?: number
          document_id?: string
          document_snapshot?: Json
          document_type?: string
          id?: string
          requested_at?: string
          requested_by?: string
          status?: string
          workflow_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "approval_requests_business_id_fkey"
            columns: ["business_id"]
            isOneToOne: false
            referencedRelation: "businesses"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "approval_requests_workflow_id_fkey"
            columns: ["workflow_id"]
            isOneToOne: false
            referencedRelation: "approval_workflows"
            referencedColumns: ["id"]
          },
        ]
      }
      approval_workflow_steps: {
        Row: {
          description: string | null
          id: string
          required_role: Database["public"]["Enums"]["user_role"]
          step_order: number
          workflow_id: string
        }
        Insert: {
          description?: string | null
          id?: string
          required_role: Database["public"]["Enums"]["user_role"]
          step_order: number
          workflow_id: string
        }
        Update: {
          description?: string | null
          id?: string
          required_role?: Database["public"]["Enums"]["user_role"]
          step_order?: number
          workflow_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "approval_workflow_steps_workflow_id_fkey"
            columns: ["workflow_id"]
            isOneToOne: false
            referencedRelation: "approval_workflows"
            referencedColumns: ["id"]
          },
        ]
      }
      approval_workflows: {
        Row: {
          business_id: string
          created_at: string
          document_type: string
          id: string
          is_active: boolean
          name: string
          updated_at: string
        }
        Insert: {
          business_id: string
          created_at?: string
          document_type: string
          id?: string
          is_active?: boolean
          name: string
          updated_at?: string
        }
        Update: {
          business_id?: string
          created_at?: string
          document_type?: string
          id?: string
          is_active?: boolean
          name?: string
          updated_at?: string
        }
        Relationships: [
          {
            foreignKeyName: "approval_workflows_business_id_fkey"
            columns: ["business_id"]
            isOneToOne: false
            referencedRelation: "businesses"
            referencedColumns: ["id"]
          },
        ]
      }
      asset_categories: {
        Row: {
          accumulated_dep_account_id: string | null
          asset_account_id: string | null
          business_id: string
          created_at: string
          dep_expense_account_id: string | null
          depreciation_method: Database["public"]["Enums"]["depreciation_method"]
          id: string
          is_active: boolean
          is_depreciable: boolean
          mra_depreciation_rate: number | null
          name: string
          residual_percent: number
          useful_life_years: number | null
        }
        Insert: {
          accumulated_dep_account_id?: string | null
          asset_account_id?: string | null
          business_id: string
          created_at?: string
          dep_expense_account_id?: string | null
          depreciation_method: Database["public"]["Enums"]["depreciation_method"]
          id?: string
          is_active?: boolean
          is_depreciable?: boolean
          mra_depreciation_rate?: number | null
          name: string
          residual_percent: number
          useful_life_years?: number | null
        }
        Update: {
          accumulated_dep_account_id?: string | null
          asset_account_id?: string | null
          business_id?: string
          created_at?: string
          dep_expense_account_id?: string | null
          depreciation_method?: Database["public"]["Enums"]["depreciation_method"]
          id?: string
          is_active?: boolean
          is_depreciable?: boolean
          mra_depreciation_rate?: number | null
          name?: string
          residual_percent?: number
          useful_life_years?: number | null
        }
        Relationships: [
          {
            foreignKeyName: "asset_categories_accumulated_dep_account_id_fkey"
            columns: ["accumulated_dep_account_id"]
            isOneToOne: false
            referencedRelation: "accounts"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "asset_categories_asset_account_id_fkey"
            columns: ["asset_account_id"]
            isOneToOne: false
            referencedRelation: "accounts"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "asset_categories_business_id_fkey"
            columns: ["business_id"]
            isOneToOne: false
            referencedRelation: "businesses"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "asset_categories_dep_expense_account_id_fkey"
            columns: ["dep_expense_account_id"]
            isOneToOne: false
            referencedRelation: "accounts"
            referencedColumns: ["id"]
          },
        ]
      }
      audit_log: {
        Row: {
          business_id: string
          changed_fields: string[] | null
          entry_hash: string | null
          event_type: string
          id: number
          ip_address: string | null
          new_values: Json | null
          notes: string | null
          occurred_at: string
          old_values: Json | null
          prev_hash: string | null
          resource_id: string | null
          resource_ref: string | null
          resource_type: string
          session_id: string | null
          user_agent: string | null
          user_email: string | null
          user_id: string | null
        }
        Insert: {
          business_id: string
          changed_fields?: string[] | null
          entry_hash?: string | null
          event_type: string
          id?: number
          ip_address?: string | null
          new_values?: Json | null
          notes?: string | null
          occurred_at: string
          old_values?: Json | null
          prev_hash?: string | null
          resource_id?: string | null
          resource_ref?: string | null
          resource_type: string
          session_id?: string | null
          user_agent?: string | null
          user_email?: string | null
          user_id?: string | null
        }
        Update: {
          business_id?: string
          changed_fields?: string[] | null
          entry_hash?: string | null
          event_type?: string
          id?: number
          ip_address?: string | null
          new_values?: Json | null
          notes?: string | null
          occurred_at?: string
          old_values?: Json | null
          prev_hash?: string | null
          resource_id?: string | null
          resource_ref?: string | null
          resource_type?: string
          session_id?: string | null
          user_agent?: string | null
          user_email?: string | null
          user_id?: string | null
        }
        Relationships: []
      }
      bank_accounts: {
        Row: {
          account_id: string
          account_number: string
          bank_name: string
          branch_name: string | null
          business_id: string
          created_at: string
          currency: string
          id: string
          is_active: boolean
          updated_at: string
        }
        Insert: {
          account_id: string
          account_number: string
          bank_name: string
          branch_name?: string | null
          business_id: string
          created_at?: string
          currency?: string
          id?: string
          is_active?: boolean
          updated_at?: string
        }
        Update: {
          account_id?: string
          account_number?: string
          bank_name?: string
          branch_name?: string | null
          business_id?: string
          created_at?: string
          currency?: string
          id?: string
          is_active?: boolean
          updated_at?: string
        }
        Relationships: [
          {
            foreignKeyName: "bank_accounts_account_id_fkey"
            columns: ["account_id"]
            isOneToOne: false
            referencedRelation: "accounts"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "bank_accounts_business_id_fkey"
            columns: ["business_id"]
            isOneToOne: false
            referencedRelation: "businesses"
            referencedColumns: ["id"]
          },
        ]
      }
      bank_reconciliation_matches: {
        Row: {
          business_id: string
          id: string
          is_auto_match: boolean
          journal_line_id: string
          matched_amount: number
          matched_at: string
          matched_by: string
          statement_line_id: string
        }
        Insert: {
          business_id: string
          id?: string
          is_auto_match?: boolean
          journal_line_id: string
          matched_amount: number
          matched_at?: string
          matched_by: string
          statement_line_id: string
        }
        Update: {
          business_id?: string
          id?: string
          is_auto_match?: boolean
          journal_line_id?: string
          matched_amount?: number
          matched_at?: string
          matched_by?: string
          statement_line_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "bank_reconciliation_matches_business_id_fkey"
            columns: ["business_id"]
            isOneToOne: false
            referencedRelation: "businesses"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "bank_reconciliation_matches_journal_line_id_fkey"
            columns: ["journal_line_id"]
            isOneToOne: false
            referencedRelation: "journal_lines"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "bank_reconciliation_matches_statement_line_id_fkey"
            columns: ["statement_line_id"]
            isOneToOne: false
            referencedRelation: "bank_statement_lines"
            referencedColumns: ["id"]
          },
        ]
      }
      bank_statement_import_metadata: {
        Row: {
          business_id: string
          created_at: string
          period_start: string
          statement_id: string
        }
        Insert: {
          business_id: string
          created_at?: string
          period_start: string
          statement_id: string
        }
        Update: {
          business_id?: string
          created_at?: string
          period_start?: string
          statement_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "bank_statement_import_metadata_business_id_fkey"
            columns: ["business_id"]
            isOneToOne: false
            referencedRelation: "businesses"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "bank_statement_import_metadata_statement_id_fkey"
            columns: ["statement_id"]
            isOneToOne: true
            referencedRelation: "bank_statements"
            referencedColumns: ["id"]
          },
        ]
      }
      bank_statement_lines: {
        Row: {
          balance: number | null
          business_id: string
          created_at: string
          credit_amount: number
          debit_amount: number
          description: string
          id: string
          is_reconciled: boolean
          journal_line_id: string | null
          locked_at: string | null
          match_confidence: number | null
          match_method: string | null
          reference: string | null
          statement_id: string
          transaction_date: string
        }
        Insert: {
          balance?: number | null
          business_id: string
          created_at?: string
          credit_amount: number
          debit_amount: number
          description: string
          id?: string
          is_reconciled: boolean
          journal_line_id?: string | null
          locked_at?: string | null
          match_confidence?: number | null
          match_method?: string | null
          reference?: string | null
          statement_id: string
          transaction_date: string
        }
        Update: {
          balance?: number | null
          business_id?: string
          created_at?: string
          credit_amount?: number
          debit_amount?: number
          description?: string
          id?: string
          is_reconciled?: boolean
          journal_line_id?: string | null
          locked_at?: string | null
          match_confidence?: number | null
          match_method?: string | null
          reference?: string | null
          statement_id?: string
          transaction_date?: string
        }
        Relationships: [
          {
            foreignKeyName: "bank_statement_lines_business_id_fkey"
            columns: ["business_id"]
            isOneToOne: false
            referencedRelation: "businesses"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "bank_statement_lines_journal_line_id_fkey"
            columns: ["journal_line_id"]
            isOneToOne: false
            referencedRelation: "journal_lines"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "bank_statement_lines_statement_id_fkey"
            columns: ["statement_id"]
            isOneToOne: false
            referencedRelation: "bank_statements"
            referencedColumns: ["id"]
          },
        ]
      }
      bank_statements: {
        Row: {
          account_id: string
          business_id: string
          closing_balance: number
          created_at: string
          id: string
          is_locked: boolean
          locked_at: string | null
          opening_balance: number
          reconciled_at: string | null
          reconciled_by: string | null
          source: string | null
          statement_date: string
          uploaded_by: string | null
        }
        Insert: {
          account_id: string
          business_id: string
          closing_balance: number
          created_at?: string
          id?: string
          is_locked?: boolean
          locked_at?: string | null
          opening_balance: number
          reconciled_at?: string | null
          reconciled_by?: string | null
          source?: string | null
          statement_date: string
          uploaded_by?: string | null
        }
        Update: {
          account_id?: string
          business_id?: string
          closing_balance?: number
          created_at?: string
          id?: string
          is_locked?: boolean
          locked_at?: string | null
          opening_balance?: number
          reconciled_at?: string | null
          reconciled_by?: string | null
          source?: string | null
          statement_date?: string
          uploaded_by?: string | null
        }
        Relationships: [
          {
            foreignKeyName: "bank_statements_account_id_fkey"
            columns: ["account_id"]
            isOneToOne: false
            referencedRelation: "accounts"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "bank_statements_business_id_fkey"
            columns: ["business_id"]
            isOneToOne: false
            referencedRelation: "businesses"
            referencedColumns: ["id"]
          },
        ]
      }
      bed_allocations: {
        Row: {
          admission_id: string
          assigned_at: string
          bed_id: string
          billing_mode: string
          branch_id: string | null
          business_id: string
          created_at: string
          daily_rate_applied: number
          id: string
          released_at: string | null
          transfer_reason: string | null
        }
        Insert: {
          admission_id: string
          assigned_at?: string
          bed_id: string
          billing_mode?: string
          branch_id?: string | null
          business_id: string
          created_at?: string
          daily_rate_applied: number
          id?: string
          released_at?: string | null
          transfer_reason?: string | null
        }
        Update: {
          admission_id?: string
          assigned_at?: string
          bed_id?: string
          billing_mode?: string
          branch_id?: string | null
          business_id?: string
          created_at?: string
          daily_rate_applied?: number
          id?: string
          released_at?: string | null
          transfer_reason?: string | null
        }
        Relationships: [
          {
            foreignKeyName: "bed_allocations_admission_id_fkey"
            columns: ["admission_id"]
            isOneToOne: false
            referencedRelation: "patient_admissions"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "bed_allocations_bed_id_fkey"
            columns: ["bed_id"]
            isOneToOne: false
            referencedRelation: "hospital_beds"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "bed_allocations_branch_id_fkey"
            columns: ["branch_id"]
            isOneToOne: false
            referencedRelation: "branches"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "bed_allocations_business_id_fkey"
            columns: ["business_id"]
            isOneToOne: false
            referencedRelation: "businesses"
            referencedColumns: ["id"]
          },
        ]
      }
      boq_items: {
        Row: {
          amount: number
          boq_version_id: string
          business_id: string
          cost_code: string | null
          description: string
          id: string
          is_provisional: boolean
          item_number: string
          notes: string | null
          product_id: string | null
          quantity: number
          rate: number
          section_id: string
          sort_order: number
          unit_of_measure: string
        }
        Insert: {
          amount?: number
          boq_version_id: string
          business_id: string
          cost_code?: string | null
          description: string
          id?: string
          is_provisional?: boolean
          item_number: string
          notes?: string | null
          product_id?: string | null
          quantity?: number
          rate?: number
          section_id: string
          sort_order?: number
          unit_of_measure?: string
        }
        Update: {
          amount?: number
          boq_version_id?: string
          business_id?: string
          cost_code?: string | null
          description?: string
          id?: string
          is_provisional?: boolean
          item_number?: string
          notes?: string | null
          product_id?: string | null
          quantity?: number
          rate?: number
          section_id?: string
          sort_order?: number
          unit_of_measure?: string
        }
        Relationships: [
          {
            foreignKeyName: "boq_items_boq_version_id_fkey"
            columns: ["boq_version_id"]
            isOneToOne: false
            referencedRelation: "boq_versions"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "boq_items_business_id_fkey"
            columns: ["business_id"]
            isOneToOne: false
            referencedRelation: "businesses"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "boq_items_product_id_fkey"
            columns: ["product_id"]
            isOneToOne: false
            referencedRelation: "products"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "boq_items_section_id_fkey"
            columns: ["section_id"]
            isOneToOne: false
            referencedRelation: "boq_sections"
            referencedColumns: ["id"]
          },
        ]
      }
      boq_sections: {
        Row: {
          boq_version_id: string
          business_id: string
          code: string
          description: string | null
          id: string
          level: number
          parent_section_id: string | null
          sort_order: number
          title: string
        }
        Insert: {
          boq_version_id: string
          business_id: string
          code: string
          description?: string | null
          id?: string
          level?: number
          parent_section_id?: string | null
          sort_order?: number
          title: string
        }
        Update: {
          boq_version_id?: string
          business_id?: string
          code?: string
          description?: string | null
          id?: string
          level?: number
          parent_section_id?: string | null
          sort_order?: number
          title?: string
        }
        Relationships: [
          {
            foreignKeyName: "boq_sections_boq_version_id_fkey"
            columns: ["boq_version_id"]
            isOneToOne: false
            referencedRelation: "boq_versions"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "boq_sections_business_id_fkey"
            columns: ["business_id"]
            isOneToOne: false
            referencedRelation: "businesses"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "boq_sections_parent_section_id_boq_version_id_business_id_fkey"
            columns: ["parent_section_id","boq_version_id","business_id"]
            isOneToOne: false
            referencedRelation: "boq_sections"
            referencedColumns: ["id","boq_version_id","business_id"]
          },
          {
            foreignKeyName: "boq_sections_parent_section_id_fkey"
            columns: ["parent_section_id"]
            isOneToOne: false
            referencedRelation: "boq_sections"
            referencedColumns: ["id"]
          },
        ]
      }
      boq_versions: {
        Row: {
          business_id: string
          created_at: string
          created_by: string | null
          currency: string
          id: string
          notes: string | null
          project_id: string
          status: string
          total_value: number
          version_label: string | null
          version_number: number
        }
        Insert: {
          business_id: string
          created_at?: string
          created_by?: string | null
          currency?: string
          id?: string
          notes?: string | null
          project_id: string
          status?: string
          total_value?: number
          version_label?: string | null
          version_number: number
        }
        Update: {
          business_id?: string
          created_at?: string
          created_by?: string | null
          currency?: string
          id?: string
          notes?: string | null
          project_id?: string
          status?: string
          total_value?: number
          version_label?: string | null
          version_number?: number
        }
        Relationships: [
          {
            foreignKeyName: "boq_versions_business_id_fkey"
            columns: ["business_id"]
            isOneToOne: false
            referencedRelation: "businesses"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "boq_versions_project_id_fkey"
            columns: ["project_id"]
            isOneToOne: false
            referencedRelation: "construction_projects"
            referencedColumns: ["id"]
          },
        ]
      }
      branches: {
        Row: {
          business_id: string
          code: string | null
          created_at: string
          deleted_at: string | null
          id: string
          is_active: boolean
          location: string | null
          manager_id: string | null
          name: string
          updated_at: string
        }
        Insert: {
          business_id: string
          code?: string | null
          created_at?: string
          deleted_at?: string | null
          id?: string
          is_active?: boolean
          location?: string | null
          manager_id?: string | null
          name: string
          updated_at?: string
        }
        Update: {
          business_id?: string
          code?: string | null
          created_at?: string
          deleted_at?: string | null
          id?: string
          is_active?: boolean
          location?: string | null
          manager_id?: string | null
          name?: string
          updated_at?: string
        }
        Relationships: [
          {
            foreignKeyName: "branches_business_id_fkey"
            columns: ["business_id"]
            isOneToOne: false
            referencedRelation: "businesses"
            referencedColumns: ["id"]
          },
        ]
      }
      budget_lines: {
        Row: {
          account_id: string
          annual_total: number | null
          branch_id: string | null
          budget_id: string
          business_id: string
          created_at: string
          department_id: string | null
          id: string
          m01_amount: number
          m02_amount: number
          m03_amount: number
          m04_amount: number
          m05_amount: number
          m06_amount: number
          m07_amount: number
          m08_amount: number
          m09_amount: number
          m10_amount: number
          m11_amount: number
          m12_amount: number
          notes: string | null
        }
        Insert: {
          account_id: string
          annual_total?: number | null
          branch_id?: string | null
          budget_id: string
          business_id: string
          created_at?: string
          department_id?: string | null
          id?: string
          m01_amount: number
          m02_amount: number
          m03_amount: number
          m04_amount: number
          m05_amount: number
          m06_amount: number
          m07_amount: number
          m08_amount: number
          m09_amount: number
          m10_amount: number
          m11_amount: number
          m12_amount: number
          notes?: string | null
        }
        Update: {
          account_id?: string
          annual_total?: number | null
          branch_id?: string | null
          budget_id?: string
          business_id?: string
          created_at?: string
          department_id?: string | null
          id?: string
          m01_amount?: number
          m02_amount?: number
          m03_amount?: number
          m04_amount?: number
          m05_amount?: number
          m06_amount?: number
          m07_amount?: number
          m08_amount?: number
          m09_amount?: number
          m10_amount?: number
          m11_amount?: number
          m12_amount?: number
          notes?: string | null
        }
        Relationships: [
          {
            foreignKeyName: "budget_lines_account_id_fkey"
            columns: ["account_id"]
            isOneToOne: false
            referencedRelation: "accounts"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "budget_lines_branch_id_fkey"
            columns: ["branch_id"]
            isOneToOne: false
            referencedRelation: "branches"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "budget_lines_budget_id_fkey"
            columns: ["budget_id"]
            isOneToOne: false
            referencedRelation: "budgets"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "budget_lines_business_id_fkey"
            columns: ["business_id"]
            isOneToOne: false
            referencedRelation: "businesses"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "budget_lines_department_id_fkey"
            columns: ["department_id"]
            isOneToOne: false
            referencedRelation: "departments"
            referencedColumns: ["id"]
          },
        ]
      }
      budgets: {
        Row: {
          business_id: string
          created_at: string
          created_by: string | null
          fiscal_year: string
          id: string
          is_active: boolean
          name: string
          notes: string | null
          period_end: string
          period_start: string
          status: string
          updated_at: string
        }
        Insert: {
          business_id: string
          created_at?: string
          created_by?: string | null
          fiscal_year: string
          id?: string
          is_active?: boolean
          name: string
          notes?: string | null
          period_end: string
          period_start: string
          status?: string
          updated_at?: string
        }
        Update: {
          business_id?: string
          created_at?: string
          created_by?: string | null
          fiscal_year?: string
          id?: string
          is_active?: boolean
          name?: string
          notes?: string | null
          period_end?: string
          period_start?: string
          status?: string
          updated_at?: string
        }
        Relationships: [
          {
            foreignKeyName: "budgets_business_id_fkey"
            columns: ["business_id"]
            isOneToOne: false
            referencedRelation: "businesses"
            referencedColumns: ["id"]
          },
        ]
      }
      business_invitations: {
        Row: {
          accepted_at: string | null
          accepted_by: string | null
          business_id: string
          clinical_role: string | null
          email: string | null
          expires_at: string
          id: string
          invited_at: string
          invited_by: string | null
          phone: string | null
          role: Database["public"]["Enums"]["user_role"]
          role_assignment_authorized: boolean
          token: string
        }
        Insert: {
          accepted_at?: string | null
          accepted_by?: string | null
          business_id: string
          clinical_role?: string | null
          email?: string | null
          expires_at?: string
          id?: string
          invited_at?: string
          invited_by?: string | null
          phone?: string | null
          role: Database["public"]["Enums"]["user_role"]
          role_assignment_authorized?: boolean
          token: string
        }
        Update: {
          accepted_at?: string | null
          accepted_by?: string | null
          business_id?: string
          clinical_role?: string | null
          email?: string | null
          expires_at?: string
          id?: string
          invited_at?: string
          invited_by?: string | null
          phone?: string | null
          role?: Database["public"]["Enums"]["user_role"]
          role_assignment_authorized?: boolean
          token?: string
        }
        Relationships: [
          {
            foreignKeyName: "business_invitations_business_id_fkey"
            columns: ["business_id"]
            isOneToOne: false
            referencedRelation: "businesses"
            referencedColumns: ["id"]
          },
        ]
      }
      business_terms_acceptances: {
        Row: {
          accepted_at: string
          business_id: string
          created_at: string
          id: string
          terms_version: string
          user_id: string
        }
        Insert: {
          accepted_at?: string
          business_id: string
          created_at?: string
          id?: string
          terms_version: string
          user_id: string
        }
        Update: {
          accepted_at?: string
          business_id?: string
          created_at?: string
          id?: string
          terms_version?: string
          user_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "business_terms_acceptances_business_id_fkey"
            columns: ["business_id"]
            isOneToOne: false
            referencedRelation: "businesses"
            referencedColumns: ["id"]
          },
        ]
      }
      business_users: {
        Row: {
          accepted_at: string | null
          branch_id: string | null
          business_id: string
          clinical_role: string | null
          created_at: string
          id: string
          invitation_expires_at: string | null
          invitation_token: string | null
          invited_at: string | null
          invited_by: string | null
          is_active: boolean
          role: Database["public"]["Enums"]["user_role"]
          updated_at: string
          user_id: string
        }
        Insert: {
          accepted_at?: string | null
          branch_id?: string | null
          business_id: string
          clinical_role?: string | null
          created_at?: string
          id?: string
          invitation_expires_at?: string | null
          invitation_token?: string | null
          invited_at?: string | null
          invited_by?: string | null
          is_active?: boolean
          role: Database["public"]["Enums"]["user_role"]
          updated_at?: string
          user_id: string
        }
        Update: {
          accepted_at?: string | null
          branch_id?: string | null
          business_id?: string
          clinical_role?: string | null
          created_at?: string
          id?: string
          invitation_expires_at?: string | null
          invitation_token?: string | null
          invited_at?: string | null
          invited_by?: string | null
          is_active?: boolean
          role?: Database["public"]["Enums"]["user_role"]
          updated_at?: string
          user_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "business_users_branch_id_fkey"
            columns: ["branch_id"]
            isOneToOne: false
            referencedRelation: "branches"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "business_users_business_id_fkey"
            columns: ["business_id"]
            isOneToOne: false
            referencedRelation: "businesses"
            referencedColumns: ["id"]
          },
        ]
      }
      businesses: {
        Row: {
          address_line1: string | null
          address_line2: string | null
          base_currency: string
          brand_color: string | null
          capability_overrides: Json
          city: string | null
          coa_template: string
          country: string | null
          created_at: string
          default_payment_method: Database["public"]["Enums"]["payment_method"] | null
          deleted_at: string | null
          email: string | null
          expense_next_number: number
          expense_prefix: string | null
          financial_year_start: string
          healthcare_tax_mode: string
          healthcare_taxable_categories: string[]
          id: string
          invoice_next_number: number
          invoice_prefix: string | null
          is_active: boolean
          logo_url: string | null
          name: string
          operating_models: string[]
          organisation_type: string
          payroll_next_number: number
          payroll_prefix: string | null
          phone: string | null
          plan_expires_at: string | null
          plan_tier: string
          plan_updated_at: string | null
          registration_number: string | null
          timezone: string
          tpin: string | null
          trading_name: string | null
          updated_at: string
          vat_number: string | null
          vat_period: string | null
          vat_registered: boolean
          website: string | null
        }
        Insert: {
          address_line1?: string | null
          address_line2?: string | null
          base_currency: string
          brand_color?: string | null
          capability_overrides?: Json
          city?: string | null
          coa_template: string
          country?: string | null
          created_at?: string
          default_payment_method?: Database["public"]["Enums"]["payment_method"] | null
          deleted_at?: string | null
          email?: string | null
          expense_next_number: number
          expense_prefix?: string | null
          financial_year_start: string
          healthcare_tax_mode?: string
          healthcare_taxable_categories?: string[]
          id?: string
          invoice_next_number: number
          invoice_prefix?: string | null
          is_active?: boolean
          logo_url?: string | null
          name: string
          operating_models?: string[]
          organisation_type?: string
          payroll_next_number: number
          payroll_prefix?: string | null
          phone?: string | null
          plan_expires_at?: string | null
          plan_tier?: string
          plan_updated_at?: string | null
          registration_number?: string | null
          timezone: string
          tpin?: string | null
          trading_name?: string | null
          updated_at?: string
          vat_number?: string | null
          vat_period?: string | null
          vat_registered: boolean
          website?: string | null
        }
        Update: {
          address_line1?: string | null
          address_line2?: string | null
          base_currency?: string
          brand_color?: string | null
          capability_overrides?: Json
          city?: string | null
          coa_template?: string
          country?: string | null
          created_at?: string
          default_payment_method?: Database["public"]["Enums"]["payment_method"] | null
          deleted_at?: string | null
          email?: string | null
          expense_next_number?: number
          expense_prefix?: string | null
          financial_year_start?: string
          healthcare_tax_mode?: string
          healthcare_taxable_categories?: string[]
          id?: string
          invoice_next_number?: number
          invoice_prefix?: string | null
          is_active?: boolean
          logo_url?: string | null
          name?: string
          operating_models?: string[]
          organisation_type?: string
          payroll_next_number?: number
          payroll_prefix?: string | null
          phone?: string | null
          plan_expires_at?: string | null
          plan_tier?: string
          plan_updated_at?: string | null
          registration_number?: string | null
          timezone?: string
          tpin?: string | null
          trading_name?: string | null
          updated_at?: string
          vat_number?: string | null
          vat_period?: string | null
          vat_registered?: boolean
          website?: string | null
        }
        Relationships: [
          {
            foreignKeyName: "businesses_base_currency_fkey"
            columns: ["base_currency"]
            isOneToOne: false
            referencedRelation: "currencies"
            referencedColumns: ["code"]
          },
        ]
      }
      cash_deposit_lines: {
        Row: {
          amount: number
          business_id: string
          created_at: string
          deposit_id: string
          description: string | null
          id: string
          line_number: number
          source_account_id: string
        }
        Insert: {
          amount: number
          business_id: string
          created_at?: string
          deposit_id: string
          description?: string | null
          id?: string
          line_number: number
          source_account_id: string
        }
        Update: {
          amount?: number
          business_id?: string
          created_at?: string
          deposit_id?: string
          description?: string | null
          id?: string
          line_number?: number
          source_account_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "cash_deposit_lines_business_id_fkey"
            columns: ["business_id"]
            isOneToOne: false
            referencedRelation: "businesses"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "cash_deposit_lines_parent_fk"
            columns: ["business_id","deposit_id"]
            isOneToOne: false
            referencedRelation: "cash_deposits"
            referencedColumns: ["business_id","id"]
          },
          {
            foreignKeyName: "cash_deposit_lines_source_account_id_fkey"
            columns: ["source_account_id"]
            isOneToOne: false
            referencedRelation: "accounts"
            referencedColumns: ["id"]
          },
        ]
      }
      cash_deposits: {
        Row: {
          bank_account_id: string
          business_id: string
          created_at: string
          created_by: string | null
          deposit_date: string
          id: string
          journal_entry_id: string | null
          notes: string | null
          posted_at: string | null
          posted_by: string | null
          reference: string | null
          status: string
          updated_at: string
          void_reason: string | null
          voided_at: string | null
        }
        Insert: {
          bank_account_id: string
          business_id: string
          created_at?: string
          created_by?: string | null
          deposit_date: string
          id?: string
          journal_entry_id?: string | null
          notes?: string | null
          posted_at?: string | null
          posted_by?: string | null
          reference?: string | null
          status?: string
          updated_at?: string
          void_reason?: string | null
          voided_at?: string | null
        }
        Update: {
          bank_account_id?: string
          business_id?: string
          created_at?: string
          created_by?: string | null
          deposit_date?: string
          id?: string
          journal_entry_id?: string | null
          notes?: string | null
          posted_at?: string | null
          posted_by?: string | null
          reference?: string | null
          status?: string
          updated_at?: string
          void_reason?: string | null
          voided_at?: string | null
        }
        Relationships: [
          {
            foreignKeyName: "cash_deposits_bank_account_id_fkey"
            columns: ["bank_account_id"]
            isOneToOne: false
            referencedRelation: "accounts"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "cash_deposits_business_id_fkey"
            columns: ["business_id"]
            isOneToOne: false
            referencedRelation: "businesses"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "cash_deposits_journal_entry_id_fkey"
            columns: ["journal_entry_id"]
            isOneToOne: false
            referencedRelation: "journal_entries"
            referencedColumns: ["id"]
          },
        ]
      }
      cash_forecast_scenarios: {
        Row: {
          business_id: string
          created_at: string
          created_by: string
          horizon_months: number
          id: string
          include_construction: boolean
          name: string
          payable_delay_days: number
          payroll_growth_percent: number
          receivable_delay_days: number
          updated_at: string
        }
        Insert: {
          business_id: string
          created_at?: string
          created_by: string
          horizon_months?: number
          id?: string
          include_construction?: boolean
          name: string
          payable_delay_days?: number
          payroll_growth_percent?: number
          receivable_delay_days?: number
          updated_at?: string
        }
        Update: {
          business_id?: string
          created_at?: string
          created_by?: string
          horizon_months?: number
          id?: string
          include_construction?: boolean
          name?: string
          payable_delay_days?: number
          payroll_growth_percent?: number
          receivable_delay_days?: number
          updated_at?: string
        }
        Relationships: [
          {
            foreignKeyName: "cash_forecast_scenarios_business_id_fkey"
            columns: ["business_id"]
            isOneToOne: false
            referencedRelation: "businesses"
            referencedColumns: ["id"]
          },
        ]
      }
      clinical_consultation_addenda: {
        Row: {
          addendum_text: string
          author_id: string
          branch_id: string | null
          business_id: string
          consultation_id: string
          created_at: string
          id: string
          patient_id: string
          reason: string | null
          visit_id: string
        }
        Insert: {
          addendum_text: string
          author_id: string
          branch_id?: string | null
          business_id: string
          consultation_id: string
          created_at?: string
          id?: string
          patient_id: string
          reason?: string | null
          visit_id: string
        }
        Update: {
          addendum_text?: string
          author_id?: string
          branch_id?: string | null
          business_id?: string
          consultation_id?: string
          created_at?: string
          id?: string
          patient_id?: string
          reason?: string | null
          visit_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "clinical_consultation_addenda_branch_id_fkey"
            columns: ["branch_id"]
            isOneToOne: false
            referencedRelation: "branches"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "clinical_consultation_addenda_business_id_fkey"
            columns: ["business_id"]
            isOneToOne: false
            referencedRelation: "businesses"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "clinical_consultation_addenda_consultation_id_fkey"
            columns: ["consultation_id"]
            isOneToOne: false
            referencedRelation: "clinical_consultations"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "clinical_consultation_addenda_patient_id_fkey"
            columns: ["patient_id"]
            isOneToOne: false
            referencedRelation: "patients"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "clinical_consultation_addenda_visit_id_fkey"
            columns: ["visit_id"]
            isOneToOne: false
            referencedRelation: "patient_visits"
            referencedColumns: ["id"]
          },
        ]
      }
      clinical_consultations: {
        Row: {
          branch_id: string | null
          business_id: string
          chief_complaint: string
          created_at: string
          diagnosis: string
          doctor_id: string
          doctor_notes: string | null
          follow_up_date: string | null
          history_of_present_illness: string | null
          icd10_code: string | null
          id: string
          patient_id: string
          physical_examination: string | null
          signed_at: string | null
          signed_by: string | null
          status: string
          treatment_plan: string | null
          updated_at: string
          visit_id: string
        }
        Insert: {
          branch_id?: string | null
          business_id: string
          chief_complaint: string
          created_at?: string
          diagnosis: string
          doctor_id: string
          doctor_notes?: string | null
          follow_up_date?: string | null
          history_of_present_illness?: string | null
          icd10_code?: string | null
          id?: string
          patient_id: string
          physical_examination?: string | null
          signed_at?: string | null
          signed_by?: string | null
          status?: string
          treatment_plan?: string | null
          updated_at?: string
          visit_id: string
        }
        Update: {
          branch_id?: string | null
          business_id?: string
          chief_complaint?: string
          created_at?: string
          diagnosis?: string
          doctor_id?: string
          doctor_notes?: string | null
          follow_up_date?: string | null
          history_of_present_illness?: string | null
          icd10_code?: string | null
          id?: string
          patient_id?: string
          physical_examination?: string | null
          signed_at?: string | null
          signed_by?: string | null
          status?: string
          treatment_plan?: string | null
          updated_at?: string
          visit_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "clinical_consultations_branch_id_fkey"
            columns: ["branch_id"]
            isOneToOne: false
            referencedRelation: "branches"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "clinical_consultations_business_id_fkey"
            columns: ["business_id"]
            isOneToOne: false
            referencedRelation: "businesses"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "clinical_consultations_patient_id_fkey"
            columns: ["patient_id"]
            isOneToOne: false
            referencedRelation: "patients"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "clinical_consultations_visit_id_fkey"
            columns: ["visit_id"]
            isOneToOne: false
            referencedRelation: "patient_visits"
            referencedColumns: ["id"]
          },
        ]
      }
      clinical_procedure_orders: {
        Row: {
          branch_id: string | null
          business_id: string
          category: string
          created_at: string
          doctor_id: string
          id: string
          notes: string | null
          patient_id: string
          performed_at: string | null
          performed_by: string | null
          procedure_code: string | null
          procedure_name: string
          status: string
          unit_price: number
          updated_at: string
          visit_id: string
        }
        Insert: {
          branch_id?: string | null
          business_id: string
          category?: string
          created_at?: string
          doctor_id: string
          id?: string
          notes?: string | null
          patient_id: string
          performed_at?: string | null
          performed_by?: string | null
          procedure_code?: string | null
          procedure_name: string
          status?: string
          unit_price?: number
          updated_at?: string
          visit_id: string
        }
        Update: {
          branch_id?: string | null
          business_id?: string
          category?: string
          created_at?: string
          doctor_id?: string
          id?: string
          notes?: string | null
          patient_id?: string
          performed_at?: string | null
          performed_by?: string | null
          procedure_code?: string | null
          procedure_name?: string
          status?: string
          unit_price?: number
          updated_at?: string
          visit_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "clinical_procedure_orders_branch_id_fkey"
            columns: ["branch_id"]
            isOneToOne: false
            referencedRelation: "branches"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "clinical_procedure_orders_business_id_fkey"
            columns: ["business_id"]
            isOneToOne: false
            referencedRelation: "businesses"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "clinical_procedure_orders_patient_id_fkey"
            columns: ["patient_id"]
            isOneToOne: false
            referencedRelation: "patients"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "clinical_procedure_orders_visit_id_fkey"
            columns: ["visit_id"]
            isOneToOne: false
            referencedRelation: "patient_visits"
            referencedColumns: ["id"]
          },
        ]
      }
      construction_change_orders: {
        Row: {
          approved_at: string | null
          approved_by: string | null
          boq_section_id: string | null
          business_id: string
          co_number: string
          cost_impact: number
          created_at: string
          created_by: string
          description: string
          evidence_reference: string | null
          id: string
          project_id: string
          reason: string
          rejection_reason: string | null
          site_id: string | null
          status: string
          subcontract_id: string | null
          submitted_at: string | null
          submitted_by: string | null
          time_impact_days: number
          title: string
          updated_at: string
        }
        Insert: {
          approved_at?: string | null
          approved_by?: string | null
          boq_section_id?: string | null
          business_id: string
          co_number: string
          cost_impact?: number
          created_at?: string
          created_by: string
          description: string
          evidence_reference?: string | null
          id?: string
          project_id: string
          reason: string
          rejection_reason?: string | null
          site_id?: string | null
          status?: string
          subcontract_id?: string | null
          submitted_at?: string | null
          submitted_by?: string | null
          time_impact_days?: number
          title: string
          updated_at?: string
        }
        Update: {
          approved_at?: string | null
          approved_by?: string | null
          boq_section_id?: string | null
          business_id?: string
          co_number?: string
          cost_impact?: number
          created_at?: string
          created_by?: string
          description?: string
          evidence_reference?: string | null
          id?: string
          project_id?: string
          reason?: string
          rejection_reason?: string | null
          site_id?: string | null
          status?: string
          subcontract_id?: string | null
          submitted_at?: string | null
          submitted_by?: string | null
          time_impact_days?: number
          title?: string
          updated_at?: string
        }
        Relationships: [
          {
            foreignKeyName: "construction_change_orders_boq_section_id_fkey"
            columns: ["boq_section_id"]
            isOneToOne: false
            referencedRelation: "boq_sections"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "construction_change_orders_business_id_fkey"
            columns: ["business_id"]
            isOneToOne: false
            referencedRelation: "businesses"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "construction_change_orders_project_id_fkey"
            columns: ["project_id"]
            isOneToOne: false
            referencedRelation: "construction_projects"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "construction_change_orders_site_id_fkey"
            columns: ["site_id"]
            isOneToOne: false
            referencedRelation: "construction_procurement_sites"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "construction_change_orders_subcontract_id_fkey"
            columns: ["subcontract_id"]
            isOneToOne: false
            referencedRelation: "subcontracts"
            referencedColumns: ["id"]
          },
        ]
      }
      construction_delivery_note_lines: {
        Row: {
          business_id: string
          created_at: string
          delivery_note_id: string
          id: string
          line_note: string | null
          line_number: number
          po_line_id: string
          product_id: string
          quantity_declared: number
          quantity_declared_base: number
          uom: string
        }
        Insert: {
          business_id: string
          created_at?: string
          delivery_note_id: string
          id?: string
          line_note?: string | null
          line_number: number
          po_line_id: string
          product_id: string
          quantity_declared: number
          quantity_declared_base: number
          uom: string
        }
        Update: {
          business_id?: string
          created_at?: string
          delivery_note_id?: string
          id?: string
          line_note?: string | null
          line_number?: number
          po_line_id?: string
          product_id?: string
          quantity_declared?: number
          quantity_declared_base?: number
          uom?: string
        }
        Relationships: [
          {
            foreignKeyName: "construction_delivery_note_lines_business_id_fkey"
            columns: ["business_id"]
            isOneToOne: false
            referencedRelation: "businesses"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "construction_delivery_note_lines_delivery_note_id_fkey"
            columns: ["delivery_note_id"]
            isOneToOne: false
            referencedRelation: "construction_delivery_notes"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "construction_delivery_note_lines_po_line_id_fkey"
            columns: ["po_line_id"]
            isOneToOne: false
            referencedRelation: "construction_purchase_order_lines"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "construction_delivery_note_lines_product_id_fkey"
            columns: ["product_id"]
            isOneToOne: false
            referencedRelation: "products"
            referencedColumns: ["id"]
          },
        ]
      }
      construction_delivery_notes: {
        Row: {
          business_id: string
          client_key: string
          delivery_note_number: string
          document_date: string
          document_received_by: string | null
          evidence_reference: string
          exception_evidence: string | null
          exception_of: string | null
          exception_reason: string | null
          id: string
          is_exception: boolean
          normalized_reference: string
          notes: string | null
          po_id: string
          recorded_at: string
          recorded_by: string
          supplier_contact_id: string
        }
        Insert: {
          business_id: string
          client_key: string
          delivery_note_number: string
          document_date: string
          document_received_by?: string | null
          evidence_reference: string
          exception_evidence?: string | null
          exception_of?: string | null
          exception_reason?: string | null
          id?: string
          is_exception?: boolean
          normalized_reference: string
          notes?: string | null
          po_id: string
          recorded_at?: string
          recorded_by: string
          supplier_contact_id: string
        }
        Update: {
          business_id?: string
          client_key?: string
          delivery_note_number?: string
          document_date?: string
          document_received_by?: string | null
          evidence_reference?: string
          exception_evidence?: string | null
          exception_of?: string | null
          exception_reason?: string | null
          id?: string
          is_exception?: boolean
          normalized_reference?: string
          notes?: string | null
          po_id?: string
          recorded_at?: string
          recorded_by?: string
          supplier_contact_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "construction_delivery_notes_business_id_fkey"
            columns: ["business_id"]
            isOneToOne: false
            referencedRelation: "businesses"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "construction_delivery_notes_exception_of_fkey"
            columns: ["exception_of"]
            isOneToOne: false
            referencedRelation: "construction_delivery_notes"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "construction_delivery_notes_po_id_fkey"
            columns: ["po_id"]
            isOneToOne: false
            referencedRelation: "construction_purchase_orders"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "construction_delivery_notes_supplier_contact_id_fkey"
            columns: ["supplier_contact_id"]
            isOneToOne: false
            referencedRelation: "contacts"
            referencedColumns: ["id"]
          },
        ]
      }
      construction_goods_receipt_holds: {
        Row: {
          business_id: string
          created_at: string
          created_by: string
          evidence_reference: string
          grn_line_id: string
          hold_type: string
          id: string
          quantity: number
          quantity_base: number
          reason: string
          release_reason: string | null
          released_at: string | null
          released_by: string | null
          status: string
        }
        Insert: {
          business_id: string
          created_at?: string
          created_by: string
          evidence_reference: string
          grn_line_id: string
          hold_type: string
          id?: string
          quantity: number
          quantity_base: number
          reason: string
          release_reason?: string | null
          released_at?: string | null
          released_by?: string | null
          status?: string
        }
        Update: {
          business_id?: string
          created_at?: string
          created_by?: string
          evidence_reference?: string
          grn_line_id?: string
          hold_type?: string
          id?: string
          quantity?: number
          quantity_base?: number
          reason?: string
          release_reason?: string | null
          released_at?: string | null
          released_by?: string | null
          status?: string
        }
        Relationships: [
          {
            foreignKeyName: "construction_goods_receipt_holds_business_id_fkey"
            columns: ["business_id"]
            isOneToOne: false
            referencedRelation: "businesses"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "construction_goods_receipt_holds_grn_line_id_fkey"
            columns: ["grn_line_id"]
            isOneToOne: false
            referencedRelation: "construction_goods_receipt_lines"
            referencedColumns: ["id"]
          },
        ]
      }
      construction_goods_receipt_lines: {
        Row: {
          accepted_base: number
          business_id: string
          created_at: string
          disputed_base: number
          grn_id: string
          id: string
          line_note: string | null
          line_number: number
          over_receipt_authorized_by: string | null
          over_receipt_evidence: string | null
          over_receipt_exception: boolean
          over_receipt_reason: string | null
          po_line_id: string
          product_id: string
          quantity_accepted: number
          quantity_disputed: number
          quantity_posted_base: number
          quantity_quarantined: number
          quantity_received: number
          quantity_rejected: number
          quarantined_base: number
          received_base: number
          rejected_base: number
          uom: string
        }
        Insert: {
          accepted_base?: number
          business_id: string
          created_at?: string
          disputed_base?: number
          grn_id: string
          id?: string
          line_note?: string | null
          line_number: number
          over_receipt_authorized_by?: string | null
          over_receipt_evidence?: string | null
          over_receipt_exception?: boolean
          over_receipt_reason?: string | null
          po_line_id: string
          product_id: string
          quantity_accepted?: number
          quantity_disputed?: number
          quantity_posted_base?: number
          quantity_quarantined?: number
          quantity_received: number
          quantity_rejected?: number
          quarantined_base?: number
          received_base: number
          rejected_base?: number
          uom: string
        }
        Update: {
          accepted_base?: number
          business_id?: string
          created_at?: string
          disputed_base?: number
          grn_id?: string
          id?: string
          line_note?: string | null
          line_number?: number
          over_receipt_authorized_by?: string | null
          over_receipt_evidence?: string | null
          over_receipt_exception?: boolean
          over_receipt_reason?: string | null
          po_line_id?: string
          product_id?: string
          quantity_accepted?: number
          quantity_disputed?: number
          quantity_posted_base?: number
          quantity_quarantined?: number
          quantity_received?: number
          quantity_rejected?: number
          quarantined_base?: number
          received_base?: number
          rejected_base?: number
          uom?: string
        }
        Relationships: [
          {
            foreignKeyName: "construction_goods_receipt_lines_business_id_fkey"
            columns: ["business_id"]
            isOneToOne: false
            referencedRelation: "businesses"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "construction_goods_receipt_lines_grn_id_fkey"
            columns: ["grn_id"]
            isOneToOne: false
            referencedRelation: "construction_goods_receipt_notes"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "construction_goods_receipt_lines_po_line_id_fkey"
            columns: ["po_line_id"]
            isOneToOne: false
            referencedRelation: "construction_purchase_order_lines"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "construction_goods_receipt_lines_product_id_fkey"
            columns: ["product_id"]
            isOneToOne: false
            referencedRelation: "products"
            referencedColumns: ["id"]
          },
        ]
      }
      construction_goods_receipt_notes: {
        Row: {
          branch_id: string
          business_id: string
          client_key: string
          created_at: string
          created_by: string
          delivery_note_id: string | null
          grn_number: string
          id: string
          location_id: string
          notes: string | null
          po_id: string
          project_ref: string
          receipt_date: string
          site_id: string
        }
        Insert: {
          branch_id: string
          business_id: string
          client_key: string
          created_at?: string
          created_by: string
          delivery_note_id?: string | null
          grn_number: string
          id?: string
          location_id: string
          notes?: string | null
          po_id: string
          project_ref: string
          receipt_date: string
          site_id: string
        }
        Update: {
          branch_id?: string
          business_id?: string
          client_key?: string
          created_at?: string
          created_by?: string
          delivery_note_id?: string | null
          grn_number?: string
          id?: string
          location_id?: string
          notes?: string | null
          po_id?: string
          project_ref?: string
          receipt_date?: string
          site_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "construction_goods_receipt_notes_branch_id_fkey"
            columns: ["branch_id"]
            isOneToOne: false
            referencedRelation: "branches"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "construction_goods_receipt_notes_business_id_fkey"
            columns: ["business_id"]
            isOneToOne: false
            referencedRelation: "businesses"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "construction_goods_receipt_notes_delivery_note_id_fkey"
            columns: ["delivery_note_id"]
            isOneToOne: false
            referencedRelation: "construction_delivery_notes"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "construction_goods_receipt_notes_location_id_fkey"
            columns: ["location_id"]
            isOneToOne: false
            referencedRelation: "inventory_locations"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "construction_goods_receipt_notes_po_id_fkey"
            columns: ["po_id"]
            isOneToOne: false
            referencedRelation: "construction_purchase_orders"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "construction_goods_receipt_notes_site_id_fkey"
            columns: ["site_id"]
            isOneToOne: false
            referencedRelation: "construction_procurement_sites"
            referencedColumns: ["id"]
          },
        ]
      }
      construction_hse_incidents: {
        Row: {
          business_id: string
          closed_at: string | null
          closed_by: string | null
          corrective_action: string | null
          created_at: string
          description: string
          evidence_reference: string | null
          id: string
          incident_date: string
          incident_number: string
          incident_type: string
          location_description: string | null
          persons_involved: number
          project_id: string
          reported_by: string
          root_cause: string | null
          severity: string
          site_id: string | null
          status: string
          title: string
          updated_at: string
        }
        Insert: {
          business_id: string
          closed_at?: string | null
          closed_by?: string | null
          corrective_action?: string | null
          created_at?: string
          description: string
          evidence_reference?: string | null
          id?: string
          incident_date: string
          incident_number: string
          incident_type?: string
          location_description?: string | null
          persons_involved?: number
          project_id: string
          reported_by: string
          root_cause?: string | null
          severity?: string
          site_id?: string | null
          status?: string
          title: string
          updated_at?: string
        }
        Update: {
          business_id?: string
          closed_at?: string | null
          closed_by?: string | null
          corrective_action?: string | null
          created_at?: string
          description?: string
          evidence_reference?: string | null
          id?: string
          incident_date?: string
          incident_number?: string
          incident_type?: string
          location_description?: string | null
          persons_involved?: number
          project_id?: string
          reported_by?: string
          root_cause?: string | null
          severity?: string
          site_id?: string | null
          status?: string
          title?: string
          updated_at?: string
        }
        Relationships: [
          {
            foreignKeyName: "construction_hse_incidents_business_id_fkey"
            columns: ["business_id"]
            isOneToOne: false
            referencedRelation: "businesses"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "construction_hse_incidents_project_id_fkey"
            columns: ["project_id"]
            isOneToOne: false
            referencedRelation: "construction_projects"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "construction_hse_incidents_site_id_fkey"
            columns: ["site_id"]
            isOneToOne: false
            referencedRelation: "construction_procurement_sites"
            referencedColumns: ["id"]
          },
        ]
      }
      construction_itp_checkpoints: {
        Row: {
          acceptance_criteria: string
          activity: string
          business_id: string
          created_at: string
          evidence_reference: string | null
          hold_type: string
          id: string
          inspected_at: string | null
          inspected_by: string | null
          itp_id: string
          notes: string | null
          sequence_number: number
          status: string
        }
        Insert: {
          acceptance_criteria: string
          activity: string
          business_id: string
          created_at?: string
          evidence_reference?: string | null
          hold_type?: string
          id?: string
          inspected_at?: string | null
          inspected_by?: string | null
          itp_id: string
          notes?: string | null
          sequence_number: number
          status?: string
        }
        Update: {
          acceptance_criteria?: string
          activity?: string
          business_id?: string
          created_at?: string
          evidence_reference?: string | null
          hold_type?: string
          id?: string
          inspected_at?: string | null
          inspected_by?: string | null
          itp_id?: string
          notes?: string | null
          sequence_number?: number
          status?: string
        }
        Relationships: [
          {
            foreignKeyName: "construction_itp_checkpoints_business_id_fkey"
            columns: ["business_id"]
            isOneToOne: false
            referencedRelation: "businesses"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "construction_itp_checkpoints_itp_id_fkey"
            columns: ["itp_id"]
            isOneToOne: false
            referencedRelation: "construction_itps"
            referencedColumns: ["id"]
          },
        ]
      }
      construction_itps: {
        Row: {
          boq_section_id: string | null
          business_id: string
          created_at: string
          created_by: string
          evidence_reference: string | null
          id: string
          itp_number: string
          project_id: string
          scope: string
          site_id: string | null
          status: string
          subcontract_id: string | null
          title: string
          updated_at: string
        }
        Insert: {
          boq_section_id?: string | null
          business_id: string
          created_at?: string
          created_by: string
          evidence_reference?: string | null
          id?: string
          itp_number: string
          project_id: string
          scope: string
          site_id?: string | null
          status?: string
          subcontract_id?: string | null
          title: string
          updated_at?: string
        }
        Update: {
          boq_section_id?: string | null
          business_id?: string
          created_at?: string
          created_by?: string
          evidence_reference?: string | null
          id?: string
          itp_number?: string
          project_id?: string
          scope?: string
          site_id?: string | null
          status?: string
          subcontract_id?: string | null
          title?: string
          updated_at?: string
        }
        Relationships: [
          {
            foreignKeyName: "construction_itps_boq_section_id_fkey"
            columns: ["boq_section_id"]
            isOneToOne: false
            referencedRelation: "boq_sections"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "construction_itps_business_id_fkey"
            columns: ["business_id"]
            isOneToOne: false
            referencedRelation: "businesses"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "construction_itps_project_id_fkey"
            columns: ["project_id"]
            isOneToOne: false
            referencedRelation: "construction_projects"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "construction_itps_site_id_fkey"
            columns: ["site_id"]
            isOneToOne: false
            referencedRelation: "construction_procurement_sites"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "construction_itps_subcontract_id_fkey"
            columns: ["subcontract_id"]
            isOneToOne: false
            referencedRelation: "subcontracts"
            referencedColumns: ["id"]
          },
        ]
      }
      construction_material_issues: {
        Row: {
          branch_id: string
          business_id: string
          client_key: string
          currency: string
          evidence_reference: string
          id: string
          issue_date: string
          issued_at: string
          issued_by: string
          issued_to: string | null
          location_id: string
          notes: string | null
          product_id: string
          project_id: string | null
          project_ref: string
          quantity: number
          quantity_base: number
          site_id: string
          stock_movement_id: string
          total_cost_base: number
          unit_cost_base: number
          uom: string
        }
        Insert: {
          branch_id: string
          business_id: string
          client_key: string
          currency: string
          evidence_reference: string
          id?: string
          issue_date: string
          issued_at?: string
          issued_by: string
          issued_to?: string | null
          location_id: string
          notes?: string | null
          product_id: string
          project_id?: string | null
          project_ref: string
          quantity: number
          quantity_base: number
          site_id: string
          stock_movement_id: string
          total_cost_base: number
          unit_cost_base: number
          uom: string
        }
        Update: {
          branch_id?: string
          business_id?: string
          client_key?: string
          currency?: string
          evidence_reference?: string
          id?: string
          issue_date?: string
          issued_at?: string
          issued_by?: string
          issued_to?: string | null
          location_id?: string
          notes?: string | null
          product_id?: string
          project_id?: string | null
          project_ref?: string
          quantity?: number
          quantity_base?: number
          site_id?: string
          stock_movement_id?: string
          total_cost_base?: number
          unit_cost_base?: number
          uom?: string
        }
        Relationships: [
          {
            foreignKeyName: "construction_material_issues_branch_id_fkey"
            columns: ["branch_id"]
            isOneToOne: false
            referencedRelation: "branches"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "construction_material_issues_business_id_fkey"
            columns: ["business_id"]
            isOneToOne: false
            referencedRelation: "businesses"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "construction_material_issues_location_id_fkey"
            columns: ["location_id"]
            isOneToOne: false
            referencedRelation: "inventory_locations"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "construction_material_issues_product_id_fkey"
            columns: ["product_id"]
            isOneToOne: false
            referencedRelation: "products"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "construction_material_issues_project_id_fkey"
            columns: ["project_id"]
            isOneToOne: false
            referencedRelation: "construction_projects"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "construction_material_issues_site_id_fkey"
            columns: ["site_id"]
            isOneToOne: false
            referencedRelation: "construction_procurement_sites"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "construction_material_issues_stock_movement_id_fkey"
            columns: ["stock_movement_id"]
            isOneToOne: false
            referencedRelation: "stock_movements"
            referencedColumns: ["id"]
          },
        ]
      }
      construction_material_returns: {
        Row: {
          branch_id: string
          business_id: string
          client_key: string
          condition: string
          created_at: string
          created_by: string
          currency: string
          evidence_reference: string
          id: string
          location_id: string
          notes: string | null
          product_id: string
          project_id: string | null
          project_ref: string
          quantity: number
          quantity_base: number
          reason: string
          received_by: string | null
          return_date: string
          site_id: string
          source_issue_id: string
          stock_movement_id: string
          total_cost_base: number
          unit_cost_base: number
          uom: string
        }
        Insert: {
          branch_id: string
          business_id: string
          client_key: string
          condition: string
          created_at?: string
          created_by: string
          currency: string
          evidence_reference: string
          id?: string
          location_id: string
          notes?: string | null
          product_id: string
          project_id?: string | null
          project_ref: string
          quantity: number
          quantity_base: number
          reason: string
          received_by?: string | null
          return_date: string
          site_id: string
          source_issue_id: string
          stock_movement_id: string
          total_cost_base: number
          unit_cost_base: number
          uom: string
        }
        Update: {
          branch_id?: string
          business_id?: string
          client_key?: string
          condition?: string
          created_at?: string
          created_by?: string
          currency?: string
          evidence_reference?: string
          id?: string
          location_id?: string
          notes?: string | null
          product_id?: string
          project_id?: string | null
          project_ref?: string
          quantity?: number
          quantity_base?: number
          reason?: string
          received_by?: string | null
          return_date?: string
          site_id?: string
          source_issue_id?: string
          stock_movement_id?: string
          total_cost_base?: number
          unit_cost_base?: number
          uom?: string
        }
        Relationships: [
          {
            foreignKeyName: "construction_material_returns_branch_id_fkey"
            columns: ["branch_id"]
            isOneToOne: false
            referencedRelation: "branches"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "construction_material_returns_business_id_fkey"
            columns: ["business_id"]
            isOneToOne: false
            referencedRelation: "businesses"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "construction_material_returns_location_id_fkey"
            columns: ["location_id"]
            isOneToOne: false
            referencedRelation: "inventory_locations"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "construction_material_returns_product_id_fkey"
            columns: ["product_id"]
            isOneToOne: false
            referencedRelation: "products"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "construction_material_returns_project_id_fkey"
            columns: ["project_id"]
            isOneToOne: false
            referencedRelation: "construction_projects"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "construction_material_returns_site_id_fkey"
            columns: ["site_id"]
            isOneToOne: false
            referencedRelation: "construction_procurement_sites"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "construction_material_returns_source_issue_id_fkey"
            columns: ["source_issue_id"]
            isOneToOne: false
            referencedRelation: "construction_material_issues"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "construction_material_returns_stock_movement_id_fkey"
            columns: ["stock_movement_id"]
            isOneToOne: false
            referencedRelation: "stock_movements"
            referencedColumns: ["id"]
          },
        ]
      }
      construction_ncrs: {
        Row: {
          business_id: string
          closed_at: string | null
          closed_by: string | null
          corrective_action: string | null
          created_at: string
          description: string
          evidence_reference: string | null
          id: string
          itp_checkpoint_id: string | null
          ncr_number: string
          preventive_action: string | null
          project_id: string
          raised_by: string
          root_cause: string | null
          severity: string
          site_id: string | null
          status: string
          subcontract_id: string | null
          title: string
          updated_at: string
        }
        Insert: {
          business_id: string
          closed_at?: string | null
          closed_by?: string | null
          corrective_action?: string | null
          created_at?: string
          description: string
          evidence_reference?: string | null
          id?: string
          itp_checkpoint_id?: string | null
          ncr_number: string
          preventive_action?: string | null
          project_id: string
          raised_by: string
          root_cause?: string | null
          severity?: string
          site_id?: string | null
          status?: string
          subcontract_id?: string | null
          title: string
          updated_at?: string
        }
        Update: {
          business_id?: string
          closed_at?: string | null
          closed_by?: string | null
          corrective_action?: string | null
          created_at?: string
          description?: string
          evidence_reference?: string | null
          id?: string
          itp_checkpoint_id?: string | null
          ncr_number?: string
          preventive_action?: string | null
          project_id?: string
          raised_by?: string
          root_cause?: string | null
          severity?: string
          site_id?: string | null
          status?: string
          subcontract_id?: string | null
          title?: string
          updated_at?: string
        }
        Relationships: [
          {
            foreignKeyName: "construction_ncrs_business_id_fkey"
            columns: ["business_id"]
            isOneToOne: false
            referencedRelation: "businesses"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "construction_ncrs_itp_checkpoint_id_fkey"
            columns: ["itp_checkpoint_id"]
            isOneToOne: false
            referencedRelation: "construction_itp_checkpoints"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "construction_ncrs_project_id_fkey"
            columns: ["project_id"]
            isOneToOne: false
            referencedRelation: "construction_projects"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "construction_ncrs_site_id_fkey"
            columns: ["site_id"]
            isOneToOne: false
            referencedRelation: "construction_procurement_sites"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "construction_ncrs_subcontract_id_fkey"
            columns: ["subcontract_id"]
            isOneToOne: false
            referencedRelation: "subcontracts"
            referencedColumns: ["id"]
          },
        ]
      }
      construction_procurement_capabilities: {
        Row: {
          code: string
          description: string
        }
        Insert: {
          code: string
          description: string
        }
        Update: {
          code?: string
          description?: string
        }
        Relationships: []
      }
      construction_procurement_grants: {
        Row: {
          business_id: string
          capability: string
          grant_reason: string
          granted_at: string
          granted_by: string
          id: string
          revoked_at: string | null
          revoked_by: string | null
          revoked_reason: string | null
          source: string
          user_id: string
        }
        Insert: {
          business_id: string
          capability: string
          grant_reason: string
          granted_at?: string
          granted_by: string
          id?: string
          revoked_at?: string | null
          revoked_by?: string | null
          revoked_reason?: string | null
          source?: string
          user_id: string
        }
        Update: {
          business_id?: string
          capability?: string
          grant_reason?: string
          granted_at?: string
          granted_by?: string
          id?: string
          revoked_at?: string | null
          revoked_by?: string | null
          revoked_reason?: string | null
          source?: string
          user_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "construction_procurement_grants_business_id_fkey"
            columns: ["business_id"]
            isOneToOne: false
            referencedRelation: "businesses"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "construction_procurement_grants_capability_fkey"
            columns: ["capability"]
            isOneToOne: false
            referencedRelation: "construction_procurement_capabilities"
            referencedColumns: ["code"]
          },
        ]
      }
      construction_procurement_sites: {
        Row: {
          branch_id: string
          business_id: string
          created_at: string
          created_by: string
          id: string
          is_active: boolean
          location_id: string
          project_id: string | null
          project_ref: string
          site_code: string
          site_name: string
          updated_at: string
        }
        Insert: {
          branch_id: string
          business_id: string
          created_at?: string
          created_by: string
          id?: string
          is_active?: boolean
          location_id: string
          project_id?: string | null
          project_ref: string
          site_code: string
          site_name: string
          updated_at?: string
        }
        Update: {
          branch_id?: string
          business_id?: string
          created_at?: string
          created_by?: string
          id?: string
          is_active?: boolean
          location_id?: string
          project_id?: string | null
          project_ref?: string
          site_code?: string
          site_name?: string
          updated_at?: string
        }
        Relationships: [
          {
            foreignKeyName: "construction_procurement_sites_branch_id_fkey"
            columns: ["branch_id"]
            isOneToOne: false
            referencedRelation: "branches"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "construction_procurement_sites_business_id_fkey"
            columns: ["business_id"]
            isOneToOne: false
            referencedRelation: "businesses"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "construction_procurement_sites_location_id_fkey"
            columns: ["location_id"]
            isOneToOne: false
            referencedRelation: "inventory_locations"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "construction_procurement_sites_project_id_fkey"
            columns: ["project_id"]
            isOneToOne: false
            referencedRelation: "construction_projects"
            referencedColumns: ["id"]
          },
        ]
      }
      construction_product_uom_conversions: {
        Row: {
          approved_at: string
          approved_by: string
          business_id: string
          evidence_reference: string
          factor: number
          from_uom: string
          id: string
          is_active: boolean
          product_id: string
          to_uom: string
        }
        Insert: {
          approved_at?: string
          approved_by: string
          business_id: string
          evidence_reference: string
          factor: number
          from_uom: string
          id?: string
          is_active?: boolean
          product_id: string
          to_uom: string
        }
        Update: {
          approved_at?: string
          approved_by?: string
          business_id?: string
          evidence_reference?: string
          factor?: number
          from_uom?: string
          id?: string
          is_active?: boolean
          product_id?: string
          to_uom?: string
        }
        Relationships: [
          {
            foreignKeyName: "construction_product_uom_conversions_business_id_fkey"
            columns: ["business_id"]
            isOneToOne: false
            referencedRelation: "businesses"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "construction_product_uom_conversions_product_id_fkey"
            columns: ["product_id"]
            isOneToOne: false
            referencedRelation: "products"
            referencedColumns: ["id"]
          },
        ]
      }
      construction_projects: {
        Row: {
          boq_locked_at: string | null
          budget: number
          business_id: string
          client_id: string | null
          client_name: string
          contract_sum: number
          created_at: string
          created_by: string
          end_date: string | null
          id: string
          name: string
          retention_pct: number
          start_date: string | null
          status: string
          updated_at: string
        }
        Insert: {
          boq_locked_at?: string | null
          budget?: number
          business_id: string
          client_id?: string | null
          client_name?: string
          contract_sum?: number
          created_at?: string
          created_by: string
          end_date?: string | null
          id?: string
          name: string
          retention_pct?: number
          start_date?: string | null
          status?: string
          updated_at?: string
        }
        Update: {
          boq_locked_at?: string | null
          budget?: number
          business_id?: string
          client_id?: string | null
          client_name?: string
          contract_sum?: number
          created_at?: string
          created_by?: string
          end_date?: string | null
          id?: string
          name?: string
          retention_pct?: number
          start_date?: string | null
          status?: string
          updated_at?: string
        }
        Relationships: [
          {
            foreignKeyName: "construction_projects_business_id_fkey"
            columns: ["business_id"]
            isOneToOne: false
            referencedRelation: "businesses"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "construction_projects_client_id_fkey"
            columns: ["client_id"]
            isOneToOne: false
            referencedRelation: "contacts"
            referencedColumns: ["id"]
          },
        ]
      }
      construction_purchase_order_events: {
        Row: {
          action: string
          actor: string | null
          business_id: string
          created_at: string
          detail: string | null
          id: number
          po_id: string
        }
        Insert: {
          action: string
          actor?: string | null
          business_id: string
          created_at?: string
          detail?: string | null
          id?: number
          po_id: string
        }
        Update: {
          action?: string
          actor?: string | null
          business_id?: string
          created_at?: string
          detail?: string | null
          id?: number
          po_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "construction_purchase_order_events_business_id_fkey"
            columns: ["business_id"]
            isOneToOne: false
            referencedRelation: "businesses"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "construction_purchase_order_events_po_id_fkey"
            columns: ["po_id"]
            isOneToOne: false
            referencedRelation: "construction_purchase_orders"
            referencedColumns: ["id"]
          },
        ]
      }
      construction_purchase_order_lines: {
        Row: {
          business_id: string
          created_at: string
          expected_unit_price: number | null
          id: string
          line_note: string | null
          line_number: number
          po_id: string
          product_id: string
          quantity_ordered: number
          quantity_ordered_base: number
          uom: string
        }
        Insert: {
          business_id: string
          created_at?: string
          expected_unit_price?: number | null
          id?: string
          line_note?: string | null
          line_number: number
          po_id: string
          product_id: string
          quantity_ordered: number
          quantity_ordered_base: number
          uom: string
        }
        Update: {
          business_id?: string
          created_at?: string
          expected_unit_price?: number | null
          id?: string
          line_note?: string | null
          line_number?: number
          po_id?: string
          product_id?: string
          quantity_ordered?: number
          quantity_ordered_base?: number
          uom?: string
        }
        Relationships: [
          {
            foreignKeyName: "construction_purchase_order_lines_business_id_fkey"
            columns: ["business_id"]
            isOneToOne: false
            referencedRelation: "businesses"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "construction_purchase_order_lines_po_id_fkey"
            columns: ["po_id"]
            isOneToOne: false
            referencedRelation: "construction_purchase_orders"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "construction_purchase_order_lines_product_id_fkey"
            columns: ["product_id"]
            isOneToOne: false
            referencedRelation: "products"
            referencedColumns: ["id"]
          },
        ]
      }
      construction_purchase_orders: {
        Row: {
          authorized_at: string | null
          authorized_by: string | null
          branch_id: string
          business_id: string
          cancel_reason: string | null
          cancelled_at: string | null
          cancelled_by: string | null
          client_key: string
          created_at: string
          created_by: string
          currency: string
          id: string
          notes: string | null
          po_number: string
          project_id: string | null
          project_ref: string
          site_id: string
          status: string
          supplier_contact_id: string
          updated_at: string
        }
        Insert: {
          authorized_at?: string | null
          authorized_by?: string | null
          branch_id: string
          business_id: string
          cancel_reason?: string | null
          cancelled_at?: string | null
          cancelled_by?: string | null
          client_key: string
          created_at?: string
          created_by: string
          currency: string
          id?: string
          notes?: string | null
          po_number: string
          project_id?: string | null
          project_ref: string
          site_id: string
          status?: string
          supplier_contact_id: string
          updated_at?: string
        }
        Update: {
          authorized_at?: string | null
          authorized_by?: string | null
          branch_id?: string
          business_id?: string
          cancel_reason?: string | null
          cancelled_at?: string | null
          cancelled_by?: string | null
          client_key?: string
          created_at?: string
          created_by?: string
          currency?: string
          id?: string
          notes?: string | null
          po_number?: string
          project_id?: string | null
          project_ref?: string
          site_id?: string
          status?: string
          supplier_contact_id?: string
          updated_at?: string
        }
        Relationships: [
          {
            foreignKeyName: "construction_purchase_orders_branch_id_fkey"
            columns: ["branch_id"]
            isOneToOne: false
            referencedRelation: "branches"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "construction_purchase_orders_business_id_fkey"
            columns: ["business_id"]
            isOneToOne: false
            referencedRelation: "businesses"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "construction_purchase_orders_currency_fkey"
            columns: ["currency"]
            isOneToOne: false
            referencedRelation: "currencies"
            referencedColumns: ["code"]
          },
          {
            foreignKeyName: "construction_purchase_orders_project_id_fkey"
            columns: ["project_id"]
            isOneToOne: false
            referencedRelation: "construction_projects"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "construction_purchase_orders_site_id_fkey"
            columns: ["site_id"]
            isOneToOne: false
            referencedRelation: "construction_procurement_sites"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "construction_purchase_orders_supplier_contact_id_fkey"
            columns: ["supplier_contact_id"]
            isOneToOne: false
            referencedRelation: "contacts"
            referencedColumns: ["id"]
          },
        ]
      }
      construction_receipt_bill_allocations: {
        Row: {
          bill_quantity: number
          bill_quantity_base: number
          bill_uom: string
          business_id: string
          client_key: string
          exception_evidence: string | null
          exception_reason: string | null
          expense_id: string
          expense_line_id: string
          grn_line_id: string
          id: string
          is_exception: boolean
          matched_at: string
          matched_by: string
          receipt_quantity: number
          receipt_quantity_base: number
          receipt_uom: string
        }
        Insert: {
          bill_quantity: number
          bill_quantity_base: number
          bill_uom: string
          business_id: string
          client_key: string
          exception_evidence?: string | null
          exception_reason?: string | null
          expense_id: string
          expense_line_id: string
          grn_line_id: string
          id?: string
          is_exception?: boolean
          matched_at?: string
          matched_by: string
          receipt_quantity: number
          receipt_quantity_base: number
          receipt_uom: string
        }
        Update: {
          bill_quantity?: number
          bill_quantity_base?: number
          bill_uom?: string
          business_id?: string
          client_key?: string
          exception_evidence?: string | null
          exception_reason?: string | null
          expense_id?: string
          expense_line_id?: string
          grn_line_id?: string
          id?: string
          is_exception?: boolean
          matched_at?: string
          matched_by?: string
          receipt_quantity?: number
          receipt_quantity_base?: number
          receipt_uom?: string
        }
        Relationships: [
          {
            foreignKeyName: "construction_receipt_bill_allocations_business_id_fkey"
            columns: ["business_id"]
            isOneToOne: false
            referencedRelation: "businesses"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "construction_receipt_bill_allocations_expense_id_fkey"
            columns: ["expense_id"]
            isOneToOne: false
            referencedRelation: "expenses"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "construction_receipt_bill_allocations_expense_line_id_fkey"
            columns: ["expense_line_id"]
            isOneToOne: false
            referencedRelation: "expense_lines"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "construction_receipt_bill_allocations_grn_line_id_fkey"
            columns: ["grn_line_id"]
            isOneToOne: false
            referencedRelation: "construction_goods_receipt_lines"
            referencedColumns: ["id"]
          },
        ]
      }
      construction_receipt_cost_bases: {
        Row: {
          allocation_id: string
          bill_unit_cost: number | null
          business_id: string
          claimed_at: string
          claimed_by: string
          client_key: string
          cost_currency: string
          discount_deducted: number
          evidence_reference: string
          exchange_rate_used: number
          expense_line_id: string
          grn_line_id: string
          id: string
          nonrecoverable_tax: number
          quantity_base: number
          unit_cost_base: number
          vat_recoverable: boolean
        }
        Insert: {
          allocation_id: string
          bill_unit_cost?: number | null
          business_id: string
          claimed_at?: string
          claimed_by: string
          client_key: string
          cost_currency: string
          discount_deducted?: number
          evidence_reference: string
          exchange_rate_used?: number
          expense_line_id: string
          grn_line_id: string
          id?: string
          nonrecoverable_tax?: number
          quantity_base: number
          unit_cost_base: number
          vat_recoverable?: boolean
        }
        Update: {
          allocation_id?: string
          bill_unit_cost?: number | null
          business_id?: string
          claimed_at?: string
          claimed_by?: string
          client_key?: string
          cost_currency?: string
          discount_deducted?: number
          evidence_reference?: string
          exchange_rate_used?: number
          expense_line_id?: string
          grn_line_id?: string
          id?: string
          nonrecoverable_tax?: number
          quantity_base?: number
          unit_cost_base?: number
          vat_recoverable?: boolean
        }
        Relationships: [
          {
            foreignKeyName: "construction_receipt_cost_bases_allocation_id_fkey"
            columns: ["allocation_id"]
            isOneToOne: false
            referencedRelation: "construction_receipt_bill_allocations"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "construction_receipt_cost_bases_business_id_fkey"
            columns: ["business_id"]
            isOneToOne: false
            referencedRelation: "businesses"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "construction_receipt_cost_bases_expense_line_id_fkey"
            columns: ["expense_line_id"]
            isOneToOne: false
            referencedRelation: "expense_lines"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "construction_receipt_cost_bases_grn_line_id_fkey"
            columns: ["grn_line_id"]
            isOneToOne: false
            referencedRelation: "construction_goods_receipt_lines"
            referencedColumns: ["id"]
          },
        ]
      }
      construction_receipt_inspections: {
        Row: {
          business_id: string
          certificate_reference: string | null
          client_key: string
          evidence_reference: string
          grn_line_id: string
          id: string
          inspected_at: string
          inspected_by: string
          inspection_date: string
          method: string
          notes: string | null
          outcome: string
          quantity_inspected: number
          quantity_inspected_base: number
        }
        Insert: {
          business_id: string
          certificate_reference?: string | null
          client_key: string
          evidence_reference: string
          grn_line_id: string
          id?: string
          inspected_at?: string
          inspected_by: string
          inspection_date: string
          method: string
          notes?: string | null
          outcome: string
          quantity_inspected: number
          quantity_inspected_base: number
        }
        Update: {
          business_id?: string
          certificate_reference?: string | null
          client_key?: string
          evidence_reference?: string
          grn_line_id?: string
          id?: string
          inspected_at?: string
          inspected_by?: string
          inspection_date?: string
          method?: string
          notes?: string | null
          outcome?: string
          quantity_inspected?: number
          quantity_inspected_base?: number
        }
        Relationships: [
          {
            foreignKeyName: "construction_receipt_inspections_business_id_fkey"
            columns: ["business_id"]
            isOneToOne: false
            referencedRelation: "businesses"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "construction_receipt_inspections_grn_line_id_fkey"
            columns: ["grn_line_id"]
            isOneToOne: false
            referencedRelation: "construction_goods_receipt_lines"
            referencedColumns: ["id"]
          },
        ]
      }
      construction_receipt_line_reclassifications: {
        Row: {
          accepted_after_base: number
          accepted_before_base: number
          business_id: string
          client_key: string
          evidence_reference: string
          from_bucket: string
          grn_line_id: string
          id: string
          inspection_id: string
          quantity: number
          quantity_base: number
          reason: string
          reclassified_at: string
          reclassified_by: string
          to_bucket: string
        }
        Insert: {
          accepted_after_base: number
          accepted_before_base: number
          business_id: string
          client_key: string
          evidence_reference: string
          from_bucket: string
          grn_line_id: string
          id?: string
          inspection_id: string
          quantity: number
          quantity_base: number
          reason: string
          reclassified_at?: string
          reclassified_by: string
          to_bucket: string
        }
        Update: {
          accepted_after_base?: number
          accepted_before_base?: number
          business_id?: string
          client_key?: string
          evidence_reference?: string
          from_bucket?: string
          grn_line_id?: string
          id?: string
          inspection_id?: string
          quantity?: number
          quantity_base?: number
          reason?: string
          reclassified_at?: string
          reclassified_by?: string
          to_bucket?: string
        }
        Relationships: [
          {
            foreignKeyName: "construction_receipt_line_reclassifications_business_id_fkey"
            columns: ["business_id"]
            isOneToOne: false
            referencedRelation: "businesses"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "construction_receipt_line_reclassifications_grn_line_id_fkey"
            columns: ["grn_line_id"]
            isOneToOne: false
            referencedRelation: "construction_goods_receipt_lines"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "construction_receipt_line_reclassifications_inspection_id_fkey"
            columns: ["inspection_id"]
            isOneToOne: false
            referencedRelation: "construction_receipt_inspections"
            referencedColumns: ["id"]
          },
        ]
      }
      construction_receipt_posting_policies: {
        Row: {
          approved_at: string | null
          approved_by: string | null
          approved_evidence: string | null
          approved_reason: string | null
          business_id: string
          cost_basis_source: string | null
          gl_posting_enabled: boolean
          movement_posting_enabled: boolean
          updated_at: string
        }
        Insert: {
          approved_at?: string | null
          approved_by?: string | null
          approved_evidence?: string | null
          approved_reason?: string | null
          business_id: string
          cost_basis_source?: string | null
          gl_posting_enabled?: boolean
          movement_posting_enabled?: boolean
          updated_at?: string
        }
        Update: {
          approved_at?: string | null
          approved_by?: string | null
          approved_evidence?: string | null
          approved_reason?: string | null
          business_id?: string
          cost_basis_source?: string | null
          gl_posting_enabled?: boolean
          movement_posting_enabled?: boolean
          updated_at?: string
        }
        Relationships: [
          {
            foreignKeyName: "construction_receipt_posting_policies_business_id_fkey"
            columns: ["business_id"]
            isOneToOne: true
            referencedRelation: "businesses"
            referencedColumns: ["id"]
          },
        ]
      }
      construction_rfis: {
        Row: {
          answered_at: string | null
          answered_by: string | null
          boq_item_id: string | null
          business_id: string
          closed_at: string | null
          created_at: string
          created_by: string
          drawing_reference: string | null
          due_date: string | null
          evidence: string | null
          id: string
          priority: string
          project_id: string
          proposed_solution: string | null
          question: string
          response: string | null
          rfi_number: string
          site_id: string | null
          status: string
          subcontract_id: string | null
          title: string
          updated_at: string
          updated_by: string
        }
        Insert: {
          answered_at?: string | null
          answered_by?: string | null
          boq_item_id?: string | null
          business_id: string
          closed_at?: string | null
          created_at?: string
          created_by?: string
          drawing_reference?: string | null
          due_date?: string | null
          evidence?: string | null
          id?: string
          priority?: string
          project_id: string
          proposed_solution?: string | null
          question: string
          response?: string | null
          rfi_number: string
          site_id?: string | null
          status?: string
          subcontract_id?: string | null
          title: string
          updated_at?: string
          updated_by?: string
        }
        Update: {
          answered_at?: string | null
          answered_by?: string | null
          boq_item_id?: string | null
          business_id?: string
          closed_at?: string | null
          created_at?: string
          created_by?: string
          drawing_reference?: string | null
          due_date?: string | null
          evidence?: string | null
          id?: string
          priority?: string
          project_id?: string
          proposed_solution?: string | null
          question?: string
          response?: string | null
          rfi_number?: string
          site_id?: string | null
          status?: string
          subcontract_id?: string | null
          title?: string
          updated_at?: string
          updated_by?: string
        }
        Relationships: [
          {
            foreignKeyName: "construction_rfis_boq_item_id_fkey"
            columns: ["boq_item_id"]
            isOneToOne: false
            referencedRelation: "boq_items"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "construction_rfis_business_id_fkey"
            columns: ["business_id"]
            isOneToOne: false
            referencedRelation: "businesses"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "construction_rfis_project_id_fkey"
            columns: ["project_id"]
            isOneToOne: false
            referencedRelation: "construction_projects"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "construction_rfis_site_id_fkey"
            columns: ["site_id"]
            isOneToOne: false
            referencedRelation: "construction_procurement_sites"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "construction_rfis_subcontract_id_fkey"
            columns: ["subcontract_id"]
            isOneToOne: false
            referencedRelation: "subcontracts"
            referencedColumns: ["id"]
          },
        ]
      }
      construction_schedule_tasks: {
        Row: {
          actual_finish: string | null
          actual_start: string | null
          boq_section_id: string | null
          business_id: string
          created_at: string
          created_by: string
          description: string | null
          id: string
          parent_task_id: string | null
          planned_finish: string | null
          planned_start: string | null
          progress_percent: number
          project_id: string
          site_id: string | null
          sort_order: number
          status: string
          subcontract_id: string | null
          task_name: string
          updated_at: string
          wbs_code: string
        }
        Insert: {
          actual_finish?: string | null
          actual_start?: string | null
          boq_section_id?: string | null
          business_id: string
          created_at?: string
          created_by: string
          description?: string | null
          id?: string
          parent_task_id?: string | null
          planned_finish?: string | null
          planned_start?: string | null
          progress_percent?: number
          project_id: string
          site_id?: string | null
          sort_order?: number
          status?: string
          subcontract_id?: string | null
          task_name: string
          updated_at?: string
          wbs_code: string
        }
        Update: {
          actual_finish?: string | null
          actual_start?: string | null
          boq_section_id?: string | null
          business_id?: string
          created_at?: string
          created_by?: string
          description?: string | null
          id?: string
          parent_task_id?: string | null
          planned_finish?: string | null
          planned_start?: string | null
          progress_percent?: number
          project_id?: string
          site_id?: string | null
          sort_order?: number
          status?: string
          subcontract_id?: string | null
          task_name?: string
          updated_at?: string
          wbs_code?: string
        }
        Relationships: [
          {
            foreignKeyName: "construction_schedule_tasks_boq_section_id_fkey"
            columns: ["boq_section_id"]
            isOneToOne: false
            referencedRelation: "boq_sections"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "construction_schedule_tasks_business_id_fkey"
            columns: ["business_id"]
            isOneToOne: false
            referencedRelation: "businesses"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "construction_schedule_tasks_parent_task_id_fkey"
            columns: ["parent_task_id"]
            isOneToOne: false
            referencedRelation: "construction_schedule_tasks"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "construction_schedule_tasks_project_id_fkey"
            columns: ["project_id"]
            isOneToOne: false
            referencedRelation: "construction_projects"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "construction_schedule_tasks_site_id_fkey"
            columns: ["site_id"]
            isOneToOne: false
            referencedRelation: "construction_procurement_sites"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "construction_schedule_tasks_subcontract_id_fkey"
            columns: ["subcontract_id"]
            isOneToOne: false
            referencedRelation: "subcontracts"
            referencedColumns: ["id"]
          },
        ]
      }
      construction_supplier_invoice_references: {
        Row: {
          business_id: string
          exception_evidence: string | null
          exception_of: string | null
          exception_reason: string | null
          expense_id: string
          id: string
          recorded_at: string
          recorded_by: string
          reference_normalized: string
          reference_raw: string
          source: string
          status: string
          supplier_contact_id: string
        }
        Insert: {
          business_id: string
          exception_evidence?: string | null
          exception_of?: string | null
          exception_reason?: string | null
          expense_id: string
          id?: string
          recorded_at?: string
          recorded_by: string
          reference_normalized: string
          reference_raw: string
          source?: string
          status?: string
          supplier_contact_id: string
        }
        Update: {
          business_id?: string
          exception_evidence?: string | null
          exception_of?: string | null
          exception_reason?: string | null
          expense_id?: string
          id?: string
          recorded_at?: string
          recorded_by?: string
          reference_normalized?: string
          reference_raw?: string
          source?: string
          status?: string
          supplier_contact_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "construction_supplier_invoice_referenc_supplier_contact_id_fkey"
            columns: ["supplier_contact_id"]
            isOneToOne: false
            referencedRelation: "contacts"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "construction_supplier_invoice_references_business_id_fkey"
            columns: ["business_id"]
            isOneToOne: false
            referencedRelation: "businesses"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "construction_supplier_invoice_references_exception_of_fkey"
            columns: ["exception_of"]
            isOneToOne: false
            referencedRelation: "construction_supplier_invoice_references"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "construction_supplier_invoice_references_expense_id_fkey"
            columns: ["expense_id"]
            isOneToOne: false
            referencedRelation: "expenses"
            referencedColumns: ["id"]
          },
        ]
      }
      construction_task_dependencies: {
        Row: {
          business_id: string
          created_at: string
          dependency_type: string
          id: string
          lag_days: number
          predecessor_id: string
          successor_id: string
        }
        Insert: {
          business_id: string
          created_at?: string
          dependency_type?: string
          id?: string
          lag_days?: number
          predecessor_id: string
          successor_id: string
        }
        Update: {
          business_id?: string
          created_at?: string
          dependency_type?: string
          id?: string
          lag_days?: number
          predecessor_id?: string
          successor_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "construction_task_dependencies_business_id_fkey"
            columns: ["business_id"]
            isOneToOne: false
            referencedRelation: "businesses"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "construction_task_dependencies_predecessor_id_fkey"
            columns: ["predecessor_id"]
            isOneToOne: false
            referencedRelation: "construction_schedule_tasks"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "construction_task_dependencies_successor_id_fkey"
            columns: ["successor_id"]
            isOneToOne: false
            referencedRelation: "construction_schedule_tasks"
            referencedColumns: ["id"]
          },
        ]
      }
      construction_toolbox_talks: {
        Row: {
          attendees_count: number
          business_id: string
          created_at: string
          created_by: string
          evidence_reference: string | null
          id: string
          presenter: string
          project_id: string
          site_id: string | null
          summary: string
          talk_date: string
          topic: string
        }
        Insert: {
          attendees_count?: number
          business_id: string
          created_at?: string
          created_by: string
          evidence_reference?: string | null
          id?: string
          presenter: string
          project_id: string
          site_id?: string | null
          summary: string
          talk_date: string
          topic: string
        }
        Update: {
          attendees_count?: number
          business_id?: string
          created_at?: string
          created_by?: string
          evidence_reference?: string | null
          id?: string
          presenter?: string
          project_id?: string
          site_id?: string | null
          summary?: string
          talk_date?: string
          topic?: string
        }
        Relationships: [
          {
            foreignKeyName: "construction_toolbox_talks_business_id_fkey"
            columns: ["business_id"]
            isOneToOne: false
            referencedRelation: "businesses"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "construction_toolbox_talks_project_id_fkey"
            columns: ["project_id"]
            isOneToOne: false
            referencedRelation: "construction_projects"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "construction_toolbox_talks_site_id_fkey"
            columns: ["site_id"]
            isOneToOne: false
            referencedRelation: "construction_procurement_sites"
            referencedColumns: ["id"]
          },
        ]
      }
      contacts: {
        Row: {
          address_line1: string | null
          address_line2: string | null
          ap_account_id: string | null
          ar_account_id: string | null
          business_id: string
          city: string | null
          contact_type: string
          country: string | null
          created_at: string
          credit_limit: number | null
          credit_terms_days: number | null
          currency: Database["public"]["Enums"]["currency_code"] | null
          deleted_at: string | null
          email: string | null
          id: string
          is_active: boolean
          mobile_money_number: string | null
          mobile_money_type: string | null
          name: string
          notes: string | null
          phone: string | null
          tpin: string | null
          trading_name: string | null
          updated_at: string
          vat_number: string | null
          wht_exempt: boolean
          wht_exemption_ref: string | null
        }
        Insert: {
          address_line1?: string | null
          address_line2?: string | null
          ap_account_id?: string | null
          ar_account_id?: string | null
          business_id: string
          city?: string | null
          contact_type: string
          country?: string | null
          created_at?: string
          credit_limit?: number | null
          credit_terms_days?: number | null
          currency?: Database["public"]["Enums"]["currency_code"] | null
          deleted_at?: string | null
          email?: string | null
          id?: string
          is_active?: boolean
          mobile_money_number?: string | null
          mobile_money_type?: string | null
          name: string
          notes?: string | null
          phone?: string | null
          tpin?: string | null
          trading_name?: string | null
          updated_at?: string
          vat_number?: string | null
          wht_exempt: boolean
          wht_exemption_ref?: string | null
        }
        Update: {
          address_line1?: string | null
          address_line2?: string | null
          ap_account_id?: string | null
          ar_account_id?: string | null
          business_id?: string
          city?: string | null
          contact_type?: string
          country?: string | null
          created_at?: string
          credit_limit?: number | null
          credit_terms_days?: number | null
          currency?: Database["public"]["Enums"]["currency_code"] | null
          deleted_at?: string | null
          email?: string | null
          id?: string
          is_active?: boolean
          mobile_money_number?: string | null
          mobile_money_type?: string | null
          name?: string
          notes?: string | null
          phone?: string | null
          tpin?: string | null
          trading_name?: string | null
          updated_at?: string
          vat_number?: string | null
          wht_exempt?: boolean
          wht_exemption_ref?: string | null
        }
        Relationships: [
          {
            foreignKeyName: "contacts_ap_account_id_fkey"
            columns: ["ap_account_id"]
            isOneToOne: false
            referencedRelation: "accounts"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "contacts_ar_account_id_fkey"
            columns: ["ar_account_id"]
            isOneToOne: false
            referencedRelation: "accounts"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "contacts_business_id_fkey"
            columns: ["business_id"]
            isOneToOne: false
            referencedRelation: "businesses"
            referencedColumns: ["id"]
          },
        ]
      }
      currencies: {
        Row: {
          code: string
          created_at: string
          decimal_places: number
          is_active: boolean
          is_frankfurter_supported: boolean
          is_primary: boolean
          name: string
          symbol: string
        }
        Insert: {
          code: string
          created_at?: string
          decimal_places?: number
          is_active?: boolean
          is_frankfurter_supported?: boolean
          is_primary?: boolean
          name: string
          symbol?: string
        }
        Update: {
          code?: string
          created_at?: string
          decimal_places?: number
          is_active?: boolean
          is_frankfurter_supported?: boolean
          is_primary?: boolean
          name?: string
          symbol?: string
        }
        Relationships: []
      }
      departments: {
        Row: {
          branch_id: string | null
          business_id: string
          centre_type: string
          code: string | null
          cost_centre: string | null
          created_at: string
          deleted_at: string | null
          head_user_id: string | null
          id: string
          is_active: boolean
          name: string
          parent_department_id: string | null
          updated_at: string
        }
        Insert: {
          branch_id?: string | null
          business_id: string
          centre_type?: string
          code?: string | null
          cost_centre?: string | null
          created_at?: string
          deleted_at?: string | null
          head_user_id?: string | null
          id?: string
          is_active?: boolean
          name: string
          parent_department_id?: string | null
          updated_at?: string
        }
        Update: {
          branch_id?: string | null
          business_id?: string
          centre_type?: string
          code?: string | null
          cost_centre?: string | null
          created_at?: string
          deleted_at?: string | null
          head_user_id?: string | null
          id?: string
          is_active?: boolean
          name?: string
          parent_department_id?: string | null
          updated_at?: string
        }
        Relationships: [
          {
            foreignKeyName: "departments_branch_id_fkey"
            columns: ["branch_id"]
            isOneToOne: false
            referencedRelation: "branches"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "departments_business_id_fkey"
            columns: ["business_id"]
            isOneToOne: false
            referencedRelation: "businesses"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "departments_parent_department_id_fkey"
            columns: ["parent_department_id"]
            isOneToOne: false
            referencedRelation: "departments"
            referencedColumns: ["id"]
          },
        ]
      }
      depreciation_schedules: {
        Row: {
          accumulated_to_date: number
          asset_id: string
          business_id: string
          created_at: string
          depreciation_charge: number
          id: string
          journal_entry_id: string | null
          net_book_value: number
          period_end: string
          period_start: string
          posted: boolean
          posted_at: string | null
          posted_by: string | null
        }
        Insert: {
          accumulated_to_date: number
          asset_id: string
          business_id: string
          created_at?: string
          depreciation_charge: number
          id?: string
          journal_entry_id?: string | null
          net_book_value: number
          period_end: string
          period_start: string
          posted: boolean
          posted_at?: string | null
          posted_by?: string | null
        }
        Update: {
          accumulated_to_date?: number
          asset_id?: string
          business_id?: string
          created_at?: string
          depreciation_charge?: number
          id?: string
          journal_entry_id?: string | null
          net_book_value?: number
          period_end?: string
          period_start?: string
          posted?: boolean
          posted_at?: string | null
          posted_by?: string | null
        }
        Relationships: [
          {
            foreignKeyName: "depreciation_schedules_asset_id_fkey"
            columns: ["asset_id"]
            isOneToOne: false
            referencedRelation: "fixed_assets"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "depreciation_schedules_business_id_fkey"
            columns: ["business_id"]
            isOneToOne: false
            referencedRelation: "businesses"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "depreciation_schedules_journal_entry_id_fkey"
            columns: ["journal_entry_id"]
            isOneToOne: false
            referencedRelation: "journal_entries"
            referencedColumns: ["id"]
          },
        ]
      }
      dispensation_records: {
        Row: {
          batch_id: string
          branch_id: string | null
          business_id: string
          dispensed_at: string
          dispensed_by: string
          id: string
          journal_entry_id: string | null
          notes: string | null
          prescription_item_id: string
          quantity_dispensed: number
          unit_price: number
        }
        Insert: {
          batch_id: string
          branch_id?: string | null
          business_id: string
          dispensed_at?: string
          dispensed_by?: string
          id?: string
          journal_entry_id?: string | null
          notes?: string | null
          prescription_item_id: string
          quantity_dispensed: number
          unit_price?: number
        }
        Update: {
          batch_id?: string
          branch_id?: string | null
          business_id?: string
          dispensed_at?: string
          dispensed_by?: string
          id?: string
          journal_entry_id?: string | null
          notes?: string | null
          prescription_item_id?: string
          quantity_dispensed?: number
          unit_price?: number
        }
        Relationships: [
          {
            foreignKeyName: "dispensation_records_batch_id_fkey"
            columns: ["batch_id"]
            isOneToOne: false
            referencedRelation: "medication_batches"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "dispensation_records_branch_id_fkey"
            columns: ["branch_id"]
            isOneToOne: false
            referencedRelation: "branches"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "dispensation_records_business_id_fkey"
            columns: ["business_id"]
            isOneToOne: false
            referencedRelation: "businesses"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "dispensation_records_journal_entry_id_fkey"
            columns: ["journal_entry_id"]
            isOneToOne: false
            referencedRelation: "journal_entries"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "dispensation_records_prescription_item_id_fkey"
            columns: ["prescription_item_id"]
            isOneToOne: false
            referencedRelation: "prescription_items"
            referencedColumns: ["id"]
          },
        ]
      }
      doctor_fee_contracts: {
        Row: {
          business_id: string
          consultation_share_percent: number
          contract_type: string
          created_at: string
          doctor_id: string
          expense_account_id: string | null
          fixed_consultation_fee: number
          id: string
          is_active: boolean
          lab_procedure_share_percent: number
          payable_account_id: string | null
          pharmacy_share_percent: number
          updated_at: string
        }
        Insert: {
          business_id: string
          consultation_share_percent?: number
          contract_type?: string
          created_at?: string
          doctor_id: string
          expense_account_id?: string | null
          fixed_consultation_fee?: number
          id?: string
          is_active?: boolean
          lab_procedure_share_percent?: number
          payable_account_id?: string | null
          pharmacy_share_percent?: number
          updated_at?: string
        }
        Update: {
          business_id?: string
          consultation_share_percent?: number
          contract_type?: string
          created_at?: string
          doctor_id?: string
          expense_account_id?: string | null
          fixed_consultation_fee?: number
          id?: string
          is_active?: boolean
          lab_procedure_share_percent?: number
          payable_account_id?: string | null
          pharmacy_share_percent?: number
          updated_at?: string
        }
        Relationships: [
          {
            foreignKeyName: "doctor_fee_contracts_business_id_fkey"
            columns: ["business_id"]
            isOneToOne: false
            referencedRelation: "businesses"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "doctor_fee_contracts_expense_account_id_fkey"
            columns: ["expense_account_id"]
            isOneToOne: false
            referencedRelation: "accounts"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "doctor_fee_contracts_payable_account_id_fkey"
            columns: ["payable_account_id"]
            isOneToOne: false
            referencedRelation: "accounts"
            referencedColumns: ["id"]
          },
        ]
      }
      doctor_fee_earnings: {
        Row: {
          accommodation_amount: number
          branch_id: string | null
          business_id: string
          consultation_amount: number
          created_at: string
          doctor_id: string
          earned_commission: number
          id: string
          invoice_id: string | null
          journal_entry_id: string | null
          lab_amount: number
          paid_at: string | null
          payout_journal_entry_id: string | null
          pharmacy_amount: number
          posted_at: string | null
          procedure_amount: number
          radiology_amount: number
          status: string
          visit_id: string
        }
        Insert: {
          accommodation_amount?: number
          branch_id?: string | null
          business_id: string
          consultation_amount?: number
          created_at?: string
          doctor_id: string
          earned_commission: number
          id?: string
          invoice_id?: string | null
          journal_entry_id?: string | null
          lab_amount?: number
          paid_at?: string | null
          payout_journal_entry_id?: string | null
          pharmacy_amount?: number
          posted_at?: string | null
          procedure_amount?: number
          radiology_amount?: number
          status?: string
          visit_id: string
        }
        Update: {
          accommodation_amount?: number
          branch_id?: string | null
          business_id?: string
          consultation_amount?: number
          created_at?: string
          doctor_id?: string
          earned_commission?: number
          id?: string
          invoice_id?: string | null
          journal_entry_id?: string | null
          lab_amount?: number
          paid_at?: string | null
          payout_journal_entry_id?: string | null
          pharmacy_amount?: number
          posted_at?: string | null
          procedure_amount?: number
          radiology_amount?: number
          status?: string
          visit_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "doctor_fee_earnings_branch_id_fkey"
            columns: ["branch_id"]
            isOneToOne: false
            referencedRelation: "branches"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "doctor_fee_earnings_business_id_fkey"
            columns: ["business_id"]
            isOneToOne: false
            referencedRelation: "businesses"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "doctor_fee_earnings_invoice_id_fkey"
            columns: ["invoice_id"]
            isOneToOne: false
            referencedRelation: "invoices"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "doctor_fee_earnings_journal_entry_id_fkey"
            columns: ["journal_entry_id"]
            isOneToOne: false
            referencedRelation: "journal_entries"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "doctor_fee_earnings_payout_journal_entry_id_fkey"
            columns: ["payout_journal_entry_id"]
            isOneToOne: false
            referencedRelation: "journal_entries"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "doctor_fee_earnings_visit_id_fkey"
            columns: ["visit_id"]
            isOneToOne: false
            referencedRelation: "patient_visits"
            referencedColumns: ["id"]
          },
        ]
      }
      employee_allowances: {
        Row: {
          amount: number
          business_id: string
          created_at: string
          effective_from: string
          effective_to: string | null
          employee_id: string
          id: string
          is_active: boolean
          is_taxable: boolean
          name: string
        }
        Insert: {
          amount: number
          business_id: string
          created_at?: string
          effective_from: string
          effective_to?: string | null
          employee_id: string
          id?: string
          is_active?: boolean
          is_taxable: boolean
          name: string
        }
        Update: {
          amount?: number
          business_id?: string
          created_at?: string
          effective_from?: string
          effective_to?: string | null
          employee_id?: string
          id?: string
          is_active?: boolean
          is_taxable?: boolean
          name?: string
        }
        Relationships: [
          {
            foreignKeyName: "employee_allowances_business_id_fkey"
            columns: ["business_id"]
            isOneToOne: false
            referencedRelation: "businesses"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "employee_allowances_employee_id_fkey"
            columns: ["employee_id"]
            isOneToOne: false
            referencedRelation: "employees"
            referencedColumns: ["id"]
          },
        ]
      }
      employee_contracts: {
        Row: {
          business_id: string
          contract_type: string
          created_at: string
          currency: string
          effective_from: string
          effective_to: string | null
          employee_id: string
          gross_salary: number
          id: string
          notes: string | null
          pay_frequency: string
        }
        Insert: {
          business_id: string
          contract_type?: string
          created_at?: string
          currency: string
          effective_from: string
          effective_to?: string | null
          employee_id: string
          gross_salary: number
          id?: string
          notes?: string | null
          pay_frequency?: string
        }
        Update: {
          business_id?: string
          contract_type?: string
          created_at?: string
          currency?: string
          effective_from?: string
          effective_to?: string | null
          employee_id?: string
          gross_salary?: number
          id?: string
          notes?: string | null
          pay_frequency?: string
        }
        Relationships: [
          {
            foreignKeyName: "employee_contracts_business_id_fkey"
            columns: ["business_id"]
            isOneToOne: false
            referencedRelation: "businesses"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "employee_contracts_employee_business_fk"
            columns: ["business_id","employee_id"]
            isOneToOne: false
            referencedRelation: "employees"
            referencedColumns: ["business_id","id"]
          },
        ]
      }
      employee_deductions: {
        Row: {
          amount: number
          business_id: string
          created_at: string
          deduction_type: string
          effective_from: string
          effective_to: string | null
          employee_id: string
          id: string
          is_active: boolean
          liability_account_id: string | null
          name: string
          percentage: number
          pre_tax: boolean
        }
        Insert: {
          amount: number
          business_id: string
          created_at?: string
          deduction_type: string
          effective_from: string
          effective_to?: string | null
          employee_id: string
          id?: string
          is_active?: boolean
          liability_account_id?: string | null
          name: string
          percentage: number
          pre_tax: boolean
        }
        Update: {
          amount?: number
          business_id?: string
          created_at?: string
          deduction_type?: string
          effective_from?: string
          effective_to?: string | null
          employee_id?: string
          id?: string
          is_active?: boolean
          liability_account_id?: string | null
          name?: string
          percentage?: number
          pre_tax?: boolean
        }
        Relationships: [
          {
            foreignKeyName: "employee_deductions_business_id_fkey"
            columns: ["business_id"]
            isOneToOne: false
            referencedRelation: "businesses"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "employee_deductions_employee_id_fkey"
            columns: ["employee_id"]
            isOneToOne: false
            referencedRelation: "employees"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "employee_deductions_liability_account_id_fkey"
            columns: ["liability_account_id"]
            isOneToOne: false
            referencedRelation: "accounts"
            referencedColumns: ["id"]
          },
        ]
      }
      employee_pay_components: {
        Row: {
          business_id: string
          effective_from: string
          effective_to: string | null
          employee_id: string
          id: string
          override_amount: number | null
          override_rate: number | null
          pay_component_id: string
        }
        Insert: {
          business_id: string
          effective_from: string
          effective_to?: string | null
          employee_id: string
          id?: string
          override_amount?: number | null
          override_rate?: number | null
          pay_component_id: string
        }
        Update: {
          business_id?: string
          effective_from?: string
          effective_to?: string | null
          employee_id?: string
          id?: string
          override_amount?: number | null
          override_rate?: number | null
          pay_component_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "employee_pay_components_business_id_fkey"
            columns: ["business_id"]
            isOneToOne: false
            referencedRelation: "businesses"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "employee_pay_components_component_business_fk"
            columns: ["business_id","pay_component_id"]
            isOneToOne: false
            referencedRelation: "pay_components"
            referencedColumns: ["business_id","id"]
          },
          {
            foreignKeyName: "employee_pay_components_employee_business_fk"
            columns: ["business_id","employee_id"]
            isOneToOne: false
            referencedRelation: "employees"
            referencedColumns: ["business_id","id"]
          },
        ]
      }
      employees: {
        Row: {
          bank_account_number: string | null
          bank_branch: string | null
          bank_name: string | null
          branch_id: string | null
          business_id: string
          created_at: string
          created_by: string | null
          currency: Database["public"]["Enums"]["currency_code"]
          date_of_birth: string | null
          deleted_at: string | null
          department: string | null
          department_id: string | null
          email: string | null
          employee_number: string
          employment_type: string
          end_date: string | null
          first_name: string
          gender: string | null
          gross_salary: number
          hire_date: string
          id: string
          is_active: boolean
          job_title: string | null
          last_name: string
          mobile_money_number: string | null
          mobile_money_type: string | null
          national_id: string | null
          notes: string | null
          pay_frequency: string
          paye_code: string | null
          paye_liability_account_id: string | null
          paye_tax_class: string | null
          payment_method: Database["public"]["Enums"]["payment_method"]
          phone: string | null
          probation_end_date: string | null
          salary_account_id: string | null
          start_date: string
          status: Database["public"]["Enums"]["employee_status"]
          tax_exempt: boolean
          tax_id: string | null
          termination_date: string | null
          tpin: string | null
          updated_at: string
        }
        Insert: {
          bank_account_number?: string | null
          bank_branch?: string | null
          bank_name?: string | null
          branch_id?: string | null
          business_id: string
          created_at?: string
          created_by?: string | null
          currency: Database["public"]["Enums"]["currency_code"]
          date_of_birth?: string | null
          deleted_at?: string | null
          department?: string | null
          department_id?: string | null
          email?: string | null
          employee_number: string
          employment_type: string
          end_date?: string | null
          first_name: string
          gender?: string | null
          gross_salary: number
          hire_date: string
          id?: string
          is_active?: boolean
          job_title?: string | null
          last_name: string
          mobile_money_number?: string | null
          mobile_money_type?: string | null
          national_id?: string | null
          notes?: string | null
          pay_frequency: string
          paye_code?: string | null
          paye_liability_account_id?: string | null
          paye_tax_class?: string | null
          payment_method: Database["public"]["Enums"]["payment_method"]
          phone?: string | null
          probation_end_date?: string | null
          salary_account_id?: string | null
          start_date: string
          status?: Database["public"]["Enums"]["employee_status"]
          tax_exempt: boolean
          tax_id?: string | null
          termination_date?: string | null
          tpin?: string | null
          updated_at?: string
        }
        Update: {
          bank_account_number?: string | null
          bank_branch?: string | null
          bank_name?: string | null
          branch_id?: string | null
          business_id?: string
          created_at?: string
          created_by?: string | null
          currency?: Database["public"]["Enums"]["currency_code"]
          date_of_birth?: string | null
          deleted_at?: string | null
          department?: string | null
          department_id?: string | null
          email?: string | null
          employee_number?: string
          employment_type?: string
          end_date?: string | null
          first_name?: string
          gender?: string | null
          gross_salary?: number
          hire_date?: string
          id?: string
          is_active?: boolean
          job_title?: string | null
          last_name?: string
          mobile_money_number?: string | null
          mobile_money_type?: string | null
          national_id?: string | null
          notes?: string | null
          pay_frequency?: string
          paye_code?: string | null
          paye_liability_account_id?: string | null
          paye_tax_class?: string | null
          payment_method?: Database["public"]["Enums"]["payment_method"]
          phone?: string | null
          probation_end_date?: string | null
          salary_account_id?: string | null
          start_date?: string
          status?: Database["public"]["Enums"]["employee_status"]
          tax_exempt?: boolean
          tax_id?: string | null
          termination_date?: string | null
          tpin?: string | null
          updated_at?: string
        }
        Relationships: [
          {
            foreignKeyName: "employees_branch_id_fkey"
            columns: ["branch_id"]
            isOneToOne: false
            referencedRelation: "branches"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "employees_business_id_fkey"
            columns: ["business_id"]
            isOneToOne: false
            referencedRelation: "businesses"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "employees_department_id_fkey"
            columns: ["department_id"]
            isOneToOne: false
            referencedRelation: "departments"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "employees_paye_liability_account_id_fkey"
            columns: ["paye_liability_account_id"]
            isOneToOne: false
            referencedRelation: "accounts"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "employees_salary_account_id_fkey"
            columns: ["salary_account_id"]
            isOneToOne: false
            referencedRelation: "accounts"
            referencedColumns: ["id"]
          },
        ]
      }
      exchange_rates: {
        Row: {
          business_id: string
          created_at: string
          created_by: string | null
          from_currency: string
          id: string
          rate: number
          rate_date: string
          source: string
          to_currency: string
        }
        Insert: {
          business_id: string
          created_at?: string
          created_by?: string | null
          from_currency: string
          id?: string
          rate: number
          rate_date: string
          source?: string
          to_currency: string
        }
        Update: {
          business_id?: string
          created_at?: string
          created_by?: string | null
          from_currency?: string
          id?: string
          rate?: number
          rate_date?: string
          source?: string
          to_currency?: string
        }
        Relationships: [
          {
            foreignKeyName: "exchange_rates_business_id_fkey"
            columns: ["business_id"]
            isOneToOne: false
            referencedRelation: "businesses"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "exchange_rates_from_currency_fkey"
            columns: ["from_currency"]
            isOneToOne: false
            referencedRelation: "currencies"
            referencedColumns: ["code"]
          },
          {
            foreignKeyName: "exchange_rates_to_currency_fkey"
            columns: ["to_currency"]
            isOneToOne: false
            referencedRelation: "currencies"
            referencedColumns: ["code"]
          },
        ]
      }
      expense_lines: {
        Row: {
          account_id: string | null
          business_id: string
          created_at: string
          description: string
          discount_amount: number
          discount_percent: number
          expense_id: string
          id: string
          line_number: number
          line_subtotal: number | null
          line_total: number
          product_id: string | null
          quantity: number
          tax_amount: number
          tax_code: Database["public"]["Enums"]["tax_code"]
          tax_rate: number
          unit_price: number
        }
        Insert: {
          account_id?: string | null
          business_id: string
          created_at?: string
          description: string
          discount_amount?: number
          discount_percent?: number
          expense_id: string
          id?: string
          line_number: number
          line_subtotal?: number | null
          line_total: number
          product_id?: string | null
          quantity: number
          tax_amount: number
          tax_code: Database["public"]["Enums"]["tax_code"]
          tax_rate: number
          unit_price: number
        }
        Update: {
          account_id?: string | null
          business_id?: string
          created_at?: string
          description?: string
          discount_amount?: number
          discount_percent?: number
          expense_id?: string
          id?: string
          line_number?: number
          line_subtotal?: number | null
          line_total?: number
          product_id?: string | null
          quantity?: number
          tax_amount?: number
          tax_code?: Database["public"]["Enums"]["tax_code"]
          tax_rate?: number
          unit_price?: number
        }
        Relationships: [
          {
            foreignKeyName: "expense_lines_account_id_fkey"
            columns: ["account_id"]
            isOneToOne: false
            referencedRelation: "accounts"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "expense_lines_business_id_fkey"
            columns: ["business_id"]
            isOneToOne: false
            referencedRelation: "businesses"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "expense_lines_expense_id_fkey"
            columns: ["expense_id"]
            isOneToOne: false
            referencedRelation: "expenses"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "expense_lines_product_business_fkey"
            columns: ["product_id","business_id"]
            isOneToOne: false
            referencedRelation: "products"
            referencedColumns: ["id","business_id"]
          },
          {
            foreignKeyName: "expense_lines_product_id_fkey"
            columns: ["product_id"]
            isOneToOne: false
            referencedRelation: "products"
            referencedColumns: ["id"]
          },
        ]
      }
      expense_payments: {
        Row: {
          amount: number
          bank_account_id: string | null
          business_id: string
          client_key: string | null
          created_at: string
          created_by: string | null
          currency: string
          exchange_rate: number
          exchange_rate_used: number | null
          expense_id: string
          functional_amount: number | null
          functional_currency: string | null
          id: string
          journal_entry_id: string | null
          notes: string | null
          original_amount: number | null
          original_currency: string | null
          payment_date: string
          payment_method: Database["public"]["Enums"]["payment_method"]
          rate_date: string | null
          rate_is_stale: boolean
          reference: string | null
        }
        Insert: {
          amount: number
          bank_account_id?: string | null
          business_id: string
          client_key?: string | null
          created_at?: string
          created_by?: string | null
          currency: string
          exchange_rate: number
          expense_id: string
          functional_amount?: number | null
          functional_currency?: string | null
          id?: string
          journal_entry_id?: string | null
          notes?: string | null
          original_amount?: number | null
          original_currency?: string | null
          payment_date: string
          payment_method: Database["public"]["Enums"]["payment_method"]
          rate_date?: string | null
          rate_is_stale?: boolean
          reference?: string | null
        }
        Update: {
          amount?: number
          bank_account_id?: string | null
          business_id?: string
          client_key?: string | null
          created_at?: string
          created_by?: string | null
          currency?: string
          exchange_rate?: number
          expense_id?: string
          functional_amount?: number | null
          functional_currency?: string | null
          id?: string
          journal_entry_id?: string | null
          notes?: string | null
          original_amount?: number | null
          original_currency?: string | null
          payment_date?: string
          payment_method?: Database["public"]["Enums"]["payment_method"]
          rate_date?: string | null
          rate_is_stale?: boolean
          reference?: string | null
        }
        Relationships: [
          {
            foreignKeyName: "expense_payments_bank_account_id_fkey"
            columns: ["bank_account_id"]
            isOneToOne: false
            referencedRelation: "accounts"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "expense_payments_business_id_fkey"
            columns: ["business_id"]
            isOneToOne: false
            referencedRelation: "businesses"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "expense_payments_currency_fkey"
            columns: ["currency"]
            isOneToOne: false
            referencedRelation: "currencies"
            referencedColumns: ["code"]
          },
          {
            foreignKeyName: "expense_payments_expense_id_fkey"
            columns: ["expense_id"]
            isOneToOne: false
            referencedRelation: "expenses"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "expense_payments_functional_currency_fkey"
            columns: ["functional_currency"]
            isOneToOne: false
            referencedRelation: "currencies"
            referencedColumns: ["code"]
          },
          {
            foreignKeyName: "expense_payments_journal_entry_id_fkey"
            columns: ["journal_entry_id"]
            isOneToOne: false
            referencedRelation: "journal_entries"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "expense_payments_original_currency_fkey"
            columns: ["original_currency"]
            isOneToOne: false
            referencedRelation: "currencies"
            referencedColumns: ["code"]
          },
        ]
      }
      expenses: {
        Row: {
          amount_paid: number
          ap_account_id: string | null
          approved_at: string | null
          approved_by: string | null
          branch_id: string | null
          business_id: string
          client_key: string | null
          contact_id: string | null
          created_at: string
          created_by: string | null
          currency: string
          deleted_at: string | null
          department_id: string | null
          discount_amount: number
          discount_percent: number
          due_date: string | null
          exchange_rate: number
          exchange_rate_used: number | null
          expense_date: string
          expense_number: string
          expense_type: string
          functional_amount: number | null
          functional_currency: string | null
          id: string
          journal_entry_id: string | null
          notes: string | null
          original_amount: number | null
          original_currency: string | null
          rate_date: string | null
          rate_is_stale: boolean
          receipt_filename: string | null
          receipt_mime_type: string | null
          receipt_size_bytes: number | null
          receipt_url: string | null
          reference: string | null
          status: string
          subtotal: number
          total_amount: number
          updated_at: string
          vat_amount: number
          wht_amount: number
        }
        Insert: {
          amount_paid: number
          ap_account_id?: string | null
          approved_at?: string | null
          approved_by?: string | null
          branch_id?: string | null
          business_id: string
          client_key?: string | null
          contact_id?: string | null
          created_at?: string
          created_by?: string | null
          currency: string
          deleted_at?: string | null
          department_id?: string | null
          discount_amount?: number
          discount_percent?: number
          due_date?: string | null
          exchange_rate: number
          expense_date: string
          expense_number: string
          expense_type: string
          functional_amount?: number | null
          functional_currency?: string | null
          id?: string
          journal_entry_id?: string | null
          notes?: string | null
          original_amount?: number | null
          original_currency?: string | null
          rate_date?: string | null
          rate_is_stale?: boolean
          receipt_filename?: string | null
          receipt_mime_type?: string | null
          receipt_size_bytes?: number | null
          receipt_url?: string | null
          reference?: string | null
          status: string
          subtotal: number
          total_amount: number
          updated_at?: string
          vat_amount: number
          wht_amount: number
        }
        Update: {
          amount_paid?: number
          ap_account_id?: string | null
          approved_at?: string | null
          approved_by?: string | null
          branch_id?: string | null
          business_id?: string
          client_key?: string | null
          contact_id?: string | null
          created_at?: string
          created_by?: string | null
          currency?: string
          deleted_at?: string | null
          department_id?: string | null
          discount_amount?: number
          discount_percent?: number
          due_date?: string | null
          exchange_rate?: number
          expense_date?: string
          expense_number?: string
          expense_type?: string
          functional_amount?: number | null
          functional_currency?: string | null
          id?: string
          journal_entry_id?: string | null
          notes?: string | null
          original_amount?: number | null
          original_currency?: string | null
          rate_date?: string | null
          rate_is_stale?: boolean
          receipt_filename?: string | null
          receipt_mime_type?: string | null
          receipt_size_bytes?: number | null
          receipt_url?: string | null
          reference?: string | null
          status?: string
          subtotal?: number
          total_amount?: number
          updated_at?: string
          vat_amount?: number
          wht_amount?: number
        }
        Relationships: [
          {
            foreignKeyName: "expenses_ap_account_id_fkey"
            columns: ["ap_account_id"]
            isOneToOne: false
            referencedRelation: "accounts"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "expenses_branch_id_fkey"
            columns: ["branch_id"]
            isOneToOne: false
            referencedRelation: "branches"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "expenses_business_id_fkey"
            columns: ["business_id"]
            isOneToOne: false
            referencedRelation: "businesses"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "expenses_contact_id_fkey"
            columns: ["contact_id"]
            isOneToOne: false
            referencedRelation: "contacts"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "expenses_currency_fkey"
            columns: ["currency"]
            isOneToOne: false
            referencedRelation: "currencies"
            referencedColumns: ["code"]
          },
          {
            foreignKeyName: "expenses_department_id_fkey"
            columns: ["department_id"]
            isOneToOne: false
            referencedRelation: "departments"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "expenses_functional_currency_fkey"
            columns: ["functional_currency"]
            isOneToOne: false
            referencedRelation: "currencies"
            referencedColumns: ["code"]
          },
          {
            foreignKeyName: "expenses_journal_entry_id_fkey"
            columns: ["journal_entry_id"]
            isOneToOne: false
            referencedRelation: "journal_entries"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "expenses_original_currency_fkey"
            columns: ["original_currency"]
            isOneToOne: false
            referencedRelation: "currencies"
            referencedColumns: ["code"]
          },
        ]
      }
      fixed_assets: {
        Row: {
          accumulated_dep_account_id: string | null
          accumulated_depreciation: number
          acquisition_cost: number
          acquisition_date: string
          asset_account_id: string | null
          asset_number: string
          branch_id: string | null
          business_id: string
          category_id: string
          created_at: string
          created_by: string | null
          deleted_at: string | null
          dep_expense_account_id: string | null
          department_id: string | null
          depreciable_amount: number | null
          depreciation_method: Database["public"]["Enums"]["depreciation_method"]
          depreciation_rate: number | null
          depreciation_start_date: string
          description: string | null
          disposal_date: string | null
          disposal_journal_id: string | null
          disposal_proceeds: number | null
          id: string
          image_url: string | null
          insurance_expiry_date: string | null
          insurance_policy_number: string | null
          is_active: boolean
          is_depreciable: boolean
          last_depreciation_date: string | null
          location: string | null
          name: string
          net_book_value: number | null
          notes: string | null
          purchase_invoice_ref: string | null
          purchase_journal_id: string | null
          residual_value: number
          revaluation_date: string | null
          revaluation_surplus_account: string | null
          revalued_amount: number | null
          serial_number: string | null
          status: Database["public"]["Enums"]["asset_status"]
          supplier_id: string | null
          updated_at: string
          useful_life_months: number | null
          useful_life_years: number | null
          warranty_expiry_date: string | null
        }
        Insert: {
          accumulated_dep_account_id?: string | null
          accumulated_depreciation: number
          acquisition_cost: number
          acquisition_date: string
          asset_account_id?: string | null
          asset_number: string
          branch_id?: string | null
          business_id: string
          category_id: string
          created_at?: string
          created_by?: string | null
          deleted_at?: string | null
          dep_expense_account_id?: string | null
          department_id?: string | null
          depreciable_amount?: number | null
          depreciation_method: Database["public"]["Enums"]["depreciation_method"]
          depreciation_rate?: number | null
          depreciation_start_date: string
          description?: string | null
          disposal_date?: string | null
          disposal_journal_id?: string | null
          disposal_proceeds?: number | null
          id?: string
          image_url?: string | null
          insurance_expiry_date?: string | null
          insurance_policy_number?: string | null
          is_active?: boolean
          is_depreciable?: boolean
          last_depreciation_date?: string | null
          location?: string | null
          name: string
          net_book_value?: number | null
          notes?: string | null
          purchase_invoice_ref?: string | null
          purchase_journal_id?: string | null
          residual_value: number
          revaluation_date?: string | null
          revaluation_surplus_account?: string | null
          revalued_amount?: number | null
          serial_number?: string | null
          status: Database["public"]["Enums"]["asset_status"]
          supplier_id?: string | null
          updated_at?: string
          useful_life_months?: number | null
          useful_life_years?: number | null
          warranty_expiry_date?: string | null
        }
        Update: {
          accumulated_dep_account_id?: string | null
          accumulated_depreciation?: number
          acquisition_cost?: number
          acquisition_date?: string
          asset_account_id?: string | null
          asset_number?: string
          branch_id?: string | null
          business_id?: string
          category_id?: string
          created_at?: string
          created_by?: string | null
          deleted_at?: string | null
          dep_expense_account_id?: string | null
          department_id?: string | null
          depreciable_amount?: number | null
          depreciation_method?: Database["public"]["Enums"]["depreciation_method"]
          depreciation_rate?: number | null
          depreciation_start_date?: string
          description?: string | null
          disposal_date?: string | null
          disposal_journal_id?: string | null
          disposal_proceeds?: number | null
          id?: string
          image_url?: string | null
          insurance_expiry_date?: string | null
          insurance_policy_number?: string | null
          is_active?: boolean
          is_depreciable?: boolean
          last_depreciation_date?: string | null
          location?: string | null
          name?: string
          net_book_value?: number | null
          notes?: string | null
          purchase_invoice_ref?: string | null
          purchase_journal_id?: string | null
          residual_value?: number
          revaluation_date?: string | null
          revaluation_surplus_account?: string | null
          revalued_amount?: number | null
          serial_number?: string | null
          status?: Database["public"]["Enums"]["asset_status"]
          supplier_id?: string | null
          updated_at?: string
          useful_life_months?: number | null
          useful_life_years?: number | null
          warranty_expiry_date?: string | null
        }
        Relationships: [
          {
            foreignKeyName: "fixed_assets_accumulated_dep_account_id_fkey"
            columns: ["accumulated_dep_account_id"]
            isOneToOne: false
            referencedRelation: "accounts"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "fixed_assets_asset_account_id_fkey"
            columns: ["asset_account_id"]
            isOneToOne: false
            referencedRelation: "accounts"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "fixed_assets_branch_id_fkey"
            columns: ["branch_id"]
            isOneToOne: false
            referencedRelation: "branches"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "fixed_assets_business_id_fkey"
            columns: ["business_id"]
            isOneToOne: false
            referencedRelation: "businesses"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "fixed_assets_category_id_fkey"
            columns: ["category_id"]
            isOneToOne: false
            referencedRelation: "asset_categories"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "fixed_assets_dep_expense_account_id_fkey"
            columns: ["dep_expense_account_id"]
            isOneToOne: false
            referencedRelation: "accounts"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "fixed_assets_department_id_fkey"
            columns: ["department_id"]
            isOneToOne: false
            referencedRelation: "departments"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "fixed_assets_disposal_journal_id_fkey"
            columns: ["disposal_journal_id"]
            isOneToOne: false
            referencedRelation: "journal_entries"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "fixed_assets_purchase_journal_id_fkey"
            columns: ["purchase_journal_id"]
            isOneToOne: false
            referencedRelation: "journal_entries"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "fixed_assets_revaluation_surplus_account_fkey"
            columns: ["revaluation_surplus_account"]
            isOneToOne: false
            referencedRelation: "accounts"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "fixed_assets_supplier_id_fkey"
            columns: ["supplier_id"]
            isOneToOne: false
            referencedRelation: "contacts"
            referencedColumns: ["id"]
          },
        ]
      }
      fx_revaluations: {
        Row: {
          business_id: string
          closing_rate_source: string
          created_at: string
          created_by: string | null
          id: string
          journal_entry_id: string | null
          line_count: number
          revaluation_date: string
          reversal_entry_id: string | null
          status: string
          total_unrealised_gain: number
          total_unrealised_loss: number
        }
        Insert: {
          business_id: string
          closing_rate_source?: string
          created_at?: string
          created_by?: string | null
          id?: string
          journal_entry_id?: string | null
          line_count?: number
          revaluation_date: string
          reversal_entry_id?: string | null
          status?: string
          total_unrealised_gain?: number
          total_unrealised_loss?: number
        }
        Update: {
          business_id?: string
          closing_rate_source?: string
          created_at?: string
          created_by?: string | null
          id?: string
          journal_entry_id?: string | null
          line_count?: number
          revaluation_date?: string
          reversal_entry_id?: string | null
          status?: string
          total_unrealised_gain?: number
          total_unrealised_loss?: number
        }
        Relationships: [
          {
            foreignKeyName: "fx_revaluations_business_id_fkey"
            columns: ["business_id"]
            isOneToOne: false
            referencedRelation: "businesses"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "fx_revaluations_journal_entry_id_fkey"
            columns: ["journal_entry_id"]
            isOneToOne: false
            referencedRelation: "journal_entries"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "fx_revaluations_reversal_entry_id_fkey"
            columns: ["reversal_entry_id"]
            isOneToOne: false
            referencedRelation: "journal_entries"
            referencedColumns: ["id"]
          },
        ]
      }
      healthcare_appointments: {
        Row: {
          appointment_date: string
          branch_id: string | null
          business_id: string
          created_at: string
          created_by: string | null
          department_id: string | null
          doctor_id: string | null
          end_time: string | null
          id: string
          notes: string | null
          patient_id: string
          reason: string | null
          reminder_channel: string
          reminder_sent_at: string | null
          start_time: string
          status: string
          updated_at: string
          visit_id: string | null
          visit_type: string
        }
        Insert: {
          appointment_date: string
          branch_id?: string | null
          business_id: string
          created_at?: string
          created_by?: string | null
          department_id?: string | null
          doctor_id?: string | null
          end_time?: string | null
          id?: string
          notes?: string | null
          patient_id: string
          reason?: string | null
          reminder_channel?: string
          reminder_sent_at?: string | null
          start_time: string
          status?: string
          updated_at?: string
          visit_id?: string | null
          visit_type?: string
        }
        Update: {
          appointment_date?: string
          branch_id?: string | null
          business_id?: string
          created_at?: string
          created_by?: string | null
          department_id?: string | null
          doctor_id?: string | null
          end_time?: string | null
          id?: string
          notes?: string | null
          patient_id?: string
          reason?: string | null
          reminder_channel?: string
          reminder_sent_at?: string | null
          start_time?: string
          status?: string
          updated_at?: string
          visit_id?: string | null
          visit_type?: string
        }
        Relationships: [
          {
            foreignKeyName: "healthcare_appointments_branch_id_fkey"
            columns: ["branch_id"]
            isOneToOne: false
            referencedRelation: "branches"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "healthcare_appointments_business_id_fkey"
            columns: ["business_id"]
            isOneToOne: false
            referencedRelation: "businesses"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "healthcare_appointments_department_id_fkey"
            columns: ["department_id"]
            isOneToOne: false
            referencedRelation: "departments"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "healthcare_appointments_patient_id_fkey"
            columns: ["patient_id"]
            isOneToOne: false
            referencedRelation: "patients"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "healthcare_appointments_visit_id_fkey"
            columns: ["visit_id"]
            isOneToOne: false
            referencedRelation: "patient_visits"
            referencedColumns: ["id"]
          },
        ]
      }
      healthcare_dispense_requests: {
        Row: {
          batch_id: string
          branch_id: string | null
          business_id: string
          client_key: string
          created_at: string
          id: string
          prescription_item_id: string
          request_hash: string
          requested_by: string
          result: Json
        }
        Insert: {
          batch_id: string
          branch_id?: string | null
          business_id: string
          client_key: string
          created_at?: string
          id?: string
          prescription_item_id: string
          request_hash: string
          requested_by: string
          result: Json
        }
        Update: {
          batch_id?: string
          branch_id?: string | null
          business_id?: string
          client_key?: string
          created_at?: string
          id?: string
          prescription_item_id?: string
          request_hash?: string
          requested_by?: string
          result?: Json
        }
        Relationships: [
          {
            foreignKeyName: "healthcare_dispense_requests_batch_id_fkey"
            columns: ["batch_id"]
            isOneToOne: false
            referencedRelation: "medication_batches"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "healthcare_dispense_requests_branch_id_fkey"
            columns: ["branch_id"]
            isOneToOne: false
            referencedRelation: "branches"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "healthcare_dispense_requests_business_id_fkey"
            columns: ["business_id"]
            isOneToOne: false
            referencedRelation: "businesses"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "healthcare_dispense_requests_prescription_item_id_fkey"
            columns: ["prescription_item_id"]
            isOneToOne: false
            referencedRelation: "prescription_items"
            referencedColumns: ["id"]
          },
        ]
      }
      healthcare_document_counters: {
        Row: {
          business_id: string
          counter_name: string
          last_value: number
          period_key: string
          scope_key: string
          updated_at: string
        }
        Insert: {
          business_id: string
          counter_name: string
          last_value: number
          period_key: string
          scope_key?: string
          updated_at?: string
        }
        Update: {
          business_id?: string
          counter_name?: string
          last_value?: number
          period_key?: string
          scope_key?: string
          updated_at?: string
        }
        Relationships: [
          {
            foreignKeyName: "healthcare_document_counters_business_id_fkey"
            columns: ["business_id"]
            isOneToOne: false
            referencedRelation: "businesses"
            referencedColumns: ["id"]
          },
        ]
      }
      healthcare_medication_batch_adjustments: {
        Row: {
          batch_id: string
          branch_id: string
          business_id: string
          client_key: string
          created_at: string
          created_by: string | null
          delta_quantity: number
          id: string
          journal_entry_id: string | null
          location_id: string
          movement_date: string
          movement_ids: string[]
          product_id: string | null
          quantity_after: number
          quantity_before: number
          reason: string
          request_hash: string
          result: Json
        }
        Insert: {
          batch_id: string
          branch_id: string
          business_id: string
          client_key: string
          created_at?: string
          created_by?: string | null
          delta_quantity: number
          id?: string
          journal_entry_id?: string | null
          location_id: string
          movement_date: string
          movement_ids?: string[]
          product_id?: string | null
          quantity_after: number
          quantity_before: number
          reason: string
          request_hash: string
          result: Json
        }
        Update: {
          batch_id?: string
          branch_id?: string
          business_id?: string
          client_key?: string
          created_at?: string
          created_by?: string | null
          delta_quantity?: number
          id?: string
          journal_entry_id?: string | null
          location_id?: string
          movement_date?: string
          movement_ids?: string[]
          product_id?: string | null
          quantity_after?: number
          quantity_before?: number
          reason?: string
          request_hash?: string
          result?: Json
        }
        Relationships: [
          {
            foreignKeyName: "healthcare_medication_batch_adjustments_batch_id_fkey"
            columns: ["batch_id"]
            isOneToOne: false
            referencedRelation: "medication_batches"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "healthcare_medication_batch_adjustments_branch_id_fkey"
            columns: ["branch_id"]
            isOneToOne: false
            referencedRelation: "branches"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "healthcare_medication_batch_adjustments_business_id_fkey"
            columns: ["business_id"]
            isOneToOne: false
            referencedRelation: "businesses"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "healthcare_medication_batch_adjustments_journal_entry_id_fkey"
            columns: ["journal_entry_id"]
            isOneToOne: false
            referencedRelation: "journal_entries"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "healthcare_medication_batch_adjustments_location_id_fkey"
            columns: ["location_id"]
            isOneToOne: false
            referencedRelation: "inventory_locations"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "healthcare_medication_batch_adjustments_product_id_fkey"
            columns: ["product_id"]
            isOneToOne: false
            referencedRelation: "products"
            referencedColumns: ["id"]
          },
        ]
      }
      healthcare_medication_batch_location_reconciliations: {
        Row: {
          assigned_location_id: string
          batch_id: string
          branch_id: string | null
          business_id: string
          client_key: string
          id: string
          prior_location_id: string | null
          reason: string
          reconciled_at: string
          reconciled_by: string
          request_hash: string
          result: Json
        }
        Insert: {
          assigned_location_id: string
          batch_id: string
          branch_id?: string | null
          business_id: string
          client_key: string
          id?: string
          prior_location_id?: string | null
          reason: string
          reconciled_at?: string
          reconciled_by: string
          request_hash: string
          result: Json
        }
        Update: {
          assigned_location_id?: string
          batch_id?: string
          branch_id?: string | null
          business_id?: string
          client_key?: string
          id?: string
          prior_location_id?: string | null
          reason?: string
          reconciled_at?: string
          reconciled_by?: string
          request_hash?: string
          result?: Json
        }
        Relationships: [
          {
            foreignKeyName: "healthcare_medication_batch_location__assigned_location_id_fkey"
            columns: ["assigned_location_id"]
            isOneToOne: false
            referencedRelation: "inventory_locations"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "healthcare_medication_batch_location_rec_prior_location_id_fkey"
            columns: ["prior_location_id"]
            isOneToOne: false
            referencedRelation: "inventory_locations"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "healthcare_medication_batch_location_reconcili_business_id_fkey"
            columns: ["business_id"]
            isOneToOne: false
            referencedRelation: "businesses"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "healthcare_medication_batch_location_reconciliat_branch_id_fkey"
            columns: ["branch_id"]
            isOneToOne: false
            referencedRelation: "branches"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "healthcare_medication_batch_location_reconciliati_batch_id_fkey"
            columns: ["batch_id"]
            isOneToOne: false
            referencedRelation: "medication_batches"
            referencedColumns: ["id"]
          },
        ]
      }
      healthcare_service_classification_reviews: {
        Row: {
          applied_at: string | null
          applied_by: string | null
          approval_reference: string | null
          approved_at: string | null
          approved_by: string | null
          business_id: string
          expected_healthcare_item_type: string | null
          id: string
          product_id: string
          rationale: string
          requested_at: string
          requested_by: string
          result: Json | null
          target_healthcare_item_type: string | null
        }
        Insert: {
          applied_at?: string | null
          applied_by?: string | null
          approval_reference?: string | null
          approved_at?: string | null
          approved_by?: string | null
          business_id: string
          expected_healthcare_item_type?: string | null
          id?: string
          product_id: string
          rationale: string
          requested_at?: string
          requested_by: string
          result?: Json | null
          target_healthcare_item_type?: string | null
        }
        Update: {
          applied_at?: string | null
          applied_by?: string | null
          approval_reference?: string | null
          approved_at?: string | null
          approved_by?: string | null
          business_id?: string
          expected_healthcare_item_type?: string | null
          id?: string
          product_id?: string
          rationale?: string
          requested_at?: string
          requested_by?: string
          result?: Json | null
          target_healthcare_item_type?: string | null
        }
        Relationships: [
          {
            foreignKeyName: "healthcare_service_classification_reviews_business_id_fkey"
            columns: ["business_id"]
            isOneToOne: false
            referencedRelation: "businesses"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "healthcare_service_classification_reviews_product_id_fkey"
            columns: ["product_id"]
            isOneToOne: false
            referencedRelation: "products"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "healthcare_service_review_product_business_fkey"
            columns: ["product_id","business_id"]
            isOneToOne: false
            referencedRelation: "products"
            referencedColumns: ["id","business_id"]
          },
        ]
      }
      healthcare_visit_billed_items: {
        Row: {
          business_id: string
          created_at: string
          id: string
          invoice_id: string
          is_copay: boolean
          source_key: string
          visit_id: string
        }
        Insert: {
          business_id: string
          created_at?: string
          id?: string
          invoice_id: string
          is_copay?: boolean
          source_key: string
          visit_id: string
        }
        Update: {
          business_id?: string
          created_at?: string
          id?: string
          invoice_id?: string
          is_copay?: boolean
          source_key?: string
          visit_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "healthcare_visit_billed_items_business_id_fkey"
            columns: ["business_id"]
            isOneToOne: false
            referencedRelation: "businesses"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "healthcare_visit_billed_items_invoice_id_fkey"
            columns: ["invoice_id"]
            isOneToOne: false
            referencedRelation: "invoices"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "healthcare_visit_billed_items_visit_id_fkey"
            columns: ["visit_id"]
            isOneToOne: false
            referencedRelation: "patient_visits"
            referencedColumns: ["id"]
          },
        ]
      }
      hospital_beds: {
        Row: {
          amenities: string[] | null
          bed_number: string
          branch_id: string | null
          business_id: string
          created_at: string
          current_admission_id: string | null
          daily_rate: number
          hourly_rate: number
          id: string
          status: string
          updated_at: string
          ward_id: string
        }
        Insert: {
          amenities?: string[] | null
          bed_number: string
          branch_id?: string | null
          business_id: string
          created_at?: string
          current_admission_id?: string | null
          daily_rate: number
          hourly_rate?: number
          id?: string
          status?: string
          updated_at?: string
          ward_id: string
        }
        Update: {
          amenities?: string[] | null
          bed_number?: string
          branch_id?: string | null
          business_id?: string
          created_at?: string
          current_admission_id?: string | null
          daily_rate?: number
          hourly_rate?: number
          id?: string
          status?: string
          updated_at?: string
          ward_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "fk_bed_current_admission"
            columns: ["current_admission_id"]
            isOneToOne: false
            referencedRelation: "patient_admissions"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "hospital_beds_branch_id_fkey"
            columns: ["branch_id"]
            isOneToOne: false
            referencedRelation: "branches"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "hospital_beds_business_id_fkey"
            columns: ["business_id"]
            isOneToOne: false
            referencedRelation: "businesses"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "hospital_beds_ward_id_fkey"
            columns: ["ward_id"]
            isOneToOne: false
            referencedRelation: "hospital_wards"
            referencedColumns: ["id"]
          },
        ]
      }
      hospital_wards: {
        Row: {
          branch_id: string | null
          business_id: string
          created_at: string
          department_id: string | null
          floor_number: string | null
          gender_restriction: string
          id: string
          is_active: boolean
          name: string
          total_capacity: number
          updated_at: string
          ward_type: string
        }
        Insert: {
          branch_id?: string | null
          business_id: string
          created_at?: string
          department_id?: string | null
          floor_number?: string | null
          gender_restriction?: string
          id?: string
          is_active?: boolean
          name: string
          total_capacity?: number
          updated_at?: string
          ward_type: string
        }
        Update: {
          branch_id?: string | null
          business_id?: string
          created_at?: string
          department_id?: string | null
          floor_number?: string | null
          gender_restriction?: string
          id?: string
          is_active?: boolean
          name?: string
          total_capacity?: number
          updated_at?: string
          ward_type?: string
        }
        Relationships: [
          {
            foreignKeyName: "hospital_wards_branch_id_fkey"
            columns: ["branch_id"]
            isOneToOne: false
            referencedRelation: "branches"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "hospital_wards_business_id_fkey"
            columns: ["business_id"]
            isOneToOne: false
            referencedRelation: "businesses"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "hospital_wards_department_id_fkey"
            columns: ["department_id"]
            isOneToOne: false
            referencedRelation: "departments"
            referencedColumns: ["id"]
          },
        ]
      }
      inpatient_care_logs: {
        Row: {
          administered_at: string | null
          admission_id: string
          branch_id: string | null
          business_id: string
          dose_given: string | null
          id: string
          log_type: string
          medication_name: string | null
          note: string
          recorded_at: string
          recorded_by: string
          route: string | null
          vitals_snapshot: Json | null
        }
        Insert: {
          administered_at?: string | null
          admission_id: string
          branch_id?: string | null
          business_id: string
          dose_given?: string | null
          id?: string
          log_type: string
          medication_name?: string | null
          note: string
          recorded_at?: string
          recorded_by: string
          route?: string | null
          vitals_snapshot?: Json | null
        }
        Update: {
          administered_at?: string | null
          admission_id?: string
          branch_id?: string | null
          business_id?: string
          dose_given?: string | null
          id?: string
          log_type?: string
          medication_name?: string | null
          note?: string
          recorded_at?: string
          recorded_by?: string
          route?: string | null
          vitals_snapshot?: Json | null
        }
        Relationships: [
          {
            foreignKeyName: "inpatient_care_logs_admission_id_fkey"
            columns: ["admission_id"]
            isOneToOne: false
            referencedRelation: "patient_admissions"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "inpatient_care_logs_branch_id_fkey"
            columns: ["branch_id"]
            isOneToOne: false
            referencedRelation: "branches"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "inpatient_care_logs_business_id_fkey"
            columns: ["business_id"]
            isOneToOne: false
            referencedRelation: "businesses"
            referencedColumns: ["id"]
          },
        ]
      }
      insurance_claim_items: {
        Row: {
          business_id: string
          claim_id: string
          created_at: string
          gross_amount: number
          id: string
          insurer_share: number
          item_description: string
          patient_share: number
          service_category: string
          status: string
        }
        Insert: {
          business_id: string
          claim_id: string
          created_at?: string
          gross_amount: number
          id?: string
          insurer_share: number
          item_description: string
          patient_share?: number
          service_category: string
          status?: string
        }
        Update: {
          business_id?: string
          claim_id?: string
          created_at?: string
          gross_amount?: number
          id?: string
          insurer_share?: number
          item_description?: string
          patient_share?: number
          service_category?: string
          status?: string
        }
        Relationships: [
          {
            foreignKeyName: "insurance_claim_items_business_id_fkey"
            columns: ["business_id"]
            isOneToOne: false
            referencedRelation: "businesses"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "insurance_claim_items_claim_id_fkey"
            columns: ["claim_id"]
            isOneToOne: false
            referencedRelation: "insurance_claims"
            referencedColumns: ["id"]
          },
        ]
      }
      insurance_claims: {
        Row: {
          approved_amount: number
          branch_id: string | null
          business_id: string
          claim_number: string
          copay_invoice_id: string | null
          created_at: string
          disallowance_amount: number
          id: string
          insurer_claim_amount: number
          invoice_id: string | null
          member_id: string | null
          patient_copay_amount: number
          patient_id: string
          policy_number: string | null
          pre_auth_code: string | null
          provider_id: string
          rejection_reason: string | null
          remittance_reference: string | null
          settled_amount: number
          settlement_date: string | null
          settlement_journal_entry_id: string | null
          settlement_request_hash: string | null
          status: string
          submission_date: string | null
          total_bill_amount: number
          updated_at: string
          visit_id: string
        }
        Insert: {
          approved_amount?: number
          branch_id?: string | null
          business_id: string
          claim_number: string
          copay_invoice_id?: string | null
          created_at?: string
          disallowance_amount?: number
          id?: string
          insurer_claim_amount: number
          invoice_id?: string | null
          member_id?: string | null
          patient_copay_amount?: number
          patient_id: string
          policy_number?: string | null
          pre_auth_code?: string | null
          provider_id: string
          rejection_reason?: string | null
          remittance_reference?: string | null
          settled_amount?: number
          settlement_date?: string | null
          settlement_journal_entry_id?: string | null
          settlement_request_hash?: string | null
          status?: string
          submission_date?: string | null
          total_bill_amount: number
          updated_at?: string
          visit_id: string
        }
        Update: {
          approved_amount?: number
          branch_id?: string | null
          business_id?: string
          claim_number?: string
          copay_invoice_id?: string | null
          created_at?: string
          disallowance_amount?: number
          id?: string
          insurer_claim_amount?: number
          invoice_id?: string | null
          member_id?: string | null
          patient_copay_amount?: number
          patient_id?: string
          policy_number?: string | null
          pre_auth_code?: string | null
          provider_id?: string
          rejection_reason?: string | null
          remittance_reference?: string | null
          settled_amount?: number
          settlement_date?: string | null
          settlement_journal_entry_id?: string | null
          settlement_request_hash?: string | null
          status?: string
          submission_date?: string | null
          total_bill_amount?: number
          updated_at?: string
          visit_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "insurance_claims_branch_id_fkey"
            columns: ["branch_id"]
            isOneToOne: false
            referencedRelation: "branches"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "insurance_claims_business_id_fkey"
            columns: ["business_id"]
            isOneToOne: false
            referencedRelation: "businesses"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "insurance_claims_copay_invoice_id_fkey"
            columns: ["copay_invoice_id"]
            isOneToOne: false
            referencedRelation: "invoices"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "insurance_claims_invoice_id_fkey"
            columns: ["invoice_id"]
            isOneToOne: false
            referencedRelation: "invoices"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "insurance_claims_patient_id_fkey"
            columns: ["patient_id"]
            isOneToOne: false
            referencedRelation: "patients"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "insurance_claims_provider_id_fkey"
            columns: ["provider_id"]
            isOneToOne: false
            referencedRelation: "insurance_providers"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "insurance_claims_settlement_journal_entry_id_fkey"
            columns: ["settlement_journal_entry_id"]
            isOneToOne: false
            referencedRelation: "journal_entries"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "insurance_claims_visit_id_fkey"
            columns: ["visit_id"]
            isOneToOne: false
            referencedRelation: "patient_visits"
            referencedColumns: ["id"]
          },
        ]
      }
      insurance_providers: {
        Row: {
          bed_daily_cap: number | null
          billing_address: string | null
          business_id: string
          contact_email: string | null
          contact_id: string | null
          contact_person: string | null
          contact_phone: string | null
          created_at: string
          credit_period_days: number
          default_copay_percent: number
          id: string
          is_active: boolean
          name: string
          payer_code: string | null
          receivable_account_id: string | null
          room_upgrade_charge_to_patient: boolean
          settlement_account_id: string | null
          updated_at: string
          write_off_account_id: string | null
        }
        Insert: {
          bed_daily_cap?: number | null
          billing_address?: string | null
          business_id: string
          contact_email?: string | null
          contact_id?: string | null
          contact_person?: string | null
          contact_phone?: string | null
          created_at?: string
          credit_period_days?: number
          default_copay_percent?: number
          id?: string
          is_active?: boolean
          name: string
          payer_code?: string | null
          receivable_account_id?: string | null
          room_upgrade_charge_to_patient?: boolean
          settlement_account_id?: string | null
          updated_at?: string
          write_off_account_id?: string | null
        }
        Update: {
          bed_daily_cap?: number | null
          billing_address?: string | null
          business_id?: string
          contact_email?: string | null
          contact_id?: string | null
          contact_person?: string | null
          contact_phone?: string | null
          created_at?: string
          credit_period_days?: number
          default_copay_percent?: number
          id?: string
          is_active?: boolean
          name?: string
          payer_code?: string | null
          receivable_account_id?: string | null
          room_upgrade_charge_to_patient?: boolean
          settlement_account_id?: string | null
          updated_at?: string
          write_off_account_id?: string | null
        }
        Relationships: [
          {
            foreignKeyName: "insurance_providers_business_id_fkey"
            columns: ["business_id"]
            isOneToOne: false
            referencedRelation: "businesses"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "insurance_providers_contact_id_fkey"
            columns: ["contact_id"]
            isOneToOne: false
            referencedRelation: "contacts"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "insurance_providers_receivable_account_id_fkey"
            columns: ["receivable_account_id"]
            isOneToOne: false
            referencedRelation: "accounts"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "insurance_providers_settlement_account_id_fkey"
            columns: ["settlement_account_id"]
            isOneToOne: false
            referencedRelation: "accounts"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "insurance_providers_write_off_account_id_fkey"
            columns: ["write_off_account_id"]
            isOneToOne: false
            referencedRelation: "accounts"
            referencedColumns: ["id"]
          },
        ]
      }
      inventory_balances: {
        Row: {
          average_cost: number
          business_id: string
          id: string
          last_movement_at: string | null
          location_id: string
          product_id: string
          quantity_available: number | null
          quantity_on_hand: number
          quantity_reserved: number
          updated_at: string
        }
        Insert: {
          average_cost: number
          business_id: string
          id?: string
          last_movement_at?: string | null
          location_id: string
          product_id: string
          quantity_available?: number | null
          quantity_on_hand: number
          quantity_reserved: number
          updated_at?: string
        }
        Update: {
          average_cost?: number
          business_id?: string
          id?: string
          last_movement_at?: string | null
          location_id?: string
          product_id?: string
          quantity_available?: number | null
          quantity_on_hand?: number
          quantity_reserved?: number
          updated_at?: string
        }
        Relationships: [
          {
            foreignKeyName: "inventory_balances_business_id_fkey"
            columns: ["business_id"]
            isOneToOne: false
            referencedRelation: "businesses"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "inventory_balances_location_id_fkey"
            columns: ["location_id"]
            isOneToOne: false
            referencedRelation: "inventory_locations"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "inventory_balances_product_id_fkey"
            columns: ["product_id"]
            isOneToOne: false
            referencedRelation: "products"
            referencedColumns: ["id"]
          },
        ]
      }
      inventory_locations: {
        Row: {
          branch_id: string | null
          business_id: string
          code: string | null
          created_at: string
          id: string
          is_active: boolean
          is_default: boolean
          location_type: string
          name: string
          project_id: string | null
        }
        Insert: {
          branch_id?: string | null
          business_id: string
          code?: string | null
          created_at?: string
          id?: string
          is_active?: boolean
          is_default: boolean
          location_type?: string
          name: string
          project_id?: string | null
        }
        Update: {
          branch_id?: string | null
          business_id?: string
          code?: string | null
          created_at?: string
          id?: string
          is_active?: boolean
          is_default?: boolean
          location_type?: string
          name?: string
          project_id?: string | null
        }
        Relationships: [
          {
            foreignKeyName: "inventory_locations_branch_id_fkey"
            columns: ["branch_id"]
            isOneToOne: false
            referencedRelation: "branches"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "inventory_locations_business_id_fkey"
            columns: ["business_id"]
            isOneToOne: false
            referencedRelation: "businesses"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "inventory_locations_project_id_fkey"
            columns: ["project_id"]
            isOneToOne: false
            referencedRelation: "construction_projects"
            referencedColumns: ["id"]
          },
        ]
      }
      inventory_movement_requests: {
        Row: {
          business_id: string
          client_key: string
          created_at: string
          payload_hash: string
          result: Json | null
          source_type: string
        }
        Insert: {
          business_id: string
          client_key: string
          created_at?: string
          payload_hash: string
          result?: Json | null
          source_type: string
        }
        Update: {
          business_id?: string
          client_key?: string
          created_at?: string
          payload_hash?: string
          result?: Json | null
          source_type?: string
        }
        Relationships: [
          {
            foreignKeyName: "inventory_movement_requests_business_id_fkey"
            columns: ["business_id"]
            isOneToOne: false
            referencedRelation: "businesses"
            referencedColumns: ["id"]
          },
        ]
      }
      invoice_approval_policies: {
        Row: {
          business_id: string
          enabled: boolean
          roles: string[]
          threshold: number | null
          updated_at: string
          updated_by: string | null
        }
        Insert: {
          business_id: string
          enabled?: boolean
          roles?: string[]
          threshold?: number | null
          updated_at?: string
          updated_by?: string | null
        }
        Update: {
          business_id?: string
          enabled?: boolean
          roles?: string[]
          threshold?: number | null
          updated_at?: string
          updated_by?: string | null
        }
        Relationships: [
          {
            foreignKeyName: "invoice_approval_policies_business_id_fkey"
            columns: ["business_id"]
            isOneToOne: true
            referencedRelation: "businesses"
            referencedColumns: ["id"]
          },
        ]
      }
      invoice_approvals: {
        Row: {
          approved_at: string
          approved_by: string
          business_id: string
          id: string
          invoice_id: string
          note: string | null
          revoked_at: string | null
          revoked_reason: string | null
        }
        Insert: {
          approved_at?: string
          approved_by: string
          business_id: string
          id?: string
          invoice_id: string
          note?: string | null
          revoked_at?: string | null
          revoked_reason?: string | null
        }
        Update: {
          approved_at?: string
          approved_by?: string
          business_id?: string
          id?: string
          invoice_id?: string
          note?: string | null
          revoked_at?: string | null
          revoked_reason?: string | null
        }
        Relationships: [
          {
            foreignKeyName: "invoice_approvals_business_id_fkey"
            columns: ["business_id"]
            isOneToOne: false
            referencedRelation: "businesses"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "invoice_approvals_invoice_id_fkey"
            columns: ["invoice_id"]
            isOneToOne: false
            referencedRelation: "invoices"
            referencedColumns: ["id"]
          },
        ]
      }
      invoice_delivery_events: {
        Row: {
          business_id: string
          event_type: string
          id: string
          invoice_id: string
          metadata: Json
          occurred_at: string
          reminder_stage: string | null
        }
        Insert: {
          business_id: string
          event_type: string
          id?: string
          invoice_id: string
          metadata?: Json
          occurred_at?: string
          reminder_stage?: string | null
        }
        Update: {
          business_id?: string
          event_type?: string
          id?: string
          invoice_id?: string
          metadata?: Json
          occurred_at?: string
          reminder_stage?: string | null
        }
        Relationships: [
          {
            foreignKeyName: "invoice_delivery_events_business_id_fkey"
            columns: ["business_id"]
            isOneToOne: false
            referencedRelation: "businesses"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "invoice_delivery_events_invoice_id_fkey"
            columns: ["invoice_id"]
            isOneToOne: false
            referencedRelation: "invoices"
            referencedColumns: ["id"]
          },
        ]
      }
      invoice_lines: {
        Row: {
          account_id: string | null
          business_id: string
          created_at: string
          department_id: string | null
          description: string
          discount_amount: number
          discount_percent: number
          id: string
          invoice_id: string
          line_number: number
          line_subtotal: number | null
          line_total: number
          product_id: string | null
          quantity: number
          tax_amount: number
          tax_code: Database["public"]["Enums"]["tax_code"]
          tax_rate: number
          unit_price: number
        }
        Insert: {
          account_id?: string | null
          business_id: string
          created_at?: string
          department_id?: string | null
          description: string
          discount_amount?: number
          discount_percent: number
          id?: string
          invoice_id: string
          line_number: number
          line_subtotal?: number | null
          line_total: number
          product_id?: string | null
          quantity: number
          tax_amount: number
          tax_code: Database["public"]["Enums"]["tax_code"]
          tax_rate: number
          unit_price: number
        }
        Update: {
          account_id?: string | null
          business_id?: string
          created_at?: string
          department_id?: string | null
          description?: string
          discount_amount?: number
          discount_percent?: number
          id?: string
          invoice_id?: string
          line_number?: number
          line_subtotal?: number | null
          line_total?: number
          product_id?: string | null
          quantity?: number
          tax_amount?: number
          tax_code?: Database["public"]["Enums"]["tax_code"]
          tax_rate?: number
          unit_price?: number
        }
        Relationships: [
          {
            foreignKeyName: "fk_invoice_line_product"
            columns: ["product_id"]
            isOneToOne: false
            referencedRelation: "products"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "invoice_lines_account_id_fkey"
            columns: ["account_id"]
            isOneToOne: false
            referencedRelation: "accounts"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "invoice_lines_business_id_fkey"
            columns: ["business_id"]
            isOneToOne: false
            referencedRelation: "businesses"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "invoice_lines_department_id_fkey"
            columns: ["department_id"]
            isOneToOne: false
            referencedRelation: "departments"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "invoice_lines_invoice_id_fkey"
            columns: ["invoice_id"]
            isOneToOne: false
            referencedRelation: "invoices"
            referencedColumns: ["id"]
          },
        ]
      }
      invoice_payments: {
        Row: {
          amount: number
          bank_account_id: string | null
          business_id: string
          client_key: string | null
          created_at: string
          created_by: string | null
          currency: string
          exchange_rate: number
          exchange_rate_used: number | null
          functional_amount: number | null
          functional_currency: string | null
          id: string
          invoice_id: string
          journal_entry_id: string | null
          notes: string | null
          original_amount: number | null
          original_currency: string | null
          payment_date: string
          payment_method: Database["public"]["Enums"]["payment_method"]
          rate_date: string | null
          rate_is_stale: boolean
          reference: string | null
          reversal_journal_entry_id: string | null
          reversed_at: string | null
        }
        Insert: {
          amount: number
          bank_account_id?: string | null
          business_id: string
          client_key?: string | null
          created_at?: string
          created_by?: string | null
          currency: string
          exchange_rate: number
          functional_amount?: number | null
          functional_currency?: string | null
          id?: string
          invoice_id: string
          journal_entry_id?: string | null
          notes?: string | null
          original_amount?: number | null
          original_currency?: string | null
          payment_date: string
          payment_method: Database["public"]["Enums"]["payment_method"]
          rate_date?: string | null
          rate_is_stale?: boolean
          reference?: string | null
          reversal_journal_entry_id?: string | null
          reversed_at?: string | null
        }
        Update: {
          amount?: number
          bank_account_id?: string | null
          business_id?: string
          client_key?: string | null
          created_at?: string
          created_by?: string | null
          currency?: string
          exchange_rate?: number
          functional_amount?: number | null
          functional_currency?: string | null
          id?: string
          invoice_id?: string
          journal_entry_id?: string | null
          notes?: string | null
          original_amount?: number | null
          original_currency?: string | null
          payment_date?: string
          payment_method?: Database["public"]["Enums"]["payment_method"]
          rate_date?: string | null
          rate_is_stale?: boolean
          reference?: string | null
          reversal_journal_entry_id?: string | null
          reversed_at?: string | null
        }
        Relationships: [
          {
            foreignKeyName: "invoice_payments_bank_account_id_fkey"
            columns: ["bank_account_id"]
            isOneToOne: false
            referencedRelation: "accounts"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "invoice_payments_business_id_fkey"
            columns: ["business_id"]
            isOneToOne: false
            referencedRelation: "businesses"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "invoice_payments_currency_fkey"
            columns: ["currency"]
            isOneToOne: false
            referencedRelation: "currencies"
            referencedColumns: ["code"]
          },
          {
            foreignKeyName: "invoice_payments_functional_currency_fkey"
            columns: ["functional_currency"]
            isOneToOne: false
            referencedRelation: "currencies"
            referencedColumns: ["code"]
          },
          {
            foreignKeyName: "invoice_payments_invoice_id_fkey"
            columns: ["invoice_id"]
            isOneToOne: false
            referencedRelation: "invoices"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "invoice_payments_journal_entry_id_fkey"
            columns: ["journal_entry_id"]
            isOneToOne: false
            referencedRelation: "journal_entries"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "invoice_payments_original_currency_fkey"
            columns: ["original_currency"]
            isOneToOne: false
            referencedRelation: "currencies"
            referencedColumns: ["code"]
          },
          {
            foreignKeyName: "invoice_payments_reversal_journal_entry_id_fkey"
            columns: ["reversal_journal_entry_id"]
            isOneToOne: false
            referencedRelation: "journal_entries"
            referencedColumns: ["id"]
          },
        ]
      }
      invoice_void_commands: {
        Row: {
          audit_log_id: number | null
          business_id: string
          client_key: string
          cogs_mirror_entry_id: string | null
          command_date: string
          created_at: string
          created_by: string | null
          id: string
          invoice_id: string
          payload_hash: string
          reason_category: string
          reason_text: string
          receipt_mirror_entry_id: string | null
          sale_mirror_entry_id: string | null
          stock_returned: number
        }
        Insert: {
          audit_log_id?: number | null
          business_id: string
          client_key: string
          cogs_mirror_entry_id?: string | null
          command_date: string
          created_at?: string
          created_by?: string | null
          id?: string
          invoice_id: string
          payload_hash: string
          reason_category: string
          reason_text: string
          receipt_mirror_entry_id?: string | null
          sale_mirror_entry_id?: string | null
          stock_returned?: number
        }
        Update: {
          audit_log_id?: number | null
          business_id?: string
          client_key?: string
          cogs_mirror_entry_id?: string | null
          command_date?: string
          created_at?: string
          created_by?: string | null
          id?: string
          invoice_id?: string
          payload_hash?: string
          reason_category?: string
          reason_text?: string
          receipt_mirror_entry_id?: string | null
          sale_mirror_entry_id?: string | null
          stock_returned?: number
        }
        Relationships: [
          {
            foreignKeyName: "invoice_void_commands_business_id_fkey"
            columns: ["business_id"]
            isOneToOne: false
            referencedRelation: "businesses"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "invoice_void_commands_invoice_id_fkey"
            columns: ["invoice_id"]
            isOneToOne: false
            referencedRelation: "invoices"
            referencedColumns: ["id"]
          },
        ]
      }
      invoices: {
        Row: {
          accent_colour: string | null
          amount_due: number | null
          amount_paid: number
          ar_account_id: string | null
          branch_id: string | null
          business_id: string
          client_key: string | null
          contact_id: string
          created_at: string
          created_by: string | null
          credit_note_for: string | null
          currency: string
          deleted_at: string | null
          department_id: string | null
          discount_amount: number
          discount_percent: number
          due_date: string | null
          exchange_rate: number
          exchange_rate_used: number | null
          functional_amount: number | null
          functional_currency: string | null
          id: string
          invoice_number: string
          invoice_type: string
          is_copay: boolean
          is_supplemental: boolean
          issue_date: string
          journal_entry_id: string | null
          lpo_number: string | null
          notes: string | null
          original_amount: number | null
          original_currency: string | null
          payload_hash: string | null
          payment_provider: string | null
          payment_reference: string | null
          po_number: string | null
          pos_shift_id: string | null
          project_code: string | null
          rate_date: string | null
          rate_is_stale: boolean
          revenue_account_id: string | null
          sent_at: string | null
          status: Database["public"]["Enums"]["invoice_status"]
          submitted_by: string | null
          subtotal: number
          taxable_amount: number
          template: string
          terms: string | null
          total_amount: number
          updated_at: string
          vat_amount: number
          viewed_at: string | null
          visit_id: string | null
          wht_amount: number
        }
        Insert: {
          accent_colour?: string | null
          amount_due?: number | null
          amount_paid: number
          ar_account_id?: string | null
          branch_id?: string | null
          business_id: string
          client_key?: string | null
          contact_id: string
          created_at?: string
          created_by?: string | null
          credit_note_for?: string | null
          currency: string
          deleted_at?: string | null
          department_id?: string | null
          discount_amount: number
          discount_percent: number
          due_date?: string | null
          exchange_rate: number
          functional_amount?: number | null
          functional_currency?: string | null
          id?: string
          invoice_number: string
          invoice_type: string
          is_copay?: boolean
          is_supplemental?: boolean
          issue_date: string
          journal_entry_id?: string | null
          lpo_number?: string | null
          notes?: string | null
          original_amount?: number | null
          original_currency?: string | null
          payload_hash?: string | null
          payment_provider?: string | null
          payment_reference?: string | null
          po_number?: string | null
          pos_shift_id?: string | null
          project_code?: string | null
          rate_date?: string | null
          rate_is_stale?: boolean
          revenue_account_id?: string | null
          sent_at?: string | null
          status: Database["public"]["Enums"]["invoice_status"]
          submitted_by?: string | null
          subtotal: number
          taxable_amount: number
          template?: string
          terms?: string | null
          total_amount: number
          updated_at?: string
          vat_amount: number
          viewed_at?: string | null
          visit_id?: string | null
          wht_amount: number
        }
        Update: {
          accent_colour?: string | null
          amount_due?: number | null
          amount_paid?: number
          ar_account_id?: string | null
          branch_id?: string | null
          business_id?: string
          client_key?: string | null
          contact_id?: string
          created_at?: string
          created_by?: string | null
          credit_note_for?: string | null
          currency?: string
          deleted_at?: string | null
          department_id?: string | null
          discount_amount?: number
          discount_percent?: number
          due_date?: string | null
          exchange_rate?: number
          functional_amount?: number | null
          functional_currency?: string | null
          id?: string
          invoice_number?: string
          invoice_type?: string
          is_copay?: boolean
          is_supplemental?: boolean
          issue_date?: string
          journal_entry_id?: string | null
          lpo_number?: string | null
          notes?: string | null
          original_amount?: number | null
          original_currency?: string | null
          payload_hash?: string | null
          payment_provider?: string | null
          payment_reference?: string | null
          po_number?: string | null
          pos_shift_id?: string | null
          project_code?: string | null
          rate_date?: string | null
          rate_is_stale?: boolean
          revenue_account_id?: string | null
          sent_at?: string | null
          status?: Database["public"]["Enums"]["invoice_status"]
          submitted_by?: string | null
          subtotal?: number
          taxable_amount?: number
          template?: string
          terms?: string | null
          total_amount?: number
          updated_at?: string
          vat_amount?: number
          viewed_at?: string | null
          visit_id?: string | null
          wht_amount?: number
        }
        Relationships: [
          {
            foreignKeyName: "invoices_ar_account_id_fkey"
            columns: ["ar_account_id"]
            isOneToOne: false
            referencedRelation: "accounts"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "invoices_branch_id_fkey"
            columns: ["branch_id"]
            isOneToOne: false
            referencedRelation: "branches"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "invoices_business_id_fkey"
            columns: ["business_id"]
            isOneToOne: false
            referencedRelation: "businesses"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "invoices_contact_id_fkey"
            columns: ["contact_id"]
            isOneToOne: false
            referencedRelation: "contacts"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "invoices_credit_note_for_fkey"
            columns: ["credit_note_for"]
            isOneToOne: false
            referencedRelation: "invoices"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "invoices_currency_fkey"
            columns: ["currency"]
            isOneToOne: false
            referencedRelation: "currencies"
            referencedColumns: ["code"]
          },
          {
            foreignKeyName: "invoices_department_id_fkey"
            columns: ["department_id"]
            isOneToOne: false
            referencedRelation: "departments"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "invoices_functional_currency_fkey"
            columns: ["functional_currency"]
            isOneToOne: false
            referencedRelation: "currencies"
            referencedColumns: ["code"]
          },
          {
            foreignKeyName: "invoices_journal_entry_id_fkey"
            columns: ["journal_entry_id"]
            isOneToOne: false
            referencedRelation: "journal_entries"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "invoices_original_currency_fkey"
            columns: ["original_currency"]
            isOneToOne: false
            referencedRelation: "currencies"
            referencedColumns: ["code"]
          },
          {
            foreignKeyName: "invoices_pos_shift_id_fkey"
            columns: ["pos_shift_id"]
            isOneToOne: false
            referencedRelation: "pos_shifts"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "invoices_revenue_account_id_fkey"
            columns: ["revenue_account_id"]
            isOneToOne: false
            referencedRelation: "accounts"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "invoices_visit_id_fkey"
            columns: ["visit_id"]
            isOneToOne: false
            referencedRelation: "patient_visits"
            referencedColumns: ["id"]
          },
        ]
      }
      journal_entries: {
        Row: {
          branch_id: string | null
          business_id: string
          created_at: string
          created_by: string | null
          currency: string
          department_id: string | null
          description: string
          entry_date: string
          entry_number: string
          exchange_rate: number
          id: string
          period_id: string | null
          posted_at: string | null
          posted_by: string | null
          posting_key: string | null
          reference: string | null
          reversal_of: string | null
          reversed_by: string | null
          source_id: string | null
          source_type: string | null
          status: Database["public"]["Enums"]["journal_status"]
        }
        Insert: {
          branch_id?: string | null
          business_id: string
          created_at?: string
          created_by?: string | null
          currency: string
          department_id?: string | null
          description: string
          entry_date: string
          entry_number: string
          exchange_rate: number
          id?: string
          period_id?: string | null
          posted_at?: string | null
          posted_by?: string | null
          posting_key?: string | null
          reference?: string | null
          reversal_of?: string | null
          reversed_by?: string | null
          source_id?: string | null
          source_type?: string | null
          status: Database["public"]["Enums"]["journal_status"]
        }
        Update: {
          branch_id?: string | null
          business_id?: string
          created_at?: string
          created_by?: string | null
          currency?: string
          department_id?: string | null
          description?: string
          entry_date?: string
          entry_number?: string
          exchange_rate?: number
          id?: string
          period_id?: string | null
          posted_at?: string | null
          posted_by?: string | null
          posting_key?: string | null
          reference?: string | null
          reversal_of?: string | null
          reversed_by?: string | null
          source_id?: string | null
          source_type?: string | null
          status?: Database["public"]["Enums"]["journal_status"]
        }
        Relationships: [
          {
            foreignKeyName: "journal_entries_branch_id_fkey"
            columns: ["branch_id"]
            isOneToOne: false
            referencedRelation: "branches"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "journal_entries_business_id_fkey"
            columns: ["business_id"]
            isOneToOne: false
            referencedRelation: "businesses"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "journal_entries_currency_fkey"
            columns: ["currency"]
            isOneToOne: false
            referencedRelation: "currencies"
            referencedColumns: ["code"]
          },
          {
            foreignKeyName: "journal_entries_department_id_fkey"
            columns: ["department_id"]
            isOneToOne: false
            referencedRelation: "departments"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "journal_entries_period_id_fkey"
            columns: ["period_id"]
            isOneToOne: false
            referencedRelation: "accounting_periods"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "journal_entries_reversal_of_fkey"
            columns: ["reversal_of"]
            isOneToOne: false
            referencedRelation: "journal_entries"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "journal_entries_reversed_by_fkey"
            columns: ["reversed_by"]
            isOneToOne: false
            referencedRelation: "journal_entries"
            referencedColumns: ["id"]
          },
        ]
      }
      journal_lines: {
        Row: {
          account_id: string
          amount: number
          amount_base: number
          branch_id: string | null
          business_id: string
          created_at: string
          currency: string
          department_id: string | null
          description: string | null
          exchange_rate: number
          exchange_rate_used: number | null
          functional_amount: number | null
          functional_currency: string | null
          id: string
          is_debit: boolean
          journal_entry_id: string
          line_number: number
          original_amount: number | null
          original_currency: string | null
          rate_date: string | null
          rate_is_stale: boolean
          reconciled: boolean
          reconciled_at: string | null
          tax_amount: number
          tax_code: Database["public"]["Enums"]["tax_code"] | null
        }
        Insert: {
          account_id: string
          amount: number
          amount_base: number
          branch_id?: string | null
          business_id: string
          created_at?: string
          currency: string
          department_id?: string | null
          description?: string | null
          exchange_rate: number
          functional_amount?: number | null
          functional_currency?: string | null
          id?: string
          is_debit: boolean
          journal_entry_id: string
          line_number: number
          original_amount?: number | null
          original_currency?: string | null
          rate_date?: string | null
          rate_is_stale?: boolean
          reconciled: boolean
          reconciled_at?: string | null
          tax_amount: number
          tax_code?: Database["public"]["Enums"]["tax_code"] | null
        }
        Update: {
          account_id?: string
          amount?: number
          amount_base?: number
          branch_id?: string | null
          business_id?: string
          created_at?: string
          currency?: string
          department_id?: string | null
          description?: string | null
          exchange_rate?: number
          functional_amount?: number | null
          functional_currency?: string | null
          id?: string
          is_debit?: boolean
          journal_entry_id?: string
          line_number?: number
          original_amount?: number | null
          original_currency?: string | null
          rate_date?: string | null
          rate_is_stale?: boolean
          reconciled?: boolean
          reconciled_at?: string | null
          tax_amount?: number
          tax_code?: Database["public"]["Enums"]["tax_code"] | null
        }
        Relationships: [
          {
            foreignKeyName: "journal_lines_account_id_fkey"
            columns: ["account_id"]
            isOneToOne: false
            referencedRelation: "accounts"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "journal_lines_branch_id_fkey"
            columns: ["branch_id"]
            isOneToOne: false
            referencedRelation: "branches"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "journal_lines_business_id_fkey"
            columns: ["business_id"]
            isOneToOne: false
            referencedRelation: "businesses"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "journal_lines_currency_fkey"
            columns: ["currency"]
            isOneToOne: false
            referencedRelation: "currencies"
            referencedColumns: ["code"]
          },
          {
            foreignKeyName: "journal_lines_department_id_fkey"
            columns: ["department_id"]
            isOneToOne: false
            referencedRelation: "departments"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "journal_lines_functional_currency_fkey"
            columns: ["functional_currency"]
            isOneToOne: false
            referencedRelation: "currencies"
            referencedColumns: ["code"]
          },
          {
            foreignKeyName: "journal_lines_journal_entry_id_fkey"
            columns: ["journal_entry_id"]
            isOneToOne: false
            referencedRelation: "journal_entries"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "journal_lines_original_currency_fkey"
            columns: ["original_currency"]
            isOneToOne: false
            referencedRelation: "currencies"
            referencedColumns: ["code"]
          },
        ]
      }
      lab_order_items: {
        Row: {
          business_id: string
          completed_at: string | null
          created_at: string
          critical_high: number | null
          critical_low: number | null
          id: string
          lab_order_id: string
          max_normal: number | null
          min_normal: number | null
          reference_range: string | null
          result_status: string
          result_value: string | null
          specimen_id: string | null
          technician_id: string | null
          technician_notes: string | null
          test_code: string | null
          test_name: string
          unit_of_measure: string | null
          unit_price: number
          updated_at: string
          verified_at: string | null
        }
        Insert: {
          business_id: string
          completed_at?: string | null
          created_at?: string
          critical_high?: number | null
          critical_low?: number | null
          id?: string
          lab_order_id: string
          max_normal?: number | null
          min_normal?: number | null
          reference_range?: string | null
          result_status?: string
          result_value?: string | null
          specimen_id?: string | null
          technician_id?: string | null
          technician_notes?: string | null
          test_code?: string | null
          test_name: string
          unit_of_measure?: string | null
          unit_price?: number
          updated_at?: string
          verified_at?: string | null
        }
        Update: {
          business_id?: string
          completed_at?: string | null
          created_at?: string
          critical_high?: number | null
          critical_low?: number | null
          id?: string
          lab_order_id?: string
          max_normal?: number | null
          min_normal?: number | null
          reference_range?: string | null
          result_status?: string
          result_value?: string | null
          specimen_id?: string | null
          technician_id?: string | null
          technician_notes?: string | null
          test_code?: string | null
          test_name?: string
          unit_of_measure?: string | null
          unit_price?: number
          updated_at?: string
          verified_at?: string | null
        }
        Relationships: [
          {
            foreignKeyName: "lab_order_items_business_id_fkey"
            columns: ["business_id"]
            isOneToOne: false
            referencedRelation: "businesses"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "lab_order_items_lab_order_id_fkey"
            columns: ["lab_order_id"]
            isOneToOne: false
            referencedRelation: "lab_orders"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "lab_order_items_specimen_id_fkey"
            columns: ["specimen_id"]
            isOneToOne: false
            referencedRelation: "lab_specimens"
            referencedColumns: ["id"]
          },
        ]
      }
      lab_orders: {
        Row: {
          branch_id: string | null
          business_id: string
          clinical_indication: string | null
          created_at: string
          doctor_id: string
          id: string
          patient_id: string
          status: string
          technician_notes: string | null
          updated_at: string
          verified_at: string | null
          verified_by: string | null
          visit_id: string
        }
        Insert: {
          branch_id?: string | null
          business_id: string
          clinical_indication?: string | null
          created_at?: string
          doctor_id: string
          id?: string
          patient_id: string
          status?: string
          technician_notes?: string | null
          updated_at?: string
          verified_at?: string | null
          verified_by?: string | null
          visit_id: string
        }
        Update: {
          branch_id?: string | null
          business_id?: string
          clinical_indication?: string | null
          created_at?: string
          doctor_id?: string
          id?: string
          patient_id?: string
          status?: string
          technician_notes?: string | null
          updated_at?: string
          verified_at?: string | null
          verified_by?: string | null
          visit_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "lab_orders_branch_id_fkey"
            columns: ["branch_id"]
            isOneToOne: false
            referencedRelation: "branches"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "lab_orders_business_id_fkey"
            columns: ["business_id"]
            isOneToOne: false
            referencedRelation: "businesses"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "lab_orders_patient_id_fkey"
            columns: ["patient_id"]
            isOneToOne: false
            referencedRelation: "patients"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "lab_orders_visit_id_fkey"
            columns: ["visit_id"]
            isOneToOne: false
            referencedRelation: "patient_visits"
            referencedColumns: ["id"]
          },
        ]
      }
      lab_specimens: {
        Row: {
          branch_id: string | null
          business_id: string
          collected_at: string | null
          collected_by: string | null
          created_at: string
          id: string
          lab_order_id: string
          notes: string | null
          rejection_reason: string | null
          specimen_barcode: string
          specimen_type: string
          status: string
          updated_at: string
        }
        Insert: {
          branch_id?: string | null
          business_id: string
          collected_at?: string | null
          collected_by?: string | null
          created_at?: string
          id?: string
          lab_order_id: string
          notes?: string | null
          rejection_reason?: string | null
          specimen_barcode: string
          specimen_type: string
          status?: string
          updated_at?: string
        }
        Update: {
          branch_id?: string | null
          business_id?: string
          collected_at?: string | null
          collected_by?: string | null
          created_at?: string
          id?: string
          lab_order_id?: string
          notes?: string | null
          rejection_reason?: string | null
          specimen_barcode?: string
          specimen_type?: string
          status?: string
          updated_at?: string
        }
        Relationships: [
          {
            foreignKeyName: "lab_specimens_branch_id_fkey"
            columns: ["branch_id"]
            isOneToOne: false
            referencedRelation: "branches"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "lab_specimens_business_id_fkey"
            columns: ["business_id"]
            isOneToOne: false
            referencedRelation: "businesses"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "lab_specimens_lab_order_id_fkey"
            columns: ["lab_order_id"]
            isOneToOne: false
            referencedRelation: "lab_orders"
            referencedColumns: ["id"]
          },
        ]
      }
      leave_balances: {
        Row: {
          business_id: string
          carried_forward: number
          employee_id: string
          entitled_days: number
          id: string
          last_accrued_month: string | null
          leave_type_id: string
          used_days: number
          year: number
        }
        Insert: {
          business_id: string
          carried_forward?: number
          employee_id: string
          entitled_days?: number
          id?: string
          last_accrued_month?: string | null
          leave_type_id: string
          used_days?: number
          year: number
        }
        Update: {
          business_id?: string
          carried_forward?: number
          employee_id?: string
          entitled_days?: number
          id?: string
          last_accrued_month?: string | null
          leave_type_id?: string
          used_days?: number
          year?: number
        }
        Relationships: [
          {
            foreignKeyName: "leave_balances_business_id_fkey"
            columns: ["business_id"]
            isOneToOne: false
            referencedRelation: "businesses"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "leave_balances_employee_business_fk"
            columns: ["business_id","employee_id"]
            isOneToOne: false
            referencedRelation: "employees"
            referencedColumns: ["business_id","id"]
          },
          {
            foreignKeyName: "leave_balances_type_business_fk"
            columns: ["business_id","leave_type_id"]
            isOneToOne: false
            referencedRelation: "leave_types"
            referencedColumns: ["business_id","id"]
          },
        ]
      }
      leave_requests: {
        Row: {
          approved_at: string | null
          approved_by: string | null
          business_id: string
          created_at: string
          employee_id: string
          end_date: string
          id: string
          leave_type_id: string
          reason: string | null
          start_date: string
          status: string
          total_days: number
          updated_at: string
        }
        Insert: {
          approved_at?: string | null
          approved_by?: string | null
          business_id: string
          created_at?: string
          employee_id: string
          end_date: string
          id?: string
          leave_type_id: string
          reason?: string | null
          start_date: string
          status?: string
          total_days: number
          updated_at?: string
        }
        Update: {
          approved_at?: string | null
          approved_by?: string | null
          business_id?: string
          created_at?: string
          employee_id?: string
          end_date?: string
          id?: string
          leave_type_id?: string
          reason?: string | null
          start_date?: string
          status?: string
          total_days?: number
          updated_at?: string
        }
        Relationships: [
          {
            foreignKeyName: "leave_requests_business_id_fkey"
            columns: ["business_id"]
            isOneToOne: false
            referencedRelation: "businesses"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "leave_requests_employee_business_fk"
            columns: ["business_id","employee_id"]
            isOneToOne: false
            referencedRelation: "employees"
            referencedColumns: ["business_id","id"]
          },
          {
            foreignKeyName: "leave_requests_type_business_fk"
            columns: ["business_id","leave_type_id"]
            isOneToOne: false
            referencedRelation: "leave_types"
            referencedColumns: ["business_id","id"]
          },
        ]
      }
      leave_types: {
        Row: {
          annual_entitlement_days: number
          business_id: string
          code: string
          created_at: string
          id: string
          is_active: boolean
          is_paid: boolean
          name: string
          requires_approval: boolean
        }
        Insert: {
          annual_entitlement_days?: number
          business_id: string
          code: string
          created_at?: string
          id?: string
          is_active?: boolean
          is_paid?: boolean
          name: string
          requires_approval?: boolean
        }
        Update: {
          annual_entitlement_days?: number
          business_id?: string
          code?: string
          created_at?: string
          id?: string
          is_active?: boolean
          is_paid?: boolean
          name?: string
          requires_approval?: boolean
        }
        Relationships: [
          {
            foreignKeyName: "leave_types_business_id_fkey"
            columns: ["business_id"]
            isOneToOne: false
            referencedRelation: "businesses"
            referencedColumns: ["id"]
          },
        ]
      }
      loan_repayments: {
        Row: {
          amount: number
          bank_account_id: string | null
          business_id: string
          created_at: string
          created_by: string | null
          id: string
          interest_portion: number
          journal_entry_id: string | null
          loan_id: string
          notes: string | null
          principal_portion: number
          reference: string | null
          repayment_date: string
        }
        Insert: {
          amount: number
          bank_account_id?: string | null
          business_id: string
          created_at?: string
          created_by?: string | null
          id?: string
          interest_portion: number
          journal_entry_id?: string | null
          loan_id: string
          notes?: string | null
          principal_portion: number
          reference?: string | null
          repayment_date: string
        }
        Update: {
          amount?: number
          bank_account_id?: string | null
          business_id?: string
          created_at?: string
          created_by?: string | null
          id?: string
          interest_portion?: number
          journal_entry_id?: string | null
          loan_id?: string
          notes?: string | null
          principal_portion?: number
          reference?: string | null
          repayment_date?: string
        }
        Relationships: [
          {
            foreignKeyName: "loan_repayments_bank_account_id_fkey"
            columns: ["bank_account_id"]
            isOneToOne: false
            referencedRelation: "accounts"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "loan_repayments_business_id_fkey"
            columns: ["business_id"]
            isOneToOne: false
            referencedRelation: "businesses"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "loan_repayments_journal_entry_id_fkey"
            columns: ["journal_entry_id"]
            isOneToOne: false
            referencedRelation: "journal_entries"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "loan_repayments_loan_id_fkey"
            columns: ["loan_id"]
            isOneToOne: false
            referencedRelation: "loans"
            referencedColumns: ["id"]
          },
        ]
      }
      loans: {
        Row: {
          business_id: string
          created_at: string
          created_by: string | null
          description: string | null
          drawdown_journal_id: string | null
          first_payment_date: string | null
          id: string
          interest_expense_account_id: string | null
          interest_rate_pct: number | null
          lender_name: string
          loan_account_id: string
          principal_amount: number
          start_date: string
          status: string
          term_months: number | null
          updated_at: string
        }
        Insert: {
          business_id: string
          created_at?: string
          created_by?: string | null
          description?: string | null
          drawdown_journal_id?: string | null
          first_payment_date?: string | null
          id?: string
          interest_expense_account_id?: string | null
          interest_rate_pct?: number | null
          lender_name: string
          loan_account_id: string
          principal_amount: number
          start_date: string
          status?: string
          term_months?: number | null
          updated_at?: string
        }
        Update: {
          business_id?: string
          created_at?: string
          created_by?: string | null
          description?: string | null
          drawdown_journal_id?: string | null
          first_payment_date?: string | null
          id?: string
          interest_expense_account_id?: string | null
          interest_rate_pct?: number | null
          lender_name?: string
          loan_account_id?: string
          principal_amount?: number
          start_date?: string
          status?: string
          term_months?: number | null
          updated_at?: string
        }
        Relationships: [
          {
            foreignKeyName: "loans_business_id_fkey"
            columns: ["business_id"]
            isOneToOne: false
            referencedRelation: "businesses"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "loans_drawdown_journal_id_fkey"
            columns: ["drawdown_journal_id"]
            isOneToOne: false
            referencedRelation: "journal_entries"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "loans_interest_expense_account_id_fkey"
            columns: ["interest_expense_account_id"]
            isOneToOne: false
            referencedRelation: "accounts"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "loans_loan_account_id_fkey"
            columns: ["loan_account_id"]
            isOneToOne: false
            referencedRelation: "accounts"
            referencedColumns: ["id"]
          },
        ]
      }
      manufacturing_bom_lines: {
        Row: {
          bom_id: string
          component_bom_id: string | null
          component_product_id: string | null
          created_at: string
          id: string
          notes: string | null
          quantity: number
          scrap_pct: number
          unit_of_measure: string | null
          updated_at: string
        }
        Insert: {
          bom_id: string
          component_bom_id?: string | null
          component_product_id?: string | null
          created_at?: string
          id?: string
          notes?: string | null
          quantity: number
          scrap_pct?: number
          unit_of_measure?: string | null
          updated_at?: string
        }
        Update: {
          bom_id?: string
          component_bom_id?: string | null
          component_product_id?: string | null
          created_at?: string
          id?: string
          notes?: string | null
          quantity?: number
          scrap_pct?: number
          unit_of_measure?: string | null
          updated_at?: string
        }
        Relationships: [
          {
            foreignKeyName: "manufacturing_bom_lines_bom_id_fkey"
            columns: ["bom_id"]
            isOneToOne: false
            referencedRelation: "manufacturing_boms"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "manufacturing_bom_lines_component_bom_id_fkey"
            columns: ["component_bom_id"]
            isOneToOne: false
            referencedRelation: "manufacturing_boms"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "manufacturing_bom_lines_component_product_id_fkey"
            columns: ["component_product_id"]
            isOneToOne: false
            referencedRelation: "products"
            referencedColumns: ["id"]
          },
        ]
      }
      manufacturing_boms: {
        Row: {
          bom_locked_at: string | null
          business_id: string
          created_at: string
          created_by: string
          id: string
          notes: string | null
          product_id: string
          status: string
          updated_at: string
          version: number
        }
        Insert: {
          bom_locked_at?: string | null
          business_id: string
          created_at?: string
          created_by: string
          id?: string
          notes?: string | null
          product_id: string
          status?: string
          updated_at?: string
          version?: number
        }
        Update: {
          bom_locked_at?: string | null
          business_id?: string
          created_at?: string
          created_by?: string
          id?: string
          notes?: string | null
          product_id?: string
          status?: string
          updated_at?: string
          version?: number
        }
        Relationships: [
          {
            foreignKeyName: "manufacturing_boms_business_id_fkey"
            columns: ["business_id"]
            isOneToOne: false
            referencedRelation: "businesses"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "manufacturing_boms_product_business_fkey"
            columns: ["product_id","business_id"]
            isOneToOne: false
            referencedRelation: "products"
            referencedColumns: ["id","business_id"]
          },
          {
            foreignKeyName: "manufacturing_boms_product_id_fkey"
            columns: ["product_id"]
            isOneToOne: false
            referencedRelation: "products"
            referencedColumns: ["id"]
          },
        ]
      }
      manufacturing_capabilities: {
        Row: {
          code: string
          description: string
        }
        Insert: {
          code: string
          description: string
        }
        Update: {
          code?: string
          description?: string
        }
        Relationships: []
      }
      manufacturing_capability_grants: {
        Row: {
          business_id: string
          capability: string
          grant_reason: string
          granted_at: string
          granted_by: string
          id: string
          revoked_at: string | null
          revoked_by: string | null
          revoked_reason: string | null
          user_id: string
        }
        Insert: {
          business_id: string
          capability: string
          grant_reason: string
          granted_at?: string
          granted_by: string
          id?: string
          revoked_at?: string | null
          revoked_by?: string | null
          revoked_reason?: string | null
          user_id: string
        }
        Update: {
          business_id?: string
          capability?: string
          grant_reason?: string
          granted_at?: string
          granted_by?: string
          id?: string
          revoked_at?: string | null
          revoked_by?: string | null
          revoked_reason?: string | null
          user_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "manufacturing_capability_grants_business_id_fkey"
            columns: ["business_id"]
            isOneToOne: false
            referencedRelation: "businesses"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "manufacturing_capability_grants_capability_fkey"
            columns: ["capability"]
            isOneToOne: false
            referencedRelation: "manufacturing_capabilities"
            referencedColumns: ["code"]
          },
        ]
      }
      manufacturing_cost_sheets: {
        Row: {
          bom_id: string | null
          business_id: string
          cost_breakdown: Json
          created_at: string
          current_catalog_price: number
          id: string
          labor_cost_unit: number
          material_cost_unit: number
          notes: string | null
          overhead_cost_unit: number
          pricing_strategy: string
          product_id: string
          recommended_price: number
          target_margin_pct: number
          target_markup_pct: number
          total_unit_cost: number
          updated_at: string
        }
        Insert: {
          bom_id?: string | null
          business_id: string
          cost_breakdown?: Json
          created_at?: string
          current_catalog_price?: number
          id?: string
          labor_cost_unit?: number
          material_cost_unit?: number
          notes?: string | null
          overhead_cost_unit?: number
          pricing_strategy?: string
          product_id: string
          recommended_price?: number
          target_margin_pct?: number
          target_markup_pct?: number
          total_unit_cost?: number
          updated_at?: string
        }
        Update: {
          bom_id?: string | null
          business_id?: string
          cost_breakdown?: Json
          created_at?: string
          current_catalog_price?: number
          id?: string
          labor_cost_unit?: number
          material_cost_unit?: number
          notes?: string | null
          overhead_cost_unit?: number
          pricing_strategy?: string
          product_id?: string
          recommended_price?: number
          target_margin_pct?: number
          target_markup_pct?: number
          total_unit_cost?: number
          updated_at?: string
        }
        Relationships: [
          {
            foreignKeyName: "manufacturing_cost_sheets_business_id_fkey"
            columns: ["business_id"]
            isOneToOne: false
            referencedRelation: "businesses"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "manufacturing_cost_sheets_product_id_fkey"
            columns: ["product_id"]
            isOneToOne: false
            referencedRelation: "products"
            referencedColumns: ["id"]
          },
        ]
      }
      manufacturing_material_transactions: {
        Row: {
          component_product_id: string
          from_location_id: string | null
          id: string
          notes: string | null
          quantity: number
          recorded_at: string
          recorded_by: string
          run_id: string | null
          to_location_id: string | null
          transaction_type: string
          work_order_id: string
        }
        Insert: {
          component_product_id: string
          from_location_id?: string | null
          id?: string
          notes?: string | null
          quantity: number
          recorded_at?: string
          recorded_by: string
          run_id?: string | null
          to_location_id?: string | null
          transaction_type: string
          work_order_id: string
        }
        Update: {
          component_product_id?: string
          from_location_id?: string | null
          id?: string
          notes?: string | null
          quantity?: number
          recorded_at?: string
          recorded_by?: string
          run_id?: string | null
          to_location_id?: string | null
          transaction_type?: string
          work_order_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "manufacturing_material_transactions_component_product_id_fkey"
            columns: ["component_product_id"]
            isOneToOne: false
            referencedRelation: "products"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "manufacturing_material_transactions_from_location_id_fkey"
            columns: ["from_location_id"]
            isOneToOne: false
            referencedRelation: "inventory_locations"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "manufacturing_material_transactions_run_id_fkey"
            columns: ["run_id"]
            isOneToOne: false
            referencedRelation: "manufacturing_production_runs"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "manufacturing_material_transactions_to_location_id_fkey"
            columns: ["to_location_id"]
            isOneToOne: false
            referencedRelation: "inventory_locations"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "manufacturing_material_transactions_work_order_id_fkey"
            columns: ["work_order_id"]
            isOneToOne: false
            referencedRelation: "manufacturing_work_orders"
            referencedColumns: ["id"]
          },
        ]
      }
      manufacturing_mrp_recommendations: {
        Row: {
          active_production_quantity: number
          approved_supply_quantity: number
          bom_id: string | null
          business_id: string
          converted_work_order_id: string | null
          created_at: string
          dismissed_at: string | null
          dismissed_by: string | null
          gross_requirement: number
          id: string
          net_requirement: number
          on_hand_quantity: number
          product_id: string
          recommendation_type: string
          required_date: string
          run_id: string
          status: string
        }
        Insert: {
          active_production_quantity?: number
          approved_supply_quantity?: number
          bom_id?: string | null
          business_id: string
          converted_work_order_id?: string | null
          created_at?: string
          dismissed_at?: string | null
          dismissed_by?: string | null
          gross_requirement: number
          id?: string
          net_requirement: number
          on_hand_quantity?: number
          product_id: string
          recommendation_type: string
          required_date: string
          run_id: string
          status?: string
        }
        Update: {
          active_production_quantity?: number
          approved_supply_quantity?: number
          bom_id?: string | null
          business_id?: string
          converted_work_order_id?: string | null
          created_at?: string
          dismissed_at?: string | null
          dismissed_by?: string | null
          gross_requirement?: number
          id?: string
          net_requirement?: number
          on_hand_quantity?: number
          product_id?: string
          recommendation_type?: string
          required_date?: string
          run_id?: string
          status?: string
        }
        Relationships: [
          {
            foreignKeyName: "manufacturing_mrp_recommendations_bom_id_fkey"
            columns: ["bom_id"]
            isOneToOne: false
            referencedRelation: "manufacturing_boms"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "manufacturing_mrp_recommendations_converted_work_order_id_fkey"
            columns: ["converted_work_order_id"]
            isOneToOne: false
            referencedRelation: "manufacturing_work_orders"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "manufacturing_mrp_recommendations_product_id_fkey"
            columns: ["product_id"]
            isOneToOne: false
            referencedRelation: "products"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "manufacturing_mrp_recommendations_scope_fkey"
            columns: ["business_id","run_id"]
            isOneToOne: false
            referencedRelation: "manufacturing_mrp_runs"
            referencedColumns: ["business_id","id"]
          },
        ]
      }
      manufacturing_mrp_runs: {
        Row: {
          business_id: string
          buy_count: number
          created_at: string
          created_by: string
          demand_inputs: Json
          horizon_end: string
          horizon_start: string
          id: string
          make_count: number
          recommendation_count: number
          run_number: number
        }
        Insert: {
          business_id: string
          buy_count?: number
          created_at?: string
          created_by: string
          demand_inputs?: Json
          horizon_end: string
          horizon_start: string
          id?: string
          make_count?: number
          recommendation_count?: number
          run_number: number
        }
        Update: {
          business_id?: string
          buy_count?: number
          created_at?: string
          created_by?: string
          demand_inputs?: Json
          horizon_end?: string
          horizon_start?: string
          id?: string
          make_count?: number
          recommendation_count?: number
          run_number?: number
        }
        Relationships: [
          {
            foreignKeyName: "manufacturing_mrp_runs_business_id_fkey"
            columns: ["business_id"]
            isOneToOne: false
            referencedRelation: "businesses"
            referencedColumns: ["id"]
          },
        ]
      }
      manufacturing_production_run_lines: {
        Row: {
          business_id: string
          component_product_id: string
          id: string
          production_run_id: string
          quantity_consumed: number
          quantity_expected: number
          unit_of_measure: string
        }
        Insert: {
          business_id: string
          component_product_id: string
          id?: string
          production_run_id: string
          quantity_consumed?: number
          quantity_expected?: number
          unit_of_measure?: string
        }
        Update: {
          business_id?: string
          component_product_id?: string
          id?: string
          production_run_id?: string
          quantity_consumed?: number
          quantity_expected?: number
          unit_of_measure?: string
        }
        Relationships: [
          {
            foreignKeyName: "manufacturing_production_run_lines_business_id_fkey"
            columns: ["business_id"]
            isOneToOne: false
            referencedRelation: "businesses"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "manufacturing_production_run_lines_component_product_id_fkey"
            columns: ["component_product_id"]
            isOneToOne: false
            referencedRelation: "products"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "manufacturing_production_run_lines_production_run_id_fkey"
            columns: ["production_run_id"]
            isOneToOne: false
            referencedRelation: "manufacturing_production_runs"
            referencedColumns: ["id"]
          },
        ]
      }
      manufacturing_production_runs: {
        Row: {
          completed_at: string | null
          created_at: string
          created_by: string
          id: string
          notes: string | null
          output_location_id: string | null
          output_quantity: number
          run_number: number
          scrap_quantity: number
          started_at: string | null
          status: string
          work_order_id: string
        }
        Insert: {
          completed_at?: string | null
          created_at?: string
          created_by: string
          id?: string
          notes?: string | null
          output_location_id?: string | null
          output_quantity: number
          run_number: number
          scrap_quantity?: number
          started_at?: string | null
          status?: string
          work_order_id: string
        }
        Update: {
          completed_at?: string | null
          created_at?: string
          created_by?: string
          id?: string
          notes?: string | null
          output_location_id?: string | null
          output_quantity?: number
          run_number?: number
          scrap_quantity?: number
          started_at?: string | null
          status?: string
          work_order_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "manufacturing_production_runs_output_location_id_fkey"
            columns: ["output_location_id"]
            isOneToOne: false
            referencedRelation: "inventory_locations"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "manufacturing_production_runs_work_order_id_fkey"
            columns: ["work_order_id"]
            isOneToOne: false
            referencedRelation: "manufacturing_work_orders"
            referencedColumns: ["id"]
          },
        ]
      }
      manufacturing_work_order_lines: {
        Row: {
          actual_quantity_consumed: number
          component_product_id: string
          created_at: string
          id: string
          notes: string | null
          planned_quantity: number
          scrap_pct: number
          unit_of_measure: string | null
          updated_at: string
          work_order_id: string
        }
        Insert: {
          actual_quantity_consumed?: number
          component_product_id: string
          created_at?: string
          id?: string
          notes?: string | null
          planned_quantity: number
          scrap_pct?: number
          unit_of_measure?: string | null
          updated_at?: string
          work_order_id: string
        }
        Update: {
          actual_quantity_consumed?: number
          component_product_id?: string
          created_at?: string
          id?: string
          notes?: string | null
          planned_quantity?: number
          scrap_pct?: number
          unit_of_measure?: string | null
          updated_at?: string
          work_order_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "manufacturing_work_order_lines_component_product_id_fkey"
            columns: ["component_product_id"]
            isOneToOne: false
            referencedRelation: "products"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "manufacturing_work_order_lines_work_order_id_fkey"
            columns: ["work_order_id"]
            isOneToOne: false
            referencedRelation: "manufacturing_work_orders"
            referencedColumns: ["id"]
          },
        ]
      }
      manufacturing_work_orders: {
        Row: {
          actual_end_date: string | null
          actual_start_date: string | null
          bom_id: string
          business_id: string
          completed_quantity: number
          created_at: string
          created_by: string
          from_location_id: string | null
          id: string
          notes: string | null
          planned_end_date: string | null
          planned_quantity: number
          planned_start_date: string | null
          priority: string
          product_id: string
          routing_id: string | null
          scrapped_quantity: number
          status: string
          to_location_id: string | null
          updated_at: string
          work_order_number: string
        }
        Insert: {
          actual_end_date?: string | null
          actual_start_date?: string | null
          bom_id: string
          business_id: string
          completed_quantity?: number
          created_at?: string
          created_by: string
          from_location_id?: string | null
          id?: string
          notes?: string | null
          planned_end_date?: string | null
          planned_quantity: number
          planned_start_date?: string | null
          priority?: string
          product_id: string
          routing_id?: string | null
          scrapped_quantity?: number
          status?: string
          to_location_id?: string | null
          updated_at?: string
          work_order_number: string
        }
        Update: {
          actual_end_date?: string | null
          actual_start_date?: string | null
          bom_id?: string
          business_id?: string
          completed_quantity?: number
          created_at?: string
          created_by?: string
          from_location_id?: string | null
          id?: string
          notes?: string | null
          planned_end_date?: string | null
          planned_quantity?: number
          planned_start_date?: string | null
          priority?: string
          product_id?: string
          routing_id?: string | null
          scrapped_quantity?: number
          status?: string
          to_location_id?: string | null
          updated_at?: string
          work_order_number?: string
        }
        Relationships: [
          {
            foreignKeyName: "manufacturing_work_orders_bom_id_fkey"
            columns: ["bom_id"]
            isOneToOne: false
            referencedRelation: "manufacturing_boms"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "manufacturing_work_orders_business_id_fkey"
            columns: ["business_id"]
            isOneToOne: false
            referencedRelation: "businesses"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "manufacturing_work_orders_from_location_id_fkey"
            columns: ["from_location_id"]
            isOneToOne: false
            referencedRelation: "inventory_locations"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "manufacturing_work_orders_product_id_fkey"
            columns: ["product_id"]
            isOneToOne: false
            referencedRelation: "products"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "manufacturing_work_orders_routing_id_fkey"
            columns: ["routing_id"]
            isOneToOne: false
            referencedRelation: "routings"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "manufacturing_work_orders_to_location_id_fkey"
            columns: ["to_location_id"]
            isOneToOne: false
            referencedRelation: "inventory_locations"
            referencedColumns: ["id"]
          },
        ]
      }
      medication_batches: {
        Row: {
          batch_number: string
          branch_id: string | null
          business_id: string
          created_at: string
          created_by: string | null
          expiry_date: string
          id: string
          journal_entry_id: string | null
          location_id: string | null
          medication_name: string
          notes: string | null
          product_id: string | null
          quantity_on_hand: number
          quantity_received: number
          received_date: string
          storage_location: string | null
          supplier_name: string | null
          unit_cost: number
          updated_at: string
        }
        Insert: {
          batch_number: string
          branch_id?: string | null
          business_id: string
          created_at?: string
          created_by?: string | null
          expiry_date: string
          id?: string
          journal_entry_id?: string | null
          location_id?: string | null
          medication_name: string
          notes?: string | null
          product_id?: string | null
          quantity_on_hand?: number
          quantity_received?: number
          received_date?: string
          storage_location?: string | null
          supplier_name?: string | null
          unit_cost?: number
          updated_at?: string
        }
        Update: {
          batch_number?: string
          branch_id?: string | null
          business_id?: string
          created_at?: string
          created_by?: string | null
          expiry_date?: string
          id?: string
          journal_entry_id?: string | null
          location_id?: string | null
          medication_name?: string
          notes?: string | null
          product_id?: string | null
          quantity_on_hand?: number
          quantity_received?: number
          received_date?: string
          storage_location?: string | null
          supplier_name?: string | null
          unit_cost?: number
          updated_at?: string
        }
        Relationships: [
          {
            foreignKeyName: "medication_batches_branch_id_fkey"
            columns: ["branch_id"]
            isOneToOne: false
            referencedRelation: "branches"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "medication_batches_business_id_fkey"
            columns: ["business_id"]
            isOneToOne: false
            referencedRelation: "businesses"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "medication_batches_journal_entry_id_fkey"
            columns: ["journal_entry_id"]
            isOneToOne: false
            referencedRelation: "journal_entries"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "medication_batches_location_id_fkey"
            columns: ["location_id"]
            isOneToOne: false
            referencedRelation: "inventory_locations"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "medication_batches_product_id_fkey"
            columns: ["product_id"]
            isOneToOne: false
            referencedRelation: "products"
            referencedColumns: ["id"]
          },
        ]
      }
      offline_queue_reconciliations: {
        Row: {
          business_id: string
          captured_at: string | null
          client_key: string
          created_at: string
          denial_code: string | null
          denial_message: string | null
          disposition: string
          exception_class: string
          id: string
          operation_type: string
          origin_device_id: string | null
          origin_user_id: string | null
          reason: string
          reconciled_by: string
          replayed_document_id: string | null
          revalidation: Json
        }
        Insert: {
          business_id: string
          captured_at?: string | null
          client_key: string
          created_at?: string
          denial_code?: string | null
          denial_message?: string | null
          disposition: string
          exception_class: string
          id?: string
          operation_type: string
          origin_device_id?: string | null
          origin_user_id?: string | null
          reason: string
          reconciled_by: string
          replayed_document_id?: string | null
          revalidation?: Json
        }
        Update: {
          business_id?: string
          captured_at?: string | null
          client_key?: string
          created_at?: string
          denial_code?: string | null
          denial_message?: string | null
          disposition?: string
          exception_class?: string
          id?: string
          operation_type?: string
          origin_device_id?: string | null
          origin_user_id?: string | null
          reason?: string
          reconciled_by?: string
          replayed_document_id?: string | null
          revalidation?: Json
        }
        Relationships: [
          {
            foreignKeyName: "offline_queue_reconciliations_business_id_fkey"
            columns: ["business_id"]
            isOneToOne: false
            referencedRelation: "businesses"
            referencedColumns: ["id"]
          },
        ]
      }
      partner_admins: {
        Row: {
          created_at: string
          partner_id: string
          role: string
          user_id: string
        }
        Insert: {
          created_at?: string
          partner_id: string
          role?: string
          user_id: string
        }
        Update: {
          created_at?: string
          partner_id?: string
          role?: string
          user_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "partner_admins_partner_id_fkey"
            columns: ["partner_id"]
            isOneToOne: false
            referencedRelation: "partners"
            referencedColumns: ["id"]
          },
        ]
      }
      partner_clients: {
        Row: {
          business_id: string
          created_at: string | null
          notes: string | null
          onboarded_at: string
          partner_id: string
          status: string
        }
        Insert: {
          business_id: string
          created_at?: string | null
          notes?: string | null
          onboarded_at?: string
          partner_id: string
          status?: string
        }
        Update: {
          business_id?: string
          created_at?: string | null
          notes?: string | null
          onboarded_at?: string
          partner_id?: string
          status?: string
        }
        Relationships: [
          {
            foreignKeyName: "partner_clients_business_id_fkey"
            columns: ["business_id"]
            isOneToOne: false
            referencedRelation: "businesses"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "partner_clients_partner_id_fkey"
            columns: ["partner_id"]
            isOneToOne: false
            referencedRelation: "partners"
            referencedColumns: ["id"]
          },
        ]
      }
      partner_feature_flags: {
        Row: {
          enabled: boolean | null
          feature_key: string
          partner_id: string
        }
        Insert: {
          enabled?: boolean | null
          feature_key: string
          partner_id: string
        }
        Update: {
          enabled?: boolean | null
          feature_key?: string
          partner_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "partner_feature_flags_partner_id_fkey"
            columns: ["partner_id"]
            isOneToOne: false
            referencedRelation: "partners"
            referencedColumns: ["id"]
          },
        ]
      }
      partner_invoices: {
        Row: {
          amount: number | null
          client_count: number
          created_at: string | null
          currency: string | null
          due_date: string | null
          id: string
          invoice_number: string | null
          notes: string | null
          partner_id: string | null
          period_end: string | null
          period_start: string | null
          status: string | null
          updated_at: string | null
        }
        Insert: {
          amount?: number | null
          client_count?: number
          created_at?: string | null
          currency?: string | null
          due_date?: string | null
          id?: string
          invoice_number?: string | null
          notes?: string | null
          partner_id?: string | null
          period_end?: string | null
          period_start?: string | null
          status?: string | null
          updated_at?: string | null
        }
        Update: {
          amount?: number | null
          client_count?: number
          created_at?: string | null
          currency?: string | null
          due_date?: string | null
          id?: string
          invoice_number?: string | null
          notes?: string | null
          partner_id?: string | null
          period_end?: string | null
          period_start?: string | null
          status?: string | null
          updated_at?: string | null
        }
        Relationships: [
          {
            foreignKeyName: "partner_invoices_partner_id_fkey"
            columns: ["partner_id"]
            isOneToOne: false
            referencedRelation: "partners"
            referencedColumns: ["id"]
          },
        ]
      }
      partner_staff_assignments: {
        Row: {
          assigned_by: string
          business_id: string
          created_at: string
          id: string
          partner_id: string
          staff_user_id: string
        }
        Insert: {
          assigned_by?: string
          business_id: string
          created_at?: string
          id?: string
          partner_id: string
          staff_user_id: string
        }
        Update: {
          assigned_by?: string
          business_id?: string
          created_at?: string
          id?: string
          partner_id?: string
          staff_user_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "partner_staff_assignments_client_fk"
            columns: ["partner_id","business_id"]
            isOneToOne: false
            referencedRelation: "partner_clients"
            referencedColumns: ["partner_id","business_id"]
          },
          {
            foreignKeyName: "partner_staff_assignments_partner_id_fkey"
            columns: ["partner_id"]
            isOneToOne: false
            referencedRelation: "partners"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "partner_staff_assignments_staff_fk"
            columns: ["partner_id","staff_user_id"]
            isOneToOne: false
            referencedRelation: "partner_admins"
            referencedColumns: ["partner_id","user_id"]
          },
        ]
      }
      partners: {
        Row: {
          allow_client_visibility: boolean
          app_name: string | null
          billing_contact_name: string | null
          billing_currency: string
          billing_email: string | null
          client_limit: number | null
          created_at: string | null
          custom_domain: string | null
          domain: string | null
          id: string
          is_active: boolean | null
          logo_url: string | null
          name: string
          onboarding_subtitle: string | null
          onboarding_title: string | null
          price_per_client: number
          primary_colour: string | null
          slug: string | null
          support_email: string | null
          support_phone: string | null
          updated_at: string | null
        }
        Insert: {
          allow_client_visibility?: boolean
          app_name?: string | null
          billing_contact_name?: string | null
          billing_currency?: string
          billing_email?: string | null
          client_limit?: number | null
          created_at?: string | null
          custom_domain?: string | null
          domain?: string | null
          id?: string
          is_active?: boolean | null
          logo_url?: string | null
          name: string
          onboarding_subtitle?: string | null
          onboarding_title?: string | null
          price_per_client?: number
          primary_colour?: string | null
          slug?: string | null
          support_email?: string | null
          support_phone?: string | null
          updated_at?: string | null
        }
        Update: {
          allow_client_visibility?: boolean
          app_name?: string | null
          billing_contact_name?: string | null
          billing_currency?: string
          billing_email?: string | null
          client_limit?: number | null
          created_at?: string | null
          custom_domain?: string | null
          domain?: string | null
          id?: string
          is_active?: boolean | null
          logo_url?: string | null
          name?: string
          onboarding_subtitle?: string | null
          onboarding_title?: string | null
          price_per_client?: number
          primary_colour?: string | null
          slug?: string | null
          support_email?: string | null
          support_phone?: string | null
          updated_at?: string | null
        }
        Relationships: []
      }
      patient_admissions: {
        Row: {
          admission_number: string
          admission_reason: string
          admitted_at: string
          admitting_doctor_id: string
          attending_doctor_id: string
          branch_id: string | null
          business_id: string
          created_at: string
          discharge_condition: string | null
          discharge_summary: string | null
          discharged_at: string | null
          expected_discharge_date: string | null
          id: string
          patient_id: string
          status: string
          updated_at: string
          visit_id: string
        }
        Insert: {
          admission_number: string
          admission_reason: string
          admitted_at?: string
          admitting_doctor_id: string
          attending_doctor_id: string
          branch_id?: string | null
          business_id: string
          created_at?: string
          discharge_condition?: string | null
          discharge_summary?: string | null
          discharged_at?: string | null
          expected_discharge_date?: string | null
          id?: string
          patient_id: string
          status?: string
          updated_at?: string
          visit_id: string
        }
        Update: {
          admission_number?: string
          admission_reason?: string
          admitted_at?: string
          admitting_doctor_id?: string
          attending_doctor_id?: string
          branch_id?: string | null
          business_id?: string
          created_at?: string
          discharge_condition?: string | null
          discharge_summary?: string | null
          discharged_at?: string | null
          expected_discharge_date?: string | null
          id?: string
          patient_id?: string
          status?: string
          updated_at?: string
          visit_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "patient_admissions_branch_id_fkey"
            columns: ["branch_id"]
            isOneToOne: false
            referencedRelation: "branches"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "patient_admissions_business_id_fkey"
            columns: ["business_id"]
            isOneToOne: false
            referencedRelation: "businesses"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "patient_admissions_patient_id_fkey"
            columns: ["patient_id"]
            isOneToOne: false
            referencedRelation: "patients"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "patient_admissions_visit_id_fkey"
            columns: ["visit_id"]
            isOneToOne: false
            referencedRelation: "patient_visits"
            referencedColumns: ["id"]
          },
        ]
      }
      patient_visits: {
        Row: {
          acuity_level: string | null
          attending_doctor_id: string | null
          blood_sugar_mg_dl: number | null
          branch_id: string | null
          business_id: string
          completed_at: string | null
          copay_invoice_id: string | null
          created_at: string
          diastolic_bp: number | null
          has_pending_lab: boolean
          has_pending_procedure: boolean
          has_pending_radiology: boolean
          heart_rate: number | null
          height_cm: number | null
          id: string
          invoice_id: string | null
          meeting_url: string | null
          oxygen_saturation: number | null
          patient_id: string
          queue_token: string | null
          respiratory_rate: number | null
          results_ready_at: string | null
          results_ready_for_review: boolean
          results_reviewed_at: string | null
          stage: string
          systolic_bp: number | null
          telemedicine_ended_at: string | null
          telemedicine_notes: string | null
          telemedicine_started_at: string | null
          telemedicine_status: string
          temperature: number | null
          triage_notes: string | null
          triaged_at: string | null
          triaged_by: string | null
          updated_at: string
          visit_date: string
          visit_number: string
          visit_type: string
          weight_kg: number | null
        }
        Insert: {
          acuity_level?: string | null
          attending_doctor_id?: string | null
          blood_sugar_mg_dl?: number | null
          branch_id?: string | null
          business_id: string
          completed_at?: string | null
          copay_invoice_id?: string | null
          created_at?: string
          diastolic_bp?: number | null
          has_pending_lab?: boolean
          has_pending_procedure?: boolean
          has_pending_radiology?: boolean
          heart_rate?: number | null
          height_cm?: number | null
          id?: string
          invoice_id?: string | null
          meeting_url?: string | null
          oxygen_saturation?: number | null
          patient_id: string
          queue_token?: string | null
          respiratory_rate?: number | null
          results_ready_at?: string | null
          results_ready_for_review?: boolean
          results_reviewed_at?: string | null
          stage?: string
          systolic_bp?: number | null
          telemedicine_ended_at?: string | null
          telemedicine_notes?: string | null
          telemedicine_started_at?: string | null
          telemedicine_status?: string
          temperature?: number | null
          triage_notes?: string | null
          triaged_at?: string | null
          triaged_by?: string | null
          updated_at?: string
          visit_date?: string
          visit_number: string
          visit_type?: string
          weight_kg?: number | null
        }
        Update: {
          acuity_level?: string | null
          attending_doctor_id?: string | null
          blood_sugar_mg_dl?: number | null
          branch_id?: string | null
          business_id?: string
          completed_at?: string | null
          copay_invoice_id?: string | null
          created_at?: string
          diastolic_bp?: number | null
          has_pending_lab?: boolean
          has_pending_procedure?: boolean
          has_pending_radiology?: boolean
          heart_rate?: number | null
          height_cm?: number | null
          id?: string
          invoice_id?: string | null
          meeting_url?: string | null
          oxygen_saturation?: number | null
          patient_id?: string
          queue_token?: string | null
          respiratory_rate?: number | null
          results_ready_at?: string | null
          results_ready_for_review?: boolean
          results_reviewed_at?: string | null
          stage?: string
          systolic_bp?: number | null
          telemedicine_ended_at?: string | null
          telemedicine_notes?: string | null
          telemedicine_started_at?: string | null
          telemedicine_status?: string
          temperature?: number | null
          triage_notes?: string | null
          triaged_at?: string | null
          triaged_by?: string | null
          updated_at?: string
          visit_date?: string
          visit_number?: string
          visit_type?: string
          weight_kg?: number | null
        }
        Relationships: [
          {
            foreignKeyName: "patient_visits_branch_id_fkey"
            columns: ["branch_id"]
            isOneToOne: false
            referencedRelation: "branches"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "patient_visits_business_id_fkey"
            columns: ["business_id"]
            isOneToOne: false
            referencedRelation: "businesses"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "patient_visits_copay_invoice_id_fkey"
            columns: ["copay_invoice_id"]
            isOneToOne: false
            referencedRelation: "invoices"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "patient_visits_invoice_id_fkey"
            columns: ["invoice_id"]
            isOneToOne: false
            referencedRelation: "invoices"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "patient_visits_patient_id_fkey"
            columns: ["patient_id"]
            isOneToOne: false
            referencedRelation: "patients"
            referencedColumns: ["id"]
          },
        ]
      }
      patients: {
        Row: {
          address: string | null
          allergies: string[] | null
          billing_type: string
          blood_group: string | null
          branch_id: string | null
          business_id: string
          chronic_conditions: string[] | null
          created_at: string
          date_of_birth: string | null
          email: string | null
          emergency_contact_name: string | null
          emergency_contact_phone: string | null
          first_name: string
          gender: string | null
          id: string
          insurance_member_id: string | null
          insurance_policy_number: string | null
          insurance_provider: string | null
          last_name: string
          mrn: string
          national_id: string | null
          phone: string | null
          status: string
          updated_at: string
        }
        Insert: {
          address?: string | null
          allergies?: string[] | null
          billing_type?: string
          blood_group?: string | null
          branch_id?: string | null
          business_id: string
          chronic_conditions?: string[] | null
          created_at?: string
          date_of_birth?: string | null
          email?: string | null
          emergency_contact_name?: string | null
          emergency_contact_phone?: string | null
          first_name: string
          gender?: string | null
          id?: string
          insurance_member_id?: string | null
          insurance_policy_number?: string | null
          insurance_provider?: string | null
          last_name: string
          mrn: string
          national_id?: string | null
          phone?: string | null
          status?: string
          updated_at?: string
        }
        Update: {
          address?: string | null
          allergies?: string[] | null
          billing_type?: string
          blood_group?: string | null
          branch_id?: string | null
          business_id?: string
          chronic_conditions?: string[] | null
          created_at?: string
          date_of_birth?: string | null
          email?: string | null
          emergency_contact_name?: string | null
          emergency_contact_phone?: string | null
          first_name?: string
          gender?: string | null
          id?: string
          insurance_member_id?: string | null
          insurance_policy_number?: string | null
          insurance_provider?: string | null
          last_name?: string
          mrn?: string
          national_id?: string | null
          phone?: string | null
          status?: string
          updated_at?: string
        }
        Relationships: [
          {
            foreignKeyName: "patients_branch_id_fkey"
            columns: ["branch_id"]
            isOneToOne: false
            referencedRelation: "branches"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "patients_business_id_fkey"
            columns: ["business_id"]
            isOneToOne: false
            referencedRelation: "businesses"
            referencedColumns: ["id"]
          },
        ]
      }
      pay_components: {
        Row: {
          business_id: string
          calculation_basis: string
          code: string
          component_type: string
          created_at: string
          default_amount: number | null
          default_rate: number | null
          gl_account_id: string | null
          id: string
          is_active: boolean
          is_statutory: boolean
          is_taxable: boolean
          name: string
          sort_order: number
          updated_at: string
        }
        Insert: {
          business_id: string
          calculation_basis?: string
          code: string
          component_type: string
          created_at?: string
          default_amount?: number | null
          default_rate?: number | null
          gl_account_id?: string | null
          id?: string
          is_active?: boolean
          is_statutory?: boolean
          is_taxable?: boolean
          name: string
          sort_order?: number
          updated_at?: string
        }
        Update: {
          business_id?: string
          calculation_basis?: string
          code?: string
          component_type?: string
          created_at?: string
          default_amount?: number | null
          default_rate?: number | null
          gl_account_id?: string | null
          id?: string
          is_active?: boolean
          is_statutory?: boolean
          is_taxable?: boolean
          name?: string
          sort_order?: number
          updated_at?: string
        }
        Relationships: [
          {
            foreignKeyName: "pay_components_account_business_fk"
            columns: ["business_id","gl_account_id"]
            isOneToOne: false
            referencedRelation: "accounts"
            referencedColumns: ["business_id","id"]
          },
          {
            foreignKeyName: "pay_components_business_id_fkey"
            columns: ["business_id"]
            isOneToOne: false
            referencedRelation: "businesses"
            referencedColumns: ["id"]
          },
        ]
      }
      pay_run_component_details: {
        Row: {
          amount: number
          business_id: string
          id: string
          is_earning: boolean
          pay_component_id: string
          pay_run_line_id: string
        }
        Insert: {
          amount?: number
          business_id: string
          id?: string
          is_earning: boolean
          pay_component_id: string
          pay_run_line_id: string
        }
        Update: {
          amount?: number
          business_id?: string
          id?: string
          is_earning?: boolean
          pay_component_id?: string
          pay_run_line_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "pay_run_component_details_business_id_fkey"
            columns: ["business_id"]
            isOneToOne: false
            referencedRelation: "businesses"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "pay_run_component_details_component_business_fk"
            columns: ["business_id","pay_component_id"]
            isOneToOne: false
            referencedRelation: "pay_components"
            referencedColumns: ["business_id","id"]
          },
          {
            foreignKeyName: "pay_run_component_details_line_business_fk"
            columns: ["business_id","pay_run_line_id"]
            isOneToOne: false
            referencedRelation: "pay_run_lines"
            referencedColumns: ["business_id","id"]
          },
        ]
      }
      pay_run_lines: {
        Row: {
          business_id: string
          days_worked: number
          employee_id: string
          gross_pay: number
          id: string
          net_pay: number
          pay_run_id: string
          paye_amount: number
          status: string
          taxable_pay: number
          total_deductions: number
        }
        Insert: {
          business_id: string
          days_worked?: number
          employee_id: string
          gross_pay?: number
          id?: string
          net_pay?: number
          pay_run_id: string
          paye_amount?: number
          status?: string
          taxable_pay?: number
          total_deductions?: number
        }
        Update: {
          business_id?: string
          days_worked?: number
          employee_id?: string
          gross_pay?: number
          id?: string
          net_pay?: number
          pay_run_id?: string
          paye_amount?: number
          status?: string
          taxable_pay?: number
          total_deductions?: number
        }
        Relationships: [
          {
            foreignKeyName: "pay_run_lines_business_id_fkey"
            columns: ["business_id"]
            isOneToOne: false
            referencedRelation: "businesses"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "pay_run_lines_employee_business_fk"
            columns: ["business_id","employee_id"]
            isOneToOne: false
            referencedRelation: "employees"
            referencedColumns: ["business_id","id"]
          },
          {
            foreignKeyName: "pay_run_lines_run_business_fk"
            columns: ["business_id","pay_run_id"]
            isOneToOne: false
            referencedRelation: "pay_runs"
            referencedColumns: ["business_id","id"]
          },
        ]
      }
      pay_runs: {
        Row: {
          approved_at: string | null
          approved_by: string | null
          business_id: string
          calculated_at: string | null
          calculated_by: string | null
          created_at: string
          employee_count: number
          id: string
          journal_entry_id: string | null
          pay_date: string
          period_end: string
          period_start: string
          posted_at: string | null
          posted_by: string | null
          reversal_journal_entry_id: string | null
          status: Database["public"]["Enums"]["pay_run_status"]
          total_deductions: number
          total_employer_cost: number
          total_gross: number
          total_net: number
          updated_at: string
        }
        Insert: {
          approved_at?: string | null
          approved_by?: string | null
          business_id: string
          calculated_at?: string | null
          calculated_by?: string | null
          created_at?: string
          employee_count?: number
          id?: string
          journal_entry_id?: string | null
          pay_date: string
          period_end: string
          period_start: string
          posted_at?: string | null
          posted_by?: string | null
          reversal_journal_entry_id?: string | null
          status?: Database["public"]["Enums"]["pay_run_status"]
          total_deductions?: number
          total_employer_cost?: number
          total_gross?: number
          total_net?: number
          updated_at?: string
        }
        Update: {
          approved_at?: string | null
          approved_by?: string | null
          business_id?: string
          calculated_at?: string | null
          calculated_by?: string | null
          created_at?: string
          employee_count?: number
          id?: string
          journal_entry_id?: string | null
          pay_date?: string
          period_end?: string
          period_start?: string
          posted_at?: string | null
          posted_by?: string | null
          reversal_journal_entry_id?: string | null
          status?: Database["public"]["Enums"]["pay_run_status"]
          total_deductions?: number
          total_employer_cost?: number
          total_gross?: number
          total_net?: number
          updated_at?: string
        }
        Relationships: [
          {
            foreignKeyName: "pay_runs_business_id_fkey"
            columns: ["business_id"]
            isOneToOne: false
            referencedRelation: "businesses"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "pay_runs_journal_business_fk"
            columns: ["business_id","journal_entry_id"]
            isOneToOne: false
            referencedRelation: "journal_entries"
            referencedColumns: ["business_id","id"]
          },
          {
            foreignKeyName: "pay_runs_reversal_journal_business_fk"
            columns: ["business_id","reversal_journal_entry_id"]
            isOneToOne: false
            referencedRelation: "journal_entries"
            referencedColumns: ["business_id","id"]
          },
        ]
      }
      paye_bands: {
        Row: {
          band_from: number
          band_label: string | null
          band_to: number | null
          business_id: string
          created_at: string
          effective_from: string
          effective_to: string | null
          fiscal_year: string
          id: string
          rate: number
        }
        Insert: {
          band_from: number
          band_label?: string | null
          band_to?: number | null
          business_id: string
          created_at?: string
          effective_from: string
          effective_to?: string | null
          fiscal_year: string
          id?: string
          rate: number
        }
        Update: {
          band_from?: number
          band_label?: string | null
          band_to?: number | null
          business_id?: string
          created_at?: string
          effective_from?: string
          effective_to?: string | null
          fiscal_year?: string
          id?: string
          rate?: number
        }
        Relationships: [
          {
            foreignKeyName: "paye_bands_business_id_fkey"
            columns: ["business_id"]
            isOneToOne: false
            referencedRelation: "businesses"
            referencedColumns: ["id"]
          },
        ]
      }
      payment_certificates: {
        Row: {
          advance_recovery: number
          business_id: string
          certificate_date: string
          certificate_number: number
          created_at: string
          created_by: string
          gross_amount: number
          id: string
          issued_to_contact_id: string | null
          net_amount: number
          notes: string | null
          other_deductions: number
          paid_amount: number
          paid_date: string | null
          payment_due_date: string | null
          penalty_deductions: number
          project_id: string
          retention_amount: number
          retention_percentage: number
          status: string
          total_retention_held: number
          updated_at: string
          valuation_id: string
        }
        Insert: {
          advance_recovery?: number
          business_id: string
          certificate_date: string
          certificate_number: number
          created_at?: string
          created_by: string
          gross_amount?: number
          id?: string
          issued_to_contact_id?: string | null
          net_amount?: number
          notes?: string | null
          other_deductions?: number
          paid_amount?: number
          paid_date?: string | null
          payment_due_date?: string | null
          penalty_deductions?: number
          project_id: string
          retention_amount?: number
          retention_percentage?: number
          status?: string
          total_retention_held?: number
          updated_at?: string
          valuation_id: string
        }
        Update: {
          advance_recovery?: number
          business_id?: string
          certificate_date?: string
          certificate_number?: number
          created_at?: string
          created_by?: string
          gross_amount?: number
          id?: string
          issued_to_contact_id?: string | null
          net_amount?: number
          notes?: string | null
          other_deductions?: number
          paid_amount?: number
          paid_date?: string | null
          payment_due_date?: string | null
          penalty_deductions?: number
          project_id?: string
          retention_amount?: number
          retention_percentage?: number
          status?: string
          total_retention_held?: number
          updated_at?: string
          valuation_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "payment_certificates_business_id_fkey"
            columns: ["business_id"]
            isOneToOne: false
            referencedRelation: "businesses"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "payment_certificates_issued_to_contact_id_fkey"
            columns: ["issued_to_contact_id"]
            isOneToOne: false
            referencedRelation: "contacts"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "payment_certificates_project_id_fkey"
            columns: ["project_id"]
            isOneToOne: false
            referencedRelation: "construction_projects"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "payment_certificates_valuation_id_fkey"
            columns: ["valuation_id"]
            isOneToOne: false
            referencedRelation: "project_valuations"
            referencedColumns: ["id"]
          },
        ]
      }
      payroll_employee_lines: {
        Row: {
          basic_salary: number
          business_id: string
          created_at: string
          employee_id: string
          gross_pay: number
          id: string
          net_pay: number
          notes: string | null
          other_deductions: number
          paid_at: string | null
          paye_bands_json: Json | null
          paye_deduction: number
          paye_taxable_income: number
          payment_method: Database["public"]["Enums"]["payment_method"]
          payment_ref: string | null
          payroll_run_id: string
          payslip_generated: boolean
          payslip_url: string | null
          pension_employee: number
          pension_employer: number
          total_allowances: number
          total_deductions: number
        }
        Insert: {
          basic_salary: number
          business_id: string
          created_at?: string
          employee_id: string
          gross_pay: number
          id?: string
          net_pay: number
          notes?: string | null
          other_deductions: number
          paid_at?: string | null
          paye_bands_json?: Json | null
          paye_deduction: number
          paye_taxable_income: number
          payment_method: Database["public"]["Enums"]["payment_method"]
          payment_ref?: string | null
          payroll_run_id: string
          payslip_generated: boolean
          payslip_url?: string | null
          pension_employee: number
          pension_employer: number
          total_allowances: number
          total_deductions: number
        }
        Update: {
          basic_salary?: number
          business_id?: string
          created_at?: string
          employee_id?: string
          gross_pay?: number
          id?: string
          net_pay?: number
          notes?: string | null
          other_deductions?: number
          paid_at?: string | null
          paye_bands_json?: Json | null
          paye_deduction?: number
          paye_taxable_income?: number
          payment_method?: Database["public"]["Enums"]["payment_method"]
          payment_ref?: string | null
          payroll_run_id?: string
          payslip_generated?: boolean
          payslip_url?: string | null
          pension_employee?: number
          pension_employer?: number
          total_allowances?: number
          total_deductions?: number
        }
        Relationships: [
          {
            foreignKeyName: "payroll_employee_lines_business_id_fkey"
            columns: ["business_id"]
            isOneToOne: false
            referencedRelation: "businesses"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "payroll_employee_lines_employee_id_fkey"
            columns: ["employee_id"]
            isOneToOne: false
            referencedRelation: "employees"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "payroll_employee_lines_payroll_run_id_fkey"
            columns: ["payroll_run_id"]
            isOneToOne: false
            referencedRelation: "payroll_runs"
            referencedColumns: ["id"]
          },
        ]
      }
      payroll_runs: {
        Row: {
          approved_at: string | null
          approved_by: string | null
          business_id: string
          client_key: string | null
          created_at: string
          created_by: string | null
          id: string
          journal_entry_id: string | null
          notes: string | null
          pay_date: string
          paye_filed_at: string | null
          paye_return_ref: string | null
          payroll_period: string
          period_end: string
          period_start: string
          run_number: string
          status: Database["public"]["Enums"]["payroll_status"]
          total_gross: number
          total_net: number
          total_other_deductions: number
          total_paye: number
          updated_at: string
        }
        Insert: {
          approved_at?: string | null
          approved_by?: string | null
          business_id: string
          client_key?: string | null
          created_at?: string
          created_by?: string | null
          id?: string
          journal_entry_id?: string | null
          notes?: string | null
          pay_date: string
          paye_filed_at?: string | null
          paye_return_ref?: string | null
          payroll_period: string
          period_end: string
          period_start: string
          run_number: string
          status: Database["public"]["Enums"]["payroll_status"]
          total_gross: number
          total_net: number
          total_other_deductions: number
          total_paye: number
          updated_at?: string
        }
        Update: {
          approved_at?: string | null
          approved_by?: string | null
          business_id?: string
          client_key?: string | null
          created_at?: string
          created_by?: string | null
          id?: string
          journal_entry_id?: string | null
          notes?: string | null
          pay_date?: string
          paye_filed_at?: string | null
          paye_return_ref?: string | null
          payroll_period?: string
          period_end?: string
          period_start?: string
          run_number?: string
          status?: Database["public"]["Enums"]["payroll_status"]
          total_gross?: number
          total_net?: number
          total_other_deductions?: number
          total_paye?: number
          updated_at?: string
        }
        Relationships: [
          {
            foreignKeyName: "payroll_runs_business_id_fkey"
            columns: ["business_id"]
            isOneToOne: false
            referencedRelation: "businesses"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "payroll_runs_journal_entry_id_fkey"
            columns: ["journal_entry_id"]
            isOneToOne: false
            referencedRelation: "journal_entries"
            referencedColumns: ["id"]
          },
        ]
      }
      phone_accounts: {
        Row: {
          business_id: string | null
          created_at: string
          created_by: string | null
          phone: string
          temporary_password: boolean
          user_id: string
        }
        Insert: {
          business_id?: string | null
          created_at?: string
          created_by?: string | null
          phone: string
          temporary_password?: boolean
          user_id: string
        }
        Update: {
          business_id?: string | null
          created_at?: string
          created_by?: string | null
          phone?: string
          temporary_password?: boolean
          user_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "phone_accounts_business_id_fkey"
            columns: ["business_id"]
            isOneToOne: false
            referencedRelation: "businesses"
            referencedColumns: ["id"]
          },
        ]
      }
      pos_approvals: {
        Row: {
          action: string
          amount: number | null
          authorized_at: string | null
          authorized_by: string | null
          business_id: string
          consumed_at: string | null
          consumed_by: string | null
          created_at: string
          document_id: string
          expires_at: string
          id: string
          requested_by: string
          token: string
        }
        Insert: {
          action: string
          amount?: number | null
          authorized_at?: string | null
          authorized_by?: string | null
          business_id: string
          consumed_at?: string | null
          consumed_by?: string | null
          created_at?: string
          document_id: string
          expires_at: string
          id?: string
          requested_by: string
          token?: string
        }
        Update: {
          action?: string
          amount?: number | null
          authorized_at?: string | null
          authorized_by?: string | null
          business_id?: string
          consumed_at?: string | null
          consumed_by?: string | null
          created_at?: string
          document_id?: string
          expires_at?: string
          id?: string
          requested_by?: string
          token?: string
        }
        Relationships: [
          {
            foreignKeyName: "pos_approvals_business_id_fkey"
            columns: ["business_id"]
            isOneToOne: false
            referencedRelation: "businesses"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "pos_approvals_document_id_fkey"
            columns: ["document_id"]
            isOneToOne: false
            referencedRelation: "invoices"
            referencedColumns: ["id"]
          },
        ]
      }
      pos_cash_movements: {
        Row: {
          amount: number
          branch_id: string | null
          business_id: string
          command_key: string | null
          created_at: string
          id: string
          movement_type: string
          reason: string
          shift_id: string | null
          user_id: string | null
          user_name: string | null
        }
        Insert: {
          amount: number
          branch_id?: string | null
          business_id: string
          command_key?: string | null
          created_at?: string
          id?: string
          movement_type: string
          reason: string
          shift_id?: string | null
          user_id?: string | null
          user_name?: string | null
        }
        Update: {
          amount?: number
          branch_id?: string | null
          business_id?: string
          command_key?: string | null
          created_at?: string
          id?: string
          movement_type?: string
          reason?: string
          shift_id?: string | null
          user_id?: string | null
          user_name?: string | null
        }
        Relationships: [
          {
            foreignKeyName: "pos_cash_movements_branch_id_fkey"
            columns: ["branch_id"]
            isOneToOne: false
            referencedRelation: "branches"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "pos_cash_movements_business_id_fkey"
            columns: ["business_id"]
            isOneToOne: false
            referencedRelation: "businesses"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "pos_cash_movements_shift_id_fkey"
            columns: ["shift_id"]
            isOneToOne: false
            referencedRelation: "pos_shifts"
            referencedColumns: ["id"]
          },
        ]
      }
      pos_corrections: {
        Row: {
          amount: number
          approval_id: string | null
          business_id: string
          command_key: string
          command_type: string
          created_at: string
          created_by: string
          currency: string
          document_id: string
          id: string
          journal_entry_id: string | null
          lines: Json
          reason: string | null
        }
        Insert: {
          amount?: number
          approval_id?: string | null
          business_id: string
          command_key: string
          command_type: string
          created_at?: string
          created_by: string
          currency: string
          document_id: string
          id?: string
          journal_entry_id?: string | null
          lines?: Json
          reason?: string | null
        }
        Update: {
          amount?: number
          approval_id?: string | null
          business_id?: string
          command_key?: string
          command_type?: string
          created_at?: string
          created_by?: string
          currency?: string
          document_id?: string
          id?: string
          journal_entry_id?: string | null
          lines?: Json
          reason?: string | null
        }
        Relationships: [
          {
            foreignKeyName: "pos_corrections_approval_id_fkey"
            columns: ["approval_id"]
            isOneToOne: false
            referencedRelation: "pos_approvals"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "pos_corrections_business_id_fkey"
            columns: ["business_id"]
            isOneToOne: false
            referencedRelation: "businesses"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "pos_corrections_document_id_fkey"
            columns: ["document_id"]
            isOneToOne: false
            referencedRelation: "invoices"
            referencedColumns: ["id"]
          },
        ]
      }
      pos_held_orders: {
        Row: {
          branch_id: string | null
          business_id: string
          cart_items: Json
          cart_notes: string | null
          cashier_id: string
          cashier_name: string | null
          created_at: string
          customer_id: string | null
          customer_snapshot: Json | null
          discount_amount: number
          expired_at: string | null
          id: string
          idempotency_key: string
          order_discount: Json | null
          reference_note: string
          resumed_at: string | null
          resumed_by: string | null
          shift_id: string
          status: string
          subtotal: number
          total_amount: number
          updated_at: string
        }
        Insert: {
          branch_id?: string | null
          business_id: string
          cart_items: Json
          cart_notes?: string | null
          cashier_id: string
          cashier_name?: string | null
          created_at?: string
          customer_id?: string | null
          customer_snapshot?: Json | null
          discount_amount: number
          expired_at?: string | null
          id?: string
          idempotency_key: string
          order_discount?: Json | null
          reference_note: string
          resumed_at?: string | null
          resumed_by?: string | null
          shift_id: string
          status?: string
          subtotal: number
          total_amount: number
          updated_at?: string
        }
        Update: {
          branch_id?: string | null
          business_id?: string
          cart_items?: Json
          cart_notes?: string | null
          cashier_id?: string
          cashier_name?: string | null
          created_at?: string
          customer_id?: string | null
          customer_snapshot?: Json | null
          discount_amount?: number
          expired_at?: string | null
          id?: string
          idempotency_key?: string
          order_discount?: Json | null
          reference_note?: string
          resumed_at?: string | null
          resumed_by?: string | null
          shift_id?: string
          status?: string
          subtotal?: number
          total_amount?: number
          updated_at?: string
        }
        Relationships: [
          {
            foreignKeyName: "pos_held_orders_branch_id_fkey"
            columns: ["branch_id"]
            isOneToOne: false
            referencedRelation: "branches"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "pos_held_orders_business_id_fkey"
            columns: ["business_id"]
            isOneToOne: false
            referencedRelation: "businesses"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "pos_held_orders_shift_id_fkey"
            columns: ["shift_id"]
            isOneToOne: false
            referencedRelation: "pos_shifts"
            referencedColumns: ["id"]
          },
        ]
      }
      pos_price_overrides: {
        Row: {
          authorized_at: string | null
          authorized_by: string | null
          business_id: string
          consumed_at: string | null
          consumed_by: string | null
          consumed_invoice_id: string | null
          created_at: string
          expires_at: string
          id: string
          kind: string
          max_discount_percent: number | null
          product_id: string | null
          reason: string | null
          requested_by: string
          token: string
          unit_price: number | null
        }
        Insert: {
          authorized_at?: string | null
          authorized_by?: string | null
          business_id: string
          consumed_at?: string | null
          consumed_by?: string | null
          consumed_invoice_id?: string | null
          created_at?: string
          expires_at: string
          id?: string
          kind: string
          max_discount_percent?: number | null
          product_id?: string | null
          reason?: string | null
          requested_by: string
          token?: string
          unit_price?: number | null
        }
        Update: {
          authorized_at?: string | null
          authorized_by?: string | null
          business_id?: string
          consumed_at?: string | null
          consumed_by?: string | null
          consumed_invoice_id?: string | null
          created_at?: string
          expires_at?: string
          id?: string
          kind?: string
          max_discount_percent?: number | null
          product_id?: string | null
          reason?: string | null
          requested_by?: string
          token?: string
          unit_price?: number | null
        }
        Relationships: [
          {
            foreignKeyName: "pos_price_overrides_business_id_fkey"
            columns: ["business_id"]
            isOneToOne: false
            referencedRelation: "businesses"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "pos_price_overrides_product_id_fkey"
            columns: ["product_id"]
            isOneToOne: false
            referencedRelation: "products"
            referencedColumns: ["id"]
          },
        ]
      }
      pos_return_lines: {
        Row: {
          business_id: string
          created_at: string
          id: string
          invoice_line_id: string
          product_id: string | null
          product_name: string
          quantity: number
          reason: string
          refund_amount: number
          restock: boolean
          return_id: string
        }
        Insert: {
          business_id: string
          created_at?: string
          id?: string
          invoice_line_id: string
          product_id?: string | null
          product_name: string
          quantity: number
          reason: string
          refund_amount: number
          restock?: boolean
          return_id: string
        }
        Update: {
          business_id?: string
          created_at?: string
          id?: string
          invoice_line_id?: string
          product_id?: string | null
          product_name?: string
          quantity?: number
          reason?: string
          refund_amount?: number
          restock?: boolean
          return_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "pos_return_lines_business_id_fkey"
            columns: ["business_id"]
            isOneToOne: false
            referencedRelation: "businesses"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "pos_return_lines_invoice_line_id_fkey"
            columns: ["invoice_line_id"]
            isOneToOne: false
            referencedRelation: "invoice_lines"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "pos_return_lines_product_id_fkey"
            columns: ["product_id"]
            isOneToOne: false
            referencedRelation: "products"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "pos_return_lines_return_id_fkey"
            columns: ["return_id"]
            isOneToOne: false
            referencedRelation: "pos_returns"
            referencedColumns: ["id"]
          },
        ]
      }
      pos_returns: {
        Row: {
          amount: number
          business_id: string
          command_key: string
          correction_id: string | null
          created_at: string
          created_by: string
          currency: string
          id: string
          invoice_id: string
          reason: string
          refund_method: string
          return_number: string
          shift_id: string
        }
        Insert: {
          amount: number
          business_id: string
          command_key: string
          correction_id?: string | null
          created_at?: string
          created_by: string
          currency: string
          id?: string
          invoice_id: string
          reason: string
          refund_method: string
          return_number: string
          shift_id: string
        }
        Update: {
          amount?: number
          business_id?: string
          command_key?: string
          correction_id?: string | null
          created_at?: string
          created_by?: string
          currency?: string
          id?: string
          invoice_id?: string
          reason?: string
          refund_method?: string
          return_number?: string
          shift_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "pos_returns_business_id_fkey"
            columns: ["business_id"]
            isOneToOne: false
            referencedRelation: "businesses"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "pos_returns_correction_id_fkey"
            columns: ["correction_id"]
            isOneToOne: false
            referencedRelation: "pos_corrections"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "pos_returns_invoice_id_fkey"
            columns: ["invoice_id"]
            isOneToOne: false
            referencedRelation: "invoices"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "pos_returns_shift_id_fkey"
            columns: ["shift_id"]
            isOneToOne: false
            referencedRelation: "pos_shifts"
            referencedColumns: ["id"]
          },
        ]
      }
      pos_settings: {
        Row: {
          business_id: string
          cashier_max_discount_percent: number
          created_at: string
          custom_role_permissions: Json
          enabled_payment_methods: Json
          id: string
          manager_max_discount_percent: number
          receipt_footer: string
          receipt_header: string | null
          require_approval_for_refund: boolean
          require_approval_for_void: boolean
          require_explanation_variance_threshold: number
          show_tax_on_receipt: boolean
          updated_at: string
        }
        Insert: {
          business_id: string
          cashier_max_discount_percent?: number
          created_at?: string
          custom_role_permissions?: Json
          enabled_payment_methods?: Json
          id?: string
          manager_max_discount_percent?: number
          receipt_footer?: string
          receipt_header?: string | null
          require_approval_for_refund?: boolean
          require_approval_for_void?: boolean
          require_explanation_variance_threshold?: number
          show_tax_on_receipt?: boolean
          updated_at?: string
        }
        Update: {
          business_id?: string
          cashier_max_discount_percent?: number
          created_at?: string
          custom_role_permissions?: Json
          enabled_payment_methods?: Json
          id?: string
          manager_max_discount_percent?: number
          receipt_footer?: string
          receipt_header?: string | null
          require_approval_for_refund?: boolean
          require_approval_for_void?: boolean
          require_explanation_variance_threshold?: number
          show_tax_on_receipt?: boolean
          updated_at?: string
        }
        Relationships: [
          {
            foreignKeyName: "pos_settings_business_id_fkey"
            columns: ["business_id"]
            isOneToOne: true
            referencedRelation: "businesses"
            referencedColumns: ["id"]
          },
        ]
      }
      pos_shift_closes: {
        Row: {
          actual_cash: number
          branch_id: string | null
          business_id: string
          cash_in_total: number
          cash_out_total: number
          cash_tenders: number
          cashier_id: string | null
          closed_at: string
          closed_by: string
          command_key: string
          created_at: string
          expected_cash: number
          id: string
          notes: string | null
          opened_at: string
          opening_cash: number
          other_tenders: number
          payload: Json
          refund_total: number
          report_number: string
          sales_count: number
          shift_id: string
          tender_breakdown: Json
          terminal_id: string | null
          variance: number
          variance_reason: string | null
        }
        Insert: {
          actual_cash: number
          branch_id?: string | null
          business_id: string
          cash_in_total: number
          cash_out_total: number
          cash_tenders: number
          cashier_id?: string | null
          closed_at: string
          closed_by: string
          command_key: string
          created_at?: string
          expected_cash: number
          id?: string
          notes?: string | null
          opened_at: string
          opening_cash: number
          other_tenders: number
          payload: Json
          refund_total: number
          report_number: string
          sales_count: number
          shift_id: string
          tender_breakdown?: Json
          terminal_id?: string | null
          variance: number
          variance_reason?: string | null
        }
        Update: {
          actual_cash?: number
          branch_id?: string | null
          business_id?: string
          cash_in_total?: number
          cash_out_total?: number
          cash_tenders?: number
          cashier_id?: string | null
          closed_at?: string
          closed_by?: string
          command_key?: string
          created_at?: string
          expected_cash?: number
          id?: string
          notes?: string | null
          opened_at?: string
          opening_cash?: number
          other_tenders?: number
          payload?: Json
          refund_total?: number
          report_number?: string
          sales_count?: number
          shift_id?: string
          tender_breakdown?: Json
          terminal_id?: string | null
          variance?: number
          variance_reason?: string | null
        }
        Relationships: [
          {
            foreignKeyName: "pos_shift_closes_business_id_fkey"
            columns: ["business_id"]
            isOneToOne: false
            referencedRelation: "businesses"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "pos_shift_closes_shift_id_fkey"
            columns: ["shift_id"]
            isOneToOne: false
            referencedRelation: "pos_shifts"
            referencedColumns: ["id"]
          },
        ]
      }
      pos_shift_late_adjustments: {
        Row: {
          amount: number
          business_id: string
          command_key: string
          created_at: string
          detected_at: string
          id: string
          invoice_id: string | null
          reason: string
          shift_id: string
        }
        Insert: {
          amount: number
          business_id: string
          command_key: string
          created_at?: string
          detected_at: string
          id?: string
          invoice_id?: string | null
          reason: string
          shift_id: string
        }
        Update: {
          amount?: number
          business_id?: string
          command_key?: string
          created_at?: string
          detected_at?: string
          id?: string
          invoice_id?: string | null
          reason?: string
          shift_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "pos_shift_late_adjustments_business_id_fkey"
            columns: ["business_id"]
            isOneToOne: false
            referencedRelation: "businesses"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "pos_shift_late_adjustments_invoice_id_fkey"
            columns: ["invoice_id"]
            isOneToOne: false
            referencedRelation: "invoices"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "pos_shift_late_adjustments_shift_id_fkey"
            columns: ["shift_id"]
            isOneToOne: false
            referencedRelation: "pos_shifts"
            referencedColumns: ["id"]
          },
        ]
      }
      pos_shifts: {
        Row: {
          actual_cash: number | null
          branch_id: string | null
          business_id: string
          cash_in_amount: number
          cash_out_amount: number
          cash_sales_amount: number
          cash_variance: number | null
          cashier_id: string | null
          cashier_name: string | null
          closed_at: string | null
          created_at: string
          expected_cash: number
          id: string
          notes: string | null
          open_command_key: string | null
          opened_at: string
          opening_cash: number
          other_sales_amount: number
          refunds_amount: number
          status: string
          terminal_id: string | null
          total_sales_amount: number
          updated_at: string
          variance_reason: string | null
        }
        Insert: {
          actual_cash?: number | null
          branch_id?: string | null
          business_id: string
          cash_in_amount?: number
          cash_out_amount?: number
          cash_sales_amount?: number
          cash_variance?: number | null
          cashier_id?: string | null
          cashier_name?: string | null
          closed_at?: string | null
          created_at?: string
          expected_cash?: number
          id?: string
          notes?: string | null
          open_command_key?: string | null
          opened_at?: string
          opening_cash?: number
          other_sales_amount?: number
          refunds_amount?: number
          status?: string
          terminal_id?: string | null
          total_sales_amount?: number
          updated_at?: string
          variance_reason?: string | null
        }
        Update: {
          actual_cash?: number | null
          branch_id?: string | null
          business_id?: string
          cash_in_amount?: number
          cash_out_amount?: number
          cash_sales_amount?: number
          cash_variance?: number | null
          cashier_id?: string | null
          cashier_name?: string | null
          closed_at?: string | null
          created_at?: string
          expected_cash?: number
          id?: string
          notes?: string | null
          open_command_key?: string | null
          opened_at?: string
          opening_cash?: number
          other_sales_amount?: number
          refunds_amount?: number
          status?: string
          terminal_id?: string | null
          total_sales_amount?: number
          updated_at?: string
          variance_reason?: string | null
        }
        Relationships: [
          {
            foreignKeyName: "pos_shifts_branch_id_fkey"
            columns: ["branch_id"]
            isOneToOne: false
            referencedRelation: "branches"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "pos_shifts_business_id_fkey"
            columns: ["business_id"]
            isOneToOne: false
            referencedRelation: "businesses"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "pos_shifts_terminal_id_fkey"
            columns: ["terminal_id"]
            isOneToOne: false
            referencedRelation: "pos_terminals"
            referencedColumns: ["id"]
          },
        ]
      }
      pos_terminals: {
        Row: {
          branch_id: string
          business_id: string
          code: string
          created_at: string
          default_cash_account_id: string | null
          id: string
          is_active: boolean
          name: string
          preferred_location_id: string | null
          updated_at: string
        }
        Insert: {
          branch_id: string
          business_id: string
          code: string
          created_at?: string
          default_cash_account_id?: string | null
          id?: string
          is_active?: boolean
          name: string
          preferred_location_id?: string | null
          updated_at?: string
        }
        Update: {
          branch_id?: string
          business_id?: string
          code?: string
          created_at?: string
          default_cash_account_id?: string | null
          id?: string
          is_active?: boolean
          name?: string
          preferred_location_id?: string | null
          updated_at?: string
        }
        Relationships: [
          {
            foreignKeyName: "pos_terminals_branch_id_fkey"
            columns: ["branch_id"]
            isOneToOne: false
            referencedRelation: "branches"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "pos_terminals_business_cash_account_fkey"
            columns: ["business_id","default_cash_account_id"]
            isOneToOne: false
            referencedRelation: "accounts"
            referencedColumns: ["business_id","id"]
          },
          {
            foreignKeyName: "pos_terminals_business_id_fkey"
            columns: ["business_id"]
            isOneToOne: false
            referencedRelation: "businesses"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "pos_terminals_preferred_location_id_fkey"
            columns: ["preferred_location_id"]
            isOneToOne: false
            referencedRelation: "inventory_locations"
            referencedColumns: ["id"]
          },
        ]
      }
      prescription_items: {
        Row: {
          created_at: string
          dispensed_at: string | null
          dosage: string
          duration_days: number
          frequency: string
          id: string
          instructions: string | null
          is_dispensed: boolean
          medication_name: string
          prescription_id: string
          product_id: string | null
          quantity: number
          quantity_dispensed: number
          unit_price: number
        }
        Insert: {
          created_at?: string
          dispensed_at?: string | null
          dosage: string
          duration_days?: number
          frequency: string
          id?: string
          instructions?: string | null
          is_dispensed?: boolean
          medication_name: string
          prescription_id: string
          product_id?: string | null
          quantity?: number
          quantity_dispensed?: number
          unit_price?: number
        }
        Update: {
          created_at?: string
          dispensed_at?: string | null
          dosage?: string
          duration_days?: number
          frequency?: string
          id?: string
          instructions?: string | null
          is_dispensed?: boolean
          medication_name?: string
          prescription_id?: string
          product_id?: string | null
          quantity?: number
          quantity_dispensed?: number
          unit_price?: number
        }
        Relationships: [
          {
            foreignKeyName: "prescription_items_prescription_id_fkey"
            columns: ["prescription_id"]
            isOneToOne: false
            referencedRelation: "prescriptions"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "prescription_items_product_id_fkey"
            columns: ["product_id"]
            isOneToOne: false
            referencedRelation: "products"
            referencedColumns: ["id"]
          },
        ]
      }
      prescriptions: {
        Row: {
          branch_id: string | null
          business_id: string
          created_at: string
          dispensed_at: string | null
          dispensed_by: string | null
          doctor_id: string
          id: string
          notes: string | null
          patient_id: string
          safety_confirmed_at: string | null
          safety_confirmed_by: string | null
          safety_override_reason: string | null
          safety_warnings: string | null
          status: string
          updated_at: string
          visit_id: string
        }
        Insert: {
          branch_id?: string | null
          business_id: string
          created_at?: string
          dispensed_at?: string | null
          dispensed_by?: string | null
          doctor_id: string
          id?: string
          notes?: string | null
          patient_id: string
          safety_confirmed_at?: string | null
          safety_confirmed_by?: string | null
          safety_override_reason?: string | null
          safety_warnings?: string | null
          status?: string
          updated_at?: string
          visit_id: string
        }
        Update: {
          branch_id?: string | null
          business_id?: string
          created_at?: string
          dispensed_at?: string | null
          dispensed_by?: string | null
          doctor_id?: string
          id?: string
          notes?: string | null
          patient_id?: string
          safety_confirmed_at?: string | null
          safety_confirmed_by?: string | null
          safety_override_reason?: string | null
          safety_warnings?: string | null
          status?: string
          updated_at?: string
          visit_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "prescriptions_branch_id_fkey"
            columns: ["branch_id"]
            isOneToOne: false
            referencedRelation: "branches"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "prescriptions_business_id_fkey"
            columns: ["business_id"]
            isOneToOne: false
            referencedRelation: "businesses"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "prescriptions_patient_id_fkey"
            columns: ["patient_id"]
            isOneToOne: false
            referencedRelation: "patients"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "prescriptions_visit_id_fkey"
            columns: ["visit_id"]
            isOneToOne: false
            referencedRelation: "patient_visits"
            referencedColumns: ["id"]
          },
        ]
      }
      product_categories: {
        Row: {
          business_id: string
          created_at: string
          id: string
          name: string
          parent_id: string | null
        }
        Insert: {
          business_id: string
          created_at?: string
          id?: string
          name: string
          parent_id?: string | null
        }
        Update: {
          business_id?: string
          created_at?: string
          id?: string
          name?: string
          parent_id?: string | null
        }
        Relationships: [
          {
            foreignKeyName: "product_categories_business_id_fkey"
            columns: ["business_id"]
            isOneToOne: false
            referencedRelation: "businesses"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "product_categories_parent_id_fkey"
            columns: ["parent_id"]
            isOneToOne: false
            referencedRelation: "product_categories"
            referencedColumns: ["id"]
          },
        ]
      }
      products: {
        Row: {
          barcode: string | null
          business_id: string
          category_id: string | null
          cogs_account_id: string | null
          cost_price: number | null
          created_at: string
          currency: Database["public"]["Enums"]["currency_code"]
          deleted_at: string | null
          department_id: string | null
          description: string | null
          dosage_form: string | null
          healthcare_item_type: string | null
          id: string
          image_url: string | null
          inventory_account_id: string | null
          is_active: boolean
          is_dispensable: boolean
          name: string
          product_type: string
          purchase_account_id: string | null
          purchase_price: number
          purchase_tax_code: Database["public"]["Enums"]["tax_code"]
          reorder_level: number | null
          reorder_quantity: number | null
          sale_price: number
          sales_account_id: string | null
          sales_tax_code: Database["public"]["Enums"]["tax_code"]
          sku: string | null
          strength: string | null
          track_inventory: boolean
          unit_of_measure: string | null
          unit_price: number | null
          updated_at: string
        }
        Insert: {
          barcode?: string | null
          business_id: string
          category_id?: string | null
          cogs_account_id?: string | null
          cost_price?: number | null
          created_at?: string
          currency: Database["public"]["Enums"]["currency_code"]
          deleted_at?: string | null
          department_id?: string | null
          description?: string | null
          dosage_form?: string | null
          healthcare_item_type?: string | null
          id?: string
          image_url?: string | null
          inventory_account_id?: string | null
          is_active?: boolean
          is_dispensable?: boolean
          name: string
          product_type?: string
          purchase_account_id?: string | null
          purchase_price: number
          purchase_tax_code: Database["public"]["Enums"]["tax_code"]
          reorder_level?: number | null
          reorder_quantity?: number | null
          sale_price: number
          sales_account_id?: string | null
          sales_tax_code: Database["public"]["Enums"]["tax_code"]
          sku?: string | null
          strength?: string | null
          track_inventory: boolean
          unit_of_measure?: string | null
          unit_price?: number | null
          updated_at?: string
        }
        Update: {
          barcode?: string | null
          business_id?: string
          category_id?: string | null
          cogs_account_id?: string | null
          cost_price?: number | null
          created_at?: string
          currency?: Database["public"]["Enums"]["currency_code"]
          deleted_at?: string | null
          department_id?: string | null
          description?: string | null
          dosage_form?: string | null
          healthcare_item_type?: string | null
          id?: string
          image_url?: string | null
          inventory_account_id?: string | null
          is_active?: boolean
          is_dispensable?: boolean
          name?: string
          product_type?: string
          purchase_account_id?: string | null
          purchase_price?: number
          purchase_tax_code?: Database["public"]["Enums"]["tax_code"]
          reorder_level?: number | null
          reorder_quantity?: number | null
          sale_price?: number
          sales_account_id?: string | null
          sales_tax_code?: Database["public"]["Enums"]["tax_code"]
          sku?: string | null
          strength?: string | null
          track_inventory?: boolean
          unit_of_measure?: string | null
          unit_price?: number | null
          updated_at?: string
        }
        Relationships: [
          {
            foreignKeyName: "products_business_id_fkey"
            columns: ["business_id"]
            isOneToOne: false
            referencedRelation: "businesses"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "products_category_id_fkey"
            columns: ["category_id"]
            isOneToOne: false
            referencedRelation: "product_categories"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "products_cogs_account_id_fkey"
            columns: ["cogs_account_id"]
            isOneToOne: false
            referencedRelation: "accounts"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "products_department_id_fkey"
            columns: ["department_id"]
            isOneToOne: false
            referencedRelation: "departments"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "products_inventory_account_id_fkey"
            columns: ["inventory_account_id"]
            isOneToOne: false
            referencedRelation: "accounts"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "products_purchase_account_id_fkey"
            columns: ["purchase_account_id"]
            isOneToOne: false
            referencedRelation: "accounts"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "products_sales_account_id_fkey"
            columns: ["sales_account_id"]
            isOneToOne: false
            referencedRelation: "accounts"
            referencedColumns: ["id"]
          },
        ]
      }
      profiles: {
        Row: {
          full_name: string | null
          id: string
        }
        Insert: {
          full_name?: string | null
          id?: string
        }
        Update: {
          full_name?: string | null
          id?: string
        }
        Relationships: []
      }
      project_boq_lines: {
        Row: {
          created_at: string
          description: string
          id: string
          line_number: string
          project_id: string
          quantity: number
          rate: number
          sort_order: number
          total_value: number
          unit: string
          updated_at: string
        }
        Insert: {
          created_at?: string
          description?: string
          id?: string
          line_number: string
          project_id: string
          quantity?: number
          rate?: number
          sort_order?: number
          total_value?: number
          unit?: string
          updated_at?: string
        }
        Update: {
          created_at?: string
          description?: string
          id?: string
          line_number?: string
          project_id?: string
          quantity?: number
          rate?: number
          sort_order?: number
          total_value?: number
          unit?: string
          updated_at?: string
        }
        Relationships: [
          {
            foreignKeyName: "project_boq_lines_project_id_fkey"
            columns: ["project_id"]
            isOneToOne: false
            referencedRelation: "construction_projects"
            referencedColumns: ["id"]
          },
        ]
      }
      project_purchase_order_boq_links: {
        Row: {
          boq_item_id: string
          business_id: string
          created_at: string
          created_by: string | null
          id: string
          project_id: string
          purchase_order_line_id: string
        }
        Insert: {
          boq_item_id: string
          business_id: string
          created_at?: string
          created_by?: string | null
          id?: string
          project_id: string
          purchase_order_line_id: string
        }
        Update: {
          boq_item_id?: string
          business_id?: string
          created_at?: string
          created_by?: string | null
          id?: string
          project_id?: string
          purchase_order_line_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "project_purchase_order_boq_links_boq_item_id_fkey"
            columns: ["boq_item_id"]
            isOneToOne: false
            referencedRelation: "boq_items"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "project_purchase_order_boq_links_business_id_fkey"
            columns: ["business_id"]
            isOneToOne: false
            referencedRelation: "businesses"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "project_purchase_order_boq_links_project_id_fkey"
            columns: ["project_id"]
            isOneToOne: false
            referencedRelation: "construction_projects"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "project_purchase_order_boq_links_purchase_order_line_id_fkey"
            columns: ["purchase_order_line_id"]
            isOneToOne: false
            referencedRelation: "construction_purchase_order_lines"
            referencedColumns: ["id"]
          },
        ]
      }
      project_retention_ledger: {
        Row: {
          amount: number
          created_at: string
          created_by: string
          description: string | null
          id: string
          invoice_id: string | null
          project_id: string
          type: string
          valuation_id: string | null
        }
        Insert: {
          amount: number
          created_at?: string
          created_by: string
          description?: string | null
          id?: string
          invoice_id?: string | null
          project_id: string
          type: string
          valuation_id?: string | null
        }
        Update: {
          amount?: number
          created_at?: string
          created_by?: string
          description?: string | null
          id?: string
          invoice_id?: string | null
          project_id?: string
          type?: string
          valuation_id?: string | null
        }
        Relationships: [
          {
            foreignKeyName: "project_retention_ledger_invoice_id_fkey"
            columns: ["invoice_id"]
            isOneToOne: false
            referencedRelation: "invoices"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "project_retention_ledger_project_id_fkey"
            columns: ["project_id"]
            isOneToOne: false
            referencedRelation: "construction_projects"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "project_retention_ledger_valuation_id_fkey"
            columns: ["valuation_id"]
            isOneToOne: false
            referencedRelation: "project_valuations"
            referencedColumns: ["id"]
          },
        ]
      }
      project_status_log: {
        Row: {
          changed_at: string
          changed_by: string
          from_status: string
          id: string
          project_id: string
          reason: string | null
          to_status: string
        }
        Insert: {
          changed_at?: string
          changed_by: string
          from_status: string
          id?: string
          project_id: string
          reason?: string | null
          to_status: string
        }
        Update: {
          changed_at?: string
          changed_by?: string
          from_status?: string
          id?: string
          project_id?: string
          reason?: string | null
          to_status?: string
        }
        Relationships: [
          {
            foreignKeyName: "project_status_log_project_id_fkey"
            columns: ["project_id"]
            isOneToOne: false
            referencedRelation: "construction_projects"
            referencedColumns: ["id"]
          },
        ]
      }
      project_valuation_lines: {
        Row: {
          boq_line_id: string
          cumulative_pct: number
          cumulative_value: number
          id: string
          notes: string | null
          period_value: number
          previous_cumulative_value: number
          valuation_id: string
        }
        Insert: {
          boq_line_id: string
          cumulative_pct: number
          cumulative_value?: number
          id?: string
          notes?: string | null
          period_value?: number
          previous_cumulative_value?: number
          valuation_id: string
        }
        Update: {
          boq_line_id?: string
          cumulative_pct?: number
          cumulative_value?: number
          id?: string
          notes?: string | null
          period_value?: number
          previous_cumulative_value?: number
          valuation_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "project_valuation_lines_boq_line_id_fkey"
            columns: ["boq_line_id"]
            isOneToOne: false
            referencedRelation: "project_boq_lines"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "project_valuation_lines_valuation_id_fkey"
            columns: ["valuation_id"]
            isOneToOne: false
            referencedRelation: "project_valuations"
            referencedColumns: ["id"]
          },
        ]
      }
      project_valuations: {
        Row: {
          created_at: string
          created_by: string
          gross_amount: number
          id: string
          invoice_id: string | null
          net_amount: number
          notes: string | null
          period_end: string | null
          period_start: string | null
          previous_cumulative: number
          project_id: string
          retention_amount: number
          status: string
          updated_at: string
          valuation_date: string
          valuation_number: number
        }
        Insert: {
          created_at?: string
          created_by: string
          gross_amount?: number
          id?: string
          invoice_id?: string | null
          net_amount?: number
          notes?: string | null
          period_end?: string | null
          period_start?: string | null
          previous_cumulative?: number
          project_id: string
          retention_amount?: number
          status?: string
          updated_at?: string
          valuation_date?: string
          valuation_number: number
        }
        Update: {
          created_at?: string
          created_by?: string
          gross_amount?: number
          id?: string
          invoice_id?: string | null
          net_amount?: number
          notes?: string | null
          period_end?: string | null
          period_start?: string | null
          previous_cumulative?: number
          project_id?: string
          retention_amount?: number
          status?: string
          updated_at?: string
          valuation_date?: string
          valuation_number?: number
        }
        Relationships: [
          {
            foreignKeyName: "project_valuations_invoice_id_fkey"
            columns: ["invoice_id"]
            isOneToOne: false
            referencedRelation: "invoices"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "project_valuations_project_id_fkey"
            columns: ["project_id"]
            isOneToOne: false
            referencedRelation: "construction_projects"
            referencedColumns: ["id"]
          },
        ]
      }
      radiology_order_items: {
        Row: {
          body_site: string | null
          business_id: string
          created_at: string
          findings: string | null
          id: string
          image_urls: string[]
          impression: string | null
          modality: string
          performed_at: string | null
          procedure_name: string
          radiologist_id: string | null
          radiology_order_id: string
          recommendations: string | null
          reported_at: string | null
          status: string
          technician_id: string | null
          unit_price: number
          updated_at: string
        }
        Insert: {
          body_site?: string | null
          business_id: string
          created_at?: string
          findings?: string | null
          id?: string
          image_urls?: string[]
          impression?: string | null
          modality: string
          performed_at?: string | null
          procedure_name: string
          radiologist_id?: string | null
          radiology_order_id: string
          recommendations?: string | null
          reported_at?: string | null
          status?: string
          technician_id?: string | null
          unit_price?: number
          updated_at?: string
        }
        Update: {
          body_site?: string | null
          business_id?: string
          created_at?: string
          findings?: string | null
          id?: string
          image_urls?: string[]
          impression?: string | null
          modality?: string
          performed_at?: string | null
          procedure_name?: string
          radiologist_id?: string | null
          radiology_order_id?: string
          recommendations?: string | null
          reported_at?: string | null
          status?: string
          technician_id?: string | null
          unit_price?: number
          updated_at?: string
        }
        Relationships: [
          {
            foreignKeyName: "radiology_order_items_business_id_fkey"
            columns: ["business_id"]
            isOneToOne: false
            referencedRelation: "businesses"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "radiology_order_items_radiology_order_id_fkey"
            columns: ["radiology_order_id"]
            isOneToOne: false
            referencedRelation: "radiology_orders"
            referencedColumns: ["id"]
          },
        ]
      }
      radiology_orders: {
        Row: {
          branch_id: string | null
          business_id: string
          clinical_indication: string | null
          completed_at: string | null
          created_at: string
          doctor_id: string
          id: string
          order_number: string
          ordered_at: string
          patient_id: string
          status: string
          updated_at: string
          urgency: string
          visit_id: string
        }
        Insert: {
          branch_id?: string | null
          business_id: string
          clinical_indication?: string | null
          completed_at?: string | null
          created_at?: string
          doctor_id: string
          id?: string
          order_number: string
          ordered_at?: string
          patient_id: string
          status?: string
          updated_at?: string
          urgency?: string
          visit_id: string
        }
        Update: {
          branch_id?: string | null
          business_id?: string
          clinical_indication?: string | null
          completed_at?: string | null
          created_at?: string
          doctor_id?: string
          id?: string
          order_number?: string
          ordered_at?: string
          patient_id?: string
          status?: string
          updated_at?: string
          urgency?: string
          visit_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "radiology_orders_branch_id_fkey"
            columns: ["branch_id"]
            isOneToOne: false
            referencedRelation: "branches"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "radiology_orders_business_id_fkey"
            columns: ["business_id"]
            isOneToOne: false
            referencedRelation: "businesses"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "radiology_orders_patient_id_fkey"
            columns: ["patient_id"]
            isOneToOne: false
            referencedRelation: "patients"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "radiology_orders_visit_id_fkey"
            columns: ["visit_id"]
            isOneToOne: false
            referencedRelation: "patient_visits"
            referencedColumns: ["id"]
          },
        ]
      }
      recurring_invoices: {
        Row: {
          active: boolean
          auto_send: boolean
          business_id: string
          created_at: string
          frequency: string
          id: string
          next_run_date: string
          template_invoice_id: string
        }
        Insert: {
          active?: boolean
          auto_send?: boolean
          business_id: string
          created_at?: string
          frequency: string
          id?: string
          next_run_date: string
          template_invoice_id: string
        }
        Update: {
          active?: boolean
          auto_send?: boolean
          business_id?: string
          created_at?: string
          frequency?: string
          id?: string
          next_run_date?: string
          template_invoice_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "recurring_invoices_business_id_fkey"
            columns: ["business_id"]
            isOneToOne: false
            referencedRelation: "businesses"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "recurring_invoices_template_invoice_id_fkey"
            columns: ["template_invoice_id"]
            isOneToOne: false
            referencedRelation: "invoices"
            referencedColumns: ["id"]
          },
        ]
      }
      reverse_invoice_payment_commands: {
        Row: {
          amount_reversed: number
          audit_log_id: number | null
          business_id: string
          client_key: string
          command_date: string
          created_at: string
          created_by: string | null
          id: string
          invoice_id: string
          invoice_payment_id: string
          payload_hash: string
          reason_category: string
          reason_text: string
          reversal_journal_entry_id: string | null
        }
        Insert: {
          amount_reversed?: number
          audit_log_id?: number | null
          business_id: string
          client_key: string
          command_date: string
          created_at?: string
          created_by?: string | null
          id?: string
          invoice_id: string
          invoice_payment_id: string
          payload_hash: string
          reason_category: string
          reason_text: string
          reversal_journal_entry_id?: string | null
        }
        Update: {
          amount_reversed?: number
          audit_log_id?: number | null
          business_id?: string
          client_key?: string
          command_date?: string
          created_at?: string
          created_by?: string | null
          id?: string
          invoice_id?: string
          invoice_payment_id?: string
          payload_hash?: string
          reason_category?: string
          reason_text?: string
          reversal_journal_entry_id?: string | null
        }
        Relationships: [
          {
            foreignKeyName: "reverse_invoice_payment_commands_business_id_fkey"
            columns: ["business_id"]
            isOneToOne: false
            referencedRelation: "businesses"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "reverse_invoice_payment_commands_invoice_id_fkey"
            columns: ["invoice_id"]
            isOneToOne: false
            referencedRelation: "invoices"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "reverse_invoice_payment_commands_invoice_payment_id_fkey"
            columns: ["invoice_payment_id"]
            isOneToOne: false
            referencedRelation: "invoice_payments"
            referencedColumns: ["id"]
          },
        ]
      }
      routing_steps: {
        Row: {
          business_id: string
          id: string
          is_quality_checkpoint: boolean
          notes: string | null
          operation_name: string
          queue_time_minutes: number
          routing_id: string
          run_time_per_unit_minutes: number
          sequence: number
          setup_time_minutes: number
          work_centre_id: string
        }
        Insert: {
          business_id: string
          id?: string
          is_quality_checkpoint?: boolean
          notes?: string | null
          operation_name: string
          queue_time_minutes?: number
          routing_id: string
          run_time_per_unit_minutes?: number
          sequence: number
          setup_time_minutes?: number
          work_centre_id: string
        }
        Update: {
          business_id?: string
          id?: string
          is_quality_checkpoint?: boolean
          notes?: string | null
          operation_name?: string
          queue_time_minutes?: number
          routing_id?: string
          run_time_per_unit_minutes?: number
          sequence?: number
          setup_time_minutes?: number
          work_centre_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "routing_steps_business_id_fkey"
            columns: ["business_id"]
            isOneToOne: false
            referencedRelation: "businesses"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "routing_steps_routing_id_fkey"
            columns: ["routing_id"]
            isOneToOne: false
            referencedRelation: "routings"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "routing_steps_work_centre_id_fkey"
            columns: ["work_centre_id"]
            isOneToOne: false
            referencedRelation: "work_centres"
            referencedColumns: ["id"]
          },
        ]
      }
      routings: {
        Row: {
          bom_version_id: string | null
          business_id: string
          code: string
          created_at: string
          id: string
          name: string
          notes: string | null
          product_id: string
          status: string
          total_run_minutes_per_unit: number
          total_setup_minutes: number
          updated_at: string
          version_number: number
        }
        Insert: {
          bom_version_id?: string | null
          business_id: string
          code: string
          created_at?: string
          id?: string
          name: string
          notes?: string | null
          product_id: string
          status?: string
          total_run_minutes_per_unit?: number
          total_setup_minutes?: number
          updated_at?: string
          version_number?: number
        }
        Update: {
          bom_version_id?: string | null
          business_id?: string
          code?: string
          created_at?: string
          id?: string
          name?: string
          notes?: string | null
          product_id?: string
          status?: string
          total_run_minutes_per_unit?: number
          total_setup_minutes?: number
          updated_at?: string
          version_number?: number
        }
        Relationships: [
          {
            foreignKeyName: "routings_bom_version_id_fkey"
            columns: ["bom_version_id"]
            isOneToOne: false
            referencedRelation: "manufacturing_boms"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "routings_business_id_fkey"
            columns: ["business_id"]
            isOneToOne: false
            referencedRelation: "businesses"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "routings_product_id_fkey"
            columns: ["product_id"]
            isOneToOne: false
            referencedRelation: "products"
            referencedColumns: ["id"]
          },
        ]
      }
      share_transactions: {
        Row: {
          amount: number
          bank_account_id: string | null
          business_id: string
          created_at: string
          created_by: string | null
          id: string
          journal_entry_id: string | null
          notes: string | null
          reference: string | null
          share_account_id: string
          shareholder_name: string
          shares_count: number | null
          transaction_type: string
        }
        Insert: {
          amount: number
          bank_account_id?: string | null
          business_id: string
          created_at?: string
          created_by?: string | null
          id?: string
          journal_entry_id?: string | null
          notes?: string | null
          reference?: string | null
          share_account_id: string
          shareholder_name: string
          shares_count?: number | null
          transaction_type: string
        }
        Update: {
          amount?: number
          bank_account_id?: string | null
          business_id?: string
          created_at?: string
          created_by?: string | null
          id?: string
          journal_entry_id?: string | null
          notes?: string | null
          reference?: string | null
          share_account_id?: string
          shareholder_name?: string
          shares_count?: number | null
          transaction_type?: string
        }
        Relationships: [
          {
            foreignKeyName: "share_transactions_bank_account_id_fkey"
            columns: ["bank_account_id"]
            isOneToOne: false
            referencedRelation: "accounts"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "share_transactions_business_id_fkey"
            columns: ["business_id"]
            isOneToOne: false
            referencedRelation: "businesses"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "share_transactions_journal_entry_id_fkey"
            columns: ["journal_entry_id"]
            isOneToOne: false
            referencedRelation: "journal_entries"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "share_transactions_share_account_id_fkey"
            columns: ["share_account_id"]
            isOneToOne: false
            referencedRelation: "accounts"
            referencedColumns: ["id"]
          },
        ]
      }
      stock_movements: {
        Row: {
          business_id: string
          client_key: string | null
          created_at: string
          created_by: string | null
          id: string
          location_id: string
          movement_date: string
          movement_type: Database["public"]["Enums"]["stock_movement_type"]
          notes: string | null
          product_id: string
          quantity: number
          reference: string | null
          source_id: string | null
          source_type: string | null
          total_cost: number | null
          transfer_id: string | null
          unit_cost: number
        }
        Insert: {
          business_id: string
          client_key?: string | null
          created_at?: string
          created_by?: string | null
          id?: string
          location_id: string
          movement_date: string
          movement_type: Database["public"]["Enums"]["stock_movement_type"]
          notes?: string | null
          product_id: string
          quantity: number
          reference?: string | null
          source_id?: string | null
          source_type?: string | null
          total_cost?: number | null
          transfer_id?: string | null
          unit_cost: number
        }
        Update: {
          business_id?: string
          client_key?: string | null
          created_at?: string
          created_by?: string | null
          id?: string
          location_id?: string
          movement_date?: string
          movement_type?: Database["public"]["Enums"]["stock_movement_type"]
          notes?: string | null
          product_id?: string
          quantity?: number
          reference?: string | null
          source_id?: string | null
          source_type?: string | null
          total_cost?: number | null
          transfer_id?: string | null
          unit_cost?: number
        }
        Relationships: [
          {
            foreignKeyName: "stock_movements_business_id_fkey"
            columns: ["business_id"]
            isOneToOne: false
            referencedRelation: "businesses"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "stock_movements_location_id_fkey"
            columns: ["location_id"]
            isOneToOne: false
            referencedRelation: "inventory_locations"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "stock_movements_product_id_fkey"
            columns: ["product_id"]
            isOneToOne: false
            referencedRelation: "products"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "stock_movements_transfer_id_fkey"
            columns: ["transfer_id"]
            isOneToOne: false
            referencedRelation: "stock_transfers"
            referencedColumns: ["id"]
          },
        ]
      }
      stock_transfer_lines: {
        Row: {
          business_id: string
          created_at: string
          id: string
          notes: string | null
          product_id: string
          quantity_dispatched: number | null
          quantity_received: number | null
          quantity_requested: number
          transfer_id: string
          unit_cost: number
        }
        Insert: {
          business_id: string
          created_at?: string
          id?: string
          notes?: string | null
          product_id: string
          quantity_dispatched?: number | null
          quantity_received?: number | null
          quantity_requested: number
          transfer_id: string
          unit_cost: number
        }
        Update: {
          business_id?: string
          created_at?: string
          id?: string
          notes?: string | null
          product_id?: string
          quantity_dispatched?: number | null
          quantity_received?: number | null
          quantity_requested?: number
          transfer_id?: string
          unit_cost?: number
        }
        Relationships: [
          {
            foreignKeyName: "stock_transfer_lines_business_id_fkey"
            columns: ["business_id"]
            isOneToOne: false
            referencedRelation: "businesses"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "stock_transfer_lines_product_id_fkey"
            columns: ["product_id"]
            isOneToOne: false
            referencedRelation: "products"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "stock_transfer_lines_transfer_id_fkey"
            columns: ["transfer_id"]
            isOneToOne: false
            referencedRelation: "stock_transfers"
            referencedColumns: ["id"]
          },
        ]
      }
      stock_transfers: {
        Row: {
          approved_at: string | null
          approved_by: string | null
          business_id: string
          created_at: string
          dispatched_at: string | null
          from_location_id: string
          id: string
          notes: string | null
          received_at: string | null
          received_by: string | null
          requested_by: string | null
          status: string
          to_location_id: string
          transfer_number: string
          updated_at: string
        }
        Insert: {
          approved_at?: string | null
          approved_by?: string | null
          business_id: string
          created_at?: string
          dispatched_at?: string | null
          from_location_id: string
          id?: string
          notes?: string | null
          received_at?: string | null
          received_by?: string | null
          requested_by?: string | null
          status: string
          to_location_id: string
          transfer_number: string
          updated_at?: string
        }
        Update: {
          approved_at?: string | null
          approved_by?: string | null
          business_id?: string
          created_at?: string
          dispatched_at?: string | null
          from_location_id?: string
          id?: string
          notes?: string | null
          received_at?: string | null
          received_by?: string | null
          requested_by?: string | null
          status?: string
          to_location_id?: string
          transfer_number?: string
          updated_at?: string
        }
        Relationships: [
          {
            foreignKeyName: "stock_transfers_approved_by_fkey"
            columns: ["approved_by"]
            isOneToOne: false
            referencedRelation: "user_profiles"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "stock_transfers_business_id_fkey"
            columns: ["business_id"]
            isOneToOne: false
            referencedRelation: "businesses"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "stock_transfers_from_location_id_fkey"
            columns: ["from_location_id"]
            isOneToOne: false
            referencedRelation: "inventory_locations"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "stock_transfers_received_by_fkey"
            columns: ["received_by"]
            isOneToOne: false
            referencedRelation: "user_profiles"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "stock_transfers_requested_by_fkey"
            columns: ["requested_by"]
            isOneToOne: false
            referencedRelation: "user_profiles"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "stock_transfers_to_location_id_fkey"
            columns: ["to_location_id"]
            isOneToOne: false
            referencedRelation: "inventory_locations"
            referencedColumns: ["id"]
          },
        ]
      }
      subcontractor_profiles: {
        Row: {
          business_id: string
          compliance_notes: string | null
          contact_id: string
          created_at: string
          id: string
          insurance_expiry: string | null
          insurance_policy_number: string | null
          insurance_provider: string | null
          is_active: boolean
          license_expiry: string | null
          license_number: string | null
          preferred: boolean
          safety_rating: string | null
          trade: string
          updated_at: string
        }
        Insert: {
          business_id: string
          compliance_notes?: string | null
          contact_id: string
          created_at?: string
          id?: string
          insurance_expiry?: string | null
          insurance_policy_number?: string | null
          insurance_provider?: string | null
          is_active?: boolean
          license_expiry?: string | null
          license_number?: string | null
          preferred?: boolean
          safety_rating?: string | null
          trade: string
          updated_at?: string
        }
        Update: {
          business_id?: string
          compliance_notes?: string | null
          contact_id?: string
          created_at?: string
          id?: string
          insurance_expiry?: string | null
          insurance_policy_number?: string | null
          insurance_provider?: string | null
          is_active?: boolean
          license_expiry?: string | null
          license_number?: string | null
          preferred?: boolean
          safety_rating?: string | null
          trade?: string
          updated_at?: string
        }
        Relationships: [
          {
            foreignKeyName: "subcontractor_profiles_business_id_fkey"
            columns: ["business_id"]
            isOneToOne: false
            referencedRelation: "businesses"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "subcontractor_profiles_contact_id_fkey"
            columns: ["contact_id"]
            isOneToOne: false
            referencedRelation: "contacts"
            referencedColumns: ["id"]
          },
        ]
      }
      subcontracts: {
        Row: {
          business_id: string
          contract_value: number
          created_at: string
          created_by: string | null
          currency: string
          defects_liability_months: number | null
          description: string | null
          end_date: string | null
          id: string
          notes: string | null
          payment_terms: string | null
          project_id: string
          reference: string
          retention_percentage: number | null
          scope_of_work: string | null
          start_date: string | null
          status: string
          subcontractor_profile_id: string
          title: string
          updated_at: string
        }
        Insert: {
          business_id: string
          contract_value?: number
          created_at?: string
          created_by?: string | null
          currency?: string
          defects_liability_months?: number | null
          description?: string | null
          end_date?: string | null
          id?: string
          notes?: string | null
          payment_terms?: string | null
          project_id: string
          reference: string
          retention_percentage?: number | null
          scope_of_work?: string | null
          start_date?: string | null
          status?: string
          subcontractor_profile_id: string
          title: string
          updated_at?: string
        }
        Update: {
          business_id?: string
          contract_value?: number
          created_at?: string
          created_by?: string | null
          currency?: string
          defects_liability_months?: number | null
          description?: string | null
          end_date?: string | null
          id?: string
          notes?: string | null
          payment_terms?: string | null
          project_id?: string
          reference?: string
          retention_percentage?: number | null
          scope_of_work?: string | null
          start_date?: string | null
          status?: string
          subcontractor_profile_id?: string
          title?: string
          updated_at?: string
        }
        Relationships: [
          {
            foreignKeyName: "subcontracts_business_id_fkey"
            columns: ["business_id"]
            isOneToOne: false
            referencedRelation: "businesses"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "subcontracts_project_id_fkey"
            columns: ["project_id"]
            isOneToOne: false
            referencedRelation: "construction_projects"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "subcontracts_subcontractor_profile_id_fkey"
            columns: ["subcontractor_profile_id"]
            isOneToOne: false
            referencedRelation: "subcontractor_profiles"
            referencedColumns: ["id"]
          },
        ]
      }
      subscription_payments: {
        Row: {
          amount: number
          billing_cycle: string
          business_id: string
          checkout_url: string | null
          created_at: string
          currency: string
          gateway: string
          gateway_reference: string | null
          id: string
          initiated_by: string | null
          plan_expires_at: string | null
          raw_response: Json | null
          status: string
          target_plan_tier: string
          tx_ref: string
          updated_at: string
        }
        Insert: {
          amount: number
          billing_cycle: string
          business_id: string
          checkout_url?: string | null
          created_at?: string
          currency?: string
          gateway?: string
          gateway_reference?: string | null
          id?: string
          initiated_by?: string | null
          plan_expires_at?: string | null
          raw_response?: Json | null
          status?: string
          target_plan_tier: string
          tx_ref: string
          updated_at?: string
        }
        Update: {
          amount?: number
          billing_cycle?: string
          business_id?: string
          checkout_url?: string | null
          created_at?: string
          currency?: string
          gateway?: string
          gateway_reference?: string | null
          id?: string
          initiated_by?: string | null
          plan_expires_at?: string | null
          raw_response?: Json | null
          status?: string
          target_plan_tier?: string
          tx_ref?: string
          updated_at?: string
        }
        Relationships: [
          {
            foreignKeyName: "subscription_payments_business_id_fkey"
            columns: ["business_id"]
            isOneToOne: false
            referencedRelation: "businesses"
            referencedColumns: ["id"]
          },
        ]
      }
      subscription_reminders_sent: {
        Row: {
          business_id: string
          days_before: number
          id: string
          plan_expires_at: string
          sent_at: string
        }
        Insert: {
          business_id: string
          days_before: number
          id?: string
          plan_expires_at: string
          sent_at?: string
        }
        Update: {
          business_id?: string
          days_before?: number
          id?: string
          plan_expires_at?: string
          sent_at?: string
        }
        Relationships: [
          {
            foreignKeyName: "subscription_reminders_sent_business_id_fkey"
            columns: ["business_id"]
            isOneToOne: false
            referencedRelation: "businesses"
            referencedColumns: ["id"]
          },
        ]
      }
      supplier_bill_void_commands: {
        Row: {
          audit_log_id: number | null
          business_id: string
          client_key: string
          command_date: string
          created_at: string
          created_by: string | null
          expense_id: string
          id: string
          payload_hash: string
          payment_mirror_entry_id: string | null
          purchase_mirror_entry_id: string | null
          reason_category: string
          reason_text: string
          stock_reversed: number
        }
        Insert: {
          audit_log_id?: number | null
          business_id: string
          client_key: string
          command_date: string
          created_at?: string
          created_by?: string | null
          expense_id: string
          id?: string
          payload_hash: string
          payment_mirror_entry_id?: string | null
          purchase_mirror_entry_id?: string | null
          reason_category: string
          reason_text: string
          stock_reversed?: number
        }
        Update: {
          audit_log_id?: number | null
          business_id?: string
          client_key?: string
          command_date?: string
          created_at?: string
          created_by?: string | null
          expense_id?: string
          id?: string
          payload_hash?: string
          payment_mirror_entry_id?: string | null
          purchase_mirror_entry_id?: string | null
          reason_category?: string
          reason_text?: string
          stock_reversed?: number
        }
        Relationships: [
          {
            foreignKeyName: "supplier_bill_void_commands_business_id_fkey"
            columns: ["business_id"]
            isOneToOne: false
            referencedRelation: "businesses"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "supplier_bill_void_commands_expense_id_fkey"
            columns: ["expense_id"]
            isOneToOne: false
            referencedRelation: "expenses"
            referencedColumns: ["id"]
          },
        ]
      }
      support_agent_usage: {
        Row: {
          count: number
          user_id: string
          window_start: string
        }
        Insert: {
          count?: number
          user_id: string
          window_start: string
        }
        Update: {
          count?: number
          user_id?: string
          window_start?: string
        }
        Relationships: []
      }
      tax_alerts: {
        Row: {
          alert_type: Database["public"]["Enums"]["tax_alert_type"]
          business_id: string
          channel: Database["public"]["Enums"]["tax_alert_channel"]
          created_at: string
          id: string
          scheduled_for: string
          sent_at: string | null
          status: Database["public"]["Enums"]["tax_alert_status"]
          tax_return_id: string
        }
        Insert: {
          alert_type: Database["public"]["Enums"]["tax_alert_type"]
          business_id: string
          channel?: Database["public"]["Enums"]["tax_alert_channel"]
          created_at?: string
          id?: string
          scheduled_for: string
          sent_at?: string | null
          status?: Database["public"]["Enums"]["tax_alert_status"]
          tax_return_id: string
        }
        Update: {
          alert_type?: Database["public"]["Enums"]["tax_alert_type"]
          business_id?: string
          channel?: Database["public"]["Enums"]["tax_alert_channel"]
          created_at?: string
          id?: string
          scheduled_for?: string
          sent_at?: string | null
          status?: Database["public"]["Enums"]["tax_alert_status"]
          tax_return_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "tax_alerts_business_id_fkey"
            columns: ["business_id"]
            isOneToOne: false
            referencedRelation: "businesses"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "tax_alerts_tax_return_id_fkey"
            columns: ["tax_return_id"]
            isOneToOne: false
            referencedRelation: "tax_returns"
            referencedColumns: ["id"]
          },
        ]
      }
      tax_bands: {
        Row: {
          band_number: number
          business_id: string
          currency: string
          fiscal_year: number
          id: string
          lower_bound: number
          rate: number
          upper_bound: number | null
        }
        Insert: {
          band_number: number
          business_id: string
          currency: string
          fiscal_year: number
          id?: string
          lower_bound: number
          rate: number
          upper_bound?: number | null
        }
        Update: {
          band_number?: number
          business_id?: string
          currency?: string
          fiscal_year?: number
          id?: string
          lower_bound?: number
          rate?: number
          upper_bound?: number | null
        }
        Relationships: [
          {
            foreignKeyName: "tax_bands_business_id_fkey"
            columns: ["business_id"]
            isOneToOne: false
            referencedRelation: "businesses"
            referencedColumns: ["id"]
          },
        ]
      }
      tax_configurations: {
        Row: {
          business_id: string
          created_at: string
          description: string | null
          effective_from: string
          effective_to: string | null
          employee_rate: number | null
          employer_rate: number | null
          id: string
          is_active: boolean
          mra_reference: string | null
          name: string
          rate: number
          tax_code: Database["public"]["Enums"]["tax_code"]
          tax_payable_account_id: string | null
          tax_receivable_account_id: string | null
          updated_at: string
        }
        Insert: {
          business_id: string
          created_at?: string
          description?: string | null
          effective_from: string
          effective_to?: string | null
          employee_rate?: number | null
          employer_rate?: number | null
          id?: string
          is_active?: boolean
          mra_reference?: string | null
          name: string
          rate: number
          tax_code: Database["public"]["Enums"]["tax_code"]
          tax_payable_account_id?: string | null
          tax_receivable_account_id?: string | null
          updated_at?: string
        }
        Update: {
          business_id?: string
          created_at?: string
          description?: string | null
          effective_from?: string
          effective_to?: string | null
          employee_rate?: number | null
          employer_rate?: number | null
          id?: string
          is_active?: boolean
          mra_reference?: string | null
          name?: string
          rate?: number
          tax_code?: Database["public"]["Enums"]["tax_code"]
          tax_payable_account_id?: string | null
          tax_receivable_account_id?: string | null
          updated_at?: string
        }
        Relationships: [
          {
            foreignKeyName: "tax_configurations_business_id_fkey"
            columns: ["business_id"]
            isOneToOne: false
            referencedRelation: "businesses"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "tax_configurations_tax_payable_account_id_fkey"
            columns: ["tax_payable_account_id"]
            isOneToOne: false
            referencedRelation: "accounts"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "tax_configurations_tax_receivable_account_id_fkey"
            columns: ["tax_receivable_account_id"]
            isOneToOne: false
            referencedRelation: "accounts"
            referencedColumns: ["id"]
          },
        ]
      }
      tax_payments: {
        Row: {
          amount: number
          bank_account_id: string | null
          business_id: string
          created_at: string
          created_by: string | null
          id: string
          journal_entry_id: string | null
          notes: string | null
          payment_date: string
          payment_method: Database["public"]["Enums"]["payment_method"]
          receipt_path: string | null
          reference: string | null
          tax_return_id: string
        }
        Insert: {
          amount: number
          bank_account_id?: string | null
          business_id: string
          created_at?: string
          created_by?: string | null
          id?: string
          journal_entry_id?: string | null
          notes?: string | null
          payment_date?: string
          payment_method?: Database["public"]["Enums"]["payment_method"]
          receipt_path?: string | null
          reference?: string | null
          tax_return_id: string
        }
        Update: {
          amount?: number
          bank_account_id?: string | null
          business_id?: string
          created_at?: string
          created_by?: string | null
          id?: string
          journal_entry_id?: string | null
          notes?: string | null
          payment_date?: string
          payment_method?: Database["public"]["Enums"]["payment_method"]
          receipt_path?: string | null
          reference?: string | null
          tax_return_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "tax_payments_bank_account_id_fkey"
            columns: ["bank_account_id"]
            isOneToOne: false
            referencedRelation: "accounts"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "tax_payments_business_id_fkey"
            columns: ["business_id"]
            isOneToOne: false
            referencedRelation: "businesses"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "tax_payments_journal_entry_id_fkey"
            columns: ["journal_entry_id"]
            isOneToOne: false
            referencedRelation: "journal_entries"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "tax_payments_tax_return_id_fkey"
            columns: ["tax_return_id"]
            isOneToOne: false
            referencedRelation: "tax_returns"
            referencedColumns: ["id"]
          },
        ]
      }
      tax_returns: {
        Row: {
          amount_due: number
          amount_paid: number
          business_id: string
          created_at: string
          created_by: string | null
          due_date: string
          filed_at: string | null
          filed_ref: string | null
          gross_amount: number
          id: string
          input_tax: number
          journal_entry_id: string | null
          output_tax: number
          period_end: string
          period_label: string
          period_start: string
          source_id: string | null
          source_type: string | null
          status: Database["public"]["Enums"]["tax_return_status"]
          tax_code: Database["public"]["Enums"]["tax_code"]
          updated_at: string
        }
        Insert: {
          amount_due?: number
          amount_paid?: number
          business_id: string
          created_at?: string
          created_by?: string | null
          due_date: string
          filed_at?: string | null
          filed_ref?: string | null
          gross_amount?: number
          id?: string
          input_tax?: number
          journal_entry_id?: string | null
          output_tax?: number
          period_end: string
          period_label: string
          period_start: string
          source_id?: string | null
          source_type?: string | null
          status?: Database["public"]["Enums"]["tax_return_status"]
          tax_code: Database["public"]["Enums"]["tax_code"]
          updated_at?: string
        }
        Update: {
          amount_due?: number
          amount_paid?: number
          business_id?: string
          created_at?: string
          created_by?: string | null
          due_date?: string
          filed_at?: string | null
          filed_ref?: string | null
          gross_amount?: number
          id?: string
          input_tax?: number
          journal_entry_id?: string | null
          output_tax?: number
          period_end?: string
          period_label?: string
          period_start?: string
          source_id?: string | null
          source_type?: string | null
          status?: Database["public"]["Enums"]["tax_return_status"]
          tax_code?: Database["public"]["Enums"]["tax_code"]
          updated_at?: string
        }
        Relationships: [
          {
            foreignKeyName: "tax_returns_business_id_fkey"
            columns: ["business_id"]
            isOneToOne: false
            referencedRelation: "businesses"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "tax_returns_journal_entry_id_fkey"
            columns: ["journal_entry_id"]
            isOneToOne: false
            referencedRelation: "journal_entries"
            referencedColumns: ["id"]
          },
        ]
      }
      user_profiles: {
        Row: {
          avatar_url: string | null
          created_at: string
          deletion_finalized_at: string | null
          deletion_requested_at: string | null
          full_name: string
          id: string
          is_platform_admin: boolean
          phone: string | null
          preferred_currency: Database["public"]["Enums"]["currency_code"] | null
          preferred_language: string | null
          updated_at: string
        }
        Insert: {
          avatar_url?: string | null
          created_at?: string
          deletion_finalized_at?: string | null
          deletion_requested_at?: string | null
          full_name: string
          id?: string
          is_platform_admin?: boolean
          phone?: string | null
          preferred_currency?: Database["public"]["Enums"]["currency_code"] | null
          preferred_language?: string | null
          updated_at?: string
        }
        Update: {
          avatar_url?: string | null
          created_at?: string
          deletion_finalized_at?: string | null
          deletion_requested_at?: string | null
          full_name?: string
          id?: string
          is_platform_admin?: boolean
          phone?: string | null
          preferred_currency?: Database["public"]["Enums"]["currency_code"] | null
          preferred_language?: string | null
          updated_at?: string
        }
        Relationships: []
      }
      webhook_deliveries: {
        Row: {
          attempt: number
          created_at: string
          delivered_at: string | null
          event: string
          id: string
          payload: Json
          response_body: string | null
          status_code: number | null
          webhook_id: string
        }
        Insert: {
          attempt?: number
          created_at?: string
          delivered_at?: string | null
          event: string
          id?: string
          payload: Json
          response_body?: string | null
          status_code?: number | null
          webhook_id: string
        }
        Update: {
          attempt?: number
          created_at?: string
          delivered_at?: string | null
          event?: string
          id?: string
          payload?: Json
          response_body?: string | null
          status_code?: number | null
          webhook_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "webhook_deliveries_webhook_id_fkey"
            columns: ["webhook_id"]
            isOneToOne: false
            referencedRelation: "webhooks"
            referencedColumns: ["id"]
          },
        ]
      }
      webhooks: {
        Row: {
          business_id: string
          consecutive_failures: number
          created_at: string
          created_by: string | null
          events: string[]
          id: string
          is_active: boolean
          last_triggered_at: string | null
          secret: string
          updated_at: string
          url: string
        }
        Insert: {
          business_id: string
          consecutive_failures?: number
          created_at?: string
          created_by?: string | null
          events?: string[]
          id?: string
          is_active?: boolean
          last_triggered_at?: string | null
          secret?: string
          updated_at?: string
          url: string
        }
        Update: {
          business_id?: string
          consecutive_failures?: number
          created_at?: string
          created_by?: string | null
          events?: string[]
          id?: string
          is_active?: boolean
          last_triggered_at?: string | null
          secret?: string
          updated_at?: string
          url?: string
        }
        Relationships: [
          {
            foreignKeyName: "webhooks_business_id_fkey"
            columns: ["business_id"]
            isOneToOne: false
            referencedRelation: "businesses"
            referencedColumns: ["id"]
          },
        ]
      }
      work_centres: {
        Row: {
          business_id: string
          capacity_hours_per_day: number
          centre_type: string
          code: string
          cost_rate_per_hour: number
          created_at: string
          description: string | null
          id: string
          is_active: boolean
          name: string
          notes: string | null
          updated_at: string
        }
        Insert: {
          business_id: string
          capacity_hours_per_day?: number
          centre_type?: string
          code: string
          cost_rate_per_hour?: number
          created_at?: string
          description?: string | null
          id?: string
          is_active?: boolean
          name: string
          notes?: string | null
          updated_at?: string
        }
        Update: {
          business_id?: string
          capacity_hours_per_day?: number
          centre_type?: string
          code?: string
          cost_rate_per_hour?: number
          created_at?: string
          description?: string | null
          id?: string
          is_active?: boolean
          name?: string
          notes?: string | null
          updated_at?: string
        }
        Relationships: [
          {
            foreignKeyName: "work_centres_business_id_fkey"
            columns: ["business_id"]
            isOneToOne: false
            referencedRelation: "businesses"
            referencedColumns: ["id"]
          },
        ]
      }
    }
    Views: {
      business_members: {
        Row: {
          branch_id: string | null
          business_id: string | null
          is_active: boolean | null
          role: Database["public"]["Enums"]["user_role"] | null
          user_id: string | null
        }
        Insert: {
          branch_id?: string | null
          business_id?: string | null
          is_active?: boolean | null
          role?: Database["public"]["Enums"]["user_role"] | null
          user_id?: string | null
        }
        Update: {
          branch_id?: string | null
          business_id?: string | null
          is_active?: boolean | null
          role?: Database["public"]["Enums"]["user_role"] | null
          user_id?: string | null
        }
        Relationships: []
      }
      projects: {
        Row: {
          boq_locked_at: string | null
          budget: number | null
          business_id: string | null
          client_id: string | null
          client_name: string | null
          contract_sum: number | null
          created_at: string | null
          created_by: string | null
          end_date: string | null
          id: string | null
          name: string | null
          retention_pct: number | null
          start_date: string | null
          status: string | null
          updated_at: string | null
        }
        Insert: {
          boq_locked_at?: string | null
          budget?: number | null
          business_id?: string | null
          client_id?: string | null
          client_name?: string | null
          contract_sum?: number | null
          created_at?: string | null
          created_by?: string | null
          end_date?: string | null
          id?: string | null
          name?: string | null
          retention_pct?: number | null
          start_date?: string | null
          status?: string | null
          updated_at?: string | null
        }
        Update: {
          boq_locked_at?: string | null
          budget?: number | null
          business_id?: string | null
          client_id?: string | null
          client_name?: string | null
          contract_sum?: number | null
          created_at?: string | null
          created_by?: string | null
          end_date?: string | null
          id?: string | null
          name?: string | null
          retention_pct?: number | null
          start_date?: string | null
          status?: string | null
          updated_at?: string | null
        }
        Relationships: []
      }
      v_active_invoice_payments: {
        Row: {
          amount: number | null
          bank_account_id: string | null
          business_id: string | null
          client_key: string | null
          created_at: string | null
          created_by: string | null
          currency: string | null
          exchange_rate: number | null
          exchange_rate_used: number | null
          functional_amount: number | null
          functional_currency: string | null
          id: string | null
          invoice_id: string | null
          journal_entry_id: string | null
          notes: string | null
          original_amount: number | null
          original_currency: string | null
          payment_date: string | null
          payment_method: Database["public"]["Enums"]["payment_method"] | null
          rate_date: string | null
          rate_is_stale: boolean | null
          reference: string | null
          reversal_journal_entry_id: string | null
          reversed_at: string | null
        }
        Insert: {
          amount?: number | null
          bank_account_id?: string | null
          business_id?: string | null
          client_key?: string | null
          created_at?: string | null
          created_by?: string | null
          currency?: string | null
          exchange_rate?: number | null
          exchange_rate_used?: number | null
          functional_amount?: number | null
          functional_currency?: string | null
          id?: string | null
          invoice_id?: string | null
          journal_entry_id?: string | null
          notes?: string | null
          original_amount?: number | null
          original_currency?: string | null
          payment_date?: string | null
          payment_method?: Database["public"]["Enums"]["payment_method"] | null
          rate_date?: string | null
          rate_is_stale?: boolean | null
          reference?: string | null
          reversal_journal_entry_id?: string | null
          reversed_at?: string | null
        }
        Update: {
          amount?: number | null
          bank_account_id?: string | null
          business_id?: string | null
          client_key?: string | null
          created_at?: string | null
          created_by?: string | null
          currency?: string | null
          exchange_rate?: number | null
          exchange_rate_used?: number | null
          functional_amount?: number | null
          functional_currency?: string | null
          id?: string | null
          invoice_id?: string | null
          journal_entry_id?: string | null
          notes?: string | null
          original_amount?: number | null
          original_currency?: string | null
          payment_date?: string | null
          payment_method?: Database["public"]["Enums"]["payment_method"] | null
          rate_date?: string | null
          rate_is_stale?: boolean | null
          reference?: string | null
          reversal_journal_entry_id?: string | null
          reversed_at?: string | null
        }
        Relationships: []
      }
      v_ai_anomalies: {
        Row: {
          amount: number | null
          branch_id: string | null
          business_id: string | null
          description: string | null
          occurred_on: string | null
          reference: string | null
          severity: string | null
          type: string | null
        }
        Relationships: []
      }
      v_ai_cash_accounts: {
        Row: {
          branch_id: string | null
          business_id: string | null
          code: string | null
          id: string | null
          name: string | null
          opening_balance: number | null
        }
        Insert: {
          branch_id?: string | null
          business_id?: string | null
          code?: string | null
          id?: string | null
          name?: string | null
          opening_balance?: number | null
        }
        Update: {
          branch_id?: string | null
          business_id?: string | null
          code?: string | null
          id?: string | null
          name?: string | null
          opening_balance?: number | null
        }
        Relationships: []
      }
      v_ai_cash_movements: {
        Row: {
          branch_id: string | null
          business_id: string | null
          entry_date: string | null
          entry_id: string | null
          month: string | null
          net_cash: number | null
        }
        Relationships: []
      }
      v_ai_customer_concentration: {
        Row: {
          branch_id: string | null
          business_id: string | null
          concentration_pct: number | null
          customer_count: number | null
          top_contact_id: string | null
          top_customer: string | null
          top_customer_revenue: number | null
          total_revenue: number | null
        }
        Relationships: []
      }
      v_ai_expense_docs: {
        Row: {
          amount_base: number | null
          amount_outstanding: number | null
          branch_id: string | null
          business_id: string | null
          contact_id: string | null
          due_date: string | null
          exchange_rate: number | null
          expense_date: string | null
          expense_id: string | null
          expense_number: string | null
          expense_type: string | null
          status: string | null
        }
        Insert: {
          amount_base?: number | null
          amount_outstanding?: number | null
          branch_id?: string | null
          business_id?: string | null
          contact_id?: string | null
          due_date?: string | null
          exchange_rate?: number | null
          expense_date?: string | null
          expense_id?: string | null
          expense_number?: string | null
          expense_type?: string | null
          status?: string | null
        }
        Update: {
          amount_base?: number | null
          amount_outstanding?: number | null
          branch_id?: string | null
          business_id?: string | null
          contact_id?: string | null
          due_date?: string | null
          exchange_rate?: number | null
          expense_date?: string | null
          expense_id?: string | null
          expense_number?: string | null
          expense_type?: string | null
          status?: string | null
        }
        Relationships: []
      }
      v_ai_kpis: {
        Row: {
          avg_days_to_pay: number | null
          branch_id: string | null
          business_id: string | null
          cash_balance: number | null
          expense_ratio_pct: number | null
          expenses_mtd: number | null
          net_profit_mtd: number | null
          open_invoice_count: number | null
          overdue_total: number | null
          payables_total: number | null
          period_end: string | null
          period_start: string | null
          profit_margin_pct: number | null
          receivables_total: number | null
          revenue_mtd: number | null
        }
        Relationships: []
      }
      v_ai_monthly_trend: {
        Row: {
          branch_id: string | null
          business_id: string | null
          cash_in: number | null
          cash_out: number | null
          cumulative_cash: number | null
          expenses: number | null
          month: string | null
          month_start: string | null
          net_cash: number | null
          profit: number | null
          revenue: number | null
        }
        Relationships: []
      }
      v_ai_overdue_invoices: {
        Row: {
          amount_outstanding: number | null
          branch_id: string | null
          business_id: string | null
          contact_id: string | null
          customer: string | null
          days_overdue: number | null
          due_date: string | null
          invoice_id: string | null
          invoice_number: string | null
          issue_date: string | null
        }
        Relationships: []
      }
      v_ai_revenue_invoices: {
        Row: {
          amount_base: number | null
          amount_outstanding: number | null
          branch_id: string | null
          business_id: string | null
          contact_id: string | null
          due_date: string | null
          invoice_id: string | null
          invoice_number: string | null
          issue_date: string | null
          status: string | null
        }
        Insert: {
          amount_base?: number | null
          amount_outstanding?: number | null
          branch_id?: string | null
          business_id?: string | null
          contact_id?: string | null
          due_date?: string | null
          invoice_id?: string | null
          invoice_number?: string | null
          issue_date?: string | null
          status?: string | null
        }
        Update: {
          amount_base?: number | null
          amount_outstanding?: number | null
          branch_id?: string | null
          business_id?: string | null
          contact_id?: string | null
          due_date?: string | null
          invoice_id?: string | null
          invoice_number?: string | null
          issue_date?: string | null
          status?: string | null
        }
        Relationships: []
      }
      v_ai_top_customers: {
        Row: {
          branch_id: string | null
          business_id: string | null
          contact_id: string | null
          customer: string | null
          invoice_count: number | null
          last_invoice_date: string | null
          outstanding: number | null
          revenue: number | null
          share_pct: number | null
        }
        Relationships: []
      }
      v_ai_top_expenses: {
        Row: {
          account_code: string | null
          amount: number | null
          branch_id: string | null
          business_id: string | null
          category: string | null
          document_count: number | null
          month: string | null
        }
        Relationships: []
      }
      v_ai_upcoming_payables: {
        Row: {
          amount: number | null
          branch_id: string | null
          business_id: string | null
          counterparty: string | null
          due_date: string | null
          label: string | null
          source: string | null
        }
        Relationships: []
      }
      v_ai_upcoming_receivables: {
        Row: {
          amount_outstanding: number | null
          branch_id: string | null
          bucket: string | null
          business_id: string | null
          customer: string | null
          days_until_due: number | null
          due_date: string | null
          invoice_id: string | null
          invoice_number: string | null
        }
        Relationships: []
      }
      v_ar_ageing: {
        Row: {
          ageing_bucket: string | null
          amount_due: number | null
          amount_paid: number | null
          business_id: string | null
          contact_id: string | null
          contact_name: string | null
          currency: string | null
          days_overdue: number | null
          due_date: string | null
          invoice_id: string | null
          invoice_number: string | null
          issue_date: string | null
          total_amount: number | null
        }
        Relationships: []
      }
      v_asset_register: {
        Row: {
          accumulated_depreciation: number | null
          acquisition_cost: number | null
          acquisition_date: string | null
          asset_number: string | null
          branch: string | null
          business_id: string | null
          category: string | null
          department: string | null
          depreciable_amount: number | null
          depreciation_method: Database["public"]["Enums"]["depreciation_method"] | null
          last_depreciation_date: string | null
          name: string | null
          net_book_value: number | null
          residual_value: number | null
          status: Database["public"]["Enums"]["asset_status"] | null
        }
        Relationships: []
      }
      v_cash_flow: {
        Row: {
          business_id: string | null
          financing: number | null
          investing: number | null
          net_change: number | null
          operating: number | null
          period: string | null
        }
        Relationships: []
      }
      v_inventory_balance_ledger_drift: {
        Row: {
          balance_updated_at: string | null
          business_id: string | null
          difference: number | null
          last_ledger_movement_at: string | null
          ledger_quantity: number | null
          location_id: string | null
          movement_count: number | null
          product_id: string | null
          quantity_on_hand: number | null
        }
        Relationships: []
      }
      v_inventory_ledger_variance: {
        Row: {
          business_id: string | null
          business_name: string | null
          inventory_ledger_balance: number | null
          status: string | null
          stock_on_hand_value: number | null
          variance: number | null
        }
        Relationships: []
      }
      v_partner_client_activity: {
        Row: {
          business_id: string | null
          business_name: string | null
          event_at: string | null
          event_id: string | null
          event_type: string | null
          partner_id: string | null
          status: string | null
          title: string | null
        }
        Relationships: []
      }
      v_partner_client_usage: {
        Row: {
          business_id: string | null
          business_name: string | null
          invoice_count: number | null
          is_active: boolean | null
          journal_entry_count: number | null
          last_activity_at: string | null
          monthly_transaction_count: number | null
          notes: string | null
          onboarded_at: string | null
          partner_id: string | null
          pay_run_count: number | null
          plan_expires_at: string | null
          plan_tier: string | null
          status: string | null
          total_activity_count: number | null
          user_count: number | null
        }
        Relationships: []
      }
      v_partner_peer_businesses: {
        Row: {
          brand_color: string | null
          id: string | null
          logo_url: string | null
          name: string | null
          trading_name: string | null
        }
        Relationships: []
      }
      v_reorder_alerts: {
        Row: {
          average_cost: number | null
          business_id: string | null
          estimated_reorder_cost: number | null
          location_name: string | null
          product_id: string | null
          product_name: string | null
          quantity_available: number | null
          quantity_on_hand: number | null
          quantity_reserved: number | null
          reorder_level: number | null
          reorder_quantity: number | null
          sku: string | null
        }
        Relationships: []
      }
      v_trial_balance: {
        Row: {
          account_subtype: Database["public"]["Enums"]["account_subtype"] | null
          account_type: Database["public"]["Enums"]["account_type"] | null
          balance: number | null
          business_id: string | null
          code: string | null
          name: string | null
          normal_balance: string | null
          total_credits: number | null
          total_debits: number | null
        }
        Relationships: []
      }
    }
    Functions: {
      _anon_sweep_allowlist: {
        Args: Record<PropertyKey, never>
        Returns: string[]
      }
      _anon_sweep_extra_allowlist: {
        Args: Record<PropertyKey, never>
        Returns: string[]
      }
      _approval_business_entitled: {
        Args: { p_business_id: string }
        Returns: boolean
      }
      _approval_document_snapshot: {
        Args: { p_document_type: string; p_document_id: string; p_business_id: string }
        Returns: Json
      }
      _audit_request_ip: {
        Args: Record<PropertyKey, never>
        Returns: string
      }
      _construction_change_orders_entitled: {
        Args: { p_business_id: string }
        Returns: boolean
      }
      _construction_quality_hse_entitled: {
        Args: { p_business_id: string }
        Returns: boolean
      }
      _hc_appt_slot_range: {
        Args: { p_date: string; p_start: string; p_end: string | null }
        Returns: unknown
      }
      _hc_invoice_branch_read_allowed: {
        Args: { p_business_id: string; p_visit_id: string | null; p_branch_id: string }
        Returns: boolean
      }
      _hc_invoice_branch_write_allowed: {
        Args: { p_business_id: string; p_visit_id: string | null; p_branch_id: string | null }
        Returns: boolean
      }
      _hc_invoice_id_read_allowed: {
        Args: { p_invoice_id: string }
        Returns: boolean
      }
      _hc_invoice_id_write_allowed: {
        Args: { p_invoice_id: string }
        Returns: boolean
      }
      _hc_reconcile_visit_diagnostics: {
        Args: { p_business_id: string; p_visit_id: string }
        Returns: Json
      }
      _hc_record_inventory_journal_movement_request: {
        Args: { p_payload: Json | null; p_healthcare_batch_id?: string | null; p_expected_batch_delta?: number | null }
        Returns: Json
      }
      _hc_reserve_document_counter: {
        Args: { p_business_id: string; p_counter_name: string; p_scope_key: string; p_period_key: string; p_existing_max: number | null }
        Returns: number
      }
      _healthcare_service_classification_reviewer: {
        Args: { p_business_id: string }
        Returns: boolean
      }
      _ledgr_account_by_code: {
        Args: { p_business_id: string; p_code: string }
        Returns: string
      }
      _ledgr_apply_stock_movement_delta: {
        Args: { p_business_id: string; p_product_id: string; p_location_id: string; p_quantity: number | null; p_unit_cost: number | null; p_moved_at: string }
        Returns: undefined
      }
      _ledgr_approval_ttl_minutes: {
        Args: { p_requested: number | null }
        Returns: number
      }
      _ledgr_assert_account: {
        Args: { p_account_id: string | null; p_business_id: string; p_role: string }
        Returns: string
      }
      _ledgr_assert_generic_manufacturing_bom: {
        Args: { p_business_id: string | null; p_bom_id: string | null }
        Returns: undefined
      }
      _ledgr_assert_generic_manufacturing_product: {
        Args: { p_business_id: string | null; p_product_id: string | null }
        Returns: undefined
      }
      _ledgr_assert_period_open: {
        Args: { p_business: string | null; p_date: string | null; p_what: string }
        Returns: undefined
      }
      _ledgr_assert_pos_price_authority: {
        Args: { p_business_id: string; p_invoice: Json | null; p_lines: Json; p_tokens: string[] }
        Returns: undefined
      }
      _ledgr_assert_pos_sale_amounts: {
        Args: { p_business_id: string; p_invoice: Json | null; p_lines: Json }
        Returns: undefined
      }
      _ledgr_assert_usage_limit: {
        Args: { p_business_id: string }
        Returns: undefined
      }
      _ledgr_audit_append: {
        Args: { p_business_id: string; p_user_id: string; p_user_email: string; p_event_type: string; p_resource_type: string; p_resource_id: string; p_resource_ref: string; p_old_values: Json; p_new_values: Json; p_notes: string | null; p_ip: string; p_occurred_at: string }
        Returns: string
      }
      _ledgr_audit_export_digest: {
        Args: { p_input: string | null }
        Returns: string
      }
      _ledgr_audit_export_matching: {
        Args: { p_business_id: string; p_from_date: string | null; p_to_date: string | null; p_user_id: string | null; p_resource_type: string | null; p_event_type: string | null; p_search: string | null; p_after_id: number | null; p_up_to_id: number | null; p_limit: number }
        Returns: Database["public"]["Tables"]["audit_log"]["Row"][]
        SetofOptions: {
          from: "*"
          to: "audit_log"
          isOneToOne: false
          isSetofReturn: true
        }
      }
      _ledgr_audit_export_row_line: {
        Args: { p_id: number | null; p_occurred_at: string | null; p_event_type: string | null; p_resource_type: string | null; p_resource_id: string | null; p_user_id: string | null; p_entry_hash: string | null }
        Returns: string
      }
      _ledgr_closed_period: {
        Args: { p_business: string; p_date: string }
        Returns: Database["public"]["Tables"]["accounting_periods"]["Row"]
        SetofOptions: {
          from: "*"
          to: "accounting_periods"
          isOneToOne: true
          isSetofReturn: false
        }
      }
      _ledgr_complete_pos_sale: {
        Args: { p_business_id: string | null; p_invoice_id: string }
        Returns: Json
      }
      _ledgr_construction_actor: {
        Args: { p_business: string | null; p_capability: string }
        Returns: string
      }
      _ledgr_construction_assert_bill_not_inventoried: {
        Args: { p_business: string; p_expense: string }
        Returns: undefined
      }
      _ledgr_construction_base_uom: {
        Args: { p_business: string; p_product: string }
        Returns: string
      }
      _ledgr_construction_bill: {
        Args: { p_business: string; p_expense: string }
        Returns: Database["public"]["Tables"]["expenses"]["Row"]
        SetofOptions: {
          from: "*"
          to: "expenses"
          isOneToOne: true
          isSetofReturn: false
        }
      }
      _ledgr_construction_billing_contact: {
        Args: { p_business_id: string; p_client_name: string }
        Returns: string
      }
      _ledgr_construction_capability: {
        Args: { p_business: string | null; p_user: string | null; p_capability: string }
        Returns: boolean
      }
      _ledgr_construction_date: {
        Args: { p_value: string | null; p_label: string }
        Returns: string
      }
      _ledgr_construction_normalize_reference: {
        Args: { p_text: string | null }
        Returns: string
      }
      _ledgr_construction_reason_present: {
        Args: { p_reason: string | null }
        Returns: boolean
      }
      _ledgr_construction_rfi_actor: {
        Args: { p_business_id: string }
        Returns: string
      }
      _ledgr_construction_site: {
        Args: { p_business: string; p_site: string | null }
        Returns: Database["public"]["Tables"]["construction_procurement_sites"]["Row"]
        SetofOptions: {
          from: "*"
          to: "construction_procurement_sites"
          isOneToOne: true
          isSetofReturn: false
        }
      }
      _ledgr_construction_text: {
        Args: { p_value: string | null; p_label: string }
        Returns: string
      }
      _ledgr_construction_to_base: {
        Args: { p_business: string; p_product: string; p_uom: string | null; p_quantity: number | null; p_label: string }
        Returns: number
      }
      _ledgr_construction_uuid: {
        Args: { p_value: string | null; p_label: string }
        Returns: string
      }
      _ledgr_consume_pos_approval: {
        Args: { p_token: string; p_business_id: string; p_action: string; p_document_id: string }
        Returns: string
      }
      _ledgr_consume_price_override: {
        Args: { p_business_id: string; p_tokens: string[] | null; p_kind: string; p_product_id: string; p_unit_price: number; p_percent: number }
        Returns: boolean
      }
      _ledgr_correction_preflight: {
        Args: { p_business_id: string; p_document_id: string; p_action: string; p_approval_token: string | null }
        Returns: { doc_status: string; doc_currency: string; doc_original_amount: number; doc_total_amount: number; doc_exchange_rate: number; doc_branch_id: string; doc_department_id: string; doc_invoice_number: string; approval_id: string }[]
      }
      _ledgr_create_business_with_owner_core: {
        Args: { p_name: string | null; p_trading_name: string; p_registration_number: string; p_tpin: string; p_vat_number: string; p_vat_registered: boolean | null; p_base_currency: string | null; p_financial_year_start: string | null; p_timezone: string | null; p_address_line1: string; p_city: string; p_country: string; p_phone: string; p_email: string; p_brand_color: string; p_invoice_prefix: string | null; p_expense_prefix: string | null; p_payroll_prefix: string | null }
        Returns: string
      }
      _ledgr_invoice_needs_approval: {
        Args: { p_business: string; p_submitter: string | null; p_total: number | null }
        Returns: boolean
      }
      _ledgr_invoice_void_journals: {
        Args: { p_business_id: string; p_invoice_id: string }
        Returns: { sale_entry_id: string; receipt_entry_id: string; cogs_entry_id: string; sale_candidates: number; receipt_candidates: number; cogs_candidates: number; journal_refusal: string }[]
      }
      _ledgr_is_pos_supervisor: {
        Args: { p_business_id: string; p_user: string }
        Returns: boolean
      }
      _ledgr_member_role: {
        Args: { p_business: string; p_user: string }
        Returns: string
      }
      _ledgr_period_is_open: {
        Args: { p_business: string; p_date: string }
        Returns: boolean
      }
      _ledgr_pos_actor_name: {
        Args: { p_uid: string }
        Returns: string
      }
      _ledgr_pos_audit_entry: {
        Args: { p_business_id: string; p_event_type: string | null; p_resource_id: string | null; p_resource_ref: string; p_new_values: Json; p_notes: string | null }
        Returns: undefined
      }
      _ledgr_pos_discount_cap: {
        Args: { p_business_id: string; p_user: string }
        Returns: number
      }
      _ledgr_pos_payload_hash: {
        Args: { p_payload: Json }
        Returns: string
      }
      _ledgr_pos_stock_location: {
        Args: { p_business_id: string; p_branch_id: string | null }
        Returns: string
      }
      _ledgr_pos_tender_account: {
        Args: { p_business_id: string | null; p_method: string | null; p_explicit?: string | null }
        Returns: string
      }
      _ledgr_post_cogs:
        | {
            Args: { p_business_id: string; p_invoice_id: string; p_invoice_number: string; p_issue_date: string; p_branch_id: string; p_department_id: string; p_cost_lines: Json }
            Returns: string
          }
        | {
            Args: { p_business_id: string; p_invoice_id: string; p_invoice_number: string; p_issue_date: string; p_branch_id: string; p_department_id: string; p_cost_lines: Json | null; p_posting_key: string }
            Returns: string
          }
      _ledgr_post_entry:
        | {
            Args: { p_business_id: string; p_entry_number: string; p_entry_date: string; p_description: string; p_source_type: string; p_source_id: string; p_currency: string; p_exchange_rate: number; p_branch_id: string; p_department_id: string; p_lines: Json }
            Returns: string
          }
        | {
            Args: { p_business_id: string; p_entry_number: string; p_entry_date: string; p_description: string | null; p_source_type: string; p_source_id: string | null; p_currency: string; p_exchange_rate: number; p_branch_id: string; p_department_id: string; p_lines: Json | null; p_posting_key: string | null }
            Returns: string
          }
      _ledgr_post_entry_keyed: {
        Args: { p_business_id: string; p_posting_key: string; p_entry_date: string; p_description: string; p_source_type: string; p_source_id: string; p_currency: string; p_exchange_rate: number; p_branch_id: string; p_department_id: string; p_lines: Json }
        Returns: string
      }
      _ledgr_project_next_status: {
        Args: { p_status: string }
        Returns: string
      }
      _ledgr_project_valuation_actor: {
        Args: { p_business_id: string | null; p_required_capabilities?: string[] | null }
        Returns: string
      }
      _ledgr_project_valuation_payload: {
        Args: { p_valuation_id: string }
        Returns: Json
      }
      _ledgr_rebuild_project_valuation_lines: {
        Args: { p_project_id: string; p_valuation_id: string; p_valuation_number: number; p_lines: Json; p_notes: string | null }
        Returns: { gross_amount: number; previous_cumulative: number }[]
      }
      _ledgr_reserve_pos_document_number: {
        Args: { p_business_id: string; p_kind: string }
        Returns: string
      }
      _ledgr_resolve_construction_client: {
        Args: { p_project_id: string }
        Returns: string
      }
      _ledgr_resolve_sale_contact: {
        Args: { p_business_id: string; p_contact_id: string | null; p_customer: Json | null }
        Returns: string
      }
      _ledgr_resolve_settlement_account: {
        Args: { p_business_id: string; p_payment: Json | null }
        Returns: string
      }
      _ledgr_revoke_invoice_approval: {
        Args: { p_invoice: string; p_reason: string }
        Returns: undefined
      }
      _ledgr_seed_default_asset_categories: {
        Args: { p_business_id: string | null }
        Returns: number
      }
      _ledgr_seed_default_inventory_location: {
        Args: { p_business_id: string | null }
        Returns: number
      }
      _ledgr_seed_default_paye_bands: {
        Args: { p_business_id: string | null }
        Returns: number
      }
      _ledgr_seed_default_tax_configurations: {
        Args: { p_business_id: string | null }
        Returns: number
      }
      _ledgr_seed_new_business_core: {
        Args: { p_biz: Json | null }
        Returns: undefined
      }
      _ledgr_stock_location: {
        Args: { p_business_id: string; p_branch_id: string | null }
        Returns: string
      }
      _ledgr_try_uuid: {
        Args: { p: string }
        Returns: string
      }
      _manufacturing_bom_member: {
        Args: { p_business_id: string }
        Returns: boolean
      }
      _manufacturing_bom_writer: {
        Args: { p_business_id: string }
        Returns: boolean
      }
      _mfg_assert_enterprise_plan: {
        Args: { p_business_id: string }
        Returns: undefined
      }
      _mfg_dashboard_authorized: {
        Args: { p_business_id: string }
        Returns: boolean
      }
      _mfg_execution_explode_order: {
        Args: { p_work_order_id: string; p_max_depth?: number | null }
        Returns: undefined
      }
      _mfg_wo_actor: {
        Args: { p_business_id: string }
        Returns: string
      }
      _mfg_wo_backflush: {
        Args: { p_work_order_id: string; p_run_id: string | null; p_output_qty: number; p_batch_label: string; p_date: string; p_actor: string }
        Returns: number
      }
      _mfg_wo_location: {
        Args: { p_business_id: string; p_location_type: string }
        Returns: string
      }
      _mfg_wo_movement:
        | {
            Args: { p_business_id: string; p_product_id: string; p_location_id: string; p_movement_type: string; p_movement_date: string; p_quantity: number | null; p_unit_cost: number | null; p_source_id: string; p_reference: string | null; p_notes: string | null; p_actor: string }
            Returns: string
          }
        | {
            Args: { p_business_id: string; p_product_id: string; p_location_id: string; p_movement_type: string; p_movement_date: string; p_quantity: number | null; p_unit_cost: number | null; p_source_id: string; p_reference: string | null; p_notes: string | null; p_actor: string; p_source_type: string }
            Returns: string
          }
      _mfg_wo_next_number: {
        Args: { p_business_id: string }
        Returns: string
      }
      _mfg_wo_post_entry: {
        Args: { p_business_id: string; p_posting_key: string; p_entry_date: string; p_description: string | null; p_source_id: string; p_branch_id: string; p_debit_account_id: string; p_credit_account_id: string; p_amount: number | null; p_debit_note: string | null; p_credit_note: string | null }
        Returns: string
      }
      _mfg_wo_stock_account: {
        Args: { p_business_id: string; p_code: string; p_fallback_code: string | null; p_role: string }
        Returns: string
      }
      _mfg_wo_wip_account: {
        Args: { p_business_id: string }
        Returns: string
      }
      _mfg_wo_writer: {
        Args: { p_business_id: string; p_action: string }
        Returns: string
      }
      _partner_peer_business_projection: {
        Args: Record<PropertyKey, never>
        Returns: { id: string; name: string; trading_name: string; logo_url: string; brand_color: string }[]
      }
      _record_inventory_journal_movement_v1: {
        Args: { p_payload: Json | null }
        Returns: Json
      }
      _redact_audit_pii: {
        Args: { p_data: Json | null }
        Returns: Json
      }
      _redact_healthcare_audit_phi: {
        Args: { p_data: Json | null }
        Returns: Json
      }
      accept_invitation: {
        Args: { p_token: string }
        Returns: Json
      }
      accept_invitation_membership: {
        Args: { p_invitation_id: string; p_recipient_id: string | null; p_expected_invitation: Json | null }
        Returns: Json
      }
      accrue_leave: {
        Args: { p_business_id: string; p_year: number; p_month: number }
        Returns: Json
      }
      act_on_approval: {
        Args: { p_request_id: string; p_action: string; p_comments?: string | null }
        Returns: Json
      }
      add_partner_admin: {
        Args: { p_partner_id: string; p_user_email_or_id: string; p_role?: string | null }
        Returns: undefined
      }
      adjust_medication_batch_stock: {
        Args: { p_business_id: string | null; p_batch_id: string | null; p_delta_quantity: number | null; p_reason: string | null; p_movement_date: string | null; p_client_key: string | null }
        Returns: Json
      }
      admit_patient_to_bed: {
        Args: { p_business_id: string | null; p_visit_id: string | null; p_patient_id: string | null; p_bed_id: string | null; p_admitting_doctor_id: string | null; p_attending_doctor_id: string | null; p_admission_reason: string | null; p_expected_discharge_date?: string | null; p_admitted_at?: string | null }
        Returns: Json
      }
      advance_healthcare_visit_stage: {
        Args: { p_business_id: string | null; p_visit_id: string | null; p_stage: string | null }
        Returns: Json
      }
      ai_context:
        | {
            Args: { p_business_id: string | null; p_branch_id: string | null }
            Returns: Json
          }
        | {
            Args: { p_business_id: string }
            Returns: Json
          }
      apply_healthcare_service_classification_review: {
        Args: { p_review_id: string | null }
        Returns: Json
      }
      apply_subscription_payment: {
        Args: { p_tx_ref: string; p_status: string; p_gateway_reference: string | null; p_raw_response: Json | null }
        Returns: Database["public"]["Tables"]["subscription_payments"]["Row"]
        SetofOptions: {
          from: "*"
          to: "subscription_payments"
          isOneToOne: true
          isSetofReturn: false
        }
      }
      approve_construction_receipt_posting_policy: {
        Args: { p_business_id: string; p_enable: boolean | null; p_reason: string | null; p_evidence: string | null }
        Returns: Json
      }
      approve_healthcare_service_classification_review: {
        Args: { p_review_id: string | null; p_approval_reference: string | null }
        Returns: Json
      }
      approve_invoice: {
        Args: { p_invoice_id: string; p_note?: string | null }
        Returns: Json
      }
      approve_leave_request: {
        Args: { p_request_id: string; p_approved: boolean | null }
        Returns: Json
      }
      assign_financial_journal_cost_centre: {
        Args: { p_entry_id: string | null; p_branch_id?: string | null; p_department_id?: string | null }
        Returns: string
      }
      audit_chain_hash: {
        Args: { p_prev_hash: string | null; p_business_id: string | null; p_user_id: string | null; p_occurred_at: string | null; p_event_type: string | null; p_resource_type: string | null; p_resource_id: string | null; p_resource_ref: string | null; p_old_values: Json | null; p_new_values: Json | null; p_notes: string | null }
        Returns: string
      }
      authorize_construction_purchase_order: {
        Args: { p_po_id: string | null }
        Returns: Json
      }
      authorize_pos_approval: {
        Args: { p_token: string }
        Returns: Json
      }
      authorize_pos_price_override: {
        Args: { p_token: string }
        Returns: Json
      }
      backfill_and_recalculate_inventory: {
        Args: { p_business_id?: string | null }
        Returns: { out_business_id: string; sales_backfilled: number; purchases_backfilled: number; adjustments_inserted: number; balances_updated: number }[]
      }
      bulk_upsert_boq_lines: {
        Args: { p_project_id: string; p_lines: Json }
        Returns: Database["public"]["Tables"]["project_boq_lines"]["Row"][]
        SetofOptions: {
          from: "*"
          to: "project_boq_lines"
          isOneToOne: false
          isSetofReturn: true
        }
      }
      business_partner_id: {
        Args: { bid: string }
        Returns: string
      }
      calculate_pay_run: {
        Args: { p_business_id: string; p_period_start: string | null; p_period_end: string | null; p_pay_date: string | null }
        Returns: Json
      }
      can_access_ai_financial_summaries: {
        Args: { p_business_id: string }
        Returns: boolean
      }
      can_access_branch: {
        Args: { p_business_id: string; p_branch_id: string }
        Returns: boolean
      }
      can_access_healthcare_branch: {
        Args: { p_business_id: string | null; p_branch_id: string | null }
        Returns: boolean
      }
      can_access_healthcare_station: {
        Args: { p_business_id: string | null; p_station: string }
        Returns: boolean
      }
      can_access_location: {
        Args: { p_business_id: string; p_location_id: string | null }
        Returns: boolean
      }
      can_access_partner_client: {
        Args: { p_uid: string; p_partner_id: string; p_business_id: string }
        Returns: boolean
      }
      can_access_payroll_employee: {
        Args: { p_business_id: string; p_employee_id: string }
        Returns: boolean
      }
      can_access_payroll_legacy_run: {
        Args: { p_business_id: string; p_payroll_run_id: string }
        Returns: boolean
      }
      can_access_payroll_line: {
        Args: { p_business_id: string; p_pay_run_line_id: string }
        Returns: boolean
      }
      can_access_payroll_run: {
        Args: { p_business_id: string; p_pay_run_id: string }
        Returns: boolean
      }
      can_admin_business_data: {
        Args: { p_business_id: string }
        Returns: boolean
      }
      can_approve_step: {
        Args: { p_request_id: string; p_user_id: string | null }
        Returns: boolean
      }
      can_current_user_access_partner_client: {
        Args: { p_partner_id: string; p_business_id: string }
        Returns: boolean
      }
      can_manage_healthcare_catalogue: {
        Args: { p_business_id: string | null; p_delete?: boolean }
        Returns: boolean
      }
      can_manage_partner_assignment: {
        Args: { p_uid: string; p_partner_id: string; p_business_id: string }
        Returns: boolean
      }
      can_operate_pos: {
        Args: { p_business_id: string }
        Returns: boolean
      }
      can_read_audit: {
        Args: { p_business_id: string }
        Returns: boolean
      }
      can_read_budget_data: {
        Args: { p_business_id: string }
        Returns: boolean
      }
      can_read_business_data: {
        Args: { p_business_id: string }
        Returns: boolean
      }
      can_read_clinical_notes: {
        Args: { p_business_id: string | null }
        Returns: boolean
      }
      can_read_financial_data: {
        Args: { p_business_id: string | null }
        Returns: boolean
      }
      can_read_partner_client: {
        Args: { pid: string; bid: string }
        Returns: boolean
      }
      can_read_partner_peer_business: {
        Args: { bid: string }
        Returns: boolean
      }
      can_run_ai_anomaly_scan: {
        Args: { p_business_id: string }
        Returns: boolean
      }
      can_view_payroll: {
        Args: { p_business_id: string }
        Returns: boolean
      }
      can_write_business_data: {
        Args: { p_business_id: string }
        Returns: boolean
      }
      can_write_clinical_notes: {
        Args: { p_business_id: string | null }
        Returns: boolean
      }
      can_write_contacts_data: {
        Args: { p_business_id: string }
        Returns: boolean
      }
      can_write_expense_data: {
        Args: { p_business_id: string }
        Returns: boolean
      }
      can_write_financial_data: {
        Args: { p_business_id: string | null }
        Returns: boolean
      }
      can_write_payroll: {
        Args: { p_business_id: string }
        Returns: boolean
      }
      can_write_sales_data: {
        Args: { p_business_id: string }
        Returns: boolean
      }
      can_write_sales_invoice_data: {
        Args: { p_business_id: string | null }
        Returns: boolean
      }
      cancel_construction_purchase_order: {
        Args: { p_po_id: string | null; p_reason: string | null }
        Returns: Json
      }
      cancel_payment_certificate: {
        Args: { p_certificate_id: string }
        Returns: string
      }
      check_in_appointment: {
        Args: { p_business_id: string | null; p_appointment_id: string | null; p_branch_id?: string | null; p_meeting_url?: string | null }
        Returns: Json
      }
      clear_grni_on_supplier_bill: {
        Args: { p_expense_id: string; p_cleared_by?: string | null }
        Returns: Json
      }
      clear_partner_admins: {
        Args: { p_partner_id: string }
        Returns: number
      }
      close_accounting_period: {
        Args: { p_period_id: string; p_reason?: string | null }
        Returns: Json
      }
      close_pos_shift_command: {
        Args: { p_payload: Json | null }
        Returns: Json
      }
      collect_lab_specimen: {
        Args: { p_business_id: string | null; p_lab_order_id: string | null; p_specimen_type: string; p_notes?: string | null; p_specimen_barcode?: string | null }
        Returns: Json
      }
      complete_clinical_procedure_order: {
        Args: { p_business_id: string | null; p_procedure_id: string | null; p_performed_by?: string | null }
        Returns: Json
      }
      complete_production_run: {
        Args: { p_business_id: string; p_run_id: string; p_quantity_produced: number | null; p_quantity_scrapped: number | null; p_scrap_reason: string | null; p_output_location_id: string | null }
        Returns: Json
      }
      complete_radiology_order: {
        Args: { p_business_id: string | null; p_order_id: string | null }
        Returns: Json
      }
      confirm_stock_transfer_receipt_atomically: {
        Args: { p_transfer_id: string; p_received_by: string | null; p_lines: Json | null }
        Returns: Database["public"]["Tables"]["stock_transfers"]["Row"]
        SetofOptions: {
          from: "*"
          to: "stock_transfers"
          isOneToOne: true
          isSetofReturn: false
        }
      }
      construction_procurement_capabilities_for: {
        Args: { p_business_id: string }
        Returns: string[]
      }
      construction_procurement_open_items: {
        Args: { p_business_id: string | null }
        Returns: Json
      }
      construction_project_material_cost: {
        Args: { p_business_id: string | null }
        Returns: { project_ref: string; issue_count: number; quantity_base: number; material_cost: number; currency: string; first_issue_date: string; last_issue_date: string }[]
      }
      construction_supplier_reference_visible: {
        Args: { p_business_id: string; p_expense_id: string }
        Returns: boolean
      }
      consume_api_rate_limit: {
        Args: { p_bucket: string | null; p_limit: number; p_window_start: string }
        Returns: boolean
      }
      convert_mrp_recommendation: {
        Args: { p_recommendation_id: string }
        Returns: string
      }
      create_api_journal_entry: {
        Args: { p_business_id: string; p_entry: Json | null; p_lines: Json }
        Returns: Json
      }
      create_bank_reconciliation_matches: {
        Args: { p_business_id: string; p_statement_id: string; p_matches: Json }
        Returns: number
      }
      create_boq_line: {
        Args: { p_project_id: string; p_line_number: string | null; p_description: string | null; p_quantity: number | null; p_unit: string | null; p_rate: number | null; p_sort_order: number | null }
        Returns: Database["public"]["Tables"]["project_boq_lines"]["Row"]
        SetofOptions: {
          from: "*"
          to: "project_boq_lines"
          isOneToOne: true
          isSetofReturn: false
        }
      }
      create_business_with_owner: {
        Args: { p_name: string; p_trading_name: string; p_registration_number: string; p_tpin: string; p_vat_number: string; p_vat_registered: boolean; p_base_currency: string; p_financial_year_start: string; p_timezone: string; p_address_line1: string; p_city: string; p_country: string; p_phone: string; p_email: string; p_brand_color: string; p_invoice_prefix: string; p_expense_prefix: string; p_payroll_prefix: string; p_organisation_type?: string | null; p_operating_models?: string[] | null }
        Returns: string
      }
      create_certificate_from_valuation: {
        Args: { p_valuation_id: string | null; p_retention_percentage?: number | null; p_advance_recovery?: number | null; p_penalty_deductions?: number | null; p_other_deductions?: number | null }
        Returns: string
      }
      create_claim_for_visit: {
        Args: { p_business_id: string | null; p_visit_id: string | null; p_patient_id: string | null; p_provider_id: string | null; p_invoice_id?: string | null; p_copay_invoice_id?: string | null; p_claim_number?: string | null; p_policy_number?: string | null; p_member_id?: string | null; p_pre_auth_code?: string | null; p_total_bill_amount?: number | null; p_patient_copay_amount?: number | null; p_insurer_claim_amount?: number | null; p_items?: Json | null }
        Returns: Json
      }
      create_clinical_procedure_order: {
        Args: { p_business_id: string | null; p_visit_id: string | null; p_patient_id: string | null; p_doctor_id: string | null; p_procedure_name: string | null; p_procedure_code?: string | null; p_category?: string | null; p_unit_price?: number | null; p_notes?: string | null }
        Returns: Json
      }
      create_construction_purchase_order: {
        Args: { p_payload: Json | null; p_client_key: string | null }
        Returns: Json
      }
      create_construction_rfi: {
        Args: { p_business_id: string; p_project_id: string; p_site_id: string | null; p_rfi_number: string | null; p_title: string | null; p_question: string | null; p_priority?: string | null; p_due_date?: string | null; p_evidence?: string | null; p_proposed_solution?: string | null; p_boq_item_id?: string | null; p_subcontract_id?: string | null; p_drawing_reference?: string | null }
        Returns: Database["public"]["Tables"]["construction_rfis"]["Row"]
        SetofOptions: {
          from: "*"
          to: "construction_rfis"
          isOneToOne: true
          isSetofReturn: false
        }
      }
      create_healthcare_visit: {
        Args: { p_business_id: string | null; p_patient_id: string | null; p_branch_id: string | null; p_visit_type?: string | null; p_visit_date?: string | null; p_acuity_level?: string | null; p_attending_doctor_id?: string | null; p_meeting_url?: string | null }
        Returns: Json
      }
      create_insurance_visit_billing: {
        Args: { p_business_id: string | null; p_visit_id: string | null; p_insurer_invoice: Json | null; p_insurer_lines: Json | null; p_copay_invoice?: Json | null; p_copay_lines?: Json | null; p_claim?: Json | null; p_finalize_insurer?: boolean | null }
        Returns: Json
      }
      create_invoice_with_lines: {
        Args: { p_invoice: Json | null; p_lines: Json | null; p_client_key?: string | null }
        Returns: Json
      }
      create_project: {
        Args: { p_business_id: string; p_name: string | null; p_client_name: string | null; p_contract_sum: number | null; p_retention_pct: number | null; p_budget: number | null; p_start_date: string; p_end_date: string; p_client_id?: string | null }
        Returns: Database["public"]["Tables"]["construction_projects"]["Row"]
        SetofOptions: {
          from: "*"
          to: "construction_projects"
          isOneToOne: true
          isSetofReturn: false
        }
      }
      create_project_purchase_order: {
        Args: { p_payload: Json; p_client_key: string; p_project_id: string }
        Returns: Json
      }
      create_radiology_order: {
        Args: { p_business_id: string | null; p_visit_id: string | null; p_patient_id: string | null; p_doctor_id: string | null; p_items: Json | null; p_clinical_indication?: string | null; p_urgency?: string | null }
        Returns: Json
      }
      create_valuation: {
        Args: { p_project_id: string; p_valuation_date: string | null; p_period_start: string | null; p_period_end: string | null; p_lines: Json; p_notes?: string | null }
        Returns: Json
      }
      create_visit_invoice: {
        Args: { p_business_id: string | null; p_visit_id: string | null; p_invoice: Json | null; p_lines: Json | null; p_is_copay?: boolean | null; p_client_key?: string | null; p_commission_items?: Json | null }
        Returns: Json
      }
      create_ward_and_beds: {
        Args: { p_business_id: string | null; p_branch_id: string | null; p_name: string; p_ward_type: string; p_floor_number: string | null; p_gender_restriction: string | null; p_bed_count: number | null; p_daily_rate: number | null; p_bed_prefix: string | null; p_department_id?: string | null; p_create_cost_centre?: boolean | null; p_parent_department_id?: string | null; p_cost_centre_code?: string | null }
        Returns: Json
      }
      create_work_order_from_bom: {
        Args: { p_business_id: string | null; p_product_id: string; p_bom_version_id: string; p_routing_id: string | null; p_quantity: number | null; p_reference: string | null; p_planned_start: string | null; p_planned_end: string | null; p_priority: string | null; p_from_location_id: string | null; p_to_location_id: string | null; p_notes: string | null }
        Returns: string
      }
      current_partner_ids: {
        Args: { uid: string }
        Returns: string[]
      }
      current_user_role: {
        Args: { p_business_id: string }
        Returns: Database["public"]["Enums"]["user_role"]
      }
      deactivate_healthcare_catalogue_item: {
        Args: { p_business_id: string | null; p_item_id: string | null }
        Returns: Json
      }
      delete_bank_reconciliation_match: {
        Args: { p_business_id: string; p_match_id: string }
        Returns: undefined
      }
      delete_boq_line: {
        Args: { p_line_id: string }
        Returns: undefined
      }
      delete_construction_rfi: {
        Args: { p_rfi_id: string }
        Returns: boolean
      }
      delete_draft_bank_statement: {
        Args: { p_business_id: string; p_statement_id: string }
        Returns: undefined
      }
      diagnose_user_login: {
        Args: { p_user_email_or_id: string }
        Returns: { check_name: string; status: string; detail: string }[]
      }
      discharge_patient: {
        Args: { p_business_id: string; p_admission_id: string; p_discharge_summary?: string | null; p_discharge_condition?: string | null; p_discharged_at?: string | null; p_bed_already_clean?: boolean | null }
        Returns: Json
      }
      dispatch_stock_transfer_atomically: {
        Args: { p_transfer_id: string; p_dispatched_by: string | null; p_lines: Json | null }
        Returns: Database["public"]["Tables"]["stock_transfers"]["Row"]
        SetofOptions: {
          from: "*"
          to: "stock_transfers"
          isOneToOne: true
          isSetofReturn: false
        }
      }
      dispense_prescription_item: {
        Args: { p_business_id: string | null; p_prescription_item_id: string | null; p_batch_id: string | null; p_quantity: number | null; p_client_key: string | null; p_notes?: string | null }
        Returns: Json
      }
      effective_plan_tier: {
        Args: { p_plan_tier: string | null; p_plan_expires_at: string | null }
        Returns: string
      }
      ensure_healthcare_telemedicine_room: {
        Args: { p_business_id: string | null; p_visit_id: string | null; p_meeting_url: string | null }
        Returns: Json
      }
      export_audit_log_head: {
        Args: { p_business_id: string; p_from_date?: string | null; p_to_date?: string | null; p_user_id?: string | null; p_resource_type?: string | null; p_event_type?: string | null; p_search?: string | null }
        Returns: { matches: number; first_id: number; last_id: number; content_sha256: string }[]
      }
      export_audit_log_page: {
        Args: { p_business_id: string; p_from_date?: string | null; p_to_date?: string | null; p_user_id?: string | null; p_resource_type?: string | null; p_event_type?: string | null; p_search?: string | null; p_after_id?: number | null; p_up_to_id?: number | null; p_limit?: number | null }
        Returns: { id: number; occurred_at: string; occurred_at_utc: string; event_type: string; resource_type: string; resource_id: string; resource_ref: string; user_id: string; user_email: string; notes: string; entry_hash: string; prev_hash: string }[]
      }
      finalize_and_pay_visit_invoice: {
        Args: { p_business_id: string; p_visit_id: string | null; p_invoice_id: string; p_payment: Json | null; p_client_key: string; p_mark_visit_completed?: boolean | null }
        Returns: Json
      }
      finalize_visit_invoice: {
        Args: { p_business_id: string | null; p_invoice_id: string | null }
        Returns: Json
      }
      generate_cash_forecast: {
        Args: { p_business_id: string | null; p_horizon_months?: number | null; p_receivable_delay_days?: number | null; p_payable_delay_days?: number | null; p_payroll_growth_percent?: number | null; p_include_construction?: boolean | null }
        Returns: Json
      }
      generate_invoice_from_valuation: {
        Args: { p_valuation_id: string }
        Returns: Json
      }
      get_approval_state: {
        Args: { p_business_id: string; p_document_type: string; p_document_id: string }
        Returns: Json
      }
      get_bank_gl_book_balance: {
        Args: { p_business_id: string; p_bank_account_id: string; p_as_of_date: string | null }
        Returns: number
      }
      get_bank_reconciliation_gl_lines: {
        Args: { p_business_id: string; p_bank_account_id: string; p_date_from: string | null; p_date_to: string | null }
        Returns: { journal_line_id: string; entry_date: string; description: string; entry_number: string; is_debit: boolean; amount: number; account_id: string; matched_amount: number }[]
      }
      get_boq_summary: {
        Args: { p_project_id: string }
        Returns: { total_boq_value: number; contract_sum: number; variance: number; line_count: number; is_locked: boolean }[]
      }
      get_clinical_role: {
        Args: { p_business_id: string | null }
        Returns: string
      }
      get_cost_breakdown_by_project: {
        Args: { p_business_id: string | null }
        Returns: { project_id: string; project_name: string; total_po_value: number; total_issued_value: number; total_returned_value: number; net_cost: number; budget: number; variance: number }[]
      }
      get_dashboard_metrics:
        | {
            Args: { p_business_id: string | null; p_months: number | null }
            Returns: { active_projects: number; total_contract_value: number; total_billed_this_period: number; total_paid_this_period: number; total_costs_this_period: number; total_retention_held: number; outstanding_receivables: number; projects_over_budget: number; avg_completion_pct: number }[]
          }
        | {
            Args: { p_business_id: string }
            Returns: { active_projects: number; total_contract_value: number; total_billed_this_period: number; total_paid_this_period: number; total_costs_this_period: number; total_retention_held: number; outstanding_receivables: number; projects_over_budget: number; avg_completion_pct: number }[]
          }
      get_enum_values: {
        Args: { p_enum_name: string }
        Returns: string[]
      }
      get_portfolio_summary: {
        Args: { p_business_id: string | null }
        Returns: { total_projects: number; active_projects: number; total_contract_value: number; total_billed: number; total_paid: number; total_costs: number; total_retention_held: number; outstanding_receivables: number; avg_completion_pct: number; projects_over_budget: number }[]
      }
      get_pos_owner_analytics: {
        Args: { p_business_id: string; p_branch_id?: string | null; p_from?: string | null; p_to?: string | null }
        Returns: Json
      }
      get_pos_shift_report: {
        Args: { p_shift_id: string }
        Returns: Json
      }
      get_pos_shift_report_details: {
        Args: { p_shift_id: string }
        Returns: Json
      }
      get_profit_loss_trial_balance: {
        Args: { p_business_id: string; p_date_from: string | null; p_date_to: string | null; p_branch_id?: string | null }
        Returns: { account_id: string; account_code: string; account_name: string; account_type: string; parent_account_id: string; total_debit: number; total_credit: number; balance: number; level: number }[]
      }
      get_project_cost_summary: {
        Args: { p_project_id: string }
        Returns: { total_po_value: number; total_issued_value: number; total_returned_value: number; net_cost: number }[]
      }
      get_project_pnl: {
        Args: { p_project_id: string | null }
        Returns: { project_name: string; client_name: string; status: string; contract_sum: number; budget: number; retention_pct: number; boq_total: number; total_po_value: number; total_issued_value: number; total_returned_value: number; total_costs: number; total_billed: number; total_retention_withheld: number; total_retention_released: number; retention_balance: number; total_paid: number; cost_variance: number; billing_pct: number; completion_pct: number; profit_margin: number }[]
      }
      get_project_valuation_trend: {
        Args: { p_project_id: string | null }
        Returns: { valuation_number: number; valuation_date: string; gross_amount: number; retention_amount: number; net_amount: number; cumulative_billed: number }[]
      }
      get_retention_aging: {
        Args: { p_business_id: string | null }
        Returns: { project_id: string; project_name: string; client_name: string; project_status: string; retention_balance: number; oldest_retention_date: string; days_held: number }[]
      }
      get_retention_summary: {
        Args: { p_project_id: string }
        Returns: { total_withheld: number; total_released: number; balance_held: number; retention_pct: number; can_release: boolean }[]
      }
      get_trial_balance: {
        Args: { p_business_id: string; p_date_from: string | null; p_date_to: string | null; p_branch_id?: string | null }
        Returns: { account_id: string; account_code: string; account_name: string; account_type: string; parent_account_id: string; total_debit: number; total_credit: number; balance: number; level: number }[]
      }
      get_unreconciled_gl_lines: {
        Args: { p_business_id: string; p_bank_account_id: string; p_date_from: string | null; p_date_to: string | null }
        Returns: { journal_line_id: string; entry_date: string; description: string; entry_number: string; is_debit: boolean; amount: number; account_id: string }[]
      }
      get_user_role: {
        Args: { p_business_id: string }
        Returns: Database["public"]["Enums"]["user_role"]
      }
      get_valuation_history: {
        Args: { p_project_id: string }
        Returns: Json
      }
      get_valuation_trend: {
        Args: { p_project_id: string }
        Returns: { valuation_number: number; valuation_date: string; gross_amount: number; retention_amount: number; net_amount: number; cumulative_billed: number }[]
      }
      grant_construction_procurement_capability: {
        Args: { p_business_id: string | null; p_user_id: string | null; p_capability: string; p_reason: string | null }
        Returns: Json
      }
      grant_user_business_access: {
        Args: { p_user_email_or_id: string; p_business_id: string; p_role?: string }
        Returns: { out_user_id: string; out_business_id: string; out_role: string; out_action: string }[]
      }
      healthcare_allergy_class_groups: {
        Args: Record<PropertyKey, never>
        Returns: string[][]
      }
      healthcare_drug_interaction_rules: {
        Args: Record<PropertyKey, never>
        Returns: { a: string[]; b: string[]; severity: string; message: string }[]
      }
      healthcare_prescription_safety_warnings: {
        Args: { p_patient_id: string; p_medication_names: string[] | null }
        Returns: string[]
      }
      hold_pos_order_command: {
        Args: { p_business_id: string; p_shift_id: string; p_payload: Json | null }
        Returns: Json
      }
      import_accounts_batch: {
        Args: { p_business_id: string | null; p_rows: Json | null }
        Returns: Json
      }
      import_bank_statement: {
        Args: { p_business_id: string; p_bank_account_id: string; p_statement_date: string | null; p_period_start: string | null; p_opening_balance: number | null; p_closing_balance: number | null; p_lines: Json }
        Returns: string
      }
      import_contacts_batch: {
        Args: { p_business_id: string | null; p_rows: Json | null }
        Returns: Json
      }
      import_fixed_assets_batch: {
        Args: { p_business_id: string | null; p_rows: Json | null }
        Returns: Json
      }
      import_products_batch: {
        Args: { p_business_id: string | null; p_rows: Json | null }
        Returns: Json
      }
      increment_amount_paid: {
        Args: { p_table: string; p_id: string; p_amount: number }
        Returns: undefined
      }
      invite_member: {
        Args: { p_business_id: string; p_email: string; p_role: Database["public"]["Enums"]["user_role"] }
        Returns: string
      }
      invoice_payment_reversal_eligibility: {
        Args: { p_invoice_id: string }
        Returns: { eligible: boolean; refusal_code: string; refusal_message: string; shape: string; business_id: string; invoice_id: string; invoice_payment_id: string; command_date: string; settlement_entry_id: string; amount_to_reverse: number; amount_paid_after: number; status_after: string }[]
      }
      invoice_void_eligibility: {
        Args: { p_invoice_id: string }
        Returns: { eligible: boolean; refusal_code: string; refusal_message: string; shape: string; business_id: string; invoice_id: string; command_date: string; sale_entry_id: string; receipt_entry_id: string; cogs_entry_id: string; stock_to_return: number }[]
      }
      is_business_member: {
        Args: { p_business_id: string }
        Returns: boolean
      }
      is_journal_entry_document_controlled: {
        Args: { p_journal_entry_id: string }
        Returns: boolean
      }
      is_partner_admin: {
        Args: { uid: string; pid: string }
        Returns: boolean
      }
      is_partner_business_admin: {
        Args: { bid: string }
        Returns: boolean
      }
      is_partner_manager: {
        Args: { p_uid: string; p_partner_id: string }
        Returns: boolean
      }
      is_platform_admin: {
        Args: { uid: string | null }
        Returns: boolean
      }
      issue_construction_materials_to_project: {
        Args: { p_payload: Json | null; p_client_key: string | null }
        Returns: Json
      }
      issue_payment_certificate: {
        Args: { p_certificate_id: string; p_payment_due_date?: string | null }
        Returns: string
      }
      issue_project_materials: {
        Args: { p_payload: Json; p_client_key: string; p_project_id: string }
        Returns: Json
      }
      issue_subscription_lease: {
        Args: { p_business_id: string }
        Returns: Json
      }
      ledgr_monthly_document_count: {
        Args: { p_business_id: string }
        Returns: number
      }
      link_site_to_project: {
        Args: { p_location_id: string; p_project_id: string }
        Returns: Database["public"]["Tables"]["inventory_locations"]["Row"]
        SetofOptions: {
          from: "*"
          to: "inventory_locations"
          isOneToOne: true
          isSetofReturn: false
        }
      }
      list_all_businesses: {
        Args: Record<PropertyKey, never>
        Returns: { out_business_id: string; out_business_name: string; out_trading_name: string; out_email: string; out_phone: string; out_plan_tier: string; out_created_at: string; out_owner_emails: string; out_owner_names: string }[]
      }
      list_audit_event_types: {
        Args: { p_business_id: string | null }
        Returns: string[]
      }
      list_partner_admins: {
        Args: { p_partner_id: string }
        Returns: { out_user_id: string; out_email: string; out_name: string; out_role: string; out_created_at: string }[]
      }
      list_pos_held_orders: {
        Args: { p_shift_id: string; p_include_history?: boolean }
        Returns: Json
      }
      list_pos_price_override_requests: {
        Args: { p_business_id: string }
        Returns: Json
      }
      log_manual_audit_event: {
        Args: { p_business_id: string; p_event_type: string; p_resource_type: string; p_resource_id: string; p_resource_ref?: string | null; p_old_values?: Json | null; p_new_values?: Json | null; p_notes?: string | null }
        Returns: undefined
      }
      manufacturing_bom_activate: {
        Args: { p_bom_id: string }
        Returns: undefined
      }
      manufacturing_bom_cost: {
        Args: { p_bom_id: string }
        Returns: number
      }
      manufacturing_bom_new_version: {
        Args: { p_bom_id: string }
        Returns: string
      }
      manufacturing_cost_variance: {
        Args: { p_business_id: string; p_start_date?: string; p_end_date?: string }
        Returns: { work_order_id: string; work_order_number: string; product_name: string; planned_cost: number; actual_cost: number; variance: number; variance_pct: number }[]
      }
      manufacturing_dashboard_metrics: {
        Args: { p_business_id: string; p_start_date?: string; p_end_date?: string }
        Returns: Json
      }
      manufacturing_production_summary: {
        Args: { p_business_id: string; p_start_date?: string; p_end_date?: string }
        Returns: { product_id: string; product_name: string; total_planned: number; total_completed: number; total_scrapped: number; yield_pct: number; total_material_cost: number; cost_per_unit: number; work_order_count: number; production_run_count: number }[]
      }
      manufacturing_throughput_trend: {
        Args: { p_business_id: string; p_start_date?: string; p_end_date?: string; p_granularity?: string }
        Returns: { period_start: string; output_quantity: number; scrap_quantity: number; work_order_count: number }[]
      }
      manufacturing_wip_aging: {
        Args: { p_business_id: string }
        Returns: { work_order_id: string; work_order_number: string; product_name: string; status: string; planned_quantity: number; completed_quantity: number; days_in_wip: number; wip_cost: number; age_bucket: string }[]
      }
      manufacturing_wo_cancel: {
        Args: { p_work_order_id: string }
        Returns: undefined
      }
      manufacturing_wo_close: {
        Args: { p_work_order_id: string }
        Returns: undefined
      }
      manufacturing_wo_complete: {
        Args: { p_work_order_id: string }
        Returns: undefined
      }
      manufacturing_wo_create: {
        Args: { p_business_id: string | null; p_product_id: string | null; p_planned_qty: number | null; p_planned_start: string | null; p_planned_end: string | null; p_from_location_id: string | null; p_to_location_id: string | null; p_notes: string | null }
        Returns: string
      }
      manufacturing_wo_record_consumption: {
        Args: { p_work_order_id: string; p_run_id: string; p_component_id: string; p_quantity: number | null; p_from_location_id: string | null; p_notes: string | null }
        Returns: string
      }
      manufacturing_wo_record_return: {
        Args: { p_work_order_id: string; p_run_id: string; p_component_id: string; p_quantity: number | null; p_to_location_id: string | null; p_notes: string | null }
        Returns: string
      }
      manufacturing_wo_record_run: {
        Args: { p_work_order_id: string; p_output_qty: number | null; p_scrap_qty: number | null; p_notes: string | null }
        Returns: string
      }
      manufacturing_wo_release: {
        Args: { p_work_order_id: string | null }
        Returns: undefined
      }
      manufacturing_wo_start: {
        Args: { p_work_order_id: string }
        Returns: undefined
      }
      manufacturing_wo_yield: {
        Args: { p_work_order_id: string }
        Returns: { work_order_id: string; work_order_number: string; status: string; planned_quantity: number; completed_quantity: number; scrapped_quantity: number; yield_pct: number; component_product_id: string; component_name: string; component_planned_quantity: number; component_actual_quantity: number; consumption_variance: number; consumption_variance_pct: number }[]
      }
      manufacturing_yield_by_product: {
        Args: { p_business_id: string; p_start_date?: string; p_end_date?: string }
        Returns: { product_id: string; product_name: string; total_output: number; total_scrap: number; yield_pct: number; work_order_count: number }[]
      }
      match_construction_bill_line_to_receipt: {
        Args: { p_payload: Json | null; p_client_key: string | null }
        Returns: Json
      }
      next_admission_number: {
        Args: { p_business_id: string }
        Returns: string
      }
      next_claim_number: {
        Args: { p_business_id: string | null }
        Returns: string
      }
      next_healthcare_queue_token: {
        Args: { p_business_id: string | null; p_branch_id: string | null; p_visit_date?: string | null }
        Returns: string
      }
      next_journal_entry_number: {
        Args: { p_business_id?: string | null }
        Returns: string
      }
      next_patient_mrn: {
        Args: { p_business_id: string | null; p_year?: number | null }
        Returns: string
      }
      next_patient_visit_number: {
        Args: { p_business_id: string | null; p_branch_id: string | null; p_year?: number | null }
        Returns: string
      }
      next_specimen_barcode: {
        Args: { p_business_id: string | null }
        Returns: string
      }
      open_pos_shift_command: {
        Args: { p_payload: Json | null }
        Returns: Json
      }
      plan_tier_rank: {
        Args: { tier: string }
        Returns: number
      }
      pos_stock_availability: {
        Args: { p_business_id: string | null; p_branch_id?: string | null }
        Returns: Json
      }
      post_cash_deposit: {
        Args: { p_deposit_id: string }
        Returns: string
      }
      post_construction_receipt_movement: {
        Args: { p_grn_id: string | null }
        Returns: Json
      }
      post_doctor_commissions_to_ledger: {
        Args: { p_business_id: string | null; p_earning_ids: string[] | null; p_expense_account_id: string; p_payable_account_id: string }
        Returns: string
      }
      post_doctor_payout_to_ledger: {
        Args: { p_business_id: string | null; p_earning_ids: string[] | null; p_payable_account_id: string; p_payment_account_id: string }
        Returns: string
      }
      post_draft_financial_journal: {
        Args: { p_entry_id: string | null; p_posted_by?: string | null }
        Returns: string
      }
      post_financial_journal: {
        Args: { p_business_id: string | null; p_entry_date: string | null; p_description: string | null; p_reference?: string | null; p_source_type?: string | null; p_source_id?: string | null; p_lines?: Json | null; p_currency?: string | null; p_exchange_rate?: number | null; p_branch_id?: string | null; p_department_id?: string | null; p_status?: string | null; p_entry_number?: string | null; p_posting_key?: string | null }
        Returns: string
      }
      post_pay_run: {
        Args: { p_pay_run_id: string }
        Returns: Json
      }
      post_pos_sale: {
        Args: { p_payload: Json | null }
        Returns: Json
      }
      post_pos_sale_plan_gated: {
        Args: { p_payload: Json | null }
        Returns: Json
      }
      process_pos_return_command: {
        Args: { p_payload: Json | null }
        Returns: Json
      }
      provision_construction_coa_accounts: {
        Args: { p_business_id: string | null }
        Returns: string
      }
      provision_construction_defaults: {
        Args: { p_business_id: string | null; p_owner_user_id: string | null }
        Returns: Json
      }
      provision_manufacturing_coa_accounts: {
        Args: { p_business_id: string | null }
        Returns: string
      }
      provision_manufacturing_defaults: {
        Args: { p_business_id: string | null; p_owner_user_id: string | null }
        Returns: Json
      }
      recalculate_boq_total: {
        Args: { p_boq_version_id: string }
        Returns: number
      }
      receive_medication_batch: {
        Args: { p_business_id: string | null; p_medication_name: string | null; p_batch_number: string | null; p_quantity_received: number | null; p_expiry_date: string | null; p_product_id: string; p_location_id: string | null; p_unit_cost?: number | null; p_received_date?: string | null; p_supplier_name?: string | null; p_storage_location?: string | null; p_notes?: string | null; p_branch_id?: string | null }
        Returns: Json
      }
      reclassify_construction_receipt_line: {
        Args: { p_payload: Json | null; p_client_key: string | null }
        Returns: Json
      }
      reconcile_bank_statement: {
        Args: { p_business_id: string; p_statement_id: string }
        Returns: Json
      }
      reconcile_healthcare_visit_diagnostics: {
        Args: { p_business_id: string | null; p_visit_id: string | null }
        Returns: Json
      }
      reconcile_legacy_medication_batch_location: {
        Args: { p_business_id: string | null; p_batch_id: string | null; p_location_id: string | null; p_reason: string | null; p_client_key: string | null }
        Returns: Json
      }
      reconcile_offline_queue_item: {
        Args: { p_request: Json | null }
        Returns: Json
      }
      record_business_terms_acceptance: {
        Args: { p_business_id: string; p_terms_version: string }
        Returns: string
      }
      record_construction_delivery_note: {
        Args: { p_payload: Json | null; p_client_key: string | null }
        Returns: Json
      }
      record_construction_delivery_note_exception: {
        Args: { p_payload: Json | null; p_client_key: string | null }
        Returns: Json
      }
      record_construction_goods_receipt: {
        Args: { p_payload: Json | null; p_client_key: string | null }
        Returns: Json
      }
      record_construction_receipt_cost_basis: {
        Args: { p_grn_line_id: string | null; p_expense_line_id: string; p_quantity: number | null; p_evidence: string; p_client_key: string | null }
        Returns: Json
      }
      record_construction_receipt_inspection: {
        Args: { p_payload: Json | null; p_client_key: string | null }
        Returns: Json
      }
      record_expense_payment: {
        Args: { p_payment: Json | null; p_client_key: string | null }
        Returns: Json
      }
      record_healthcare_triage: {
        Args: { p_business_id: string | null; p_visit_id: string | null; p_acuity: string | null; p_vitals: Json | null; p_notes?: string | null; p_triaged_by?: string | null }
        Returns: Json
      }
      record_inventory_journal_movement: {
        Args: { p_payload: Json }
        Returns: Json
      }
      record_invoice_payment: {
        Args: { p_payment: Json | null; p_client_key: string | null }
        Returns: Json
      }
      record_lab_result: {
        Args: { p_business_id: string | null; p_lab_item_id: string | null; p_result_value: string | null; p_reference_range: string | null; p_unit_of_measure?: string | null; p_min_normal?: number | null; p_max_normal?: number | null; p_critical_low?: number | null; p_critical_high?: number | null; p_technician_notes?: string | null; p_technician_id?: string | null }
        Returns: Json
      }
      record_payment_certificate_payment: {
        Args: { p_certificate_id: string; p_amount: number | null; p_paid_date?: string | null }
        Returns: string
      }
      record_pos_cash_movement_command: {
        Args: { p_payload: Json | null }
        Returns: Json
      }
      record_radiology_findings: {
        Args: { p_business_id: string | null; p_item_id: string | null; p_findings: string | null; p_impression: string | null; p_recommendations?: string | null; p_image_urls?: Json | null; p_radiologist_id?: string | null; p_technician_id?: string | null }
        Returns: Json
      }
      record_sale_stock_and_cogs: {
        Args: { p_invoice_id: string | null; p_lines: Json | null }
        Returns: Json
      }
      refund_pos_sale_command: {
        Args: { p_payload: Json | null }
        Returns: Json
      }
      register_construction_procurement_site: {
        Args: { p_business_id: string; p_branch_id: string | null; p_location_id: string; p_site_code: string; p_site_name: string; p_project_ref: string }
        Returns: Json
      }
      register_construction_product_uom_conversion: {
        Args: { p_business_id: string; p_product_id: string; p_from_uom: string; p_to_uom: string; p_factor: number | null; p_evidence_reference: string }
        Returns: Json
      }
      register_construction_supplier_invoice_reference: {
        Args: { p_expense_id: string | null }
        Returns: Json
      }
      register_construction_supplier_invoice_reference_exception: {
        Args: { p_expense_id: string | null; p_exception_of: string | null; p_reason: string | null; p_evidence: string | null }
        Returns: Json
      }
      release_construction_receipt_hold: {
        Args: { p_hold_id: string | null; p_reason: string | null }
        Returns: Json
      }
      release_retention: {
        Args: { p_project_id: string; p_amount: number | null; p_description: string }
        Returns: Json
      }
      remove_partner_admin: {
        Args: { p_partner_id: string; p_user_email_or_id: string }
        Returns: undefined
      }
      reopen_accounting_period: {
        Args: { p_period_id: string; p_reason: string | null }
        Returns: Json
      }
      reorder_boq_lines: {
        Args: { p_project_id: string; p_line_ids: string[] | null }
        Returns: Database["public"]["Tables"]["project_boq_lines"]["Row"][]
        SetofOptions: {
          from: "*"
          to: "project_boq_lines"
          isOneToOne: false
          isSetofReturn: true
        }
      }
      request_healthcare_service_classification_review: {
        Args: { p_business_id: string | null; p_product_id: string | null; p_target_healthcare_item_type: string | null; p_rationale: string | null }
        Returns: string
      }
      request_pos_approval: {
        Args: { p_business_id: string; p_action: string; p_document_id: string; p_amount?: number | null; p_reason?: string | null; p_ttl_minutes?: number }
        Returns: Json
      }
      request_pos_price_override: {
        Args: { p_business_id: string | null; p_kind: string; p_product_id?: string | null; p_unit_price?: number | null; p_max_discount_percent?: number | null; p_reason?: string | null; p_ttl_minutes?: number }
        Returns: Json
      }
      requires_approval: {
        Args: { p_business_id: string; p_document_type: string }
        Returns: boolean
      }
      reserve_next_document_number: {
        Args: { p_business_id: string; p_kind: string }
        Returns: string
      }
      resubmit_approval: {
        Args: { p_request_id: string }
        Returns: Json
      }
      resume_pos_held_order_command: {
        Args: { p_held_order_id: string; p_shift_id: string }
        Returns: Json
      }
      return_construction_materials_to_store: {
        Args: { p_payload: Json | null; p_client_key: string | null }
        Returns: Json
      }
      return_project_materials: {
        Args: { p_payload: Json; p_client_key: string; p_project_id: string }
        Returns: Json
      }
      reverse_invoice_payment: {
        Args: { p_invoice_id: string; p_client_key: string | null; p_reason_category: string | null; p_reason_text: string | null; p_command_date?: string | null }
        Returns: { invoice_id: string; invoice_payment_id: string; already_processed: boolean; reversal_journal_entry_id: string; amount_reversed: number; amount_paid_after: number; status_after: string; audit_log_id: number }[]
      }
      reverse_journal_entry: {
        Args: { p_original_id: string; p_entry_number: string | null; p_reversal_date: string | null; p_reason: string | null }
        Returns: Json
      }
      reverse_pay_run: {
        Args: { p_pay_run_id: string }
        Returns: Json
      }
      review_healthcare_visit_results: {
        Args: { p_business_id: string | null; p_visit_id: string | null; p_next_stage?: string | null }
        Returns: Json
      }
      revoke_construction_procurement_capability: {
        Args: { p_grant_id: string; p_reason: string | null }
        Returns: Json
      }
      run_ai_anomaly_scan: {
        Args: { p_business_id: string; p_anomalies: Json | null }
        Returns: number
      }
      run_fx_revaluation: {
        Args: { p_business_id: string | null; p_revaluation_date: string; p_functional_currency: string | null; p_lines: Json | null; p_total_unrealised_gain: number | null; p_total_unrealised_loss: number | null; p_closing_rate_source?: string | null }
        Returns: Json
      }
      run_mrp: {
        Args: { p_business_id: string | null; p_horizon_start: string | null; p_horizon_end: string | null; p_demand_inputs?: Json | null }
        Returns: string
      }
      save_approval_workflow: {
        Args: { p_business_id: string; p_document_type: string; p_name: string | null; p_is_active: boolean; p_steps: Json | null }
        Returns: string
      }
      save_bom_version: {
        Args: { p_business_id: string; p_bom_id: string | null; p_product_id: string; p_notes: string | null; p_components: Json | null }
        Returns: string
      }
      save_cash_deposit_draft: {
        Args: { p_business_id: string; p_deposit_id: string | null; p_deposit_date: string; p_bank_account_id: string; p_reference: string | null; p_notes: string | null; p_lines: Json | null }
        Returns: string
      }
      save_healthcare_catalogue_item: {
        Args: { p_business_id: string | null; p_item_id: string | null; p_item: Json | null; p_currency?: string | null }
        Returns: Json
      }
      save_healthcare_consultation: {
        Args: { p_business_id: string | null; p_visit_id: string | null; p_patient_id: string | null; p_doctor_id: string | null; p_consultation_id: string | null; p_chief_complaint: string | null; p_history_of_present_illness: string | null; p_physical_examination: string | null; p_diagnosis: string | null; p_icd10_code: string | null; p_treatment_plan: string | null; p_doctor_notes: string | null; p_follow_up_date: string; p_status: string | null }
        Returns: Json
      }
      save_healthcare_patient: {
        Args: { p_business_id: string | null; p_patient_id?: string | null; p_branch_id?: string | null; p_patient?: Json | null }
        Returns: Json
      }
      save_healthcare_telemedicine_notes: {
        Args: { p_business_id: string | null; p_visit_id: string | null; p_notes: string | null }
        Returns: Json
      }
      save_quick_expense: {
        Args: { p_payload: Json | null }
        Returns: Json
      }
      save_quick_sale: {
        Args: { p_payload: Json | null }
        Returns: Json
      }
      save_visit_lab_order: {
        Args: { p_business_id: string | null; p_visit_id: string | null; p_patient_id: string | null; p_doctor_id: string | null; p_clinical_indication: string | null; p_items: Json | null }
        Returns: Json
      }
      save_visit_prescription: {
        Args: { p_business_id: string | null; p_visit_id: string | null; p_patient_id: string | null; p_doctor_id: string | null; p_notes: string | null; p_items: Json | null; p_safety_override_reason?: string | null }
        Returns: Json
      }
      seed_new_business: {
        Args: { p_biz: Json | null }
        Returns: undefined
      }
      set_construction_procurement_site_status: {
        Args: { p_site_id: string; p_active: boolean; p_reason?: string | null }
        Returns: Json
      }
      set_invoice_approval_policy: {
        Args: { p_business_id: string | null; p_enabled: boolean | null; p_threshold: number; p_roles?: string[] | null }
        Returns: Json
      }
      set_project_purchase_order_boq_link: {
        Args: { p_business_id: string; p_project_id: string; p_purchase_order_line_id: string; p_boq_item_id?: string | null }
        Returns: Json
      }
      set_user_business_access: {
        Args: { p_user_email_or_id: string; p_business_ids: string[] | null; p_role?: string; p_revoke_others?: boolean }
        Returns: { out_business_id: string; out_business_name: string; out_role: string; out_action: string }[]
      }
      settle_insurance_claim: {
        Args: { p_business_id: string | null; p_claim_id: string | null; p_settled_amount: number | null; p_remittance_reference: string | null; p_disallowance_reason?: string | null; p_receivable_account_id?: string | null; p_deposit_account_id?: string | null; p_write_off_account_id?: string | null }
        Returns: Json
      }
      sign_clinical_consultation: {
        Args: { p_consultation_id: string }
        Returns: Database["public"]["Tables"]["clinical_consultations"]["Row"]
        SetofOptions: {
          from: "*"
          to: "clinical_consultations"
          isOneToOne: true
          isSetofReturn: false
        }
      }
      start_approval_workflow: {
        Args: { p_business_id: string; p_document_type: string; p_document_id: string }
        Returns: Json
      }
      submit_leave_request: {
        Args: { p_business_id: string; p_employee_id: string; p_leave_type_id: string; p_start_date: string | null; p_end_date: string | null; p_total_days: number | null; p_reason: string }
        Returns: Json
      }
      submit_valuation: {
        Args: { p_valuation_id: string }
        Returns: Json
      }
      supplier_bill_void_eligibility: {
        Args: { p_expense_id: string }
        Returns: { eligible: boolean; refusal_code: string; refusal_message: string; shape: string; business_id: string; expense_id: string; command_date: string; purchase_entry_id: string; payment_entry_id: string; stock_to_reverse: number }[]
      }
      transfer_patient_bed: {
        Args: { p_business_id: string; p_admission_id: string; p_new_bed_id: string; p_reason?: string | null; p_transferred_at?: string | null }
        Returns: Json
      }
      transition_construction_co: {
        Args: { p_co_id: string; p_new_status: string; p_rejection_reason?: string | null }
        Returns: undefined
      }
      transition_construction_rfi: {
        Args: { p_rfi_id: string; p_new_status: string; p_response?: string | null }
        Returns: Database["public"]["Tables"]["construction_rfis"]["Row"]
        SetofOptions: {
          from: "*"
          to: "construction_rfis"
          isOneToOne: true
          isSetofReturn: false
        }
      }
      transition_hse_incident_status: {
        Args: { p_incident_id: string; p_new_status: string }
        Returns: undefined
      }
      transition_insurance_claim_status: {
        Args: { p_business_id: string | null; p_claim_id: string | null; p_status: string | null; p_rejection_reason?: string | null }
        Returns: Json
      }
      transition_itp_status: {
        Args: { p_itp_id: string; p_new_status: string }
        Returns: undefined
      }
      transition_ncr_status: {
        Args: { p_ncr_id: string; p_new_status: string }
        Returns: undefined
      }
      transition_project_status: {
        Args: { p_project_id: string; p_new_status: string | null; p_reason?: string | null }
        Returns: Database["public"]["Tables"]["construction_projects"]["Row"]
        SetofOptions: {
          from: "*"
          to: "construction_projects"
          isOneToOne: true
          isSetofReturn: false
        }
      }
      unlink_site_from_project: {
        Args: { p_location_id: string }
        Returns: Database["public"]["Tables"]["inventory_locations"]["Row"]
        SetofOptions: {
          from: "*"
          to: "inventory_locations"
          isOneToOne: true
          isSetofReturn: false
        }
      }
      unreconcile_bank_statement: {
        Args: { p_business_id: string; p_statement_id: string }
        Returns: Json
      }
      update_boq_line: {
        Args: { p_line_id: string; p_line_number: string | null; p_description: string | null; p_quantity: number | null; p_unit: string | null; p_rate: number | null; p_sort_order: number | null }
        Returns: Database["public"]["Tables"]["project_boq_lines"]["Row"]
        SetofOptions: {
          from: "*"
          to: "project_boq_lines"
          isOneToOne: true
          isSetofReturn: false
        }
      }
      update_business_operating_models: {
        Args: { p_business_id: string | null; p_operating_models: string[] | null }
        Returns: string[]
      }
      update_construction_procurement_site: {
        Args: { p_site_id: string; p_site_name?: string | null; p_project_id?: string | null; p_project_ref?: string | null; p_set_project?: boolean }
        Returns: Json
      }
      update_construction_rfi: {
        Args: { p_rfi_id: string; p_payload: Json | null }
        Returns: Database["public"]["Tables"]["construction_rfis"]["Row"]
        SetofOptions: {
          from: "*"
          to: "construction_rfis"
          isOneToOne: true
          isSetofReturn: false
        }
      }
      update_healthcare_telemedicine_status: {
        Args: { p_business_id: string | null; p_visit_id: string | null; p_status: string | null }
        Returns: Json
      }
      update_lab_specimen_status: {
        Args: { p_business_id: string | null; p_specimen_id: string | null; p_status: string | null; p_rejection_reason?: string | null }
        Returns: Json
      }
      update_project: {
        Args: { p_project_id: string; p_name: string | null; p_client_name: string | null; p_contract_sum: number | null; p_retention_pct: number | null; p_budget: number | null; p_start_date: string; p_end_date: string; p_client_id?: string | null }
        Returns: Database["public"]["Tables"]["construction_projects"]["Row"]
        SetofOptions: {
          from: "*"
          to: "construction_projects"
          isOneToOne: true
          isSetofReturn: false
        }
      }
      update_radiology_order_status: {
        Args: { p_business_id: string | null; p_order_id: string | null; p_status: string | null }
        Returns: Json
      }
      update_task_progress: {
        Args: { p_task_id: string; p_progress: number }
        Returns: undefined
      }
      update_valuation: {
        Args: { p_valuation_id: string; p_valuation_date: string | null; p_period_start: string | null; p_period_end: string | null; p_lines: Json; p_notes?: string | null }
        Returns: Json
      }
      user_has_role: {
        Args: { p_business_id: string; p_min_role: Database["public"]["Enums"]["user_role"] }
        Returns: boolean
      }
      verify_audit_chain: {
        Args: { p_business_id: string; p_resource_type?: string | null }
        Returns: { id: number; occurred_at: string; resource_type: string; resource_id: string; event_type: string; entry_hash: string; prev_hash: string; chain_valid: boolean; verification_status: string }[]
      }
      verify_lab_order: {
        Args: { p_business_id: string | null; p_lab_order_id: string | null; p_technician_id?: string | null }
        Returns: Json
      }
      void_cash_deposit: {
        Args: { p_deposit_id: string; p_reason: string }
        Returns: string
      }
      void_invoice: {
        Args: { p_invoice_id: string | null; p_client_key: string | null; p_reason_category: string | null; p_reason_text: string | null; p_command_date?: string | null }
        Returns: { invoice_id: string; already_processed: boolean; sale_mirror_entry_id: string; receipt_mirror_entry_id: string; cogs_mirror_entry_id: string; stock_returned: number; audit_log_id: number }[]
      }
      void_pos_sale_command: {
        Args: { p_payload: Json | null }
        Returns: Json
      }
      void_supplier_bill: {
        Args: { p_expense_id: string | null; p_client_key: string | null; p_reason_category: string | null; p_reason_text: string | null; p_command_date?: string | null }
        Returns: { expense_id: string; already_processed: boolean; purchase_mirror_entry_id: string; payment_mirror_entry_id: string; stock_reversed: number; audit_log_id: number }[]
      }
    }
    Enums: {
      account_subtype:
        | "current_asset"
        | "non_current_asset"
        | "fixed_asset"
        | "current_liability"
        | "non_current_liability"
        | "share_capital"
        | "retained_earnings"
        | "reserves"
        | "revenue"
        | "other_income"
        | "cost_of_sales"
        | "operating_expense"
        | "finance_cost"
        | "tax_expense"
        | "depreciation_amortisation"
        | "contra_ar"
      account_type:
        | "asset"
        | "liability"
        | "equity"
        | "income"
        | "expense"
      asset_status:
        | "active"
        | "disposed"
        | "fully_depreciated"
        | "impaired"
        | "under_construction"
      currency_code:
        | "MWK"
        | "USD"
        | "EUR"
        | "GBP"
        | "ZAR"
        | "ZMW"
        | "TZS"
        | "KES"
        | "UGX"
      depreciation_method:
        | "straight_line"
        | "reducing_balance"
        | "units_of_production"
        | "sum_of_years_digits"
      employee_status:
        | "active"
        | "on_leave"
        | "terminated"
        | "suspended"
      invoice_status:
        | "draft"
        | "sent"
        | "partially_paid"
        | "paid"
        | "overdue"
        | "void"
        | "credit_note"
      journal_status:
        | "draft"
        | "posted"
        | "reversed"
      pay_run_status:
        | "draft"
        | "calculated"
        | "approved"
        | "posted"
        | "reversed"
      payment_method:
        | "cash"
        | "bank_transfer"
        | "cheque"
        | "airtel_money"
        | "tnm_mpamba"
        | "card"
        | "other"
      payroll_status:
        | "draft"
        | "approved"
        | "paid"
        | "void"
      stock_movement_type:
        | "purchase"
        | "sale"
        | "adjustment_in"
        | "adjustment_out"
        | "transfer_in"
        | "transfer_out"
        | "return_in"
        | "return_out"
        | "opening_balance"
        | "write_off"
        | "issue_out"
        | "construction_return_in"
        | "manufacturing_issue"
        | "manufacturing_return"
        | "manufacturing_receipt"
      tax_alert_channel:
        | "email"
        | "sms"
      tax_alert_status:
        | "pending"
        | "sent"
        | "failed"
      tax_alert_type:
        | "14_day"
        | "7_day"
        | "1_day"
        | "due_date"
      tax_code:
        | "vat_standard"
        | "vat_zero"
        | "vat_exempt"
        | "paye"
        | "wht_15"
        | "wht_20"
        | "wht_10"
        | "cit"
        | "fbt"
        | "none"
        | "tpr_pension"
      tax_return_status:
        | "pending"
        | "filed"
        | "paid"
        | "overdue"
        | "void"
      user_role:
        | "owner"
        | "admin"
        | "accountant"
        | "payroll_manager"
        | "supervisor"
        | "data_entry"
        | "inventory_manager"
        | "sales_clerk"
        | "auditor"
        | "viewer"
        | "purchasing_officer"
        | "warehouse_worker"
        | "sales_manager"
        | "customer_service_rep"
        | "tax_compliance_officer"
        | "treasury_manager"
        | "asset_manager"
        | "board_member"
        | "branch_manager"
        | "cashier"
        | "manager"
        | "stock_clerk"
    }
    CompositeTypes: {
      [_ in never]: never
    }
  }
}

type DatabaseWithoutInternals = Omit<Database, "__InternalSupabase">

type DefaultSchema = DatabaseWithoutInternals[Extract<keyof Database, "public">]

export type Tables<
  DefaultSchemaTableNameOrOptions extends
    | keyof (DefaultSchema["Tables"] & DefaultSchema["Views"])
    | { schema: keyof DatabaseWithoutInternals },
  TableName extends (DefaultSchemaTableNameOrOptions extends {
    schema: keyof DatabaseWithoutInternals
  }
    ? keyof (DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Tables"] &
        DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Views"])
    : never) = never,
> = DefaultSchemaTableNameOrOptions extends {
  schema: keyof DatabaseWithoutInternals
}
  ? (DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Tables"] &
      DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Views"])[TableName] extends {
      Row: infer R
    }
    ? R
    : never
  : DefaultSchemaTableNameOrOptions extends keyof (DefaultSchema["Tables"] &
        DefaultSchema["Views"])
    ? (DefaultSchema["Tables"] &
        DefaultSchema["Views"])[DefaultSchemaTableNameOrOptions] extends {
        Row: infer R
      }
      ? R
      : never
    : never

export type TablesInsert<
  DefaultSchemaTableNameOrOptions extends
    | keyof DefaultSchema["Tables"]
    | { schema: keyof DatabaseWithoutInternals },
  TableName extends (DefaultSchemaTableNameOrOptions extends {
    schema: keyof DatabaseWithoutInternals
  }
    ? keyof DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Tables"]
    : never) = never,
> = DefaultSchemaTableNameOrOptions extends {
  schema: keyof DatabaseWithoutInternals
}
  ? DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Tables"][TableName] extends {
      Insert: infer I
    }
    ? I
    : never
  : DefaultSchemaTableNameOrOptions extends keyof DefaultSchema["Tables"]
    ? DefaultSchema["Tables"][DefaultSchemaTableNameOrOptions] extends {
        Insert: infer I
      }
      ? I
      : never
    : never

export type TablesUpdate<
  DefaultSchemaTableNameOrOptions extends
    | keyof DefaultSchema["Tables"]
    | { schema: keyof DatabaseWithoutInternals },
  TableName extends (DefaultSchemaTableNameOrOptions extends {
    schema: keyof DatabaseWithoutInternals
  }
    ? keyof DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Tables"]
    : never) = never,
> = DefaultSchemaTableNameOrOptions extends {
  schema: keyof DatabaseWithoutInternals
}
  ? DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Tables"][TableName] extends {
      Update: infer U
    }
    ? U
    : never
  : DefaultSchemaTableNameOrOptions extends keyof DefaultSchema["Tables"]
    ? DefaultSchema["Tables"][DefaultSchemaTableNameOrOptions] extends {
        Update: infer U
      }
      ? U
      : never
    : never

export type Enums<
  DefaultSchemaEnumNameOrOptions extends
    | keyof DefaultSchema["Enums"]
    | { schema: keyof DatabaseWithoutInternals },
  EnumName extends (DefaultSchemaEnumNameOrOptions extends {
    schema: keyof DatabaseWithoutInternals
  }
    ? keyof DatabaseWithoutInternals[DefaultSchemaEnumNameOrOptions["schema"]]["Enums"]
    : never) = never,
> = DefaultSchemaEnumNameOrOptions extends {
  schema: keyof DatabaseWithoutInternals
}
  ? DatabaseWithoutInternals[DefaultSchemaEnumNameOrOptions["schema"]]["Enums"][EnumName]
  : DefaultSchemaEnumNameOrOptions extends keyof DefaultSchema["Enums"]
    ? DefaultSchema["Enums"][DefaultSchemaEnumNameOrOptions]
    : never

export type CompositeTypes<
  PublicCompositeTypeNameOrOptions extends
    | keyof DefaultSchema["CompositeTypes"]
    | { schema: keyof DatabaseWithoutInternals },
  CompositeTypeName extends (PublicCompositeTypeNameOrOptions extends {
    schema: keyof DatabaseWithoutInternals
  }
    ? keyof DatabaseWithoutInternals[PublicCompositeTypeNameOrOptions["schema"]]["CompositeTypes"]
    : never) = never,
> = PublicCompositeTypeNameOrOptions extends {
  schema: keyof DatabaseWithoutInternals
}
  ? DatabaseWithoutInternals[PublicCompositeTypeNameOrOptions["schema"]]["CompositeTypes"][CompositeTypeName]
  : PublicCompositeTypeNameOrOptions extends keyof DefaultSchema["CompositeTypes"]
    ? DefaultSchema["CompositeTypes"][PublicCompositeTypeNameOrOptions]
    : never

export const Constants = {
  graphql_public: {
    Enums: {},
  },
  public: {
    Enums: {
      account_subtype: ["current_asset", "non_current_asset", "fixed_asset", "current_liability", "non_current_liability", "share_capital", "retained_earnings", "reserves", "revenue", "other_income", "cost_of_sales", "operating_expense", "finance_cost", "tax_expense", "depreciation_amortisation", "contra_ar"],
      account_type: ["asset", "liability", "equity", "income", "expense"],
      asset_status: ["active", "disposed", "fully_depreciated", "impaired", "under_construction"],
      currency_code: ["MWK", "USD", "EUR", "GBP", "ZAR", "ZMW", "TZS", "KES", "UGX"],
      depreciation_method: ["straight_line", "reducing_balance", "units_of_production", "sum_of_years_digits"],
      employee_status: ["active", "on_leave", "terminated", "suspended"],
      invoice_status: ["draft", "sent", "partially_paid", "paid", "overdue", "void", "credit_note"],
      journal_status: ["draft", "posted", "reversed"],
      pay_run_status: ["draft", "calculated", "approved", "posted", "reversed"],
      payment_method: ["cash", "bank_transfer", "cheque", "airtel_money", "tnm_mpamba", "card", "other"],
      payroll_status: ["draft", "approved", "paid", "void"],
      stock_movement_type: ["purchase", "sale", "adjustment_in", "adjustment_out", "transfer_in", "transfer_out", "return_in", "return_out", "opening_balance", "write_off", "issue_out", "construction_return_in", "manufacturing_issue", "manufacturing_return", "manufacturing_receipt"],
      tax_alert_channel: ["email", "sms"],
      tax_alert_status: ["pending", "sent", "failed"],
      tax_alert_type: ["14_day", "7_day", "1_day", "due_date"],
      tax_code: ["vat_standard", "vat_zero", "vat_exempt", "paye", "wht_15", "wht_20", "wht_10", "cit", "fbt", "none", "tpr_pension"],
      tax_return_status: ["pending", "filed", "paid", "overdue", "void"],
      user_role: ["owner", "admin", "accountant", "payroll_manager", "supervisor", "data_entry", "inventory_manager", "sales_clerk", "auditor", "viewer", "purchasing_officer", "warehouse_worker", "sales_manager", "customer_service_rep", "tax_compliance_officer", "treasury_manager", "asset_manager", "board_member", "branch_manager", "cashier", "manager", "stock_clerk"],
    },
  },
} as const
