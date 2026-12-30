/* Utilidades compartidas por las Netlify Functions de YCZ 110.
   Las claves secretas solo se leen aquí, desde variables de entorno de Netlify. */

export const json = (body, status = 200, extraHeaders = {}) => new Response(JSON.stringify(body), {
  status,
  headers: {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff',
    ...extraHeaders
  }
});

export function getConfig(env = process.env) {
  return {
    url: String(env.SUPABASE_URL || '').replace(/\/$/, ''),
    secretKey: String(env.SUPABASE_SECRET_KEY || ''),
    // La Publishable key es pública por diseño; se permite como respaldo.
    publishableKey: String(env.SUPABASE_PUBLISHABLE_KEY || 'sb_publishable_Ld-9MzHFcwJXSJWkq6UiYw_l8ClMGSi'),
    siteUrl: String(env.URL || env.SITE_URL || 'https://ycz110colombia.netlify.app').replace(/\/$/, '')
  };
}

export function clientIp(request, context) {
  return String(
    context?.ip
    || request.headers.get('x-nf-client-connection-ip')
    || (request.headers.get('x-forwarded-for') || '').split(',')[0].trim()
    || 'unknown'
  ).slice(0, 64);
}

/** Llama a una función RPC de PostgREST con la clave secreta (rol service_role). */
export async function rpcAsService(name, args, config = getConfig(), fetchImpl = fetch) {
  const response = await fetchImpl(`${config.url}/rest/v1/rpc/${name}`, {
    method: 'POST',
    headers: { apikey: config.secretKey, 'Content-Type': 'application/json', Accept: 'application/json' },
    body: JSON.stringify(args)
  });
  const text = await response.text();
  let data = null;
  try { data = text ? JSON.parse(text) : null; } catch { data = { message: text }; }
  return { ok: response.ok, status: response.status, data };
}

/** Consulta/escritura REST con la clave secreta (solo para uso interno del servidor). */
export async function restAsService(path, { method = 'GET', body, headers = {} } = {}, config = getConfig(), fetchImpl = fetch) {
  const response = await fetchImpl(`${config.url}/rest/v1/${path}`, {
    method,
    headers: {
      apikey: config.secretKey,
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

/** Registra un error en public.error_log sin romper la petición si falla. */
export async function logError(message, context = {}, { source = 'netlify', level = 'error' } = {}, config = getConfig(), fetchImpl = fetch) {
  try {
    console[level === 'warn' ? 'warn' : 'error'](`[${source}] ${message}`, JSON.stringify(context).slice(0, 500));
    if (!config.url || !config.secretKey) return;
    await restAsService('error_log', {
      method: 'POST',
      body: { source, level, message: String(message).slice(0, 500), context },
      headers: { Prefer: 'return=minimal' }
    }, config, fetchImpl);
  } catch (error) {
    console.error('No se pudo escribir error_log:', error?.message);
  }
}

/** Limitador compartido (PostgreSQL). Falla en abierto si la función aún no existe. */
export async function rateLimit(key, max, windowSeconds, config = getConfig(), fetchImpl = fetch) {
  try {
    const result = await rpcAsService('rate_limit_hit', { p_key: key, p_max: max, p_window_seconds: windowSeconds }, config, fetchImpl);
    if (!result.ok) return true;
    return result.data === true;
  } catch {
    return true;
  }
}

export async function readJsonBody(request, maxBytes = 20000) {
  const declared = Number(request.headers.get('content-length') || 0);
  if (declared > maxBytes) return { error: 'La solicitud supera el tamaño permitido.', status: 413 };
  let text;
  try { text = await request.text(); } catch { return { error: 'No se pudo leer la solicitud.', status: 400 }; }
  if (text.length > maxBytes) return { error: 'La solicitud supera el tamaño permitido.', status: 413 };
  try {
    const body = JSON.parse(text);
    if (!body || typeof body !== 'object' || Array.isArray(body)) throw new Error('shape');
    return { body };
  } catch {
    return { error: 'El contenido de la solicitud no es válido.', status: 400 };
  }
}

export const isUuid = value => /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(String(value || ''));
export const cleanText = (value, max = 500) => String(value ?? '').replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, '').trim().slice(0, max);
export const isEmail = value => /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(String(value || '')) && String(value).length <= 254;
