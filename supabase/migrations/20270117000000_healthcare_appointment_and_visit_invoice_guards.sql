-- ============================================================================
-- 20270117000000_healthcare_appointment_and_visit_invoice_guards.sql
-- WP-09 (+DEF-17):
--   1. Prevent overlapping scheduled appointments per business + provider + slot
--      using a GiST exclusion constraint over tsrange.
--   2. Add invoices.visit_id + invoices.is_copay and enforce a partial unique
--      index (business_id, visit_id) preventing duplicate active primary
--      invoices per visit.
-- ============================================================================

CREATE EXTENSION IF NOT EXISTS btree_gist;

CREATE OR REPLACE FUNCTION public._hc_appt_slot_range(
  p_date date,
  p_start time without time zone,
  p_end time without time zone
)
RETURNS tsrange
LANGUAGE sql
IMMUTABLE
AS $$
  SELECT tsrange(
    (p_date + p_start),
    (p_date + CASE
      WHEN p_end IS NOT NULL AND p_end > p_start THEN p_end
      ELSE p_start + interval '30 minutes'
    END),
    '[)'
  );
$$;

ALTER TABLE public.healthcare_appointments
  DROP CONSTRAINT IF EXISTS uq_healthcare_appointments_provider_slot;

ALTER TABLE public.healthcare_appointments
  ADD CONSTRAINT uq_healthcare_appointments_provider_slot
  EXCLUDE USING gist (
    business_id WITH =,
    doctor_id WITH =,
    public._hc_appt_slot_range(appointment_date, start_time, end_time) WITH &&
  )
  WHERE (doctor_id IS NOT NULL AND status NOT IN ('cancelled', 'no_show'));

ALTER TABLE public.invoices
  ADD COLUMN IF NOT EXISTS visit_id uuid NULL REFERENCES public.patient_visits(id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS is_copay boolean NOT NULL DEFAULT false;

-- Safe backfill from patient_visits links when unambiguous
UPDATE public.invoices AS i
   SET visit_id = pv.id,
       is_copay = false
  FROM public.patient_visits AS pv
 WHERE pv.invoice_id = i.id
   AND pv.business_id = i.business_id
   AND i.visit_id IS NULL
   AND NOT EXISTS (
     SELECT 1
       FROM public.invoices AS dup
      WHERE dup.business_id = i.business_id
        AND dup.visit_id = pv.id
        AND dup.is_copay = false
        AND dup.deleted_at IS NULL
        AND dup.status NOT IN ('void', 'credit_note')
        AND dup.id <> i.id
   );

UPDATE public.invoices AS i
   SET visit_id = pv.id,
       is_copay = true
  FROM public.patient_visits AS pv
 WHERE pv.copay_invoice_id = i.id
   AND pv.business_id = i.business_id
   AND i.visit_id IS NULL;

CREATE UNIQUE INDEX IF NOT EXISTS uq_invoices_visit_id_active
  ON public.invoices (business_id, visit_id)
  WHERE visit_id IS NOT NULL
    AND is_copay = false
    AND deleted_at IS NULL
    AND status NOT IN ('void', 'credit_note');

CREATE INDEX IF NOT EXISTS idx_invoices_visit_id
  ON public.invoices (business_id, visit_id)
  WHERE visit_id IS NOT NULL;
