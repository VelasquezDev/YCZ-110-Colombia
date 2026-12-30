/* Endpoint público del módulo legal (Fase 3):
   - POST { action: 'habeas-data', ... } -> radica solicitud Ley 1581 (consulta, rectificación, supresión, revocatoria).
   - POST { action: 'cookie-consent', ... } -> registra preferencia de cookies.
   - GET ?order=YCZ-000001&email=... -> devuelve la copia de los términos aceptados en esa compra (para imprimir). */
import crypto from 'node:crypto';
import { json, readJsonBody, clientIp, rateLimit, rpcAsService, restAsService, cleanText, isEmail, logError } from './_lib/common.mjs';

function hashIp(ip) {
  const salt = process.env.LEGAL_IP_SALT || process.env.SUPABASE_SECRET_KEY || 'ycz-local-salt';
  return crypto.createHash('sha256').update(`${salt}:${ip}`).digest('hex');
}

export default async function handler(request, context) {
  if (!process.env.SUPABASE_URL || !process.env.SUPABASE_SECRET_KEY) {
    return json({ error: 'Servicio legal no configurado.' }, 503);
  }
  const ip = clientIp(request, context);

  if (request.method === 'GET') {
    if (!(await rateLimit(`legal-get:${ip}`, 30, 600))) return json({ error: 'Demasiadas consultas.' }, 429);
    const url = new URL(request.url);
    const orderNumber = cleanText(url.searchParams.get('order'), 25).toUpperCase();
    const email = cleanText(url.searchParams.get('email'), 254).toLowerCase();
    if (!/^YCZ-\d{4,10}$/.test(orderNumber) || !isEmail(email)) {
      return json({ error: 'Indica un número de pedido y correo válidos.' }, 400);
    }
    const r = await restAsService(`legal_consents?select=created_at,order_number,document_slug,document_version,document_sha256,purpose,accepted,terms_snapshot&order_number=eq.${encodeURIComponent(orderNumber)}&customer_email=eq.${encodeURIComponent(email)}&order=created_at.asc`);
    if (!r.ok || !Array.isArray(r.data) || r.data.length === 0) {
      return json({ error: 'No encontramos registros de aceptación para ese pedido y correo.' }, 404);
    }
    return json({ orderNumber, consents: r.data });
  }

  if (request.method !== 'POST') return json({ error: 'Método no permitido.' }, 405);
  if (!(await rateLimit(`legal-post:${ip}`, 15, 600))) return json({ error: 'Demasiados envíos. Espera unos minutos.' }, 429);

  const parsed = await readJsonBody(request, 12000);
  if (parsed.error) return json({ error: parsed.error }, parsed.status);
  const { action } = parsed.body;

  if (action === 'habeas-data') {
    const requestType = cleanText(parsed.body.requestType, 30);
    const fullName = cleanText(parsed.body.fullName, 120);
    const documentId = cleanText(parsed.body.documentId, 40);
    const email = cleanText(parsed.body.email, 254).toLowerCase();
    const phone = cleanText(parsed.body.phone, 20);
    const details = cleanText(parsed.body.details, 3000);
    if (!isEmail(email)) return json({ error: 'Escribe un correo electrónico válido.' }, 400);
    if (fullName.length < 3 || details.length < 10) return json({ error: 'Completa tu nombre y el detalle de tu solicitud (mínimo 10 caracteres).' }, 400);
    const r = await rpcAsService('create_data_subject_request', {
      p_request_type: requestType, p_full_name: fullName, p_document_id: documentId,
      p_email: email, p_phone: phone, p_details: details
    });
    if (!r.ok) {
      await logError('legal-api habeas-data', { detail: r.data });
      return json({ error: r.data?.message || 'No se pudo radicar la solicitud.' }, 400);
    }
    return json({ request: r.data });
  }

  if (action === 'cookie-consent') {
    const acceptedAnalytics = Boolean(parsed.body.analytics);
    const acceptedMarketing = Boolean(parsed.body.marketing);
    const r = await restAsService('legal_consents', {
      method: 'POST',
      body: {
        customer_email: cleanText(parsed.body.email, 254).toLowerCase() || 'anonimo@cookies.local',
        document_slug: 'politica-de-cookies',
        document_version: '1.0',
        purpose: 'cookies',
        accepted: acceptedAnalytics || acceptedMarketing,
        ip_hash: hashIp(ip),
        user_agent: cleanText(request.headers.get('user-agent'), 240),
        terms_snapshot: JSON.stringify({ necessary: true, analytics: acceptedAnalytics, marketing: acceptedMarketing })
      },
      headers: { Prefer: 'return=minimal' }
    });
    return json({ saved: r.ok });
  }

  return json({ error: 'Acción no reconocida.' }, 400);
}
