/* API privada del panel administrativo de YCZ 110 Colombia.
   Toda petición exige JWT de administrador válido y el permiso correspondiente a la acción.
   Las operaciones de datos corren con el JWT del administrador para respetar RLS en Supabase. */
import { json, readJsonBody, getConfig, cleanText, isEmail, isUuid, restAsService, logError } from './_lib/common.mjs';
import { requireAdmin, restAsUser, rpcAsUser, authAdmin } from './_lib/admin-auth.mjs';
import { sendEmail, formatCOP } from './_lib/notify.mjs';

const VALID_ROLES = ['owner', 'admin', 'operaciones', 'soporte', 'marketing', 'lectura'];
const ACTION_PERMISSIONS = {
  'me': null,
  'log-login': null,
  'dashboard': 'dashboard.view',
  'products.list': 'products.read',
  'products.save': 'products.write',
  'products.toggle': 'products.write',
  'products.delete': 'products.delete',
  'inventory.movements': 'inventory.read',
  'inventory.adjust': 'inventory.adjust',
  'orders.list': 'orders.read',
  'orders.detail': 'orders.read',
  'orders.status': 'orders.update',
  'orders.payment': 'orders.update',
  'orders.shipment': 'shipping.manage',
  'customers.list': 'customers.read',
  'customers.detail': 'customers.read',
  'promotions.list': 'promotions.read',
  'promotions.save': 'promotions.write',
  'promotions.toggle': 'promotions.write',
  'promotions.delete': 'promotions.write',
  'settings.list': 'settings.read',
  'settings.save': 'settings.write',
  'users.list': 'users.manage',
  'users.create': 'users.manage',
  'users.update': 'users.manage',
  'users.reset-password': 'users.manage',
  'audit.list': 'audit.read',
  'errors.list': 'audit.read',
  // Fases 3, 4, 5 y 7 (las tablas se agregan en sus migraciones respectivas)
  'legal.list': 'legal.manage',
  'legal.save': 'legal.manage',
  'legal.consents': 'legal.manage',
  'shipping.zones.list': 'shipping.manage',
  'shipping.zones.save': 'shipping.manage',
  'shipping.carriers.list': 'shipping.manage',
  'shipping.carriers.save': 'shipping.manage',
  'pqr.list': 'pqr.read',
  'pqr.detail': 'pqr.read',
  'pqr.update': 'pqr.manage',
  'pqr.reply': 'pqr.manage',
  'reviews.list': 'reviews.moderate',
  'reviews.moderate': 'reviews.moderate',
  'analytics.summary': 'dashboard.view'
};

function dbError(resp, fallback = 'No se pudo completar la operación.') {
  const detail = String(resp?.data?.message || resp?.data?.error || resp?.data?.details || fallback);
  const status = detail.includes('FORBIDDEN') ? 403 : (resp?.status >= 400 && resp?.status < 500 ? resp.status : 400);
  return json({ error: detail.replace(/^.*ERROR:\s*/, '').slice(0, 260) }, status);
}

function sanitizeProduct(input) {
  const id = cleanText(input?.id, 80).toLowerCase().replace(/[^a-z0-9-_]/g, '');
  const name = cleanText(input?.name, 140);
  const category = cleanText(input?.category, 60);
  const reference = cleanText(input?.reference, 60);
  const image = cleanText(input?.image, 260) || 'assets/logo-ycz.png';
  const sale_type = input?.sale_type === 'bajo-pedido' ? 'bajo-pedido' : 'stock';
  const price = Math.floor(Number(input?.price));
  const previous_price = Math.max(0, Math.floor(Number(input?.previous_price) || 0));
  const stock = sale_type === 'bajo-pedido' ? null : Math.floor(Number(input?.stock));

  if (!id || id.length < 2) return { error: 'El identificador (id) debe tener al menos 2 caracteres (letras, números o guiones).' };
  if (!name || !category || !reference) return { error: 'Nombre, categoría y referencia son obligatorios.' };
  if (!Number.isFinite(price) || price < 0) return { error: 'El precio debe ser un número entero mayor o igual a 0.' };
  if (sale_type === 'stock' && (!Number.isFinite(stock) || stock < 0)) return { error: 'El stock debe ser un número entero mayor o igual a 0.' };
  if (/^javascript:/i.test(image)) return { error: 'Ruta de imagen no permitida.' };

  const specifications = Array.isArray(input?.specifications)
    ? input.specifications.map(s => cleanText(s, 180)).filter(Boolean).slice(0, 20)
    : String(input?.specifications || '').split('\n').map(s => cleanText(s, 180)).filter(Boolean).slice(0, 20);

  const row = {
    id, name, category, price, previous_price, sale_type, stock, reference,
    tag: cleanText(input?.tag, 50),
    image,
    description: cleanText(input?.description, 1200),
    specifications,
    is_active: input?.is_active !== false
  };
  // Campos opcionales de Fase 7 (solo se incluyen si el formulario los envió)
  if (input?.brand !== undefined) row.brand = cleanText(input.brand, 80);
  if (input?.compatible_years !== undefined) row.compatible_years = Array.isArray(input.compatible_years) ? input.compatible_years.map(Number).filter(Number.isFinite) : [];
  if (input?.compatible_versions !== undefined) row.compatible_versions = Array.isArray(input.compatible_versions) ? input.compatible_versions.map(v => cleanText(v, 40)).filter(Boolean) : [];
  return { row };
}

export default async function handler(request, context) {
  if (request.method !== 'POST') return json({ error: 'Método no permitido.' }, 405);
  const parsed = await readJsonBody(request, 60000);
  if (parsed.error) return json({ error: parsed.error }, parsed.status);

  const action = cleanText(parsed.body.action, 60);
  const payload = (parsed.body.payload && typeof parsed.body.payload === 'object') ? parsed.body.payload : {};
  if (!(action in ACTION_PERMISSIONS)) return json({ error: 'Acción no reconocida.' }, 400);

  const config = getConfig();
  const auth = await requireAdmin(request, context, ACTION_PERMISSIONS[action], { config });
  if (auth.errorResponse) return auth.errorResponse;
  const { token, admin } = auth;

  try {
    switch (action) {
      case 'me':
        return json({ admin });

      case 'log-login':
        await rpcAsUser(token, 'admin_log_event', { p_action: 'login', p_entity: 'session', p_entity_id: admin.user_id, p_meta: {} }, config);
        return json({ ok: true });

      case 'dashboard': {
        const days = Math.min(365, Math.max(1, Math.floor(Number(payload.days) || 30)));
        const r = await rpcAsUser(token, 'admin_dashboard', { p_days: days }, config);
        return r.ok ? json({ dashboard: r.data }) : dbError(r);
      }

      // ---- PRODUCTOS ----
      case 'products.list': {
        const r = await restAsUser(token, 'products?select=*&order=name.asc', {}, config);
        return r.ok ? json({ products: r.data || [] }) : dbError(r);
      }
      case 'products.save': {
        const { row, error } = sanitizeProduct(payload);
        if (error) return json({ error }, 400);
        const isUpdate = Boolean(payload.isUpdate);
        const r = isUpdate
          ? await restAsUser(token, `products?id=eq.${encodeURIComponent(row.id)}`, { method: 'PATCH', body: row, headers: { Prefer: 'return=representation' } }, config)
          : await restAsUser(token, 'products', { method: 'POST', body: row, headers: { Prefer: 'return=representation' } }, config);
        return r.ok ? json({ product: Array.isArray(r.data) ? r.data[0] : r.data }) : dbError(r);
      }
      case 'products.toggle': {
        const id = cleanText(payload.id, 80);
        const is_active = Boolean(payload.is_active);
        if (!id) return json({ error: 'Falta el producto.' }, 400);
        const r = await restAsUser(token, `products?id=eq.${encodeURIComponent(id)}`, { method: 'PATCH', body: { is_active }, headers: { Prefer: 'return=representation' } }, config);
        return r.ok ? json({ product: r.data?.[0] }) : dbError(r);
      }
      case 'products.delete': {
        const id = cleanText(payload.id, 80);
        if (!id) return json({ error: 'Falta el producto.' }, 400);
        const r = await restAsUser(token, `products?id=eq.${encodeURIComponent(id)}`, { method: 'DELETE', headers: { Prefer: 'return=representation' } }, config);
        if (!r.ok) return dbError(r);
        if (!Array.isArray(r.data) || r.data.length === 0) {
          return json({ error: 'No se pudo eliminar: el producto tiene pedidos asociados (desactívalo en su lugar) o no existe.' }, 409);
        }
        return json({ deleted: id });
      }

      // ---- INVENTARIO ----
      case 'inventory.movements': {
        const productId = cleanText(payload.productId, 80);
        const filter = productId ? `&product_id=eq.${encodeURIComponent(productId)}` : '';
        const r = await restAsUser(token, `inventory_movements?select=*${filter}&order=created_at.desc&limit=100`, {}, config);
        return r.ok ? json({ movements: r.data || [] }) : dbError(r);
      }
      case 'inventory.adjust': {
        const r = await rpcAsUser(token, 'admin_adjust_stock', {
          p_product_id: cleanText(payload.productId, 80),
          p_mode: payload.mode === 'set' ? 'set' : 'delta',
          p_quantity: Math.floor(Number(payload.quantity)),
          p_reason: cleanText(payload.reason, 30),
          p_note: cleanText(payload.note, 300)
        }, config);
        return r.ok ? json({ adjustment: r.data }) : dbError(r);
      }

      // ---- PEDIDOS ----
      case 'orders.list': {
        const r = await rpcAsUser(token, 'admin_list_orders', {
          p_status: payload.status || null,
          p_payment_status: payload.paymentStatus || null,
          p_search: cleanText(payload.search, 100) || null,
          p_from: payload.from || null,
          p_to: payload.to || null,
          p_limit: Math.min(100, Math.max(1, Number(payload.limit) || 25)),
          p_offset: Math.max(0, Number(payload.offset) || 0)
        }, config);
        return r.ok ? json(r.data) : dbError(r);
      }
      case 'orders.detail': {
        const orderNumber = cleanText(payload.orderNumber, 30);
        const r = await rpcAsUser(token, 'admin_order_detail', { p_order_number: orderNumber }, config);
        return r.ok ? json(r.data) : dbError(r);
      }
      case 'orders.status': {
        const orderNumber = cleanText(payload.orderNumber, 30);
        const status = cleanText(payload.status, 50);
        const note = cleanText(payload.note, 500);
        const r = await rpcAsUser(token, 'admin_set_order_status', {
          p_order_number: orderNumber, p_status: status, p_note: note, p_reason_code: cleanText(payload.reasonCode, 40) || null
        }, config);
        if (!r.ok) return dbError(r);
        // Notificación opcional al cliente si EmailJS del servidor está configurado.
        if (payload.notifyCustomer) {
          const detail = await rpcAsUser(token, 'admin_order_detail', { p_order_number: orderNumber }, config);
          const order = detail.data?.order;
          if (order?.customer_email) {
            await sendEmail({
              template: 'order_status',
              to: order.customer_email,
              subject: `Actualización pedido ${orderNumber}`,
              orderNumber,
              params: {
                customer_name: order.customer_name,
                order_number: orderNumber,
                order_status: status,
                total: formatCOP(order.total),
                note: note || `Tu pedido pasó a estado: ${status}.`
              }
            }, { config });
          }
        }
        return json({ result: r.data });
      }
      case 'orders.payment': {
        const r = await rpcAsUser(token, 'admin_set_payment_status', {
          p_order_number: cleanText(payload.orderNumber, 30),
          p_payment_status: cleanText(payload.paymentStatus, 30),
          p_note: cleanText(payload.note, 400)
        }, config);
        return r.ok ? json({ result: r.data }) : dbError(r);
      }
      case 'orders.shipment': {
        const r = await rpcAsUser(token, 'admin_save_shipment', {
          p_order_number: cleanText(payload.orderNumber, 30),
          p_carrier_code: cleanText(payload.carrierCode, 40) || null,
          p_tracking_number: cleanText(payload.trackingNumber, 80) || null,
          p_tracking_url: cleanText(payload.trackingUrl, 300) || null,
          p_status: cleanText(payload.status, 30) || 'en_preparacion',
          p_evidence_url: cleanText(payload.evidenceUrl, 300) || null,
          p_received_by: cleanText(payload.receivedBy, 120) || null,
          p_notes: cleanText(payload.notes, 400) || ''
        }, config);
        return r.ok ? json({ shipment: r.data }) : dbError(r);
      }

      // ---- CLIENTES ----
      case 'customers.list': {
        const r = await rpcAsUser(token, 'admin_list_customers', {
          p_search: cleanText(payload.search, 100) || null,
          p_limit: Math.min(100, Math.max(1, Number(payload.limit) || 25)),
          p_offset: Math.max(0, Number(payload.offset) || 0)
        }, config);
        return r.ok ? json(r.data) : dbError(r);
      }
      case 'customers.detail': {
        if (!isUuid(payload.customerId)) return json({ error: 'ID de cliente inválido.' }, 400);
        const r = await rpcAsUser(token, 'admin_customer_detail', { p_customer_id: payload.customerId }, config);
        return r.ok ? json(r.data) : dbError(r);
      }

      // ---- PROMOCIONES (compatible con el esquema vivo de public.promotions) ----
      case 'promotions.list': {
        const r = await restAsUser(token, 'promotions?select=*&order=created_at.desc', {}, config);
        return r.ok ? json({ promotions: r.data || [] }) : dbError(r);
      }
      case 'promotions.save': {
        const code = cleanText(payload.code, 40).toUpperCase();
        if (!/^[A-Z0-9_-]{3,40}$/.test(code)) return json({ error: 'El código debe tener 3–40 caracteres (letras, números, _ o -).' }, 400);
        const body = { code, name: cleanText(payload.name, 120), is_active: payload.is_active !== false };
        if (payload.type) body.type = cleanText(payload.type, 30);
        if (payload.value !== undefined && payload.value !== '') body.value = Math.max(0, Math.floor(Number(payload.value) || 0));
        if (payload.starts_at !== undefined) body.starts_at = payload.starts_at || null;
        if (payload.ends_at !== undefined) body.ends_at = payload.ends_at || null;
        if (payload.usage_limit !== undefined) body.usage_limit = payload.usage_limit === '' || payload.usage_limit === null ? null : Math.max(1, Math.floor(Number(payload.usage_limit)));
        const r = payload.id
          ? await restAsUser(token, `promotions?id=eq.${encodeURIComponent(payload.id)}`, { method: 'PATCH', body, headers: { Prefer: 'return=representation' } }, config)
          : await restAsUser(token, 'promotions', { method: 'POST', body, headers: { Prefer: 'return=representation' } }, config);
        return r.ok ? json({ promotion: r.data?.[0] }) : dbError(r);
      }
      case 'promotions.toggle': {
        if (!payload.id) return json({ error: 'Falta el cupón.' }, 400);
        const r = await restAsUser(token, `promotions?id=eq.${encodeURIComponent(payload.id)}`, { method: 'PATCH', body: { is_active: Boolean(payload.is_active) }, headers: { Prefer: 'return=representation' } }, config);
        return r.ok ? json({ promotion: r.data?.[0] }) : dbError(r);
      }
      case 'promotions.delete': {
        if (!payload.id) return json({ error: 'Falta el cupón.' }, 400);
        const r = await restAsUser(token, `promotions?id=eq.${encodeURIComponent(payload.id)}`, { method: 'DELETE' }, config);
        return r.ok ? json({ deleted: payload.id }) : dbError(r);
      }

      // ---- CONFIGURACIÓN ----
      case 'settings.list': {
        const r = await restAsUser(token, 'store_settings?select=*&order=key.asc', {}, config);
        return r.ok ? json({ settings: r.data || [] }) : dbError(r);
      }
      case 'settings.save': {
        const key = cleanText(payload.key, 80);
        if (!/^[a-z0-9._-]+$/i.test(key)) return json({ error: 'Clave de configuración inválida.' }, 400);
        const r = await restAsUser(token, `store_settings?on_conflict=key`, {
          method: 'POST',
          body: { key, value: payload.value, is_public: Boolean(payload.is_public), description: cleanText(payload.description, 240), updated_by: admin.user_id },
          headers: { Prefer: 'resolution=merge-duplicates,return=representation' }
        }, config);
        return r.ok ? json({ setting: r.data?.[0] }) : dbError(r);
      }

      // ---- USUARIOS ADMINISTRATIVOS (requiere users.manage) ----
      case 'users.list': {
        const [usersResp, permsResp] = await Promise.all([
          restAsUser(token, 'admin_profiles?select=*&order=created_at.asc', {}, config),
          restAsUser(token, 'admin_permissions?select=*&order=permission.asc', {}, config)
        ]);
        if (!usersResp.ok) return dbError(usersResp);
        return json({ users: usersResp.data || [], permissions: permsResp.data || [] });
      }
      case 'users.create': {
        const email = cleanText(payload.email, 254).toLowerCase();
        const fullName = cleanText(payload.fullName, 120);
        const role = cleanText(payload.role, 30);
        const password = String(payload.password || '');
        const extraPermissions = Array.isArray(payload.permissions) ? payload.permissions.map(p => cleanText(p, 40)).filter(Boolean) : [];
        if (!isEmail(email)) return json({ error: 'Correo inválido.' }, 400);
        if (!VALID_ROLES.includes(role)) return json({ error: 'Rol inválido.' }, 400);
        if (role === 'owner' && admin.role !== 'owner') return json({ error: 'Solo un propietario puede crear otro propietario.' }, 403);
        if (password.length < 10) return json({ error: 'La contraseña temporal debe tener al menos 10 caracteres.' }, 400);

        const created = await authAdmin('users', {
          method: 'POST',
          body: { email, password, email_confirm: true, user_metadata: { full_name: fullName } }
        }, config);
        if (!created.ok || !created.data?.id) return dbError(created, 'No se pudo crear el usuario en Authentication.');

        const profileResp = await restAsService('admin_profiles', {
          method: 'POST',
          body: {
            user_id: created.data.id, email, full_name: fullName, role,
            permissions: extraPermissions, must_change_password: true, created_by: admin.user_id
          },
          headers: { Prefer: 'return=representation' }
        }, config);
        if (!profileResp.ok) return dbError(profileResp);
        await rpcAsUser(token, 'admin_log_event', { p_action: 'user.create', p_entity: 'admin_profiles', p_entity_id: created.data.id, p_meta: { email, role } }, config);
        return json({ user: profileResp.data?.[0] });
      }
      case 'users.update': {
        const userId = cleanText(payload.userId, 50);
        if (!isUuid(userId)) return json({ error: 'ID de usuario inválido.' }, 400);
        if (userId === admin.user_id && payload.is_active === false) {
          return json({ error: 'No puedes desactivar tu propia cuenta.' }, 400);
        }
        const patch = {};
        if (payload.fullName !== undefined) patch.full_name = cleanText(payload.fullName, 120);
        if (payload.role !== undefined) {
          if (!VALID_ROLES.includes(payload.role)) return json({ error: 'Rol inválido.' }, 400);
          if (payload.role === 'owner' && admin.role !== 'owner') return json({ error: 'Solo un propietario puede asignar el rol owner.' }, 403);
          patch.role = payload.role;
        }
        if (Array.isArray(payload.permissions)) patch.permissions = payload.permissions.map(p => cleanText(p, 40)).filter(Boolean);
        if (payload.is_active !== undefined) patch.is_active = Boolean(payload.is_active);
        const r = await restAsService(`admin_profiles?user_id=eq.${userId}`, { method: 'PATCH', body: patch, headers: { Prefer: 'return=representation' } }, config);
        if (!r.ok) return dbError(r);
        await rpcAsUser(token, 'admin_log_event', { p_action: 'user.update', p_entity: 'admin_profiles', p_entity_id: userId, p_meta: patch }, config);
        return json({ user: r.data?.[0] });
      }
      case 'users.reset-password': {
        const email = cleanText(payload.email, 254).toLowerCase();
        if (!isEmail(email)) return json({ error: 'Correo inválido.' }, 400);
        const r = await authAdmin('generate_link', { method: 'POST', body: { type: 'recovery', email, redirect_to: `${config.siteUrl}/admin/` } }, config);
        if (!r.ok) return dbError(r, 'No se pudo generar el enlace de recuperación.');
        await rpcAsUser(token, 'admin_log_event', { p_action: 'user.reset_password', p_entity: 'admin_profiles', p_entity_id: email, p_meta: {} }, config);
        return json({ ok: true, action_link: r.data?.action_link || null });
      }

      // ---- AUDITORÍA Y ERRORES ----
      case 'audit.list': {
        const entity = cleanText(payload.entity, 50);
        const filter = entity ? `&entity=eq.${encodeURIComponent(entity)}` : '';
        const r = await restAsUser(token, `audit_log?select=*${filter}&order=created_at.desc&limit=100`, {}, config);
        return r.ok ? json({ logs: r.data || [] }) : dbError(r);
      }
      case 'errors.list': {
        const r = await restAsUser(token, 'error_log?select=*&order=created_at.desc&limit=100', {}, config);
        return r.ok ? json({ errors: r.data || [] }) : dbError(r);
      }

      // ---- LEGAL (Fase 3) ----
      case 'legal.list': {
        const r = await restAsUser(token, 'legal_documents?select=*&order=slug.asc,published_at.desc', {}, config);
        return r.ok ? json({ documents: r.data || [] }) : dbError(r);
      }
      case 'legal.save': {
        const r = await restAsUser(token, 'legal_documents', {
          method: 'POST',
          body: {
            slug: cleanText(payload.slug, 60),
            version: cleanText(payload.version, 30),
            title: cleanText(payload.title, 140),
            summary: cleanText(payload.summary, 400),
            content_md: String(payload.content_md || '').slice(0, 60000),
            is_current: payload.is_current !== false,
            requires_legal_review: payload.requires_legal_review !== false
          },
          headers: { Prefer: 'return=representation' }
        }, config);
        return r.ok ? json({ document: r.data?.[0] }) : dbError(r);
      }
      case 'legal.consents': {
        const r = await restAsUser(token, 'legal_consents?select=*&order=created_at.desc&limit=100', {}, config);
        return r.ok ? json({ consents: r.data || [] }) : dbError(r);
      }

      // ---- ENVÍOS Y LOGÍSTICA (Fase 4) ----
      case 'shipping.zones.list': {
        const r = await restAsUser(token, 'shipping_zones?select=*&order=sort_order.asc', {}, config);
        return r.ok ? json({ zones: r.data || [] }) : dbError(r);
      }
      case 'shipping.zones.save': {
        const code = cleanText(payload.code, 40);
        if (!code) return json({ error: 'Código de zona requerido.' }, 400);
        const r = await restAsUser(token, `shipping_zones?code=eq.${encodeURIComponent(code)}`, {
          method: 'PATCH',
          body: {
            name: cleanText(payload.name, 100),
            fee: Math.max(0, Math.floor(Number(payload.fee) || 0)),
            min_days: Math.max(0, Math.floor(Number(payload.min_days) || 1)),
            max_days: Math.max(0, Math.floor(Number(payload.max_days) || 3)),
            description: cleanText(payload.description, 240),
            is_active: payload.is_active !== false
          },
          headers: { Prefer: 'return=representation' }
        }, config);
        return r.ok ? json({ zone: r.data?.[0] }) : dbError(r);
      }
      case 'shipping.carriers.list': {
        const r = await restAsUser(token, 'shipping_carriers?select=*&order=name.asc', {}, config);
        return r.ok ? json({ carriers: r.data || [] }) : dbError(r);
      }
      case 'shipping.carriers.save': {
        const code = cleanText(payload.code, 40).toLowerCase().replace(/[^a-z0-9-_]/g, '');
        if (!code || !payload.name) return json({ error: 'Código y nombre son obligatorios.' }, 400);
        const r = await restAsUser(token, 'shipping_carriers?on_conflict=code', {
          method: 'POST',
          body: {
            code, name: cleanText(payload.name, 100),
            tracking_url_template: cleanText(payload.tracking_url_template, 300),
            phone: cleanText(payload.phone, 40),
            is_active: payload.is_active !== false
          },
          headers: { Prefer: 'resolution=merge-duplicates,return=representation' }
        }, config);
        return r.ok ? json({ carrier: r.data?.[0] }) : dbError(r);
      }

      // ---- PQR Y POSVENTA (Fase 5) ----
      case 'pqr.list': {
        const status = cleanText(payload.status, 30);
        const type = cleanText(payload.type, 30);
        const parts = ['select=*', 'order=created_at.desc', 'limit=100'];
        if (status) parts.push(`status=eq.${encodeURIComponent(status)}`);
        if (type) parts.push(`type=eq.${encodeURIComponent(type)}`);
        const r = await restAsUser(token, `pqr_cases?${parts.join('&')}`, {}, config);
        return r.ok ? json({ cases: r.data || [] }) : dbError(r);
      }
      case 'pqr.detail': {
        const radicado = cleanText(payload.radicado, 30);
        const r = await rpcAsUser(token, 'admin_pqr_detail', { p_radicado: radicado }, config);
        return r.ok ? json(r.data) : dbError(r);
      }
      case 'pqr.update': {
        const r = await rpcAsUser(token, 'admin_pqr_update', {
          p_radicado: cleanText(payload.radicado, 30),
          p_status: cleanText(payload.status, 30) || null,
          p_priority: cleanText(payload.priority, 20) || null,
          p_assigned_to: isUuid(payload.assignedTo) ? payload.assignedTo : null,
          p_resolution: cleanText(payload.resolution, 2000) || null
        }, config);
        return r.ok ? json({ case: r.data }) : dbError(r);
      }
      case 'pqr.reply': {
        const radicado = cleanText(payload.radicado, 30);
        const message = cleanText(payload.message, 3000);
        const isPublic = payload.isPublic !== false;
        const r = await rpcAsUser(token, 'admin_pqr_reply', {
          p_radicado: radicado, p_message: message, p_is_public: isPublic,
          p_evidence_url: cleanText(payload.evidenceUrl, 300) || null
        }, config);
        if (!r.ok) return dbError(r);
        if (isPublic && r.data?.customer_email) {
          await sendEmail({
            template: 'case_update',
            to: r.data.customer_email,
            subject: `Respuesta a tu radicado ${radicado}`,
            caseRadicado: radicado,
            params: { radicado, customer_name: r.data.customer_name || 'Cliente', message }
          }, { config });
        }
        return json({ reply: r.data });
      }

      // ---- RESEÑAS Y ANALÍTICA (Fase 7) ----
      case 'reviews.list': {
        const r = await restAsUser(token, 'product_reviews?select=*&order=created_at.desc&limit=100', {}, config);
        return r.ok ? json({ reviews: r.data || [] }) : dbError(r);
      }
      case 'reviews.moderate': {
        if (!isUuid(payload.id)) return json({ error: 'ID inválido.' }, 400);
        const status = ['approved', 'rejected', 'pending'].includes(payload.status) ? payload.status : null;
        if (!status) return json({ error: 'Estado inválido.' }, 400);
        const r = await restAsUser(token, `product_reviews?id=eq.${payload.id}`, { method: 'PATCH', body: { status }, headers: { Prefer: 'return=representation' } }, config);
        return r.ok ? json({ review: r.data?.[0] }) : dbError(r);
      }
      case 'analytics.summary': {
        const r = await rpcAsUser(token, 'admin_analytics_summary', { p_days: Math.min(365, Math.max(1, Number(payload.days) || 30)) }, config);
        return r.ok ? json({ analytics: r.data }) : dbError(r);
      }
    }
  } catch (error) {
    await logError(`admin-api:${action}`, { message: String(error?.message || error) });
    return json({ error: 'Error interno al procesar la solicitud.' }, 500);
  }
}
