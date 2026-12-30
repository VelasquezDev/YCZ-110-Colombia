/* Endpoint público de PQR, contacto y posventa (Fase 5). */
import { json, readJsonBody, clientIp, rateLimit, rpcAsService, cleanText, isEmail, logError } from './_lib/common.mjs';
import { sendEmail } from './_lib/notify.mjs';

export default async function handler(request, context) {
  if (!process.env.SUPABASE_URL || !process.env.SUPABASE_SECRET_KEY) {
    return json({ error: 'Módulo de PQR no configurado.' }, 503);
  }
  const ip = clientIp(request, context);

  if (request.method === 'GET') {
    if (!(await rateLimit(`pqr-get:${ip}`, 30, 600))) return json({ error: 'Demasiadas consultas.' }, 429);
    const url = new URL(request.url);
    const radicado = cleanText(url.searchParams.get('radicado'), 30).toUpperCase();
    const email = cleanText(url.searchParams.get('email'), 254).toLowerCase();
    if (!/^PQR-\d{4}-\d{6}$/.test(radicado) || !isEmail(email)) {
      return json({ error: 'Ingresa un radicado (ej. PQR-2026-000001) y correo válidos.' }, 400);
    }
    const r = await rpcAsService('lookup_pqr_case', { p_radicado: radicado, p_email: email });
    if (!r.ok || !r.data) return json({ error: 'No encontramos un caso con ese radicado y correo.' }, 404);
    return json({ case: r.data });
  }

  if (request.method !== 'POST') return json({ error: 'Método no permitido.' }, 405);
  if (!(await rateLimit(`pqr-post:${ip}`, 10, 600))) return json({ error: 'Demasiadas solicitudes. Intenta más tarde.' }, 429);

  const parsed = await readJsonBody(request, 16000);
  if (parsed.error) return json({ error: parsed.error }, parsed.status);
  const b = parsed.body;
  const email = cleanText(b.email, 254).toLowerCase();
  if (!isEmail(email)) return json({ error: 'Escribe un correo electrónico válido.' }, 400);

  const evidenceUrls = Array.isArray(b.evidenceUrls)
    ? b.evidenceUrls.map(u => cleanText(u, 300)).filter(u => /^https?:\/\//i.test(u)).slice(0, 5)
    : [];

  const r = await rpcAsService('create_pqr_case', {
    p_type: cleanText(b.type, 30),
    p_customer_name: cleanText(b.name, 120),
    p_customer_email: email,
    p_customer_phone: cleanText(b.phone, 20),
    p_subject: cleanText(b.subject, 160),
    p_description: cleanText(b.description, 4000),
    p_order_number: cleanText(b.orderNumber, 25) || null,
    p_evidence_urls: evidenceUrls
  });
  if (!r.ok) {
    const msg = String(r.data?.message || 'No se pudo radicar tu solicitud.').replace(/^.*ERROR:\s*/, '');
    if (r.status >= 500) await logError('pqr-api create', { msg });
    return json({ error: msg }, 400);
  }

  await sendEmail({
    template: 'case_update',
    to: email,
    subject: `Radicado ${r.data.radicado} recibido — YCZ 110 Colombia`,
    caseRadicado: r.data.radicado,
    params: { radicado: r.data.radicado, customer_name: cleanText(b.name, 120), message: `Recibimos tu solicitud (${cleanText(b.type, 30)}). Fecha máxima estimada de respuesta: ${r.data.due_date}.` }
  });
  return json({ case: r.data });
}
