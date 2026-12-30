/* Endpoint público de funcionalidades comerciales (Fase 7):
   - restock-alert: alerta de reposición de inventario
   - review: opinión verificada de comprador
   - reorder-lookup: consultar un pedido anterior para recompra rápida
   - event: analítica propia (solo si el cliente aceptó cookies analíticas) */
import { json, readJsonBody, clientIp, rateLimit, rpcAsService, restAsService, cleanText, isEmail } from './_lib/common.mjs';

export default async function handler(request, context) {
  if (request.method !== 'POST') return json({ error: 'Método no permitido.' }, 405);
  if (!process.env.SUPABASE_URL || !process.env.SUPABASE_SECRET_KEY) return json({ error: 'Servicio no configurado.' }, 503);

  const ip = clientIp(request, context);
  const parsed = await readJsonBody(request, 8000);
  if (parsed.error) return json({ error: parsed.error }, parsed.status);
  const b = parsed.body;
  const action = cleanText(b.action, 40);

  if (action === 'event') {
    if (!(await rateLimit(`ev:${ip}`, 120, 600))) return json({ ok: false }, 429);
    const eventType = cleanText(b.eventType, 30);
    if (!['page_view', 'product_view', 'search', 'add_to_cart', 'checkout_start'].includes(eventType)) return json({ ok: false }, 400);
    await restAsService('analytics_events', {
      method: 'POST',
      body: { event_type: eventType, product_id: cleanText(b.productId, 80) || null, meta: { q: cleanText(b.query, 80) } },
      headers: { Prefer: 'return=minimal' }
    });
    return json({ ok: true });
  }

  if (!(await rateLimit(`store:${ip}`, 20, 600))) return json({ error: 'Demasiados intentos. Espera un momento.' }, 429);

  if (action === 'restock-alert') {
    const productId = cleanText(b.productId, 80);
    const email = cleanText(b.email, 254).toLowerCase();
    if (!productId || !isEmail(email)) return json({ error: 'Indica un correo electrónico válido.' }, 400);
    const r = await restAsService('restock_alerts?on_conflict=product_id,email', {
      method: 'POST',
      body: { product_id: productId, email },
      headers: { Prefer: 'resolution=merge-duplicates,return=minimal' }
    });
    return r.ok ? json({ ok: true, message: 'Te avisaremos por correo cuando vuelva a haber stock.' }) : json({ error: 'No se pudo registrar la alerta.' }, 400);
  }

  if (action === 'review') {
    const email = cleanText(b.email, 254).toLowerCase();
    if (!isEmail(email)) return json({ error: 'Escribe un correo válido.' }, 400);
    const r = await rpcAsService('submit_verified_review', {
      p_product_id: cleanText(b.productId, 80),
      p_order_number: cleanText(b.orderNumber, 25),
      p_email: email,
      p_name: cleanText(b.name, 80) || 'Comprador verificado',
      p_rating: Math.floor(Number(b.rating) || 0),
      p_comment: cleanText(b.comment, 1200)
    });
    return r.ok
      ? json({ review: r.data, message: 'Gracias por tu opinión verificada. Quedará visible tras revisión.' })
      : json({ error: String(r.data?.message || 'No se pudo guardar la opinión.').replace(/^.*ERROR:\s*/, '') }, 400);
  }

  if (action === 'reorder-lookup') {
    const orderNumber = cleanText(b.orderNumber, 25).toUpperCase();
    const email = cleanText(b.email, 254).toLowerCase();
    if (!/^YCZ-\d{4,10}$/.test(orderNumber) || !isEmail(email)) return json({ error: 'Indica un número de pedido (YCZ-...) y correo válidos.' }, 400);
    const r = await rpcAsService('lookup_order_for_reorder', { p_order_number: orderNumber, p_email: email });
    if (!r.ok || !r.data) return json({ error: 'No encontramos un pedido con esos datos.' }, 404);
    return json({ order: r.data });
  }

  return json({ error: 'Acción no reconocida.' }, 400);
}
