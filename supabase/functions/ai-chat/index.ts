// Ledgr AI Chat — Supabase Edge Function
// ---------------------------------------------------------------------------
// Optional LLM backend for the in-app assistants (src/lib/ai/*). The browser
// only reaches it when VITE_AI_CHAT_URL is set; with no configuration at all
// the client's deterministic rules engine answers everything offline.
//
// SECURITY MODEL
//   • The caller's JWT is verified with auth.getUser(). No JWT, no answer.
//   • The company is derived SERVER-SIDE from public.business_users. The
//     `context` the client posts is used for conversation framing only —
//     never as a data source and never as a tenant selector.
//   • The DataContext is rebuilt here from public.ai_context(business_id),
//     the same function src/lib/ai/context.ts calls, so the model always sees
//     fresh, authorised numbers.
//   • The AI provider key lives in Supabase secrets and never reaches the
//     browser.
//
// SECRETS
//   AI_PROVIDER   groq (default) | gemini | openrouter | anthropic
//   AI_API_KEY    provider key (falls back to ANTHROPIC_API_KEY when
//                 AI_PROVIDER=anthropic, which Ledgr already sets)
//   AI_MODEL      optional model override
//
// Returns { content, provider }.

import { serve } from 'https://deno.land/std@0.224.0/http/server.ts';
import { createClient } from 'npm:@supabase/supabase-js@2';
import { corsHeadersForRequest, preflightResponse } from '../_shared/cors.ts';

// ── Environment ─────────────────────────────────────────────────────────────
const SUPABASE_URL = Deno.env.get('SUPABASE_URL')!;
const SERVICE_ROLE_KEY = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!;
// INCIDENT CONTAINMENT 2026-09-25 (P3): the financial data context is read with
// the CALLER's JWT (anon key + user Authorization header), never service_role.
// Supabase injects SUPABASE_ANON_KEY into every Edge Function; if it is absent
// the handler fails closed (no context, no provider call).
const ANON_KEY = Deno.env.get('SUPABASE_ANON_KEY') ?? '';
const EXPLICIT_PROVIDER = Deno.env.get('AI_PROVIDER')?.trim().toLowerCase();
const RAW_AI_API_KEY = Deno.env.get('AI_API_KEY')?.trim();
const RAW_ANTHROPIC_KEY = Deno.env.get('ANTHROPIC_API_KEY')?.trim();
const AI_PROVIDER = EXPLICIT_PROVIDER
  || (!RAW_AI_API_KEY && RAW_ANTHROPIC_KEY ? 'anthropic' : 'groq');
const AI_API_KEY = RAW_AI_API_KEY
  || (AI_PROVIDER === 'anthropic' ? RAW_ANTHROPIC_KEY : undefined);
const AI_MODEL = Deno.env.get('AI_MODEL');

/** Requests per user per rolling minute (mirrors the former ai-insights fn). */
const RATE_LIMIT = 40;

/**
 * Roles permitted business financial-performance context through AI — a
 * verbatim mirror of canViewReports = true in src/hooks/usePermissions.ts and
 * of v_reports_roles in 20260927000000_r03_ai_context_authorization.sql.
 * Operational roles (cashier, stock_clerk, ...) receive no business data
 * here; the ai_context RPC enforces the same list independently. When the
 * canonical matrix changes, update all three — UI first, then mirror here.
 */
const AI_FINANCIAL_CONTEXT_ROLES = new Set([
  'owner', 'admin', 'accountant', 'manager', 'sales_manager',
  'tax_compliance_officer', 'treasury_manager', 'asset_manager',
  'board_member', 'auditor', 'viewer', 'branch_manager',
]);

const admin = createClient(SUPABASE_URL, SERVICE_ROLE_KEY, {
  auth: { persistSession: false },
});

const SECURITY_HEADERS: Record<string, string> = {
  'Content-Security-Policy': "default-src 'none'; frame-ancestors 'none'",
  'X-Frame-Options': 'DENY',
  'X-Content-Type-Options': 'nosniff',
  'Referrer-Policy': 'no-referrer',
  'Cross-Origin-Opener-Policy': 'same-origin',
  'Cross-Origin-Resource-Policy': 'same-origin',
  'Cache-Control': 'no-store',
};

// ── Types ───────────────────────────────────────────────────────────────────
interface ChatMessage {
  role: 'user' | 'assistant';
  content: string;
}

type Json = Record<string, unknown>;

// ── HTTP helpers ────────────────────────────────────────────────────────────
function json(req: Request, body: unknown, status = 200, extra: Record<string, string> = {}): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      ...corsHeadersForRequest(req),
      ...SECURITY_HEADERS,
      'Content-Type': 'application/json',
      ...extra,
    },
  });
}

// ── Rate limiting (reuses public.ai_insights_usage) ─────────────────────────
async function checkRateLimit(req: Request, userId: string): Promise<Response | null> {
  const windowStart = new Date(Math.floor(Date.now() / 60_000) * 60_000).toISOString();
  try {
    const { data } = await admin
      .from('ai_insights_usage')
      .select('count')
      .eq('user_id', userId)
      .eq('window_start', windowStart)
      .maybeSingle();

    const used = (data?.count as number | undefined) ?? 0;
    if (used >= RATE_LIMIT) {
      return json(req, { error: 'Rate limit exceeded. Please wait a minute and try again.' }, 429, {
        'Retry-After': '60',
      });
    }

    if (data) {
      await admin
        .from('ai_insights_usage')
        .update({ count: used + 1 })
        .eq('user_id', userId)
        .eq('window_start', windowStart);
    } else {
      await admin
        .from('ai_insights_usage')
        .insert({ user_id: userId, window_start: windowStart, count: 1 });
    }
  } catch {
    // Table not provisioned — never block the assistant on telemetry.
  }
  return null;
}

// ── Tenant derivation (server-side, never from the client) ──────────────────
/**
 * Resolves the business this user may be answered about. If the client asked
 * for a specific business, it is honoured ONLY when the user is an active
 * member of it; otherwise we fall back to their (single) active membership.
 */
async function resolveBusiness(
  userId: string,
  requestedId: string | null,
): Promise<{ id: string; name: string; role: string } | null> {
  const { data, error } = await admin
    .from('business_users')
    .select('business_id, role, businesses:business_id (id, name, deleted_at)')
    .eq('user_id', userId)
    .eq('is_active', true);

  if (error || !data || data.length === 0) return null;

  type Membership = {
    business_id: string;
    role: string | null;
    businesses: { id: string; name: string; deleted_at: string | null } | null;
  };

  const memberships = (data as unknown as Membership[]).filter(
    (m) => m.businesses && !m.businesses.deleted_at,
  );
  if (memberships.length === 0) return null;

  const chosen = requestedId
    ? memberships.find((m) => m.business_id === requestedId)
    : memberships[0];

  if (!chosen || !chosen.businesses) return null;
  return { id: chosen.businesses.id, name: chosen.businesses.name, role: String(chosen.role ?? '') };
}

// ── Data context (same source as src/lib/ai/context.ts) ─────────────────────
// INCIDENT CONTAINMENT 2026-09-25 (P3). Previously this called ai_context with
// the service-role client: that RPC path has no auth.uid(), so it skipped the
// membership / reports-role / can_access_branch / DEC-03 checks and honoured a
// caller-supplied branch id (or returned org-wide data when it was omitted).
// It is now invoked with a client bound to the caller's own JWT, so the RPC's
// authenticated path is the single authority:
//   • membership + reports-role gate (42501 otherwise);
//   • requested branch must belong to the business AND pass can_access_branch;
//   • omitted branch → assigned-scope roles are confined to their assigned
//     branch (DEC-03; NULL assignment fails closed), org-wide roles keep
//     org-wide scope.
// Denials carry SQLSTATE 42501 in error.code and are re-thrown so the handler
// returns 403 with no business data.
type RpcClient = { rpc: (fn: string, args: Record<string, unknown>) => PromiseLike<{ data: unknown; error: { code?: string; message: string } | null }> };
export class AiContextDenied extends Error {}
async function buildDataContext(userClient: RpcClient, businessId: string, branchId: string | null): Promise<Json | null> {
  const { data, error } = await userClient.rpc('ai_context', { p_business_id: businessId, p_branch_id: branchId });
  if (error) {
    console.error('[ai-chat] ai_context failed:', error.code ?? '', error.message);
    if (error.code === '42501' || error.code === '22023' || error.message.includes('42501') || error.message.includes('permission denied')) {
      throw new AiContextDenied(error.message);
    }
    return null;
  }
  return (data ?? null) as Json | null;
}

// ── Deterministic pre-computation ───────────────────────────────────────────
// The model is never asked to do arithmetic: cash-flow projections and the
// headline advice are computed here (mirroring src/lib/ai/forecast.ts and
// advisor.ts) and handed to it as facts.

function n(value: unknown): number {
  const parsed = typeof value === 'number' ? value : Number(value);
  return Number.isFinite(parsed) ? parsed : 0;
}

function mk(value: number): string {
  const rounded = Math.round(n(value));
  const abs = Math.abs(rounded).toLocaleString('en-US');
  return rounded < 0 ? `-MK ${abs}` : `MK ${abs}`;
}

const RUN_RATE_WEIGHTS = [0.5, 0.3, 0.2];

function weightedAverage(series: number[]): number {
  if (series.length === 0) return 0;
  const recent = series.slice(-RUN_RATE_WEIGHTS.length).reverse();
  let total = 0;
  let weight = 0;
  recent.forEach((value, i) => {
    total += value * RUN_RATE_WEIGHTS[i];
    weight += RUN_RATE_WEIGHTS[i];
  });
  return weight > 0 ? total / weight : 0;
}

function monthKey(d: Date): string {
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`;
}

function addMonths(key: string, offset: number): string {
  const [y, m] = key.split('-').map(Number);
  return monthKey(new Date(y, m - 1 + offset, 1));
}

interface ForecastMonth {
  month: string;
  projected_in: number;
  projected_out: number;
  projected_balance: number;
}

interface ServerForecast {
  cashFlow: ForecastMonth[];
  assumptions: string[];
  confidence: 'high' | 'medium' | 'low';
}

function buildForecast(data: Json, monthsAhead = 3): ServerForecast {
  const trend = (Array.isArray(data.monthlyTrend) ? data.monthlyTrend : []) as Json[];
  const kpis = (data.kpis ?? {}) as Json;
  const overdue = (Array.isArray(data.overdueInvoices) ? data.overdueInvoices : []) as Json[];
  const upcomingIn = (Array.isArray(data.upcomingReceivables) ? data.upcomingReceivables : []) as Json[];
  const upcomingOut = (Array.isArray(data.upcomingPayables) ? data.upcomingPayables : []) as Json[];

  const now = new Date();
  const current = monthKey(now);
  const sorted = [...trend].sort((a, b) => String(a.month).localeCompare(String(b.month)));
  const complete = sorted.filter((m) => String(m.month) < current);
  const basis = complete.length > 0 ? complete : sorted;

  const active = sorted.filter(
    (m) => n(m.revenue) !== 0 || n(m.expenses) !== 0 || n(m.cash_in) !== 0 || n(m.cash_out) !== 0,
  ).length;
  const confidence: ServerForecast['confidence'] = active >= 9 ? 'high' : active >= 4 ? 'medium' : 'low';

  const baseIn = Math.max(0, weightedAverage(basis.map((m) => n(m.cash_in))));
  const baseOut = Math.max(0, weightedAverage(basis.map((m) => n(m.cash_out))));

  const collections = new Array(monthsAhead).fill(0);
  const overdueTotal = overdue.reduce((s, i) => s + n(i.amount_outstanding), 0);
  if (monthsAhead >= 1) collections[0] += overdueTotal * 0.6;
  if (monthsAhead >= 2) collections[1] += overdueTotal * 0.3;

  let due0to30 = 0;
  let due30to60 = 0;
  for (const r of upcomingIn) {
    const days = n(r.days_until_due);
    if (days <= 30) due0to30 += n(r.amount_outstanding);
    else if (days <= 60) due30to60 += n(r.amount_outstanding);
  }
  if (monthsAhead >= 1) collections[0] += due0to30 * 0.85;
  if (monthsAhead >= 2) collections[1] += due30to60 * 0.5;

  const committed = new Array(monthsAhead).fill(0);
  let committedTotal = 0;
  for (const p of upcomingOut) {
    const amount = n(p.amount);
    if (amount <= 0) continue;
    const due = new Date(`${String(p.due_date)}T00:00:00`);
    const offset = Number.isNaN(due.getTime())
      ? 0
      : (due.getFullYear() - now.getFullYear()) * 12 + (due.getMonth() - now.getMonth());
    committed[Math.max(0, Math.min(monthsAhead - 1, offset))] += amount;
    committedTotal += amount;
  }

  let balance = n(kpis.cash_balance);
  const cashFlow: ForecastMonth[] = [];
  for (let i = 0; i < monthsAhead; i += 1) {
    const projectedIn = Math.max(0, baseIn + collections[i]);
    const projectedOut = Math.max(0, baseOut + committed[i]);
    balance += projectedIn - projectedOut;
    cashFlow.push({
      month: addMonths(current, i + 1),
      projected_in: Math.round(projectedIn),
      projected_out: Math.round(projectedOut),
      projected_balance: Math.round(balance),
    });
  }

  const assumptions = [
    `Ongoing trade projected at the weighted 3-month cash run rate (50/30/20, most recent first): ${mk(baseIn)} in and ${mk(baseOut)} out per month.`,
    `Overdue invoices (${mk(overdueTotal)}) collected 60% within 30 days and 30% within 60 days.`,
    `Invoices due within 30 days collected at 85% (${mk(due0to30)}); due in 30-60 days at 50% (${mk(due30to60)}).`,
    `Committed outflows — unpaid bills, approved payroll and unpaid MRA returns totalling ${mk(committedTotal)} — paid in full when due.`,
    `Opening cash is the current balance of ${mk(n(kpis.cash_balance))}.`,
    'No new borrowing, capital injection or one-off item is assumed; prices and salaries held flat.',
  ];
  if (confidence === 'low') {
    assumptions.unshift(
      `Limited history — only ${active} month(s) of activity, so this projection is indicative only.`,
    );
  }

  return { cashFlow, assumptions, confidence };
}

function buildAdvice(data: Json, f: ServerForecast): Json {
  const kpis = (data.kpis ?? {}) as Json;
  const trend = (Array.isArray(data.monthlyTrend) ? data.monthlyTrend : []) as Json[];

  const revenue = n(kpis.revenue_mtd);
  const cash = n(kpis.cash_balance);
  const receivables = n(kpis.receivables_total);
  const overdue = n(kpis.overdue_total);
  const margin = kpis.profit_margin_pct === null ? null : n(kpis.profit_margin_pct);

  const outs = trend.map((m) => n(m.cash_out)).filter((v) => v > 0);
  const avgOut = outs.length > 0 ? outs.reduce((s, v) => s + v, 0) / outs.length : 0;
  const runway = avgOut > 0 ? cash / avgOut : null;
  const overdueRatio = receivables > 0 ? (overdue / receivables) * 100 : 0;
  const negative = f.cashFlow.find((m) => m.projected_balance < 0);

  let rating: 'healthy' | 'watch' | 'danger' = 'healthy';
  const flags: string[] = [];

  if (revenue > 0 && margin !== null) {
    if (margin < 5) { rating = 'danger'; flags.push(`net margin ${margin.toFixed(1)}% (danger below 5%)`); }
    else if (margin < 20 && rating !== 'danger') { rating = 'watch'; flags.push(`net margin ${margin.toFixed(1)}% (watch below 20%)`); }
  }
  if (runway !== null) {
    if (runway < 1) { rating = 'danger'; flags.push(`cash runway ${runway.toFixed(1)} months`); }
    else if (runway < 3 && rating !== 'danger') { rating = 'watch'; flags.push(`cash runway ${runway.toFixed(1)} months`); }
  }
  if (overdueRatio > 30) { rating = 'danger'; flags.push(`${overdueRatio.toFixed(1)}% of receivables overdue`); }
  else if (overdueRatio > 15 && rating !== 'danger') { rating = 'watch'; flags.push(`${overdueRatio.toFixed(1)}% of receivables overdue`); }
  if (negative) { rating = 'danger'; flags.push(`projected cash of ${mk(negative.projected_balance)} in ${negative.month}`); }

  const concentration = (data.concentration ?? null) as Json | null;
  if (concentration && n(concentration.concentration_pct) > 40) {
    rating = 'danger';
    flags.push(`${String(concentration.top_customer)} is ${n(concentration.concentration_pct).toFixed(1)}% of revenue`);
  }

  return {
    rating,
    signals: flags,
    cash_runway_months: runway === null ? null : Number(runway.toFixed(1)),
    overdue_ratio_pct: Number(overdueRatio.toFixed(1)),
  };
}

// ── Prompt ──────────────────────────────────────────────────────────────────
const MAX_DATA_CHARS = 16_000;
const MAX_KB_CHARS = 20_000;

interface FramingMeta {
  currentRoute?: string;
  operatingModels?: string[];
}

function buildSystemPrompt(
  companyName: string,
  payload: Json,
  knowledgeBase: string,
  branchId: string | null,
  framing: FramingMeta = {},
): string {
  let dataJson = JSON.stringify(payload);
  if (dataJson.length > MAX_DATA_CHARS) {
    const data = (payload.data ?? {}) as Json;
    const trimmed: Json = { ...data };
    for (const key of ['upcomingReceivables', 'upcomingPayables', 'anomalies', 'overdueInvoices', 'topCustomers', 'topExpenses', 'monthlyTrend']) {
      const value = trimmed[key];
      if (Array.isArray(value) && value.length > 5) trimmed[key] = value.slice(0, 5);
      dataJson = JSON.stringify({ ...payload, data: trimmed });
      if (dataJson.length <= MAX_DATA_CHARS) break;
    }
    dataJson = dataJson.slice(0, MAX_DATA_CHARS);
  }
  const branchScope = branchId ? ` for branch ${branchId} (branch-filtered data)` : ' (org-wide data, all branches)';
  const companyData = ((payload.data as Json | undefined)?.company ?? {}) as Json;
  const currency = typeof companyData.currency === 'string' && companyData.currency.trim()
    ? companyData.currency.trim().toUpperCase()
    : 'MWK';
  const currencyRule = currency === 'MWK'
    ? '2. Format every amount as MK 1,234,567 — Malawi Kwacha, thousands separators, no decimals.'
    : `2. Format every amount using the company currency (${currency}) with thousands separators (e.g. ${currency} 1,234,567).`;
  const framingLines: string[] = [];
  if (framing.operatingModels && framing.operatingModels.length > 0) {
    framingLines.push(`Active operating models: ${framing.operatingModels.join(', ')}.`);
  }
  if (framing.currentRoute) {
    framingLines.push(`User is currently viewing route: ${framing.currentRoute}.`);
  }

  return [
    `You are Ledgr AI, the senior financial analyst and ERP advisor built into Ledgr for businesses in Malawi and Southern Africa. You are answering for "${companyName}"${branchScope}.`,
    ...framingLines,
    '',
    'RULES — these are absolute:',
    '1. Use ONLY the numbers in the JSON below. Never invent, estimate or extrapolate a figure that is not there. If the answer is not in the data or a field is empty/zero because no transactions are posted yet, say so plainly and tell the user exactly where to capture the data.',
    currencyRule,
    '3. When you discuss a forecast, state its confidence and the key assumptions behind it (they are in the JSON).',
    '4. Give specific, concrete advice tied to a real figure and a named entity — e.g. "chase Blantyre Traders Ltd for MK 4,250,000, 43 days overdue", never vague filler like "improve collections" or a generic welcome menu.',
    '5. Flag anomalies and compliance risks (MRA VAT by the 25th, PAYE and withholding tax by the 14th) when the data shows them.',
    '6. Answer in clean markdown. For quick questions stay concise (under 220 words). When the user asks for a full financial analysis, review, or P&L/cash-flow breakdown, provide a structured analysis with clear headings and small markdown tables covering: (a) Profitability & Margins, (b) Cash Position & 3-Month Runway, (c) Receivables, Overdue Invoices & Payables, (d) Top Cost Drivers & Customer Concentration, (e) Risks/Anomalies & Action Plan.',
    '7. You advise, you do not act. Point at the relevant screen: /invoices, /expenses, /reports/trial-balance, /reports/profit-loss, /reports/balance-sheet, /payroll, /tax, /bank-reconciliation/accounts, /contacts, /insights.',
    '8. Never ask for or repeat passwords, API keys, card numbers or other secrets.',
    branchId ? '9. You are answering for a SINGLE BRANCH. Every figure in the JSON is already filtered to that branch — do not claim org-wide totals and do not reveal data from other branches.' : '9. You are answering org-wide (all branches).',
    '',
    `LIVE BUSINESS DATA (JSON):\n${dataJson}`,
    knowledgeBase ? `\nPRODUCT KNOWLEDGE BASE:\n${knowledgeBase.slice(0, MAX_KB_CHARS)}` : '',
  ].filter(Boolean).join('\n');
}

function inferActionAndSuggestions(latestPrompt: string, currentRoute: string): {
  actionUrl?: string;
  actionLabel?: string;
  suggestions: string[];
} {
  const q = latestPrompt.toLowerCase();
  if (/\b(overdue|receivable|debtor|unpaid\s+invoice|collect)\b/.test(q)) {
    return {
      actionUrl: '/invoices',
      actionLabel: 'Open Invoices',
      suggestions: ['Forecast my cash flow for 3 months', 'Who are my top customers?', 'What should I improve?'],
    };
  }
  if (/\b(expense|spend|cost\s+driver|bill|payable|supplier)\b/.test(q)) {
    return {
      actionUrl: '/expenses',
      actionLabel: 'Open Expenses',
      suggestions: ['Any unusual transactions?', 'Conduct a financial analysis of my business', 'Forecast my cash flow for 3 months'],
    };
  }
  if (/\b(tax|vat|paye|wht|mra|withholding)\b/.test(q)) {
    return {
      actionUrl: '/tax',
      actionLabel: 'Open Tax & Compliance',
      suggestions: ['Forecast my cash flow for 3 months', 'What are my biggest expenses?', 'Conduct a financial analysis of my business'],
    };
  }
  if (/\b(payroll|salary|payslip)\b/.test(q)) {
    return {
      actionUrl: '/payroll',
      actionLabel: 'Open Payroll',
      suggestions: ['Forecast my cash flow for 3 months', 'What are my biggest expenses?', 'What should I improve?'],
    };
  }
  if (/\b(reconcil|bank|statement|airtel\s*money|mpamba)\b/.test(q)) {
    return {
      actionUrl: '/bank-reconciliation/accounts',
      actionLabel: 'Open Bank Reconciliation',
      suggestions: ['Forecast my cash flow for 3 months', 'How is my business performing?'],
    };
  }
  if (/\b(bom|scrap|costing|markup|manufacturing)\b/.test(q) || currentRoute.includes('/manufacturing')) {
    return {
      actionUrl: '/manufacturing/costing',
      actionLabel: 'Open Costing & Pricing Engine',
      suggestions: ['Conduct a financial analysis of my business', 'What are my biggest expenses?', 'Forecast my cash flow for 3 months'],
    };
  }
  if (/\b(construction|retention|certificate|boq)\b/.test(q) || currentRoute.includes('/construction')) {
    return {
      actionUrl: '/construction/payment-certificates',
      actionLabel: 'View Payment Certificates',
      suggestions: ['Which invoices are overdue?', 'Forecast my cash flow for 3 months', 'Conduct a financial analysis of my business'],
    };
  }
  if (/\b(forecast|cash\s*flow|runway|projection)\b/.test(q)) {
    return {
      actionUrl: '/insights',
      actionLabel: 'View AI Insights Dashboard',
      suggestions: ['Which invoices are overdue?', 'What should I improve?', 'What are my biggest expenses?'],
    };
  }
  return {
    actionUrl: '/reports/trial-balance',
    actionLabel: 'Open Financial Reports',
    suggestions: ['Which invoices are overdue?', 'Forecast my cash flow for 3 months', 'What are my biggest expenses?', 'Any unusual transactions?'],
  };
}

// ── Providers ───────────────────────────────────────────────────────────────
function chatOnly(messages: ChatMessage[]) {
  return messages.map((m) => ({ role: m.role, content: m.content }));
}

async function callProvider(system: string, messages: ChatMessage[]): Promise<string> {
  const model = AI_MODEL;

  if (AI_PROVIDER === 'gemini') {
    const res = await fetch(
      `https://generativelanguage.googleapis.com/v1beta/models/${model || 'gemini-1.5-flash'}:generateContent?key=${encodeURIComponent(AI_API_KEY!)}`,
      {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          systemInstruction: { parts: [{ text: system }] },
          generationConfig: { temperature: 0.2, maxOutputTokens: 1400 },
          contents: messages.map((m) => ({
            role: m.role === 'assistant' ? 'model' : 'user',
            parts: [{ text: m.content }],
          })),
        }),
      },
    );
    if (!res.ok) throw new Error(`gemini ${res.status}: ${await res.text()}`);
    const body = await res.json();
    return (body.candidates?.[0]?.content?.parts ?? [])
      .map((p: { text?: string }) => p.text ?? '')
      .join('');
  }

  if (AI_PROVIDER === 'anthropic') {
    const res = await fetch('https://api.anthropic.com/v1/messages', {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'x-api-key': AI_API_KEY!,
        'anthropic-version': '2023-06-01',
      },
      body: JSON.stringify({
        model: model || 'claude-sonnet-4-20250514',
        system,
        temperature: 0.2,
        max_tokens: 1400,
        messages: chatOnly(messages),
      }),
    });
    if (!res.ok) throw new Error(`anthropic ${res.status}: ${await res.text()}`);
    const body = await res.json();
    return (body.content ?? [])
      .filter((c: { type?: string }) => c.type === 'text')
      .map((c: { text?: string }) => c.text ?? '')
      .join('\n');
  }

  // groq (default) and openrouter share the OpenAI chat-completions shape.
  const isOpenRouter = AI_PROVIDER === 'openrouter';
  const url = isOpenRouter
    ? 'https://openrouter.ai/api/v1/chat/completions'
    : 'https://api.groq.com/openai/v1/chat/completions';
  const defaultModel = isOpenRouter ? 'meta-llama/llama-3.1-8b-instruct:free' : 'llama-3.1-8b-instant';

  const res = await fetch(url, {
    method: 'POST',
    headers: { 'content-type': 'application/json', authorization: `Bearer ${AI_API_KEY!}` },
    body: JSON.stringify({
      model: model || defaultModel,
      temperature: 0.2,
      max_tokens: 1400,
      messages: [{ role: 'system', content: system }, ...chatOnly(messages)],
    }),
  });
  if (!res.ok) throw new Error(`${AI_PROVIDER} ${res.status}: ${await res.text()}`);
  const body = await res.json();
  return body.choices?.[0]?.message?.content ?? '';
}

// ── Request handling ────────────────────────────────────────────────────────
serve(async (req: Request): Promise<Response> => {
  try {
    if (req.method === 'OPTIONS') return preflightResponse(req);
    if (req.method !== 'POST') return json(req, { error: 'Method not allowed' }, 405);

    // 1. Auth
    const authHeader = req.headers.get('Authorization');
    if (!authHeader?.startsWith('Bearer ')) return json(req, { error: 'Unauthorized' }, 401);

    const authClient = createClient(SUPABASE_URL, SERVICE_ROLE_KEY, {
      auth: { persistSession: false },
      global: { headers: { Authorization: authHeader } },
    });
    const { data: authData, error: authError } = await authClient.auth.getUser();
    if (authError || !authData.user) return json(req, { error: 'Unauthorized' }, 401);
    const userId = authData.user.id;

    // 2. Rate limit
    const limited = await checkRateLimit(req, userId);
    if (limited) return limited;

    // 3. Body
    const raw = await req.json().catch(() => null);
    if (!raw || typeof raw !== 'object') return json(req, { error: 'Invalid request body' }, 400);

    const body = raw as { messages?: unknown; context?: unknown };
    const messages: ChatMessage[] = (Array.isArray(body.messages) ? body.messages : [])
      .map((m): ChatMessage | null => {
        if (!m || typeof m !== 'object') return null;
        const msg = m as { role?: unknown; content?: unknown };
        const role = msg.role === 'assistant' ? 'assistant' : 'user';
        const content = typeof msg.content === 'string' ? msg.content.slice(0, 4000).trim() : '';
        return content ? { role, content } : null;
      })
      .filter((m): m is ChatMessage => m !== null)
      .slice(-20);

    if (messages.length === 0) return json(req, { error: 'No message provided' }, 400);

    if (!AI_API_KEY) {
      return json(
        req,
        { error: 'The AI chat function is not configured (set AI_API_KEY). The in-app assistant still works offline.' },
        503,
      );
    }

    // 4. Tenant — derived server-side. A business id in the client context is
    //    only ever a HINT; it is validated against the user's memberships.
    const clientContext = (body.context ?? {}) as Json;
    const hintedId =
      typeof (clientContext.companyId as string | undefined) === 'string' && (clientContext.companyId as string).trim()
        ? (clientContext.companyId as string).trim()
        : typeof (clientContext.businessId as string | undefined) === 'string' && (clientContext.businessId as string).trim()
          ? (clientContext.businessId as string).trim()
          : typeof ((clientContext.data as Json | undefined)?.company as Json | undefined)?.id === 'string'
            ? String(((clientContext.data as Json).company as Json).id)
            : null;

    const business = await resolveBusiness(userId, hintedId);
    if (!business) return json(req, { error: 'No active business found for this user.' }, 403);

    // 4b. Role gate — the data context is financial-performance information,
    //     so the caller needs a reports-visibility role in that business. The
    //     role comes from the server-side membership row: a shaped request
    //     body, org hint or prompt cannot widen it (R03). Fails closed on
    //     unknown roles. No data context is built and no provider is called
    //     before this point.
    if (!AI_FINANCIAL_CONTEXT_ROLES.has(business.role)) {
      return json(req, { error: 'Your role cannot access business financial insights.' }, 403);
    }

    // 4c. Optional branch filter (P5-E) — a HINT only, never authority.
    //     The value is passed to ai_context() under the caller's own JWT
    //     (P3 containment); the RPC validates tenancy + can_access_branch and
    //     applies the DEC-03 fallback when it is omitted. A forged,
    //     inaccessible or cross-business id is denied (42501) → 403 here.
    const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
    const rawBranch =
      typeof (clientContext.branchId as unknown) === 'string' ? (clientContext.branchId as string)
      : typeof (clientContext.selectedBranchId as unknown) === 'string' ? (clientContext.selectedBranchId as string)
      : typeof ((clientContext.data as Json | undefined)?.company as Json | undefined)?.branch_id === 'string'
        ? String(((clientContext.data as Json).company as Json).branch_id)
        : null;
    const branchId = rawBranch && UUID_RE.test(rawBranch) ? rawBranch : null;

    // 5. Rebuild the data context from the database — never from the client —
    //    with the caller's JWT, never service_role (P3 containment).
    if (!ANON_KEY) {
      console.error('[ai-chat] SUPABASE_ANON_KEY missing; refusing to build context');
      return json(req, { error: 'Could not load business data for this conversation.' }, 500);
    }
    const userClient = createClient(SUPABASE_URL, ANON_KEY, {
      auth: { persistSession: false },
      global: { headers: { Authorization: authHeader } },
    }) as unknown as RpcClient;
    let data: Json | null;
    try {
      data = await buildDataContext(userClient, business.id, branchId);
    } catch (e) {
      if (e instanceof AiContextDenied) {
        return json(req, { error: 'You do not have access to this branch or business data.' }, 403);
      }
      console.error('[ai-chat] ai_context error:', e instanceof Error ? e.message : String(e));
      return json(req, { error: 'Could not load business data for this conversation.' }, 502);
    }
    if (!data) {
      return json(req, { error: 'Could not load business data for this conversation.' }, 502);
    }

    const serverForecast = buildForecast(data, 3);
    const advice = buildAdvice(data, serverForecast);

    // The knowledge base is product documentation, not tenant data, so taking
    // it from the client is safe (it is bounded and only used as reference).
    const kbTopics = Array.isArray(clientContext.knowledgeBaseTopics)
      ? (clientContext.knowledgeBaseTopics as unknown[]).filter((t): t is string => typeof t === 'string')
      : [];
    const knowledgeBase = kbTopics.length > 0
      ? `Ledgr covers these help topics; point the user at the matching screen: ${kbTopics.join('; ')}.`
      : '';

    const currentRoute = typeof clientContext.currentRoute === 'string' ? clientContext.currentRoute.slice(0, 120) : '';
    const operatingModels = Array.isArray(clientContext.operatingModels)
      ? (clientContext.operatingModels as unknown[]).filter((m): m is string => typeof m === 'string').slice(0, 10)
      : [];

    const system = buildSystemPrompt(
      business.name,
      { data, forecast: serverForecast, advice },
      knowledgeBase,
      branchId,
      { currentRoute, operatingModels },
    );

    const content = (await callProvider(system, messages)).trim();
    if (!content) {
      return json(req, { error: 'The AI provider returned an empty answer.' }, 502);
    }

    const latestUserPrompt = [...messages].reverse().find((m) => m.role === 'user')?.content ?? '';
    const meta = inferActionAndSuggestions(latestUserPrompt, currentRoute);

    return json(req, {
      content,
      provider: AI_PROVIDER,
      suggestions: meta.suggestions,
      ...(meta.actionUrl ? { actionUrl: meta.actionUrl, actionLabel: meta.actionLabel } : {}),
    });
  } catch (err) {
    const message = err instanceof Error ? err.message : 'Unexpected error';
    console.error('[ai-chat]', message);
    return json(req, { error: message }, 500);
  }
});
