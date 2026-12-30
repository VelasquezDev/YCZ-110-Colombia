/* Autenticación y autorización del panel administrativo.
   Regla de seguridad: toda operación administrativa se valida primero aquí (JWT contra GoTrue +
   perfil activo y permisos en admin_me()) y luego se ejecuta en PostgREST con el JWT del propio
   administrador para que las políticas RLS de PostgreSQL sigan siendo la segunda barrera. */
import { json, getConfig, clientIp, rateLimit } from './common.mjs';

export function extractBearer(request) {
  const header = String(request.headers.get('authorization') || '');
  const match = header.match(/^Bearer\s+([A-Za-z0-9\-_]+\.[A-Za-z0-9\-_]+\.[A-Za-z0-9\-_]+)$/);
  return match ? match[1] : null;
}

/** Llama a PostgREST con el JWT del administrador (respeta RLS y auth.uid()). */
export async function restAsUser(token, path, { method = 'GET', body, headers = {} } = {}, config = getConfig(), fetchImpl = fetch) {
  const response = await fetchImpl(`${config.url}/rest/v1/${path}`, {
    method,
    headers: {
      apikey: config.publishableKey,
      Authorization: `Bearer ${token}`,
      'Content-Type': 'application/json',
      Accept: 'application/json',
      ...headers
    },
    body: body === undefined ? undefined : JSON.stringify(body)
  });
  const text = await response.text();
  let data = null;
  try { data = text ? JSON.parse(text) : null; } catch { data = { message: text }; }
  return { ok: response.ok, status: response.status, data, headers: response.headers };
}

/** Invoca una función RPC con el JWT del administrador. */
export async function rpcAsUser(token, name, args = {}, config = getConfig(), fetchImpl = fetch) {
  return restAsUser(token, `rpc/${name}`, { method: 'POST', body: args }, config, fetchImpl);
}

/** Llama a la API administrativa de GoTrue (/auth/v1/admin/*) con la clave secreta. */
export async function authAdmin(path, { method = 'GET', body } = {}, config = getConfig(), fetchImpl = fetch) {
  const response = await fetchImpl(`${config.url}/auth/v1/admin/${path}`, {
    method,
    headers: {
      apikey: config.secretKey,
      Authorization: `Bearer ${config.secretKey}`,
      'Content-Type': 'application/json',
      Accept: 'application/json'
    },
    body: body === undefined ? undefined : JSON.stringify(body)
  });
  const text = await response.text();
  let data = null;
  try { data = text ? JSON.parse(text) : null; } catch { data = { message: text }; }
  return { ok: response.ok, status: response.status, data };
}

/** Verifica JWT + perfil administrativo activo + permiso requerido. */
export async function requireAdmin(request, context, requiredPermission = null, { config = getConfig(), fetchImpl = fetch } = {}) {
  if (!config.url || !config.secretKey) {
    return { errorResponse: json({ error: 'Servidor sin configuración de Supabase.' }, 503) };
  }
  const ip = clientIp(request, context);
  if (!(await rateLimit(`admin:${ip}`, 180, 600, config, fetchImpl))) {
    return { errorResponse: json({ error: 'Demasiadas peticiones administrativas. Espera un momento.' }, 429) };
  }

  const token = extractBearer(request);
  if (!token) return { errorResponse: json({ error: 'Sesión administrativa requerida.' }, 401) };

  // 1) Verifica que el JWT sea válido y no haya sido revocado en Supabase Auth.
  const userResp = await fetchImpl(`${config.url}/auth/v1/user`, {
    headers: { apikey: config.publishableKey, Authorization: `Bearer ${token}` }
  });
  if (!userResp.ok) return { errorResponse: json({ error: 'Tu sesión expiró o no es válida. Inicia sesión de nuevo.' }, 401) };
  const user = await userResp.json().catch(() => null);
  if (!user?.id) return { errorResponse: json({ error: 'Sesión inválida.' }, 401) };

  // 2) Consulta el perfil y los permisos efectivos desde PostgreSQL.
  const meResp = await rpcAsUser(token, 'admin_me', {}, config, fetchImpl);
  if (!meResp.ok || !meResp.data) {
    return { errorResponse: json({ error: 'No tienes permisos de administrador activo.' }, 403) };
  }
  const admin = meResp.data;
  const permissions = Array.isArray(admin.permissions) ? admin.permissions : [];
  if (requiredPermission && !permissions.includes(requiredPermission)) {
    return { errorResponse: json({ error: `Permiso insuficiente (${requiredPermission}).` }, 403) };
  }
  return { token, user, admin, permissions };
}
