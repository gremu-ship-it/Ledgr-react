-- 20270223000000 changed this write-capable RPC to STABLE; PostgREST then
-- routes it through a read-only transaction and its counter UPDATE fails with SQLSTATE 25006.
-- Change only volatility: ALTER FUNCTION preserves the body, SECURITY DEFINER,
-- pinned search_path, ownership and the existing EXECUTE grants.
ALTER FUNCTION public.reserve_next_document_number(uuid, text) VOLATILE;

-- Ask PostgREST to refresh the cached function metadata after deployment.
NOTIFY pgrst, 'reload schema';
