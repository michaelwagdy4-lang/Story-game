-- Service-role table privileges
--
-- The Worker authenticates to PostgREST with the service role and reads
-- `profiles`, `stories`, `story_stages`, `cards` (which hold the answers) and
-- the room tables directly. `20261130120200_storyquest_rls.sql` grants
-- operations to `anon` and `authenticated` only, so on a project without
-- Supabase's default privileges for `service_role` every Worker query fails
-- with `permission denied for table <name>` (PostgREST 403) even though the
-- key itself is valid.
--
-- `service_role` keeps BYPASSRLS; this file only adds the missing object
-- privileges. It grants nothing new to `anon` or `authenticated`, so the
-- browser read-only surface is unchanged.

grant usage on schema public to service_role;

grant all privileges on all tables in schema public to service_role;
grant all privileges on all sequences in schema public to service_role;
grant all privileges on all routines in schema public to service_role;

-- Keep working for objects created by later migrations in this schema.
alter default privileges in schema public grant all on tables to service_role;
alter default privileges in schema public grant all on sequences to service_role;
alter default privileges in schema public grant all on routines to service_role;
