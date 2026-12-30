/* Endpoint de checkout YCZ 110. La Secret key solo vive en variables de Netlify. */
import crypto from 'node:crypto';
import { json, clientIp, logError, rateLimit, rpcAsService, isUuid, cleanText } from './_lib/common.mjs';

function mapDatabaseError(detail) {
  if (detail.includes('OUT_OF_STOCK|')) {
    const [, productName, stock] = detail.slice(detail.indexOf('OUT_OF_STOCK|')).split('|');
    const available = Number.parseInt(stock, 10);
    return json({
      code: 'OUT_OF_STOCK',
      error: `No hay unidades suficientes de ${productName}. Disponibles: ${stock}. Actualiza el carrito e inténtalo de nuevo.`,
      // Datos estructurados para el modal de stock del checkout.
      products: [{ name: productName, available: Number.isFinite(available) ? available : 0 }]
    }, 409);
  }

  const promotionPrefixes = [
    ['PROMOTION_INVALID|', 'PROMOTION_INVALID'],
    ['PROMOTION_LIMIT|', 'PROMOTION_LIMIT'],
    ['PROMOTION_NOT_APPLICABLE|', 'PROMOTION_NOT_APPLICABLE']
  ];
  for (const [prefix, code] of promotionPrefixes) {
    if (detail.includes(prefix)) {
      const message = detail.slice(detail.indexOf(prefix) + prefix.length).trim();
      return json({ code, error: message || 'El cupón no se puede aplicar.' }, 400);
    }
  }

  return json({ code: 'DATABASE_ERROR', error: detail.replace(/^.*ERROR:\s*/, '').slice(0, 240) || 'Error al procesar la solicitud.' }, 400);
}

const DELIVERY_METHODS = ['metropolitana', 'nacional', 'recoger'];
const CUSTOMER_LIMITS = { nombre: 80, apellidos: 80, correo: 254, telefono: 15, departamento: 80, ciudad: 80, direccion: 200, detallesDireccion: 200 };

/** Normaliza y valida (en servidor) lo que llega del navegador antes de tocar la base de datos. */
export function sanitizeItems(items) {
  if (!Array.isArray(items) || items.length < 1 || items.length > 30) return null;
  const seen = new Set();
  const clean = [];
  for (const item of items) {
    const id = cleanText(item?.id, 80);
    const quantity = Number(item?.quantity);
    if (!id || !Number.isInteger(quantity) || quantity < 1 || quantity > 99) return null;
    if (seen.has(id)) return null; // evita líneas duplicadas que eludan el límite por producto
    seen.add(id);
    clean.push({ id, quantity });
  }
  return clean;
}

export function sanitizeCustomer(customer) {
  if (!customer || typeof customer !== 'object' || Array.isArray(customer)) return null;
  const clean = {};
  for (const [key, max] of Object.entries(CUSTOMER_LIMITS)) clean[key] = cleanText(customer[key], max);
  // Campos adicionales que la función SQL real ignora hoy se conservan solo si son texto corto.
  for (const key of ['codigoMunicipio', 'localidadManual']) {
    if (customer[key] !== undefined) clean[key] = cleanText(customer[key], 120);
  }
  return clean;
}

export default async function handler(request, context) {
  if (request.method !== 'POST') return json({ error: 'Método no permitido.' }, 405);

  const supabaseUrl = String(process.env.SUPABASE_URL || '').replace(/\/$/, '');
  const secretKey = String(process.env.SUPABASE_SECRET_KEY || '');
  if (!supabaseUrl || !secretKey) {
    console.error('Faltan SUPABASE_URL o SUPABASE_SECRET_KEY en Netlify.');
    return json({ error: 'El servidor no está configurado para registrar pedidos. Contacta a la tienda.' }, 503);
  }

  const contentLength = Number(request.headers.get('content-length') || 0);
  if (contentLength > 20000) return json({ error: 'La solicitud supera el tamaño permitido.' }, 413);

  let body;
  try {
    const rawText = await request.text();
    if (rawText.length > 20000) return json({ error: 'La solicitud supera el tamaño permitido.' }, 413);
    body = JSON.parse(rawText);
  } catch { return json({ error: 'El contenido de la solicitud no es válido.' }, 400); }
  if (!body || typeof body !== 'object' || Array.isArray(body)) {
    return json({ error: 'El contenido de la solicitud no es válido.' }, 400);
  }

  const isPromotionPreview = body.action === 'validate-promotion';
  const items = sanitizeItems(body.items);
  if (!items) {
    return json({ error: isPromotionPreview
      ? 'El carrito debe contener entre 1 y 30 productos diferentes.'
      : 'El pedido debe contener entre 1 y 30 productos diferentes, con cantidades entre 1 y 99.' }, 400);
  }
  if (!DELIVERY_METHODS.includes(body.deliveryMethod)) {
    return json({ error: 'Selecciona un método de entrega válido.' }, 400);
  }

  // Protección contra uso automatizado: límites por IP (la validación de cupones es más liviana).
  const ip = clientIp(request, context);
  const allowed = isPromotionPreview
    ? await rateLimit(`coupon:${ip}`, 30, 600)
    : await rateLimit(`order:${ip}`, 8, 600);
  if (!allowed) {
    return json({ code: 'RATE_LIMITED', error: 'Hay demasiados intentos desde tu conexión. Espera unos minutos e inténtalo de nuevo.' }, 429, { 'Retry-After': '120' });
  }

  let rpcName; let rpcPayload; let customer = null;
  if (isPromotionPreview) {
    const couponCode = String(body.couponCode || '').trim().toUpperCase();
    if (!/^[A-Z0-9_-]{3,40}$/.test(couponCode)) {
      return json({ code: 'PROMOTION_INVALID', error: 'Escribe un código de cupón válido.' }, 400);
    }
    rpcName = 'validate_promotion';
    rpcPayload = { p_items: items, p_delivery_method: body.deliveryMethod, p_coupon_code: couponCode };
  } else {
    customer = sanitizeCustomer(body.customer);
    if (!customer) return json({ error: 'Faltan los datos del cliente o los productos del pedido.' }, 400);
    if (!body.consents || body.consents.terms !== true) {
      return json({ code: 'LEGAL_TERMS_REQUIRED', error: 'Debes aceptar los Términos y Condiciones para continuar.' }, 400);
    }
    if (body.consents.data !== true) {
      return json({ code: 'LEGAL_DATA_REQUIRED', error: 'Debes autorizar el Tratamiento de Datos Personales para continuar.' }, 400);
    }
    const couponCode = body.couponCode ? String(body.couponCode).trim().toUpperCase() : null;
    if (couponCode && !/^[A-Z0-9_-]{3,40}$/.test(couponCode)) {
      return json({ code: 'PROMOTION_INVALID', error: 'El código de cupón no es válido.' }, 400);
    }
    // Clave de idempotencia: reintentos del mismo envío no duplican la orden ni el descuento de stock.
    const idempotencyKey = isUuid(body.idempotencyKey) ? String(body.idempotencyKey).toLowerCase() : null;
    rpcName = 'checkout_create_order';
    rpcPayload = {
      p_customer: customer,
      p_items: items,
      p_delivery_method: body.deliveryMethod,
      p_order_notes: cleanText(body.orderNotes, 500),
      p_coupon_code: couponCode,
      p_idempotency_key: idempotencyKey
    };
  }

  const callRpc = async (name, payload) => {
    const response = await fetch(`${supabaseUrl}/rest/v1/rpc/${name}`, {
      method: 'POST',
      headers: { apikey: secretKey, 'Content-Type': 'application/json', 'Accept': 'application/json' },
      body: JSON.stringify(payload)
    });
    const responseText = await response.text();
    let data;
    try { data = responseText ? JSON.parse(responseText) : null; }
    catch { data = { message: responseText }; }
    return { response, data };
  };

  try {
    let { response: supabaseResponse, data } = await callRpc(rpcName, rpcPayload);

    // Compatibilidad de despliegue: si la migración de Fase 1 aún no se aplicó en Supabase,
    // se usa directamente create_order (comportamiento anterior, sin idempotencia).
    if (!supabaseResponse.ok && rpcName === 'checkout_create_order' && data?.code === 'PGRST202') {
      console.warn('checkout_create_order no existe todavía; usando create_order. Aplica supabase/migrations.');
      const { p_idempotency_key, ...legacyPayload } = rpcPayload; // eslint-disable-line no-unused-vars
      rpcName = 'create_order';
      ({ response: supabaseResponse, data } = await callRpc(rpcName, legacyPayload));
    }

    if (!supabaseResponse.ok) {
      const detail = String(data?.message || data?.error || 'Error al procesar la solicitud.');
      console.warn(`Supabase rechazó ${rpcName}:`, detail);
      const isBusinessError = /OUT_OF_STOCK\||PROMOTION_|no est[aá] disponible|obligatorios|no v[aá]lid|inv[aá]lid/i.test(detail);
      if (!isBusinessError) await logError(`Fallo ${rpcName}`, { status: supabaseResponse.status, detail: detail.slice(0, 300) });
      return mapDatabaseError(detail);
    }

    // Fase 3: guardar evidencia verificable de aceptación asociada al pedido (sin bloquear si la migración de Fase 3 aún no corre).
    if (!isPromotionPreview && data?.order_number && !data?.idempotent_replay) {
      try {
        const salt = process.env.LEGAL_IP_SALT || secretKey;
        const ipHash = crypto.createHash('sha256').update(`${salt}:${ip}`).digest('hex');
        const consentResp = await rpcAsService('record_order_consents', {
          p_order_number: data.order_number,
          p_customer_email: customer.correo,
          p_accept_terms: true,
          p_accept_data: true,
          p_accept_marketing: Boolean(body.consents?.marketing),
          p_ip_hash: ipHash,
          p_user_agent: cleanText(request.headers.get('user-agent'), 240)
        });
        if (consentResp.ok && consentResp.data) data.legal_consent = consentResp.data;
      } catch (consentError) {
        console.warn('No se pudo registrar legal_consents:', consentError?.message);
      }
    }

    return isPromotionPreview ? json({ promotion: data }) : json({ order: data });
  } catch (error) {
    await logError('Error de conexión con Supabase', { rpc: rpcName, message: String(error?.message || error) });
    return json({ error: 'No fue posible conectar con la base de datos. Tu carrito se conserva; inténtalo nuevamente.' }, 502);
  }
}
