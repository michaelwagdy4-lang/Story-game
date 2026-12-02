-- Browser-role and Worker default privilege hardening
--
-- Read-only inspection of the live project showed Supabase's default ACL for
-- tables created by `postgres` in `public` was
--   anon=Dxtm, authenticated=Dxtm, service_role=Dxtm
-- i.e. TRUNCATE, REFERENCES, TRIGGER and MAINTAIN for every role, and the four
-- tables added by `20261130140000` inherited exactly that.
--
-- `20261130150000` removed the destructive half for `service_role`. This
-- migration does the same for the browser roles and for the schema default, so
-- a table created by a later migration cannot silently hand TRUNCATE to `anon`
-- or `authenticated`. Data privileges are untouched: the browser surface keeps
-- exactly the SELECT/INSERT/UPDATE grants that `20261130120200` defines, and
-- MAINTAIN (VACUUM/ANALYZE only) is left alone.
--
-- No Worker query and no browser flow needs TRUNCATE, REFERENCES or TRIGGER.

revoke truncate, references, trigger on all tables in schema public from anon, authenticated;

alter default privileges for role postgres in schema public
  revoke truncate, references, trigger on tables from anon, authenticated;
alter default privileges for role postgres in schema public
  revoke truncate, references, trigger on tables from service_role;
