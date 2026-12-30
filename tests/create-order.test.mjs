// Pruebas unitarias de la Netlify Function create-order (Fase 1) con Supabase simulado.
import test from 'node:test';
import assert from 'node:assert/strict';
import handler, { sanitizeItems, sanitizeCustomer } from '../netlify/functions/create-order.mjs';

process.env.SUPABASE_URL = 'https://example.supabase.co';
process.env.SUPABASE_SECRET_KEY = 'sb_secret_test';

const customer = { nombre: 'Ana', apellidos: 'Pérez', correo: 'ana@example.com', telefono: '3001234567', departamento: 'Antioquia', ciudad: 'Medellín', direccion: 'Calle 1 # 2-3' };
const post = (body, headers = {}) => new Request('https://site.test/.netlify/functions/create-order', {
  method: 'POST', headers: { 'content-type': 'application/json', ...headers }, body: JSON.stringify(body)
});
const withFetch = async (impl, fn) => {
  const original = globalThis.fetch; const calls = [];
  globalThis.fetch = async (url, init) => { calls.push({ url: String(url), init }); return impl(String(url), init, calls); };
  try { return await fn(calls); } finally { globalThis.fetch = original; }
};
const rpcResponse = (data, status = 200) => new Response(JSON.stringify(data), { status, headers: { 'content-type': 'application/json' } });

test('rechaza métodos distintos de POST', async () => {
  const response = await handler(new Request('https://site.test/x', { method: 'GET' }), {});
  assert.equal(response.status, 405);
});

test('valida items: cantidad, duplicados y límites', () => {
  assert.deepEqual(sanitizeItems([{ id: 'a', quantity: 2 }]), [{ id: 'a', quantity: 2 }]);
  assert.equal(sanitizeItems([]), null);
  assert.equal(sanitizeItems([{ id: 'a', quantity: 0 }]), null);
  assert.equal(sanitizeItems([{ id: 'a', quantity: 100 }]), null);
  assert.equal(sanitizeItems([{ id: 'a', quantity: 1.5 }]), null);
  assert.equal(sanitizeItems([{ id: 'a', quantity: 1 }, { id: 'a', quantity: 1 }]), null);
  assert.equal(sanitizeItems(Array.from({ length: 31 }, (_, i) => ({ id: `p${i}`, quantity: 1 }))), null);
});

test('sanitizeCustomer recorta y elimina caracteres de control', () => {
  const clean = sanitizeCustomer({ ...customer, nombre: '  Ana\u0000  ', direccion: 'x'.repeat(500), extra: 'ignorar' });
  assert.equal(clean.nombre, 'Ana');
  assert.equal(clean.direccion.length, 200);
  assert.equal('extra' in clean, false);
});

test('crea la orden con checkout_create_order y envía la clave de idempotencia', async () => {
  const key = '3f2b8a3e-8c6d-4f55-9d3a-1b2c3d4e5f60';
  await withFetch(async (url) => {
    if (url.endsWith('/rpc/rate_limit_hit')) return rpcResponse(true);
    if (url.endsWith('/rpc/checkout_create_order')) return rpcResponse({ order_number: 'YCZ-000001', total: 1000 });
    if (url.endsWith('/rpc/record_order_consents')) return rpcResponse({ terms_version: '1.0' });
    throw new Error(`URL inesperada ${url}`);
  }, async calls => {
    const response = await handler(post({ customer, items: [{ id: 'bujia', quantity: 1 }], deliveryMethod: 'recoger', consents: { terms: true, data: true, marketing: false }, idempotencyKey: key }), {});
    assert.equal(response.status, 200);
    assert.equal((await response.json()).order.order_number, 'YCZ-000001');
    const rpc = calls.find(call => call.url.endsWith('/rpc/checkout_create_order'));
    const payload = JSON.parse(rpc.init.body);
    assert.equal(payload.p_idempotency_key, key);
    assert.equal(rpc.init.headers.apikey, 'sb_secret_test');
  });
});

test('ignora claves de idempotencia mal formadas', async () => {
  await withFetch(async (url) => url.endsWith('/rpc/rate_limit_hit') ? rpcResponse(true) : rpcResponse({ order_number: 'YCZ-000002' }), async calls => {
    await handler(post({ customer, items: [{ id: 'a', quantity: 1 }], deliveryMethod: 'recoger', consents: { terms: true, data: true, marketing: false }, idempotencyKey: 'no-es-uuid' }), {});
    const payload = JSON.parse(calls.find(c => c.url.endsWith('/rpc/checkout_create_order')).init.body);
    assert.equal(payload.p_idempotency_key, null);
  });
});

test('si la migración de Fase 1 no está aplicada, recurre a create_order', async () => {
  await withFetch(async (url) => {
    if (url.endsWith('/rpc/rate_limit_hit')) return rpcResponse({ code: 'PGRST202' }, 404);
    if (url.endsWith('/rpc/checkout_create_order')) return rpcResponse({ code: 'PGRST202', message: 'Could not find the function' }, 404);
    if (url.endsWith('/rpc/create_order')) return rpcResponse({ order_number: 'YCZ-000003' });
    if (url.endsWith('/rpc/record_order_consents')) return rpcResponse({ code: 'PGRST202' }, 404);
    throw new Error(url);
  }, async calls => {
    const response = await handler(post({ customer, items: [{ id: 'a', quantity: 1 }], deliveryMethod: 'nacional', consents: { terms: true, data: true } }), {});
    assert.equal(response.status, 200);
    const legacy = JSON.parse(calls.find(c => c.url.endsWith('/rpc/create_order')).init.body);
    assert.equal('p_idempotency_key' in legacy, false);
  });
});

test('OUT_OF_STOCK devuelve 409 con productos estructurados para el modal', async () => {
  await withFetch(async (url) => {
    if (url.endsWith('/rpc/rate_limit_hit')) return rpcResponse(true);
    return rpcResponse({ message: 'OUT_OF_STOCK|Bujía de encendido|3' }, 400);
  }, async () => {
    const response = await handler(post({ customer, items: [{ id: 'a', quantity: 9 }], deliveryMethod: 'recoger', consents: { terms: true, data: true, marketing: false } }), {});
    const body = await response.json();
    assert.equal(response.status, 409);
    assert.equal(body.code, 'OUT_OF_STOCK');
    assert.deepEqual(body.products, [{ name: 'Bujía de encendido', available: 3 }]);
  });
});

test('los errores de cupón conservan su código', async () => {
  await withFetch(async (url) => url.endsWith('/rpc/rate_limit_hit') ? rpcResponse(true) : rpcResponse({ message: 'PROMOTION_INVALID|Cupón vencido' }, 400), async () => {
    const response = await handler(post({ action: 'validate-promotion', items: [{ id: 'a', quantity: 1 }], deliveryMethod: 'recoger', consents: { terms: true, data: true, marketing: false }, couponCode: 'abc' }), {});
    const body = await response.json();
    assert.equal(response.status, 400);
    assert.equal(body.code, 'PROMOTION_INVALID');
    assert.equal(body.error, 'Cupón vencido');
  });
});

test('limita las peticiones abusivas (429)', async () => {
  await withFetch(async () => rpcResponse(false), async () => {
    const response = await handler(post({ customer, items: [{ id: 'a', quantity: 1 }], deliveryMethod: 'recoger', consents: { terms: true, data: true, marketing: false } }), { ip: '1.2.3.4' });
    assert.equal(response.status, 429);
    assert.equal((await response.json()).code, 'RATE_LIMITED');
  });
});

test('rechaza JSON inválido, método de entrega inválido y cuerpos enormes', async () => {
  assert.equal((await handler(new Request('https://s/x', { method: 'POST', body: 'no json' }), {})).status, 400);
  assert.equal((await handler(post({ customer, items: [{ id: 'a', quantity: 1 }], deliveryMethod: 'dron' }), {})).status, 400);
  assert.equal((await handler(post({ customer, items: [{ id: 'a', quantity: 1 }], deliveryMethod: 'recoger', consents: { terms: true, data: true, marketing: false }, orderNotes: 'x'.repeat(30000) }), {})).status, 413);
});

test('sin variables de entorno responde 503 sin filtrar detalles', async () => {
  const saved = process.env.SUPABASE_SECRET_KEY; delete process.env.SUPABASE_SECRET_KEY;
  try {
    const response = await handler(post({ customer, items: [{ id: 'a', quantity: 1 }], deliveryMethod: 'recoger', consents: { terms: true, data: true, marketing: false } }), {});
    assert.equal(response.status, 503);
  } finally { process.env.SUPABASE_SECRET_KEY = saved; }
});

test('rechaza crear pedido sin aceptar términos o tratamiento de datos (Fase 3)', async () => {
  await withFetch(async () => rpcResponse(true), async () => {
    const r1 = await handler(post({ customer, items: [{ id: 'a', quantity: 1 }], deliveryMethod: 'recoger', consents: { terms: false, data: true } }), {});
    assert.equal(r1.status, 400);
    assert.equal((await r1.json()).code, 'LEGAL_TERMS_REQUIRED');
    const r2 = await handler(post({ customer, items: [{ id: 'a', quantity: 1 }], deliveryMethod: 'recoger', consents: { terms: true, data: false } }), {});
    assert.equal(r2.status, 400);
    assert.equal((await r2.json()).code, 'LEGAL_DATA_REQUIRED');
  });
});
