// Pruebas unitarias de la Netlify Function admin-api (Fase 2): auth, permisos, validaciones y RLS.
import test from 'node:test';
import assert from 'node:assert/strict';
import handler from '../netlify/functions/admin-api.mjs';

process.env.SUPABASE_URL = 'https://example.supabase.co';
process.env.SUPABASE_SECRET_KEY = 'sb_secret_test';
process.env.SUPABASE_PUBLISHABLE_KEY = 'sb_publishable_test';

const FAKE_JWT = 'eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMTExMTExMS0xMTExLTExMTEtMTExMS0xMTExMTExMTExMTEifQ.sig';
const jsonResp = (data, status = 200) => new Response(JSON.stringify(data), { status, headers: { 'content-type': 'application/json' } });
const call = (action, payload = {}, token = FAKE_JWT) => handler(new Request('https://site.test/.netlify/functions/admin-api', {
  method: 'POST',
  headers: { 'content-type': 'application/json', ...(token ? { authorization: `Bearer ${token}` } : {}) },
  body: JSON.stringify({ action, payload })
}), { ip: '10.0.0.1' });

const withMock = async (routes, fn) => {
  const original = globalThis.fetch; const calls = [];
  globalThis.fetch = async (url, init) => {
    calls.push({ url: String(url), init });
    for (const [match, reply] of routes) {
      if (String(url).includes(match)) return typeof reply === 'function' ? reply(String(url), init) : reply();
    }
    throw new Error(`Fetch no esperado: ${url}`);
  };
  try { return await fn(calls); } finally { globalThis.fetch = original; }
};

test('rechaza peticiones sin token JWT (401)', async () => {
  await withMock([['/rpc/rate_limit_hit', () => jsonResp(true)]], async () => {
    const res = await call('dashboard', {}, null);
    assert.equal(res.status, 401);
  });
});

test('rechaza acciones desconocidas (400)', async () => {
  const res = await call('drop-database', {});
  assert.equal(res.status, 400);
});

test('rechaza usuario autenticado que no es administrador (403)', async () => {
  await withMock([
    ['/rpc/rate_limit_hit', () => jsonResp(true)],
    ['/auth/v1/user', () => jsonResp({ id: '11111111-1111-1111-1111-111111111111', email: 'cliente@x.com' })],
    ['/rpc/admin_me', () => jsonResp(null)]
  ], async () => {
    const res = await call('dashboard');
    assert.equal(res.status, 403);
  });
});

test('rechaza administrador sin permiso para la acción solicitada (403)', async () => {
  await withMock([
    ['/rpc/rate_limit_hit', () => jsonResp(true)],
    ['/auth/v1/user', () => jsonResp({ id: '11111111-1111-1111-1111-111111111111' })],
    ['/rpc/admin_me', () => jsonResp({ user_id: '11111111-1111-1111-1111-111111111111', role: 'soporte', permissions: ['dashboard.view', 'orders.read'] })]
  ], async () => {
    const res = await call('products.delete', { id: 'bujia' });
    assert.equal(res.status, 403);
  });
});

test('ejecuta products.save usando el JWT del administrador (respeta RLS) y valida entradas', async () => {
  await withMock([
    ['/rpc/rate_limit_hit', () => jsonResp(true)],
    ['/auth/v1/user', () => jsonResp({ id: '11111111-1111-1111-1111-111111111111' })],
    ['/rpc/admin_me', () => jsonResp({ user_id: '11111111-1111-1111-1111-111111111111', role: 'owner', permissions: ['products.write'] })],
    ['/rest/v1/products', (url, init) => jsonResp([JSON.parse(init.body)], 201)]
  ], async calls => {
    const bad = await call('products.save', { id: 'x', name: 'Test', category: 'Motor', reference: 'R1', price: -5, stock: 1 });
    assert.equal(bad.status, 400);

    const ok = await call('products.save', { id: 'bujia-nueva', name: 'Bujía NGK', category: 'Motor', reference: 'CR7HSA', price: 22000, stock: 10 });
    assert.equal(ok.status, 200);
    const insertCall = calls.find(c => c.url.endsWith('/rest/v1/products'));
    assert.equal(insertCall.init.headers.Authorization, `Bearer ${FAKE_JWT}`);
    assert.equal(insertCall.init.headers.apikey, 'sb_publishable_test');
  });
});

test('impide que un administrador se desactive a sí mismo', async () => {
  await withMock([
    ['/rpc/rate_limit_hit', () => jsonResp(true)],
    ['/auth/v1/user', () => jsonResp({ id: '11111111-1111-1111-1111-111111111111' })],
    ['/rpc/admin_me', () => jsonResp({ user_id: '11111111-1111-1111-1111-111111111111', role: 'owner', permissions: ['users.manage'] })]
  ], async () => {
    const res = await call('users.update', { userId: '11111111-1111-1111-1111-111111111111', is_active: false });
    assert.equal(res.status, 400);
  });
});
