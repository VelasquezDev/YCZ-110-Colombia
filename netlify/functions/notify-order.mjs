/* Envía por correo la confirmación de una orden recién creada (desde el servidor).
   Seguridad: solo funciona si el correo coincide con el de la orden, la orden es reciente (6 h) y
   no se envió antes. Así nadie puede usar este endpoint como un servidor de correo abierto. */
import { json, readJsonBody, restAsService, clientIp, rateLimit, isEmail, cleanText, logError } from './_lib/common.mjs';
import { sendEmail, alreadySent, formatCOP } from './_lib/notify.mjs';

export default async function handler(request, context) {
  if (request.method !== 'POST') return json({ error: 'Método no permitido.' }, 405);
  if (!process.env.SUPABASE_URL || !process.env.SUPABASE_SECRET_KEY) return json({ sent: false, reason: 'not_configured' }, 503);
  if (!(await rateLimit(`notify:${clientIp(request, context)}`, 10, 600))) return json({ error: 'Demasiados intentos.' }, 429);

  const parsed = await readJsonBody(request, 4000);
  if (parsed.error) return json({ error: parsed.error }, parsed.status);
  const orderNumber = cleanText(parsed.body.orderNumber, 20).toUpperCase();
  const email = cleanText(parsed.body.email, 254).toLowerCase();
  if (!/^YCZ-\d{4,10}$/.test(orderNumber) || !isEmail(email)) return json({ error: 'Datos inválidos.' }, 400);

  const orderResult = await restAsService(`orders?select=*&order_number=eq.${encodeURIComponent(orderNumber)}&limit=1`);
  const order = orderResult.ok ? orderResult.data?.[0] : null;
  // Respuesta idéntica si no existe o el correo no coincide: no revela qué órdenes existen.
  if (!order || String(order.customer_email).toLowerCase() !== email) return json({ sent: false, reason: 'not_found' }, 404);
  if (Date.now() - new Date(order.created_at).getTime() > 6 * 3600 * 1000) return json({ sent: false, reason: 'expired' }, 410);
  if (await alreadySent('order_confirmation', orderNumber)) return json({ sent: false, reason: 'already_sent' });

  const itemsResult = await restAsService(`order_items?select=*&order_id=eq.${order.id}&order=created_at.asc`);
  const items = itemsResult.ok ? itemsResult.data || [] : [];
  const params = {
    customer_name: order.customer_name,
    order_number: order.order_number,
    order_status: order.status,
    customer_email: order.customer_email,
    customer_phone: order.customer_phone,
    customer_department: order.shipping_department,
    customer_city: order.shipping_city,
    shipping_address: `${order.shipping_address}${order.shipping_details ? ', ' + order.shipping_details : ''}`,
    delivery_method: order.delivery_method,
    shipping_cost: formatCOP(order.shipping_cost),
    subtotal: formatCOP(order.subtotal),
    promotion_code: order.promotion_code || order.coupon_code || 'Sin cupón',
    promotion_name: order.promotion_name || '',
    discount_amount: formatCOP(order.discount_amount || 0),
    shipping_discount: formatCOP(order.shipping_discount || 0),
    total: formatCOP(order.total),
    payment_method: order.payment_method,
    order_items: items.map(item => `${item.product_name} — ${item.quantity} × ${formatCOP(item.unit_price)} = ${formatCOP(item.line_total)}${item.sale_type === 'bajo-pedido' ? ' [BAJO PEDIDO: confirmar disponibilidad]' : ''}`).join('\n'),
    availability_notice: order.requires_availability
      ? 'Este pedido contiene productos bajo pedido. Confirmar disponibilidad y valor final con el cliente antes de solicitar el pago.'
      : 'Los productos fueron verificados contra el inventario al registrar la orden.',
    order_notes: order.notes || 'Sin notas'
  };
  try {
    const result = await sendEmail({ template: 'order_confirmation', to: order.customer_email, params, subject: `Pedido ${order.order_number}`, orderNumber });
    return json(result);
  } catch (error) {
    await logError('notify-order falló', { message: String(error?.message || error) });
    return json({ sent: false, reason: 'error' }, 500);
  }
}
