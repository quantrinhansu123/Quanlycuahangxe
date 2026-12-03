import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { PGlite } from '@electric-sql/pglite';

test('ZNS follows saved role rules while OAuth remains manager-only', async () => {
  const db = new PGlite();
  try {
    await db.exec(`
      CREATE ROLE anon; CREATE ROLE authenticated;
      CREATE TABLE public.nhan_su (id uuid PRIMARY KEY, vi_tri text, co_so text);
      INSERT INTO public.nhan_su VALUES
        ('00000000-0000-0000-0000-000000000001', 'Quản lý', 'Cơ sở Bắc Ninh'),
        ('00000000-0000-0000-0000-000000000002', 'Bán hàng', 'Cơ sở Bắc Giang'),
        ('00000000-0000-0000-0000-000000000003', 'Bán hàng', 'Cơ sở Bắc Ninh'),
        ('00000000-0000-0000-0000-000000000004', 'Kế toán', 'Cơ sở Bắc Giang'),
        ('00000000-0000-0000-0000-000000000005', 'Kỹ thuật viên', 'Cơ sở Bắc Giang');
      CREATE TABLE public.zns_chien_dich (id integer PRIMARY KEY);
      CREATE TABLE public.zns_gui_log (id integer PRIMARY KEY);
      CREATE TABLE public.zns_danh_gia (id integer PRIMARY KEY);
      DO $setup$
      DECLARE name text;
      BEGIN
        FOREACH name IN ARRAY ARRAY['zns_chien_dich', 'zns_gui_log', 'zns_danh_gia'] LOOP
          EXECUTE format('GRANT SELECT, INSERT ON public.%I TO anon, authenticated', name);
          EXECUTE format('CREATE POLICY old_permissive ON public.%I FOR ALL USING (true)', name);
          EXECUTE format('INSERT INTO public.%I VALUES (1)', name);
        END LOOP;
      END;
      $setup$;
      CREATE FUNCTION public.current_app_nhan_su_uuid() RETURNS uuid LANGUAGE sql STABLE AS $$
        SELECT CASE current_setting('test.actor', true)
          WHEN 'manager' THEN '00000000-0000-0000-0000-000000000001'::uuid
          WHEN 'sales' THEN '00000000-0000-0000-0000-000000000002'::uuid
          WHEN 'branch-override' THEN '00000000-0000-0000-0000-000000000003'::uuid
          WHEN 'accounting' THEN '00000000-0000-0000-0000-000000000004'::uuid
          WHEN 'technician' THEN '00000000-0000-0000-0000-000000000005'::uuid
        END;
      $$;
      CREATE FUNCTION public.is_app_payroll_manager() RETURNS boolean LANGUAGE sql STABLE AS $$
        SELECT current_setting('test.actor', true) = 'manager';
      $$;
    `);
    const original = readFileSync('supabase/migrations/202612030001_shared_view_permissions.sql', 'utf8');
    const followup = readFileSync('supabase/migrations/202612030002_enforce_zns_permissions.sql', 'utf8');
    const rules = {
      '*::bán hàng': ['dashboard', 'cham-cong', 'zns-gui-hang-loat'],
      'cơ sở bắc ninh::bán hàng': [],
      '*::kỹ thuật viên': ['zns-gui-hang-loat'],
    };
    const actor = name => db.query("SELECT set_config('test.actor', $1, false)", [name]);
    const value = async (sql, params) => Object.values((await db.query(sql, params)).rows[0])[0];
    await db.exec(original);
    await actor('manager');
    await db.query('SELECT public.save_app_view_permissions($1::jsonb)', [rules]);
    await db.exec(followup);
    await db.exec('SET ROLE anon');
    assert.deepEqual(await value('SELECT public.get_app_view_permissions()'), rules);
    for (const [name, canUse, canConnect] of [
      ['manager', true, true],
      ['sales', true, false],
      ['branch-override', false, false],
      ['accounting', false, false],
      ['technician', false, false],
      ['missing', false, false],
    ]) {
      await actor(name);
      assert.equal(await value('SELECT public.app_can_use_zns()'), canUse, name);
      assert.equal(await value('SELECT public.app_can_use_zns(true)'), canConnect, name);
      assert.equal(await value('SELECT count(*)::int FROM public.zns_chien_dich'), Number(canUse), name);
      assert.equal(await value('SELECT count(*)::int FROM public.zns_gui_log'), Number(canUse), name);
      assert.equal(await value('SELECT count(*)::int FROM public.zns_danh_gia'), Number(canUse), name);
    }
    await actor('sales');
    await db.exec('INSERT INTO public.zns_chien_dich VALUES (2)');
    await actor('manager');
    await db.query('SELECT public.save_app_view_permissions($1::jsonb)', [{ ...rules, '*::bán hàng': ['dashboard'] }]);
    await actor('sales');
    assert.equal(await value('SELECT public.app_can_use_zns()'), false);
    assert.equal(await value('SELECT count(*)::int FROM public.zns_chien_dich'), 0);
  } finally {
    await db.close();
  }
});
