-- Shared view configuration. Writes require a verified application manager session.
CREATE TABLE IF NOT EXISTS public.app_view_permissions (
  id boolean PRIMARY KEY DEFAULT true CHECK (id),
  permissions jsonb NOT NULL DEFAULT '{}'::jsonb,
  updated_at timestamptz NOT NULL DEFAULT now()
);
ALTER TABLE public.app_view_permissions ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.app_view_permissions FROM PUBLIC, anon, authenticated;

CREATE OR REPLACE FUNCTION public.get_app_view_permissions()
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
BEGIN
  IF public.current_app_nhan_su_uuid() IS NULL THEN
    RAISE EXCEPTION 'Invalid application session' USING ERRCODE = '42501';
  END IF;
  RETURN COALESCE((SELECT permissions FROM public.app_view_permissions WHERE id = true), '{}'::jsonb);
END $$;

CREATE OR REPLACE FUNCTION public.save_app_view_permissions(p_permissions jsonb)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
BEGIN
  IF NOT public.is_app_payroll_manager() THEN
    RAISE EXCEPTION 'Manager permission required' USING ERRCODE = '42501';
  END IF;
  IF jsonb_typeof(p_permissions) IS DISTINCT FROM 'object' OR EXISTS (
    SELECT 1 FROM jsonb_each(p_permissions) AS entry WHERE jsonb_typeof(entry.value) <> 'array'
  ) THEN
    RAISE EXCEPTION 'Invalid permissions';
  END IF;
  INSERT INTO public.app_view_permissions(id, permissions, updated_at)
  VALUES (true, p_permissions, now())
  ON CONFLICT (id) DO UPDATE SET permissions = EXCLUDED.permissions, updated_at = EXCLUDED.updated_at;
END $$;
REVOKE ALL ON FUNCTION public.get_app_view_permissions() FROM PUBLIC;
REVOKE ALL ON FUNCTION public.save_app_view_permissions(jsonb) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.get_app_view_permissions() TO anon, authenticated;
GRANT EXECUTE ON FUNCTION public.save_app_view_permissions(jsonb) TO anon, authenticated;
