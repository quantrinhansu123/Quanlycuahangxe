BEGIN;

CREATE OR REPLACE FUNCTION public.app_can_use_zns(p_manage_connection boolean DEFAULT false)
RETURNS boolean
LANGUAGE plpgsql STABLE SECURITY DEFINER
SET search_path = pg_catalog
AS $$
DECLARE
  actor_id uuid := public.current_app_nhan_su_uuid();
  position_key text;
  branch_key text;
  rules jsonb;
  allowed jsonb;
BEGIN
  IF actor_id IS NULL THEN RETURN false; END IF;
  IF public.is_app_payroll_manager() THEN RETURN true; END IF;
  IF p_manage_connection IS DISTINCT FROM false THEN RETURN false; END IF;

  SELECT lower(btrim(vi_tri)), lower(btrim(co_so))
  INTO position_key, branch_key
  FROM public.nhan_su WHERE id = actor_id;
  IF NOT FOUND OR coalesce(position_key, '') = ''
     OR position_key LIKE '%kỹ thuật%' OR position_key LIKE '%ky thuat%' THEN
    RETURN false;
  END IF;

  IF coalesce(branch_key, '') IN ('', 'tất cả', 'tat ca') THEN branch_key := '*'; END IF;
  SELECT permissions INTO rules FROM public.app_view_permissions WHERE id;
  allowed := coalesce(
    rules -> (branch_key || '::' || position_key),
    rules -> ('*::' || position_key),
    rules -> position_key,
    '[]'::jsonb
  );
  RETURN jsonb_typeof(allowed) = 'array' AND allowed ? 'zns-gui-hang-loat';
END;
$$;

REVOKE ALL ON FUNCTION public.app_can_use_zns(boolean) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.app_can_use_zns(boolean) TO anon, authenticated;

-- These tables are used directly by the bulk-send screen. Existing policies
-- still apply, and service-role handlers and the signed webhook retain access.
DO $policies$
DECLARE
  table_name text;
BEGIN
  FOREACH table_name IN ARRAY ARRAY['zns_chien_dich', 'zns_gui_log', 'zns_danh_gia'] LOOP
    EXECUTE format('ALTER TABLE public.%I ENABLE ROW LEVEL SECURITY', table_name);
    EXECUTE format('DROP POLICY IF EXISTS app_zns_view_permission ON public.%I', table_name);
    EXECUTE format(
      'CREATE POLICY app_zns_view_permission ON public.%I AS RESTRICTIVE FOR ALL TO anon, authenticated
       USING ((SELECT public.app_can_use_zns())) WITH CHECK ((SELECT public.app_can_use_zns()))',
      table_name
    );
  END LOOP;
END;
$policies$;

NOTIFY pgrst, 'reload schema';
COMMIT;
