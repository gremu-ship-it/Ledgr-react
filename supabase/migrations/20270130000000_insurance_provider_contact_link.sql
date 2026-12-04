-- ============================================================================
-- 20270130000000_insurance_provider_contact_link.sql
-- HEALTH-004 Tier-1 (Option C follow-up): link insurance providers to the AR
-- customer contact their invoices are issued to.
-- ============================================================================
-- WHY
--   The healthcare billing form invoices through Ledgr Invoicing, and
--   invoices.contact_id is a NOT NULL FK to public.contacts. Insurance
--   providers live in their own table (insurance_providers) and were invisible
--   to the payer picker, so a clinic could register an insurer and still be
--   unable to issue an insurer invoice. This migration adds the link column;
--   the provisioning logic lives in insuranceService (create/update) and the
--   idempotent demo backfill lives in scripts/demo/seed_healthcare_payer_contacts.sql.
--
-- WHAT IT DOES (idempotent; STRUCTURAL ONLY — no data writes)
--   1. insurance_providers.contact_id uuid -> contacts(id) ON DELETE SET NULL.
--   2. Partial unique index: at most one provider per contact.
--   3. Column comment documenting the lifecycle.
--   No RLS changes (table policies untouched); contacts policies untouched;
--   no realtime publication changes.
--
-- PRECONDITIONS
--   public.contacts and public.insurance_providers exist (base schema /
--   healthcare foundation), and are replayed in the repository's normal order.
--
-- ROLLBACK / CONTAINMENT
--   drop index if exists public.uq_insurance_providers_contact_id;
--   alter table public.insurance_providers drop column if exists contact_id;
--   (Additive only — dropping loses the links, nothing else.)
-- ============================================================================

alter table public.insurance_providers
  add column if not exists contact_id uuid
  references public.contacts(id) on delete set null;

create unique index if not exists uq_insurance_providers_contact_id
  on public.insurance_providers (contact_id)
  where contact_id is not null;

comment on column public.insurance_providers.contact_id is
  'AR contact (public.contacts, contact_type customer) that payer invoices are issued to. Provisioned by insuranceService.createInsuranceProvider; name/active synced on update. NULL until linked (legacy rows: run scripts/demo/seed_healthcare_payer_contacts.sql).';