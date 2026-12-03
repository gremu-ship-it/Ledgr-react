// supabase/functions/create-invite-link/index.ts
//
// Generates a shareable invitation link for a business.
// Only owners and admins can create invitation links.
// Only owners can generate invitations for owner or admin roles.
//
// Body: { business_id: string, role: string, email?: string, phone?: string,
//         origin?: string }
// Returns: { success, invite_url, business_name, role, email, phone, expires_at }
//
// `phone` is the alternative restriction: the owner shares the link over
// WhatsApp/SMS from their own phone (no SMS gateway, no per-message cost) and
// only the account holding that number can accept it.

import { serve } from 'https://deno.land/std@0.224.0/http/server.ts';
import { createClient } from 'npm:@supabase/supabase-js@2';
import { corsHeadersForRequest } from '../_shared/cors.ts';
import { normalizePhone } from '../_shared/phone.ts';

const SUPABASE_URL = Deno.env.get('SUPABASE_URL')!;
const SERVICE_ROLE_KEY = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!;

let _req: Request | undefined;

const ALLOWED_ROLES = new Set([
  'owner',
  'admin',
  'accountant',
  'payroll_manager',
  'supervisor',
  'data_entry',
  'inventory_manager',
  'sales_clerk',
  'auditor',
  'viewer',
  'purchasing_officer',
  'warehouse_worker',
  'sales_manager',
  'customer_service_rep',
  'tax_compliance_officer',
  'treasury_manager',
  'asset_manager',
  'board_member',
  'branch_manager',
  // POS roles (user_role enum values added by 20260920000000_pos_module.sql)
  'manager',
  'cashier',
  'stock_clerk',
]);

function normalizeRole(input: string): string | null {
  const lower = (input || '').trim().toLowerCase();
  if (ALLOWED_ROLES.has(lower)) return lower;
  if (lower === 'staff') return 'accountant'; // Legacy alias
  return null;
}

const ALLOWED_CLINICAL_ROLES = new Set([
  'reception',
  'nurse',
  'clinician',
  'lab_tech',
  'radiologist',
  'pharmacist',
  'billing_clerk',
  'medical_director',
]);

const CLINICAL_ROLE_ALIASES: Record<string, string> = {
  doctor: 'clinician',
  physician: 'clinician',
  md: 'clinician',
  triage_nurse: 'nurse',
  triage: 'nurse',
  receptionist: 'reception',
  front_desk: 'reception',
  lab_technician: 'lab_tech',
  laboratory: 'lab_tech',
  radiology_tech: 'radiologist',
  pharmacy: 'pharmacist',
  hmo_clerk: 'billing_clerk',
  insurance_clerk: 'billing_clerk',
};

function normalizeClinicalRole(input: unknown): { ok: boolean; value: string | null } {
  if (input === undefined || input === null || String(input).trim() === '') {
    return { ok: true, value: null };
  }
  const normalized = String(input).trim().toLowerCase().replace(/[\s-]+/g, '_');
  const mapped = CLINICAL_ROLE_ALIASES[normalized] ?? normalized;
  if (ALLOWED_CLINICAL_ROLES.has(mapped)) {
    return { ok: true, value: mapped };
  }
  return { ok: false, value: null };
}

serve(async (req) => {
  _req = req;
  if (req.method === 'OPTIONS') {
    return new Response('ok', { headers: corsHeadersForRequest(_req) });
  }

  if (req.method !== 'POST') {
    return new Response(JSON.stringify({ error: 'Method not allowed' }), {
      status: 405,
      headers: { ...corsHeadersForRequest(_req), 'Content-Type': 'application/json' },
    });
  }

  try {
    const authHeader = req.headers.get('Authorization');
    if (!authHeader) {
      return new Response(JSON.stringify({ error: 'Missing Authorization header' }), {
        status: 401,
        headers: { ...corsHeadersForRequest(_req), 'Content-Type': 'application/json' },
      });
    }

    const callerClient = createClient(SUPABASE_URL, SERVICE_ROLE_KEY, {
      global: { headers: { Authorization: authHeader } },
      auth: { persistSession: false },
    });

    const { data: callerData, error: callerErr } = await callerClient.auth.getUser();
    if (callerErr || !callerData?.user) {
      return new Response(JSON.stringify({ error: 'Invalid or expired session' }), {
        status: 401,
        headers: { ...corsHeadersForRequest(_req), 'Content-Type': 'application/json' },
      });
    }

    const callerId = callerData.user.id;

    let body: {
      business_id?: string;
      role?: string;
      clinical_role?: string | null;
      email?: string;
      phone?: string;
      origin?: string;
    };
    try {
      body = await req.json();
    } catch {
      return new Response(JSON.stringify({ error: 'Invalid JSON body' }), {
        status: 400,
        headers: { ...corsHeadersForRequest(_req), 'Content-Type': 'application/json' },
      });
    }

    const businessId = (body.business_id || '').trim();
    const rawRole = (body.role || '').trim();
    const clinicalRoleParsed = normalizeClinicalRole(body.clinical_role);
    const rawPhone = body.phone ? body.phone.trim() : '';
    const phone = rawPhone ? normalizePhone(rawPhone) : null;
    const email = body.email && !phone ? body.email.trim().toLowerCase() : null;
    const origin = body.origin || '';

    if (!clinicalRoleParsed.ok) {
      return new Response(
        JSON.stringify({
          error: `Invalid clinical_role '${body.clinical_role}'. Allowed: ${Array.from(ALLOWED_CLINICAL_ROLES).join(', ')}`,
        }),
        {
          status: 400,
          headers: { ...corsHeadersForRequest(_req), 'Content-Type': 'application/json' },
        },
      );
    }
    const clinicalRole = clinicalRoleParsed.value;

    if (!businessId) {
      return new Response(JSON.stringify({ error: 'business_id is required' }), {
        status: 400,
        headers: { ...corsHeadersForRequest(_req), 'Content-Type': 'application/json' },
      });
    }

    if (rawPhone && !phone) {
      return new Response(
        JSON.stringify({
          error: 'A valid phone number is required (e.g. 0991234567 or +265991234567)',
        }),
        {
          status: 400,
          headers: { ...corsHeadersForRequest(_req), 'Content-Type': 'application/json' },
        },
      );
    }

    const role = normalizeRole(rawRole);
    if (!role) {
      return new Response(
        JSON.stringify({
          error: `Invalid role '${rawRole}'. Allowed: ${Array.from(ALLOWED_ROLES).join(', ')}`,
        }),
        {
          status: 400,
          headers: { ...corsHeadersForRequest(_req), 'Content-Type': 'application/json' },
        },
      );
    }

    const admin = createClient(SUPABASE_URL, SERVICE_ROLE_KEY, {
      auth: { persistSession: false },
    });

    // 1. Verify caller membership and role
    const { data: callerMembership, error: membershipErr } = await admin
      .from('business_users')
      .select('role, is_active')
      .eq('business_id', businessId)
      .eq('user_id', callerId)
      .eq('is_active', true)
      .maybeSingle();

    if (membershipErr) {
      return new Response(JSON.stringify({ error: `Failed to verify membership: ${membershipErr.message}` }), {
        status: 500,
        headers: { ...corsHeadersForRequest(_req), 'Content-Type': 'application/json' },
      });
    }

    if (!callerMembership) {
      return new Response(JSON.stringify({ error: 'You are not a member of this business' }), {
        status: 403,
        headers: { ...corsHeadersForRequest(_req), 'Content-Type': 'application/json' },
      });
    }

    const callerRole = callerMembership.role;

    // 2. Only owners can assign owner or admin
    if ((role === 'owner' && callerRole !== 'owner') || (role === 'admin' && callerRole !== 'owner')) {
      return new Response(
        JSON.stringify({
          error: `Only business owners can invite users to the '${role}' role. Your role is '${callerRole}'.`,
        }),
        {
          status: 403,
          headers: { ...corsHeadersForRequest(_req), 'Content-Type': 'application/json' },
        },
      );
    }

    // 3. Caller must be owner or admin to invite anyone
    if (!['owner', 'admin'].includes(callerRole)) {
      return new Response(JSON.stringify({ error: 'Only owners and admins can create invitation links' }), {
        status: 403,
        headers: { ...corsHeadersForRequest(_req), 'Content-Type': 'application/json' },
      });
    }

    // 4. Fetch business details
    const { data: business, error: bizErr } = await admin
      .from('businesses')
      .select('name')
      .eq('id', businessId)
      .maybeSingle();

    if (bizErr || !business) {
      return new Response(JSON.stringify({ error: 'Business not found' }), {
        status: 404,
        headers: { ...corsHeadersForRequest(_req), 'Content-Type': 'application/json' },
      });
    }

    // 5. Generate a secure 32-byte hex token
    const bytes = new Uint8Array(32);
    crypto.getRandomValues(bytes);
    const token = Array.from(bytes)
      .map((b) => b.toString(16).padStart(2, '0'))
      .join('');

    const now = new Date();
    const expiresAt = new Date(now.getTime() + 7 * 24 * 60 * 60 * 1000).toISOString();

    // 6. Insert the invitation
    const { error: insertErr } = await admin
      .from('business_invitations')
      .insert({
        business_id: businessId,
        email: email || null,
        phone: phone || null,
        role,
        clinical_role: clinicalRole,
        token,
        invited_by: callerId,
        invited_at: now.toISOString(),
        expires_at: expiresAt,
      });

    if (insertErr) {
      return new Response(JSON.stringify({ error: `Failed to insert invitation: ${insertErr.message}` }), {
        status: 500,
        headers: { ...corsHeadersForRequest(_req), 'Content-Type': 'application/json' },
      });
    }

    // 7. Construct dynamic accept URL
    const targetOrigin = origin || 'http://localhost:5173';
    const inviteUrl = `${targetOrigin}/accept-invitation?token=${token}`;

    return new Response(
      JSON.stringify({
        success: true,
        invite_url: inviteUrl,
        business_name: business?.name ?? null,
        role,
        clinical_role: clinicalRole,
        email,
        phone,
        expires_at: expiresAt,
      }),
      {
        status: 200,
        headers: { ...corsHeadersForRequest(_req), 'Content-Type': 'application/json' },
      },
    );
  } catch (err) {
    console.error('create-invite-link error', err);
    return new Response(JSON.stringify({ error: (err as Error).message }), {
      status: 500,
      headers: { ...corsHeadersForRequest(_req), 'Content-Type': 'application/json' },
    });
  }
});
