/* Envío de correos desde el SERVIDOR con la API REST de EmailJS.
   Requiere en Netlify: EMAILJS_SERVICE_ID, EMAILJS_PUBLIC_KEY, EMAILJS_PRIVATE_KEY y el ID de plantilla
   (EMAILJS_TEMPLATE_ORDER / EMAILJS_TEMPLATE_CASE). En EmailJS activa:
   Account > Security > "Allow EmailJS API for non-browser applications".
   Si falta algo, no se rompe nada: se devuelve { sent:false, reason:'not_configured' }. */
import { restAsService, getConfig } from './common.mjs';

export function emailConfig(env = process.env) {
  return {
    serviceId: String(env.EMAILJS_SERVICE_ID || 'service_yna4twf'),
    publicKey: String(env.EMAILJS_PUBLIC_KEY || 'PPpAhPQgC2dp_QB_T'),
    privateKey: String(env.EMAILJS_PRIVATE_KEY || ''),
    templates: {
      order_confirmation: String(env.EMAILJS_TEMPLATE_ORDER || 'template_bh684oa'),
      case_update: String(env.EMAILJS_TEMPLATE_CASE || ''),
      order_status: String(env.EMAILJS_TEMPLATE_STATUS || env.EMAILJS_TEMPLATE_CASE || '')
    }
  };
}

export async function writeNotificationLog(entry, config = getConfig(), fetchImpl = fetch) {
  try {
    await restAsService('notification_log', {
      method: 'POST',
      body: {
        channel: 'email',
        template: entry.template,
        recipient: entry.recipient,
        subject: entry.subject || '',
        status: entry.status,
        error: String(entry.error || '').slice(0, 300),
        order_number: entry.orderNumber || null,
        case_radicado: entry.caseRadicado || null,
        context: entry.context || {}
      },
      headers: { Prefer: 'return=minimal' }
    }, config, fetchImpl);
  } catch (error) {
    console.error('No se pudo escribir notification_log:', error?.message);
  }
}

export async function alreadySent(template, orderNumber, config = getConfig(), fetchImpl = fetch) {
  const query = `notification_log?select=id&template=eq.${encodeURIComponent(template)}&order_number=eq.${encodeURIComponent(orderNumber)}&status=eq.sent&limit=1`;
  const result = await restAsService(query, {}, config, fetchImpl);
  return result.ok && Array.isArray(result.data) && result.data.length > 0;
}

export async function sendEmail({ template, to, params, subject = '', orderNumber = null, caseRadicado = null }, { env = process.env, fetchImpl = fetch, config = getConfig(env) } = {}) {
  const email = emailConfig(env);
  const templateId = email.templates[template];
  if (!email.privateKey || !templateId) {
    await writeNotificationLog({ template, recipient: to, subject, status: 'skipped', error: 'EmailJS del servidor no configurado', orderNumber, caseRadicado }, config, fetchImpl);
    return { sent: false, reason: 'not_configured' };
  }
  try {
    const response = await fetchImpl('https://api.emailjs.com/api/v1.0/email/send', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        service_id: email.serviceId,
        template_id: templateId,
        user_id: email.publicKey,
        accessToken: email.privateKey,
        template_params: { to_email: to, ...params }
      })
    });
    if (!response.ok) {
      const text = (await response.text()).slice(0, 200);
      await writeNotificationLog({ template, recipient: to, subject, status: 'failed', error: `EmailJS ${response.status}: ${text}`, orderNumber, caseRadicado }, config, fetchImpl);
      return { sent: false, reason: 'provider_error', status: response.status };
    }
    await writeNotificationLog({ template, recipient: to, subject, status: 'sent', orderNumber, caseRadicado }, config, fetchImpl);
    return { sent: true };
  } catch (error) {
    await writeNotificationLog({ template, recipient: to, subject, status: 'failed', error: String(error?.message || error), orderNumber, caseRadicado }, config, fetchImpl);
    return { sent: false, reason: 'network_error' };
  }
}

const formatCOP = value => new Intl.NumberFormat('es-CO', { style: 'currency', currency: 'COP', maximumFractionDigits: 0 }).format(Number(value) || 0);
export { formatCOP };
