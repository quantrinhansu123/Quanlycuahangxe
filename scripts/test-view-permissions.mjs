import { readFileSync } from 'node:fs';
import vm from 'node:vm';
import assert from 'node:assert/strict';
import ts from 'typescript';

const js = ts.transpile(readFileSync('src/data/viewPermissions.ts', 'utf8'), { module: ts.ModuleKind.CommonJS });
const storage = new Map();
const box = { exports: {}, localStorage: { getItem: key => storage.get(key) ?? null } };
vm.runInNewContext(js, box);
const access = box.exports.canAccessView;
const set = map => storage.set('view_permissions_by_position', JSON.stringify(map));
set({ '*::bán hàng': ['dashboard', 'cham-cong'], 'hanoi::bán hàng': ['dich-vu'] });
for (let i = 0; i < 10; i++) {
  assert.equal(access('Bán hàng', 'thu-chi', false, 'other'), false);
  assert.equal(access('Bán hàng', 'khach-hang', false, 'other'), false);
  assert.equal(access('Bán hàng', 'cham-cong', false, 'other'), true);
  assert.equal(access('Bán hàng', 'dich-vu', false, 'hanoi'), true);
}
set({ '*::kỹ thuật viên': [] });
assert.equal(access('Kỹ thuật viên', 'dich-vu', false, null), false);
let PGlite;
try { ({ PGlite } = await import('@electric-sql/pglite')); } catch {
  console.log('SQL checks skipped: @electric-sql/pglite is not installed');
  process.exit(0);
}
const db = new PGlite();
await db.exec(`CREATE ROLE anon; CREATE ROLE authenticated;
CREATE FUNCTION public.current_app_nhan_su_uuid() RETURNS uuid LANGUAGE sql AS $$ SELECT null::uuid $$;
CREATE FUNCTION public.is_app_payroll_manager() RETURNS boolean LANGUAGE sql AS $$ SELECT false $$;`);
await db.exec(readFileSync('supabase/migrations/202612030001_shared_view_permissions.sql', 'utf8'));
await assert.rejects(db.query('SELECT public.get_app_view_permissions()'));
await assert.rejects(db.query("SELECT public.save_app_view_permissions('{}'::jsonb)"));
await db.exec(`CREATE OR REPLACE FUNCTION public.current_app_nhan_su_uuid() RETURNS uuid LANGUAGE sql AS $$ SELECT '00000000-0000-0000-0000-000000000001'::uuid $$;
CREATE OR REPLACE FUNCTION public.is_app_payroll_manager() RETURNS boolean LANGUAGE sql AS $$ SELECT true $$;`);
await db.query(`SELECT public.save_app_view_permissions('{"*::sales":["dashboard"]}'::jsonb)`);
const result = await db.query('SELECT public.get_app_view_permissions() AS permissions');
assert.deepEqual(result.rows[0].permissions, { '*::sales': ['dashboard'] });
await assert.rejects(db.query("SELECT public.save_app_view_permissions('{\"bad\":1}'::jsonb)"));
await db.close();
console.log('View permission checks passed');
