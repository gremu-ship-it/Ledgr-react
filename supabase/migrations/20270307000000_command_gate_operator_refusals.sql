-- B-15 command gates are intentional operator refusals, not database privilege
-- failures. Keep the role matrix, message, and no-enumeration ordering intact;
-- only these six explicit raises change SQLSTATE. Preserve live function bodies
-- (including any other production-only fixes) and fail closed on shape drift.
DO $migration$
DECLARE
  item record;
  definition text;
  old_raise text;
  new_raise text;
BEGIN
  FOR item IN SELECT * FROM (VALUES
    ('public.calculate_pay_run(uuid,date,date,date)', 'You do not have permission to calculate payroll for this business.'),
    ('public.post_pay_run(uuid)', 'You do not have permission to post payroll for this business.'),
    ('public.reverse_pay_run(uuid)', 'You do not have permission to reverse payroll for this business.'),
    ('public.submit_leave_request(uuid,uuid,uuid,date,date,numeric,text)', 'Permission denied.'),
    ('public.approve_leave_request(uuid,boolean)', 'Permission denied.'),
    ('public.accrue_leave(uuid,integer,integer)', 'You do not have permission to accrue leave for this business.')
  ) AS commands(signature, message)
  LOOP
    SELECT pg_get_functiondef(to_regprocedure(item.signature)) INTO definition;
    IF definition IS NULL THEN
      RAISE EXCEPTION 'Missing expected command %', item.signature;
    END IF;
    old_raise := format('RAISE EXCEPTION %L USING ERRCODE = %L;', item.message, '42501');
    new_raise := format('RAISE EXCEPTION %L USING ERRCODE = %L;', item.message, 'P0001');
    IF (length(definition) - length(replace(definition, old_raise, ''))) / length(old_raise) <> 1 THEN
      RAISE EXCEPTION 'Unexpected authority gate in %; refusing to modify function', item.signature;
    END IF;
    EXECUTE replace(definition, old_raise, new_raise);
  END LOOP;
END;
$migration$;
