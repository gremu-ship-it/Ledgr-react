// supabase/functions/list-team-members/index.ts
// Returns team members for a business with email/phone + profile, bypassing RLS
// limitation that anonymous users cannot join auth.users.
//
// Body: { business_id }
// Requires caller to be a member (any role) of the business.

import { serve } from 'https://deno.land/std@0.224.0/http/server.ts';
import { createClient } from 'npm:@supabase/supabase-js@2';
import { corsHeadersForRequest } from '../_shared/cors.ts';
import { isPhoneLoginEmail } from '../_shared/phone.ts';

const SUPABASE_URL = Deno.env.get('SUPABASE_URL')!;
const SERVICE_ROLE_KEY = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!;

let _req: Request | undefined;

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
      return new Response(JSON.stringify({ error: 'Invalid session' }), {
        status: 401,
        headers: { ...corsHeadersForRequest(_req), 'Content-Type': 'application/json' },
      });
    }

    const callerId = callerData.user.id;

    const body = await req.json().catch(() => ({}));
    const businessId = (body.business_id || '').trim();
    if (!businessId) {
      return new Response(JSON.stringify({ error: 'business_id required' }), {
        status: 400,
        headers: { ...corsHeadersForRequest(_req), 'Content-Type': 'application/json' },
      });
    }

    const admin = createClient(SUPABASE_URL, SERVICE_ROLE_KEY, {
      auth: { persistSession: false },
    });

    // Verify caller membership
    const { data: callerMembership } = await admin
      .from('business_users')
      .select('role')
      .eq('business_id', businessId)
      .eq('user_id', callerId)
      .eq('is_active', true)
      .maybeSingle();

    if (!callerMembership) {
      return new Response(JSON.stringify({ error: 'Not a member of this business' }), {
        status: 403,
        headers: { ...corsHeadersForRequest(_req), 'Content-Type': 'application/json' },
      });
    }

    // Fetch business_users (include invitation expiry & clinical_role)
    const { data: members, error: membersErr } = await admin
      .from('business_users')
      .select('id, user_id, role, clinical_role, is_active, invited_at, accepted_at, invitation_token, invitation_expires_at, created_at')
      .eq('business_id', businessId)
      .order('created_at', { ascending: true });

    if (membersErr) {
      return new Response(JSON.stringify({ error: membersErr.message }), {
        status: 500,
        headers: { ...corsHeadersForRequest(_req), 'Content-Type': 'application/json' },
      });
    }

    type BusinessUserRow = {
      id: string;
      user_id: string;
      role: string;
      clinical_role?: string | null;
      is_active: boolean;
      invited_at: string | null;
      accepted_at: string | null;
      invitation_token: string | null;
      invitation_expires_at: string | null;
      created_at: string;
    };
    const userIds = (members ?? []).map((m: BusinessUserRow) => m.user_id);
    if (userIds.length === 0) {
      return new Response(JSON.stringify({ members: [] }), {
        status: 200,
        headers: { ...corsHeadersForRequest(_req), 'Content-Type': 'application/json' },
      });
    }

    // Fetch profiles. `phone` is the fallback identity for a phone-provisioned
    // member: the number only lands on auth.users when GoTrue accepts it, and it
    // always lands on the profile (see ensureProfile in invite-team-member).
    const { data: profiles } = await admin
      .from('user_profiles')
      .select('id, full_name, avatar_url, phone')
      .in('id', userIds);

    type ProfileRow = {
      id: string;
      full_name: string | null;
      avatar_url: string | null;
      phone: string | null;
    };
    const profileMap = new Map((profiles ?? []).map((p: ProfileRow) => [p.id, p]));

    // Fetch emails + phones via Auth Admin — batch lookup by listing? We'll
    // paginate and filter to needed ids for efficiency.
    // For small teams (< 20) it's cheap to list up to 100 users and match.
    // For larger, we list pages until we found all ids or hit limit.
    const authMap = new Map<string, { email: string | null; phone: string | null }>();
    let page = 1;
    const perPage = 100;
    const needed = new Set(userIds);
    let attempts = 0;
    while (needed.size > 0 && attempts < 10) {
      const { data, error } = await admin.auth.admin.listUsers({ page, perPage });
      if (error) break;
      const users = data?.users ?? [];
      for (const u of users) {
        if (needed.has(u.id)) {
          // A phone-provisioned account's email is synthetic
          // (265991234567@phone.ledgr.app) and means nothing to a reader, so
          // the number is the identity we surface and the address is dropped.
          const rawEmail = u.email ?? null;
          authMap.set(u.id, {
            email: isPhoneLoginEmail(rawEmail) ? null : rawEmail,
            // GoTrue stores an empty string, not null, for an account created
            // without a phone — normalise so the profile fallback kicks in.
            phone: u.phone || null,
          });
          needed.delete(u.id);
        }
      }
      if (users.length < perPage) break;
      page++;
      attempts++;
    }

    // Build enriched members
    const enriched = (members ?? []).map((m: BusinessUserRow) => ({
      id: m.id,
      user_id: m.user_id,
      role: m.role,
      clinical_role: m.clinical_role ?? null,
      is_active: m.is_active,
      invited_at: m.invited_at,
      accepted_at: m.accepted_at,
      invitation_token: m.invitation_token,
      invitation_expires_at: m.invitation_expires_at,
      created_at: m.created_at,
      email: authMap.get(m.user_id)?.email ?? null,
      phone: authMap.get(m.user_id)?.phone ?? profileMap.get(m.user_id)?.phone ?? null,
      full_name: profileMap.get(m.user_id)?.full_name ?? null,
      avatar_url: profileMap.get(m.user_id)?.avatar_url ?? null,
    }));

    return new Response(JSON.stringify({ members: enriched }), {
      status: 200,
      headers: { ...corsHeadersForRequest(_req), 'Content-Type': 'application/json' },
    });
  } catch (err) {
    return new Response(JSON.stringify({ error: (err as Error).message }), {
      status: 500,
      headers: { ...corsHeadersForRequest(_req), 'Content-Type': 'application/json' },
    });
  }
});
