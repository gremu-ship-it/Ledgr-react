-- DISPOSABLE TEST PLATFORM ONLY. Not a product migration.
-- Model the production postgres-owner defaults for newly created public objects.
-- Subsequent migrations may revoke or alter these privileges.
create role anon nologin;
create role authenticated nologin;
create role service_role nologin bypassrls;
create role authenticator nologin;
grant anon, authenticated, service_role to authenticator;
create schema auth;
create table auth.users(id uuid primary key, email text, raw_user_meta_data jsonb, created_at timestamptz default now());
create function auth.uid() returns uuid language sql stable as $$
 select nullif(current_setting('request.jwt.claim.sub', true), '')::uuid $$;
create function auth.role() returns text language sql stable as $$
 select current_setting('request.jwt.claim.role', true) $$;
grant usage on schema auth, public to anon, authenticated, service_role;
-- Do not grant application roles SELECT on auth.users. Match the hosted
-- postgres role's public-schema defaults, including its TRUNCATE revocation.
alter default privileges in schema public grant all on tables to anon, authenticated, service_role;
alter default privileges in schema public revoke truncate on tables from anon, authenticated;
alter default privileges in schema public grant all on sequences to anon, authenticated, service_role;
alter default privileges in schema public grant execute on functions to anon, authenticated, service_role;
create schema storage;
create table storage.buckets(id text primary key, name text, public boolean default false, file_size_limit bigint, allowed_mime_types text[]);
create table storage.objects(id uuid primary key default gen_random_uuid(), bucket_id text, name text, owner uuid, created_at timestamptz default now());
alter table storage.objects enable row level security;
create function storage.foldername(name text) returns text[] language sql immutable as $$
 select (string_to_array(name, '/'))[1:array_length(string_to_array(name, '/'),1)-1] $$;
grant usage on schema storage to anon, authenticated, service_role;
-- Minimal platform object API privileges, not public application-table grants.
grant select, insert, update, delete on storage.objects to authenticated, service_role;
grant select on storage.objects to anon;
create schema extensions;
create extension pgcrypto with schema extensions;
create extension pg_trgm;
-- No scheduler or network execution: platform contracts intentionally unavailable.
create schema cron;
create table cron.job(jobid bigint generated always as identity primary key, jobname text unique, schedule text, command text, active boolean default true);
create function cron.schedule(name text, schedule text, command text) returns bigint language plpgsql as $$
 declare v bigint; begin
 insert into cron.job(jobname,schedule,command) values(name,schedule,command)
 on conflict(jobname) do update set schedule=excluded.schedule,command=excluded.command returning jobid into v;
 return v; end $$;
-- Remaining pg_cron entry points, faithful to pg_cron 1.5+ semantics (NULL in
-- alter_job means "leave this field unchanged"; unschedule reports whether a
-- job was deleted). Migrations must reach the scheduler only through these
-- functions — a bare `update cron.job` is refused for the hosted `db push`
-- role (docs/database/database-operations.md §9.9).
create function cron.unschedule(job_name text) returns boolean language plpgsql as $$
 begin
 delete from cron.job where jobname = job_name;
 return found; end $$;
create function cron.unschedule(job_id bigint) returns boolean language plpgsql as $$
 begin
 delete from cron.job where jobid = job_id;
 return found; end $$;
create function cron.alter_job(job_id bigint, schedule text default null, command text default null,
 database text default null, username text default null, active boolean default null) returns void language plpgsql as $$
 begin
 update cron.job
 set schedule = coalesce(schedule, schedule),
 command = coalesce(command, command),
 active = coalesce(active, active)
 where jobid = job_id;
 if not found then
 raise exception 'could not find valid entry for job %', job_id using errcode = '42704'; end if; end $$;
create schema net;
create function net.http_post(url text, headers jsonb default '{}', body jsonb default '{}', timeout_milliseconds integer default 5000)
 returns bigint language plpgsql as $$ begin raise exception 'R13 platform network disabled'; end $$;
