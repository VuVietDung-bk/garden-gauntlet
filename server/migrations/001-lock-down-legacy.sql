-- Safe to apply on its own while the legacy Node server still uses the table owner.
DO $$
DECLARE
  api_role name;
BEGIN
  IF to_regclass('public.gg_store') IS NULL THEN
    RETURN;
  END IF;

  ALTER TABLE public.gg_store ENABLE ROW LEVEL SECURITY;
  REVOKE ALL PRIVILEGES ON TABLE public.gg_store FROM PUBLIC;
  REVOKE ALL PRIVILEGES (id, doc) ON TABLE public.gg_store FROM PUBLIC;
  FOR api_role IN
    SELECT rolname FROM pg_roles WHERE rolname IN ('anon', 'authenticated', 'service_role')
  LOOP
    EXECUTE format('REVOKE ALL PRIVILEGES ON TABLE public.gg_store FROM %I', api_role);
    EXECUTE format('REVOKE ALL PRIVILEGES (id, doc) ON TABLE public.gg_store FROM %I', api_role);
  END LOOP;
END
$$;
