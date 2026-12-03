import assert from 'node:assert/strict';
import { chromium } from 'playwright';
import { preview } from 'vite';

// Build with VITE_SUPABASE_URL=https://permission-routes.invalid.
const api = 'https://permission-routes.invalid';
const base = 'http://127.0.0.1:5238';
const server = await preview({ preview: { host: '127.0.0.1', port: 5238, strictPort: true }, logLevel: 'error' });
const employee = {
  id: 'permission-route-fixture', id_nhan_su: 'TEST-SALES', ho_ten: 'Nhân viên kiểm thử',
  vi_tri: 'Bán hàng', co_so: 'Cơ sở Bắc Giang', email: null, auth_user_id: null,
};
const routes = [
  { key: 'khach-hang', path: '/ban-hang/khach-hang', data: 'customers_query' },
  { key: 'don-hang', path: '/ban-hang/phieu-ban-hang', data: 'sales_query' },
];
let browser;
try {
  browser = await chromium.launch({ channel: process.platform === 'win32' ? 'msedge' : undefined });
  for (const width of [1440, 375]) {
    for (const allowed of routes) {
      const denied = routes.find(route => route !== allowed);
      const context = await browser.newContext({ viewport: { width, height: 900 } });
      await context.addInitScript(profile => {
        localStorage.setItem('local_nhan_vien', JSON.stringify(profile));
        localStorage.setItem('app_session_token', 'fixture-token');
        localStorage.setItem('view_permissions_by_position', JSON.stringify({
          '*::bán hàng': ['ban-hang'],
        }));
      }, employee);
      const requests = [];
      let signalLoading;
      let releasePermissions;
      const loading = new Promise(resolve => { signalLoading = resolve; });
      const permitLoad = new Promise(resolve => { releasePermissions = resolve; });
      await context.route('**/*', async route => {
        const url = new URL(route.request().url());
        if (url.origin === base) return route.continue();
        if (url.origin !== api) return route.abort();
        const endpoint = url.pathname.split('/').at(-1);
        requests.push(endpoint);
        let data = [];
        if (endpoint === 'current_app_nhan_su_uuid') data = employee.id;
        if (endpoint === 'nhan_su') data = url.searchParams.has('id') ? employee : [employee];
        if (endpoint === 'get_app_view_permissions') {
          signalLoading();
          await permitLoad;
          data = { '*::bán hàng': ['dashboard', allowed.key] };
        }
        if (endpoint === 'customers_query') data = { data: [], totalCount: 0 };
        if (endpoint === 'sales_query') data = {
          data: [], totalCount: 0, groupedSummary: [],
          summary: { totalCount: 0, totalAmount: 0, totalCustomers: 0, newCustomersCount: 0, returningCustomersCount: 0 },
        };
        return route.fulfill({ json: data, headers: { 'content-range': '*/0' } });
      });

      try {
        const page = await context.newPage();
        await page.goto(base + allowed.path, { waitUntil: 'domcontentloaded' });
        await loading;
        assert.equal(new URL(page.url()).pathname, allowed.path, 'wait on the requested URL while the server loads permissions');
        assert.equal(requests.includes(allowed.data), false);
        const pageData = page.waitForRequest(request => new URL(request.url()).pathname.endsWith('/' + allowed.data));
        releasePermissions();
        await pageData;
        assert.equal(new URL(page.url()).pathname, allowed.path);

        await page.goto(base + denied.path, { waitUntil: 'domcontentloaded' });
        await page.waitForURL(base + '/');
        assert.equal(requests.includes(denied.data), false, 'do not load data for a page outside the grant');
        console.log(`PASS ${width}px: ${allowed.key} allowed, ${denied.key} denied`);
      } finally {
        releasePermissions();
        await context.close();
      }
    }
  }
} finally {
  await browser?.close();
  server.httpServer.closeAllConnections();
  await new Promise(resolve => server.httpServer.close(resolve));
}
