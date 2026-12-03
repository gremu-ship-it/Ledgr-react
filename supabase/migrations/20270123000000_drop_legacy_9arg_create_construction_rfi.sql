-- WP-18: Construction-co-signed cleanup removing the superseded 9-argument
-- public.create_construction_rfi(uuid, uuid, uuid, text, text, text, text, date, text)
-- overload (created in 20261030115023_construction_rfis_5b4a.sql and superseded by
-- the 13-argument signature in 20261129000000_extend_construction_rfis.sql).
-- Safe and idempotent across clean local replay, staging, and production.

DROP FUNCTION IF EXISTS public.create_construction_rfi(
  uuid,
  uuid,
  uuid,
  text,
  text,
  text,
  text,
  date,
  text
);

NOTIFY pgrst, 'reload schema';
