/* Panel administrativo privado de YCZ 110 Colombia.
   Toda operación pasa por /.netlify/functions/admin-api con el JWT de Supabase Auth. */
(() => {
  'use strict';
  const $ = (sel, scope = document) => scope.querySelector(sel);
  const $$ = (sel, scope = document) => [...scope.querySelectorAll(sel)];
  const esc = v => String(v ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const formatCOP = v => new Intl.NumberFormat('es-CO', { style: 'currency', currency: 'COP', maximumFractionDigits: 0 }).format(Number(v) || 0);
  const formatDate = v => v ? new Intl.DateTimeFormat('es-CO', { dateStyle: 'short', timeStyle: 'short' }).format(new Date(v)) : '—';

  const cfg = window.YCZ_SUPABASE_CONFIG || {};
  const sb = window.supabase?.createClient(cfg.url, cfg.publishableKey, {
    auth: { persistSession: true, autoRefreshToken: true, detectSessionInUrl: true }
  });

  const state = { session: null, admin: null, view: 'dashboard', products: [] };
  const hasPerm = perm => !perm || (state.admin?.permissions || []).includes(perm);

  // ---- UI helpers ----
  let toastTimer = null;
  function showToast(msg) {
    const t = $('#admin-toast');
    t.textContent = msg;
    t.classList.add('is-visible');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => t.classList.remove('is-visible'), 3000);
  }
  function openModal(title, html) {
    $('#modal-title').textContent = title;
    $('#modal-body').innerHTML = html;
    if (!$('#admin-modal').open) $('#admin-modal').showModal();
  }
  function closeModal() { if ($('#admin-modal').open) $('#admin-modal').close(); }
  function confirmCritical(title, message) {
    return new Promise(resolve => {
      const dlg = $('#confirm-modal');
      $('#confirm-title').textContent = title;
      $('#confirm-message').textContent = message;
      const done = ok => { dlg.close(); resolve(ok); };
      $('#confirm-ok').onclick = () => done(true);
      $('#confirm-cancel').onclick = () => done(false);
      dlg.oncancel = () => resolve(false);
      dlg.showModal();
    });
  }

  // ---- Cliente API ----
  async function api(action, payload = {}) {
    const { data: { session } } = await sb.auth.getSession();
    const token = session?.access_token || state.session?.access_token;
    if (!token) throw new Error('Sesión cerrada.');
    const response = await fetch('/.netlify/functions/admin-api', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
      body: JSON.stringify({ action, payload })
    });
    const data = await response.json().catch(() => ({}));
    if (!response.ok) throw new Error(data.error || `Error (${response.status})`);
    return data;
  }

  // ---- Auth ----
  function showAuthError(msg) {
    const el = $('#auth-error'); el.textContent = msg || ''; el.hidden = !msg;
    $('#auth-info').hidden = true;
  }
  function showAuthInfo(msg) {
    const el = $('#auth-info'); el.textContent = msg || ''; el.hidden = !msg;
    $('#auth-error').hidden = true;
  }
  function toggleAuthForm(which) {
    $('#login-form').hidden = which !== 'login';
    $('#recovery-form').hidden = which !== 'recovery';
    $('#new-password-form').hidden = which !== 'password';
    showAuthError('');
  }

  async function enterPanel(session, logEvent = false) {
    state.session = session;
    try {
      const { admin } = await api('me');
      state.admin = admin;
      if (logEvent) api('log-login').catch(() => {});
      if (admin.must_change_password) {
        $('#auth-view').hidden = false;
        $('#app-shell').hidden = true;
        toggleAuthForm('password');
        return;
      }
      $('#auth-view').hidden = true;
      $('#app-shell').hidden = false;
      $('#admin-name').textContent = admin.full_name || admin.email;
      $('#admin-email').textContent = admin.email;
      $('#admin-role-badge').textContent = admin.role;
      $$('#admin-nav .nav-item').forEach(btn => { btn.hidden = !hasPerm(btn.dataset.perm); });
      const firstVisible = $$('#admin-nav .nav-item').find(btn => !btn.hidden);
      navigate(firstVisible?.dataset.view || 'dashboard');
    } catch (error) {
      await sb.auth.signOut();
      $('#app-shell').hidden = true;
      $('#auth-view').hidden = false;
      showAuthError(error.message || 'No tienes permisos de administrador.');
    }
  }

  $('#login-form').addEventListener('submit', async e => {
    e.preventDefault();
    showAuthError('');
    const btn = $('#login-submit'); btn.disabled = true; btn.textContent = 'Verificando…';
    try {
      const { data, error } = await sb.auth.signInWithPassword({
        email: $('#login-email').value.trim(),
        password: $('#login-password').value
      });
      if (error) throw error;
      await enterPanel(data.session, true);
    } catch (err) {
      showAuthError(err?.message === 'Invalid login credentials' ? 'Correo o contraseña incorrectos.' : (err?.message || 'Error al iniciar sesión.'));
    } finally { btn.disabled = false; btn.textContent = 'Ingresar al panel'; }
  });

  $('#show-recovery').addEventListener('click', () => toggleAuthForm('recovery'));
  $('#back-to-login').addEventListener('click', () => toggleAuthForm('login'));
  $('#recovery-form').addEventListener('submit', async e => {
    e.preventDefault();
    const email = $('#recovery-email').value.trim();
    if (!email) return showAuthError('Escribe tu correo.');
    const { error } = await sb.auth.resetPasswordForEmail(email, { redirectTo: `${location.origin}/admin/` });
    if (error) return showAuthError(error.message);
    toggleAuthForm('login');
    showAuthInfo('Si el correo está registrado, recibirás un enlace para restablecer tu contraseña.');
  });

  $('#new-password-form').addEventListener('submit', async e => {
    e.preventDefault();
    const p1 = $('#new-password').value;
    const p2 = $('#new-password-confirm').value;
    if (p1.length < 10) return showAuthError('La contraseña debe tener al menos 10 caracteres.');
    if (p1 !== p2) return showAuthError('Las contraseñas no coinciden.');
    const { error } = await sb.auth.updateUser({ password: p1 });
    if (error) return showAuthError(error.message);
    const { data: { session } } = await sb.auth.getSession();
    showToast('Contraseña actualizada.');
    if (session) enterPanel(session);
  });

  $('#logout-btn').addEventListener('click', async () => {
    await sb.auth.signOut();
    state.session = null; state.admin = null;
    $('#app-shell').hidden = true;
    $('#auth-view').hidden = false;
    toggleAuthForm('login');
  });

  // ---- Navegación ----
  const VIEWS = {
    dashboard:  { title: 'Dashboard', sub: 'Ventas, pedidos pendientes, ingresos y alertas', render: renderDashboard },
    orders:     { title: 'Pedidos', sub: 'Consulta de órdenes, pagos, estados y cancelaciones', render: renderOrders },
    products:   { title: 'Productos', sub: 'Catálogo, precios, estado y referencias', render: renderProducts },
    inventory:  { title: 'Inventario', sub: 'Existencias, alertas de stock bajo y movimientos', render: renderInventory },
    customers:  { title: 'Clientes', sub: 'Directorio de compradores e historial de pedidos', render: renderCustomers },
    promotions: { title: 'Promociones', sub: 'Gestión de cupones y vigencia', render: renderPromotions },
    pqr:        { title: 'PQR y posventa', sub: 'Peticiones, quejas, reclamos y garantías', render: renderPqr },
    shipping:   { title: 'Envíos y zonas', sub: 'Tarifas por zona geográfica y transportadoras', render: renderShipping },
    settings:   { title: 'Configuración', sub: 'Datos del vendedor, WhatsApp y parámetros generales', render: renderSettings },
    users:      { title: 'Usuarios', sub: 'Administradores, roles y permisos', render: renderUsers },
    audit:      { title: 'Auditoría y errores', sub: 'Historial inmutable de acciones y registro de fallos', render: renderAudit }
  };

  function openSidebar() {
    $('#sidebar').classList.add('is-open');
    $('#sidebar-backdrop').hidden = false;
    document.body.classList.add('nav-open');
  }
  function closeSidebar() {
    $('#sidebar').classList.remove('is-open');
    $('#sidebar-backdrop').hidden = true;
    document.body.classList.remove('nav-open');
  }
  $('#sidebar-open').addEventListener('click', openSidebar);
  $('#sidebar-close').addEventListener('click', closeSidebar);
  $('#sidebar-backdrop').addEventListener('click', closeSidebar);
  document.addEventListener('keydown', e => {
    if (e.key === 'Escape' && $('#sidebar').classList.contains('is-open')) closeSidebar();
  });
  $('#modal-close').addEventListener('click', closeModal);
  $('#refresh-view').addEventListener('click', () => navigate(state.view));
  $('#admin-nav').addEventListener('click', e => {
    const btn = e.target.closest('[data-view]');
    if (!btn) return;
    closeSidebar();
    navigate(btn.dataset.view);
  });

  async function navigate(viewName) {
    const def = VIEWS[viewName] || VIEWS.dashboard;
    state.view = viewName;
    $('#view-title').textContent = def.title;
    $('#view-subtitle').textContent = def.sub;
    $$('#admin-nav .nav-item').forEach(b => b.classList.toggle('is-active', b.dataset.view === viewName));
    window.scrollTo({ top: 0, behavior: 'instant' });
    const container = $('#view-container');
    container.innerHTML = '<div class="card"><p class="muted">Cargando…</p></div>';
    try { await def.render(container); }
    catch (err) { container.innerHTML = `<div class="card"><p class="form-msg is-error">${esc(err.message)}</p></div>`; }
  }

  // ---- 1) DASHBOARD ----
  async function renderDashboard(el, days = 30) {
    const { dashboard: d } = await api('dashboard', { days });
    const k = d.kpis || {};
    const maxSales = Math.max(1, ...(d.daily || []).map(x => Number(x.sales) || 0));
    el.innerHTML = `
      <div class="toolbar">
        <label class="muted">Periodo:</label>
        <select id="dash-days"><option value="7" ${days===7?'selected':''}>Últimos 7 días</option><option value="30" ${days===30?'selected':''}>Últimos 30 días</option><option value="90" ${days===90?'selected':''}>Últimos 90 días</option></select>
      </div>
      <div class="kpi-grid">
        <div class="kpi"><div class="kpi__label">Ventas (${days}d)</div><div class="kpi__value">${formatCOP(k.sales_period)}</div><div class="kpi__sub">${k.orders_period || 0} pedidos · Ticket prom. ${formatCOP(k.avg_ticket_period)}</div></div>
        <div class="kpi"><div class="kpi__label">Ingresos verificados (${days}d)</div><div class="kpi__value">${formatCOP(k.revenue_verified_period)}</div><div class="kpi__sub">Pagos confirmados</div></div>
        <div class="kpi kpi--warn"><div class="kpi__label">Pedidos pendientes</div><div class="kpi__value">${k.orders_pending || 0}</div><div class="kpi__sub">${formatCOP(k.pending_amount)} por confirmar</div></div>
        <div class="kpi"><div class="kpi__label">En preparación / Enviados</div><div class="kpi__value">${k.orders_to_ship || 0} / ${k.orders_shipped || 0}</div><div class="kpi__sub">${k.payments_to_verify || 0} pagos por verificar</div></div>
        <div class="kpi ${d.low_stock?.length ? 'kpi--accent' : ''}"><div class="kpi__label">Alertas de stock (≤ ${d.low_stock_threshold})</div><div class="kpi__value">${d.low_stock?.length || 0}</div><div class="kpi__sub">${k.customers_total || 0} clientes registrados</div></div>
      </div>
      <div class="grid-2">
        <section class="card">
          <div class="card__header"><h3>Ventas diarias (${days} días)</h3></div>
          <div class="bar-chart">${(d.daily || []).map(row => `<div class="bar-col" title="${esc(row.day)}: ${row.orders} pedidos · ${formatCOP(row.sales)}"><div class="bar-fill" style="height:${Math.max(3, Math.round((Number(row.sales)||0)/maxSales*100))}%"></div></div>`).join('')}</div>
        </section>
        <section class="card">
          <div class="card__header"><h3>Productos más vendidos</h3></div>
          ${(d.top_products || []).length ? `<div class="table-wrap"><table><thead><tr><th>Producto</th><th>Unids.</th><th>Ingresos</th></tr></thead><tbody>${d.top_products.map(p => `<tr><td>${esc(p.name)}</td><td>${p.units}</td><td>${formatCOP(p.revenue)}</td></tr>`).join('')}</tbody></table></div>` : '<p class="muted">Aún no hay ventas en este periodo.</p>'}
        </section>
      </div>
      <section class="card">
        <div class="card__header"><h3>Alertas de stock bajo</h3>${hasPerm('inventory.read') ? '<button class="btn btn--ghost btn--sm" id="go-inventory" type="button">Ir a inventario →</button>' : ''}</div>
        ${(d.low_stock || []).length ? `<div class="table-wrap"><table><thead><tr><th>Producto</th><th>Referencia</th><th>Stock</th></tr></thead><tbody>${d.low_stock.map(p => `<tr><td>${esc(p.name)}</td><td>${esc(p.reference)}</td><td><span class="badge ${p.stock===0?'badge--danger':'badge--warn'}">${p.stock}</span></td></tr>`).join('')}</tbody></table></div>` : '<p class="muted">Sin alertas de stock bajo.</p>'}
      </section>`;
    $('#dash-days', el).addEventListener('change', e => renderDashboard(el, Number(e.target.value)));
    $('#go-inventory', el)?.addEventListener('click', () => navigate('inventory'));
  }

  // ---- 2) PEDIDOS ----
  async function renderOrders(el, filters = {}) {
    const data = await api('orders.list', { status: filters.status || null, paymentStatus: filters.paymentStatus || null, search: filters.search || null, limit: 50, offset: 0 });
    const rows = data.rows || [];
    const statusBadge = s => s === 'Entregado' ? 'badge--ok' : s === 'Cancelada' ? 'badge--danger' : 'badge--warn';
    const payBadge = s => s === 'Verificado' ? 'badge--ok' : s === 'Rechazado' ? 'badge--danger' : 'badge--warn';
    el.innerHTML = `
      <section class="card">
        <div class="toolbar">
          <input type="search" id="ord-search" placeholder="Buscar por orden, cliente, correo o teléfono" value="${esc(filters.search || '')}">
          <select id="ord-status"><option value="">Todos los estados</option>${['Esperando pago','Pendiente de confirmar disponibilidad','En preparación','Enviado','Entregado','Cancelada'].map(s => `<option ${filters.status===s?'selected':''}>${s}</option>`).join('')}</select>
          <select id="ord-pay"><option value="">Todos los pagos</option>${['Pendiente','Verificado','Rechazado','Reembolsado'].map(s => `<option ${filters.paymentStatus===s?'selected':''}>${s}</option>`).join('')}</select>
          <button id="ord-filter" class="btn btn--primary btn--sm" type="button">Filtrar</button>
          <span class="muted">${data.total || 0} pedidos</span>
        </div>
        <div class="table-wrap"><table>
          <thead><tr><th>Orden</th><th>Fecha</th><th>Cliente</th><th>Ciudad</th><th>Estado</th><th>Pago</th><th>Total</th><th></th></tr></thead>
          <tbody>${rows.length ? rows.map(o => `<tr>
            <td><strong>${esc(o.order_number)}</strong></td>
            <td>${formatDate(o.created_at)}</td>
            <td>${esc(o.customer_name)}<br><small class="muted">${esc(o.customer_phone)}</small></td>
            <td>${esc(o.shipping_city)}, ${esc(o.shipping_department)}</td>
            <td><span class="badge ${statusBadge(o.status)}">${esc(o.status)}</span></td>
            <td><span class="badge ${payBadge(o.payment_status)}">${esc(o.payment_status)}</span></td>
            <td><strong>${formatCOP(o.total)}</strong></td>
            <td><button class="btn btn--ghost btn--sm" data-open-order="${esc(o.order_number)}" type="button">Gestionar</button></td>
          </tr>`).join('') : '<tr><td colspan="8" class="muted">Sin pedidos con esos filtros.</td></tr>'}</tbody>
        </table></div>
      </section>`;
    const apply = () => renderOrders(el, { search: $('#ord-search', el).value.trim(), status: $('#ord-status', el).value, paymentStatus: $('#ord-pay', el).value });
    $('#ord-filter', el).addEventListener('click', apply);
    $('#ord-search', el).addEventListener('keydown', e => { if (e.key === 'Enter') apply(); });
    el.addEventListener('click', e => {
      const btn = e.target.closest('[data-open-order]');
      if (btn) openOrderDetail(btn.dataset.openOrder, () => apply());
    });
  }

  async function openOrderDetail(orderNumber, onUpdated) {
    const d = await api('orders.detail', { orderNumber });
    const o = d.order;
    const canEdit = hasPerm('orders.update');
    const transitions = {
      'Pendiente de confirmar disponibilidad': ['Esperando pago', 'En preparación', 'Cancelada'],
      'Esperando pago': ['En preparación', 'Cancelada'],
      'En preparación': ['Enviado', 'Cancelada'],
      'Enviado': ['Entregado']
    }[o.status] || [];

    openModal(`Pedido ${o.order_number}`, `
      <div class="grid-2">
        <div><strong>Cliente:</strong> ${esc(o.customer_name)}<br><span class="muted">${esc(o.customer_email)} · ${esc(o.customer_phone)}</span><br><span>${esc(o.shipping_address)} ${esc(o.shipping_details)}</span><br><span class="muted">${esc(o.shipping_city)}, ${esc(o.shipping_department)}</span></div>
        <div><strong>Estado:</strong> <span class="badge">${esc(o.status)}</span><br><strong>Pago:</strong> <span class="badge">${esc(o.payment_status)}</span><br><strong>Entrega:</strong> ${esc(o.delivery_method)} (${formatCOP(o.shipping_cost)})<br><strong>Total:</strong> ${formatCOP(o.total)}</div>
      </div>
      ${o.notes ? `<p class="muted"><strong>Notas:</strong> ${esc(o.notes)}</p>` : ''}
      <div class="table-wrap"><table><thead><tr><th>Producto</th><th>Ref.</th><th>Cant.</th><th>Subtotal</th></tr></thead><tbody>
        ${(d.items || []).map(i => `<tr><td>${esc(i.product_name)}</td><td>${esc(i.product_reference)}</td><td>${i.quantity}</td><td>${formatCOP(i.line_total)}</td></tr>`).join('')}
      </tbody></table></div>
      ${canEdit ? `
        <div class="card">
          <h4>Actualizar pago</h4>
          <div class="field-row">
            <div class="field"><label>Estado de pago</label><select id="od-pay">${['Pendiente','Verificado','Rechazado','Reembolsado'].map(s => `<option ${o.payment_status===s?'selected':''}>${s}</option>`).join('')}</select></div>
            <div class="field"><label>Referencia / nota</label><input id="od-pay-note" placeholder="Ej. Comprobante Bancolombia #..."></div>
          </div>
          <button id="od-pay-save" class="btn btn--ghost btn--sm" type="button" style="margin-top:10px">Guardar estado de pago</button>
        </div>
        ${transitions.length ? `<div class="card">
          <h4>Cambiar estado del pedido</h4>
          <div class="field-row">
            <div class="field"><label>Nuevo estado</label><select id="od-status">${transitions.map(s => `<option>${s}</option>`).join('')}</select></div>
            <div class="field"><label>Nota / motivo (obligatorio al cancelar)</label><input id="od-status-note" placeholder="Indicación o motivo..."></div>
          </div>
          <label class="checkbox-row" style="margin-top:8px"><input type="checkbox" id="od-notify" checked> Enviar notificación por correo (si EmailJS servidor está activo)</label>
          <button id="od-status-save" class="btn btn--primary btn--sm" type="button" style="margin-top:10px">Aplicar estado</button>
        </div>` : ''}
      ` : ''}
      <div><h4>Historial</h4>${(d.history || []).length ? `<ul>${d.history.map(h => `<li><small class="muted">${formatDate(h.created_at)} (${esc(h.changed_by_email || 'sistema')})</small> — ${esc(h.from_status || '')} → <strong>${esc(h.to_status)}</strong> ${esc(h.note)}</li>`).join('')}</ul>` : '<p class="muted">Sin movimientos registrados.</p>'}</div>
    `);

    $('#od-pay-save')?.addEventListener('click', async () => {
      const paymentStatus = $('#od-pay').value;
      const ok = await confirmCritical('Cambiar estado de pago', `¿Cambiar el pago de ${o.order_number} a "${paymentStatus}"?`);
      if (!ok) return;
      try {
        await api('orders.payment', { orderNumber: o.order_number, paymentStatus, note: $('#od-pay-note').value });
        showToast('Estado de pago actualizado.');
        await openOrderDetail(o.order_number, onUpdated);
        onUpdated();
      } catch (err) { showToast(err.message); }
    });
    $('#od-status-save')?.addEventListener('click', async () => {
      const status = $('#od-status').value;
      const note = $('#od-status-note').value.trim();
      const ok = await confirmCritical('Cambiar estado del pedido', status === 'Cancelada'
        ? `¿Cancelar el pedido ${o.order_number}? Esta acción devolverá automáticamente el stock reservado.`
        : `¿Cambiar el pedido ${o.order_number} a "${status}"?`);
      if (!ok) return;
      try {
        await api('orders.status', { orderNumber: o.order_number, status, note, notifyCustomer: $('#od-notify').checked });
        showToast(`Pedido actualizado a ${status}.`);
        await openOrderDetail(o.order_number, onUpdated);
        onUpdated();
      } catch (err) { showToast(err.message); }
    });
  }

  // ---- 3) PRODUCTOS ----
  async function renderProducts(el, query = '') {
    const { products } = await api('products.list');
    state.products = products;
    const filtered = products.filter(p => !query || `${p.name} ${p.reference} ${p.category} ${p.id}`.toLowerCase().includes(query.toLowerCase()));
    const canWrite = hasPerm('products.write');
    const canDelete = hasPerm('products.delete');
    el.innerHTML = `
      <section class="card">
        <div class="toolbar">
          <input type="search" id="prod-q" placeholder="Buscar producto, referencia o categoría" value="${esc(query)}">
          ${canWrite ? '<button id="prod-new" class="btn btn--primary btn--sm" type="button">+ Nuevo producto</button>' : ''}
          <span class="muted">${filtered.length} de ${products.length}</span>
        </div>
        <div class="table-wrap"><table>
          <thead><tr><th>Producto</th><th>Categoría</th><th>Precio</th><th>Stock</th><th>Estado</th><th>Acciones</th></tr></thead>
          <tbody>${filtered.map(p => `<tr>
            <td><strong>${esc(p.name)}</strong><br><small class="muted">Ref. ${esc(p.reference)} · ${esc(p.id)}</small></td>
            <td>${esc(p.category)}</td>
            <td>${formatCOP(p.price)}${p.previous_price > p.price ? `<br><small class="muted"><s>${formatCOP(p.previous_price)}</s></small>` : ''}</td>
            <td>${p.sale_type === 'bajo-pedido' ? '<span class="badge badge--warn">Bajo pedido</span>' : `<span class="badge ${p.stock===0?'badge--danger':p.stock<=3?'badge--warn':'badge--ok'}">${p.stock}</span>`}</td>
            <td><span class="badge ${p.is_active ? 'badge--ok' : 'badge--danger'}">${p.is_active ? 'Activo' : 'Inactivo'}</span></td>
            <td class="actions-cell">
              ${canWrite ? `<button class="btn btn--ghost btn--sm" data-edit="${esc(p.id)}" type="button">Editar</button>` : ''}
              ${canWrite ? `<button class="btn btn--ghost btn--sm" data-toggle="${esc(p.id)}" data-active="${p.is_active}" type="button">${p.is_active ? 'Desactivar' : 'Activar'}</button>` : ''}
              ${canDelete ? `<button class="btn btn--danger btn--sm" data-del="${esc(p.id)}" type="button">Eliminar</button>` : ''}
            </td>
          </tr>`).join('')}</tbody>
        </table></div>
      </section>`;
    $('#prod-q', el).addEventListener('input', e => renderProducts(el, e.target.value));
    $('#prod-new', el)?.addEventListener('click', () => openProductForm(null, () => renderProducts(el, $('#prod-q', el).value)));
    el.addEventListener('click', async e => {
      const editBtn = e.target.closest('[data-edit]');
      if (editBtn) return openProductForm(products.find(p => p.id === editBtn.dataset.edit), () => renderProducts(el, $('#prod-q', el).value));
      const togBtn = e.target.closest('[data-toggle]');
      if (togBtn) {
        const next = togBtn.dataset.active !== 'true';
        await api('products.toggle', { id: togBtn.dataset.toggle, is_active: next });
        showToast(next ? 'Producto activado.' : 'Producto desactivado.');
        return renderProducts(el, $('#prod-q', el).value);
      }
      const delBtn = e.target.closest('[data-del]');
      if (delBtn) {
        const ok = await confirmCritical('Eliminar producto', `¿Eliminar permanentemente "${delBtn.dataset.del}"? Solo se permite si no tiene pedidos asociados.`);
        if (!ok) return;
        try { await api('products.delete', { id: delBtn.dataset.del }); showToast('Producto eliminado.'); renderProducts(el, $('#prod-q', el).value); }
        catch (err) { showToast(err.message); }
      }
    });
  }

  const STORAGE_BUCKET = 'imagenes-publicas';
  const ASSET_STOPWORDS = new Set(['de', 'del', 'la', 'las', 'el', 'los', 'para', 'y', 'con']);

  function slugifyAssetName(name, id) {
    const raw = String(name || id || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase();
    const tokens = raw.replace(/[^a-z0-9]+/g, ' ').trim().split(/\s+/).filter(Boolean);
    const filtered = tokens.filter(t => !ASSET_STOPWORDS.has(t) && t !== 'ycz110' && t !== 'ycz');
    const finalTokens = filtered.length ? filtered : tokens;
    return (finalTokens.join('-') || 'producto').slice(0, 60);
  }

  function resolvePreviewSrc(src) {
    const v = String(src || '').trim();
    if (!v) return '../assets/logo-ycz.png';
    if (/^(https?:|data:|\/)/i.test(v)) return v;
    return `../${v}`;
  }

  function readFileAsDataUrl(file) {
    return new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => resolve(String(reader.result || ''));
      reader.onerror = () => reject(new Error('No se pudo leer la imagen seleccionada.'));
      reader.readAsDataURL(file);
    });
  }

  async function optimizeProductImage(file) {
    const dataUrl = await readFileAsDataUrl(file);
    const isPng = file.type === 'image/png';
    const img = await new Promise((resolve, reject) => {
      const el = new Image();
      el.onload = () => resolve(el);
      el.onerror = () => reject(new Error('El archivo seleccionado no es una imagen válida.'));
      el.src = dataUrl;
    });
    const maxDim = 1200;
    const scale = Math.min(1, maxDim / Math.max(img.naturalWidth || 1, img.naturalHeight || 1));
    if (scale === 1 && file.size <= 1500000 && ['image/png', 'image/jpeg', 'image/webp'].includes(file.type)) {
      const ext = isPng ? 'png' : file.type === 'image/webp' ? 'webp' : 'jpg';
      return { blob: file, ext, contentType: file.type, previewDataUrl: dataUrl };
    }
    const canvas = document.createElement('canvas');
    canvas.width = Math.max(1, Math.round(img.naturalWidth * scale));
    canvas.height = Math.max(1, Math.round(img.naturalHeight * scale));
    const ctx = canvas.getContext('2d');
    ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
    const targetType = isPng ? 'image/png' : 'image/webp';
    let blob = await new Promise(resolve => canvas.toBlob(resolve, targetType, 0.86));
    let finalType = targetType;
    if (!blob || (targetType === 'image/webp' && blob.type !== 'image/webp')) {
      finalType = 'image/jpeg';
      blob = await new Promise(resolve => canvas.toBlob(resolve, finalType, 0.86));
    }
    if (!blob) throw new Error('No se pudo procesar la imagen.');
    const ext = finalType === 'image/png' ? 'png' : finalType === 'image/webp' ? 'webp' : 'jpg';
    return { blob, ext, contentType: finalType, previewDataUrl: dataUrl };
  }

  async function uploadProductImage(file, name, id) {
    if (!sb) throw new Error('Supabase no está disponible para subir imágenes.');
    const { blob, ext, contentType } = await optimizeProductImage(file);
    if (blob.size > 5 * 1024 * 1024) throw new Error('La imagen supera el límite de 5 MB.');
    const assetPath = `assets/${slugifyAssetName(name, id)}.${ext}`;
    const { error } = await sb.storage.from(STORAGE_BUCKET).upload(assetPath, blob, {
      upsert: true,
      contentType,
      cacheControl: '31536000'
    });
    if (error) throw new Error(`No se pudo subir la foto: ${error.message}`);
    const { data } = sb.storage.from(STORAGE_BUCKET).getPublicUrl(assetPath);
    if (!data?.publicUrl) throw new Error('No se pudo obtener la URL pública de la foto.');
    return { assetPath, publicUrl: `${data.publicUrl}?v=${Date.now()}` };
  }

  function openProductForm(p, onSaved) {
    const isUpdate = Boolean(p);
    let pendingFile = null;
    let idTouched = isUpdate;
    const initialImage = p?.image || 'assets/logo-ycz.png';
    openModal(isUpdate ? `Editar ${p.name}` : 'Nuevo producto', `
      <form id="prod-form" class="auth-form">
        <div class="field-row">
          <div class="field"><label>Nombre *</label><input name="name" required value="${esc(p?.name || '')}" placeholder="Ej. Bujía de Iridium"></div>
          <div class="field"><label>Categoría *</label><input name="category" required value="${esc(p?.category || '')}" placeholder="Motor, Frenos, Transmisión…"></div>
        </div>
        <div class="field-row">
          <div class="field"><label>ID único *</label><input name="id" required value="${esc(p?.id || '')}" ${isUpdate ? 'readonly' : ''} placeholder="Se genera automáticamente"></div>
          <div class="field"><label>Referencia *</label><input name="reference" required value="${esc(p?.reference || '')}"></div>
        </div>
        <div class="field-row">
          <div class="field"><label>Precio (COP) *</label><input name="price" type="number" min="0" required value="${p?.price ?? 0}"></div>
          <div class="field"><label>Precio anterior (COP)</label><input name="previous_price" type="number" min="0" value="${p?.previous_price ?? 0}"></div>
        </div>
        <div class="field-row">
          <div class="field"><label>Tipo de venta</label><select name="sale_type"><option value="stock" ${p?.sale_type!=='bajo-pedido'?'selected':''}>En inventario</option><option value="bajo-pedido" ${p?.sale_type==='bajo-pedido'?'selected':''}>Bajo pedido</option></select></div>
          <div class="field"><label>Stock</label><input name="stock" type="number" min="0" value="${p?.stock ?? 0}"></div>
          <div class="field"><label>Etiqueta</label><input name="tag" value="${esc(p?.tag || '')}" placeholder="Más vendido, Original…"></div>
        </div>
        <div class="field">
          <label>Subir foto / Ruta de imagen</label>
          <div class="image-uploader">
            <div class="image-uploader__top">
              <img id="pf-preview" class="image-uploader__preview" src="${esc(resolvePreviewSrc(initialImage))}" alt="Vista previa del producto">
              <div class="image-uploader__controls">
                <div class="image-uploader__actions">
                  <button class="btn btn--ghost btn--sm" type="button" id="pf-upload-btn">📷 Subir foto</button>
                  <button class="btn btn--ghost btn--sm" type="button" id="pf-clear-file" hidden>Quitar selección</button>
                </div>
                <input id="pf-file" type="file" accept="image/*" hidden>
                <small id="pf-file-hint" class="muted">PNG, JPG o WebP. Se nombrará automáticamente en <code>assets/</code>.</small>
              </div>
            </div>
            <input id="pf-image-url" name="image" value="${esc(initialImage)}" placeholder="assets/nombre-producto.png o URL https://...">
          </div>
        </div>
        <div class="field"><label>Descripción</label><textarea name="description" rows="3">${esc(p?.description || '')}</textarea></div>
        <div class="field"><label>Especificaciones (una por línea)</label><textarea name="specifications" rows="3">${esc((p?.specifications || []).join('\n'))}</textarea></div>
        <label class="checkbox-row"><input type="checkbox" name="is_active" ${p?.is_active !== false ? 'checked' : ''}> Activo en el catálogo</label>
        <div class="modal__actions"><button class="btn btn--ghost" type="button" id="pf-cancel">Cancelar</button><button class="btn btn--primary" type="submit" id="pf-submit">Guardar producto</button></div>
      </form>`);

    const form = $('#prod-form');
    const nameInput = form.elements.name;
    const idInput = form.elements.id;
    const imageInput = $('#pf-image-url');
    const previewImg = $('#pf-preview');
    const fileInput = $('#pf-file');
    const fileHint = $('#pf-file-hint');
    const clearBtn = $('#pf-clear-file');
    const submitBtn = $('#pf-submit');

    previewImg.addEventListener('error', () => { previewImg.src = '../assets/logo-ycz.png'; });

    const refreshAutoFilename = () => {
      if (!pendingFile) return;
      const ext = pendingFile.type === 'image/png' ? 'png' : 'webp';
      const target = `assets/${slugifyAssetName(nameInput.value, idInput.value)}.${ext}`;
      fileHint.innerHTML = `Foto lista: <strong>${esc(pendingFile.name)}</strong> → se guardará como <code>${esc(target)}</code>`;
    };

    if (!isUpdate) {
      idInput.addEventListener('input', () => { idTouched = idInput.value.trim().length > 0; refreshAutoFilename(); });
      nameInput.addEventListener('input', () => {
        if (!idTouched) {
          const slug = slugifyAssetName(nameInput.value, '');
          idInput.value = slug && slug !== 'producto' ? `${slug}-ycz110` : '';
        }
        refreshAutoFilename();
      });
    } else {
      nameInput.addEventListener('input', refreshAutoFilename);
    }

    $('#pf-upload-btn').addEventListener('click', () => fileInput.click());
    fileInput.addEventListener('change', async () => {
      const file = fileInput.files?.[0];
      if (!file) return;
      if (file.type && !file.type.startsWith('image/')) {
        showToast('Selecciona un archivo de imagen válido.');
        fileInput.value = '';
        return;
      }
      pendingFile = file;
      clearBtn.hidden = false;
      refreshAutoFilename();
      try { previewImg.src = await readFileAsDataUrl(file); } catch { /* ignore */ }
    });

    clearBtn.addEventListener('click', () => {
      pendingFile = null;
      fileInput.value = '';
      clearBtn.hidden = true;
      fileHint.innerHTML = 'PNG, JPG o WebP. Se nombrará automáticamente en <code>assets/</code>.';
      previewImg.src = resolvePreviewSrc(imageInput.value);
    });

    imageInput.addEventListener('input', () => {
      if (!pendingFile) previewImg.src = resolvePreviewSrc(imageInput.value);
    });

    $('#pf-cancel').onclick = closeModal;
    form.addEventListener('submit', async e => {
      e.preventDefault();
      const fd = new FormData(e.target);
      const body = Object.fromEntries(fd.entries());
      body.is_active = fd.has('is_active');
      body.isUpdate = isUpdate;
      submitBtn.disabled = true;
      const originalLabel = submitBtn.textContent;
      try {
        let uploadedPath = null;
        if (pendingFile) {
          submitBtn.textContent = 'Subiendo foto…';
          const { assetPath, publicUrl } = await uploadProductImage(pendingFile, body.name, body.id);
          body.image = publicUrl;
          uploadedPath = assetPath;
        }
        submitBtn.textContent = 'Guardando…';
        await api('products.save', body);
        closeModal();
        showToast(uploadedPath ? `Producto guardado con foto (${uploadedPath}).` : 'Producto guardado.');
        onSaved();
      } catch (err) {
        showToast(err.message);
      } finally {
        submitBtn.disabled = false;
        submitBtn.textContent = originalLabel;
      }
    });
  }

  // ---- 4) INVENTARIO ----
  async function renderInventory(el) {
    const [{ products }, { movements }] = await Promise.all([api('products.list'), api('inventory.movements')]);
    const stockProducts = products.filter(p => p.sale_type === 'stock');
    const canAdjust = hasPerm('inventory.adjust');
    el.innerHTML = `
      <section class="card">
        <div class="card__header"><h3>Existencias actuales</h3></div>
        <div class="table-wrap"><table>
          <thead><tr><th>Producto</th><th>Referencia</th><th>Stock</th><th>Estado</th><th></th></tr></thead>
          <tbody>${stockProducts.map(p => `<tr>
            <td><strong>${esc(p.name)}</strong></td><td>${esc(p.reference)}</td>
            <td><span class="badge ${p.stock===0?'badge--danger':p.stock<=3?'badge--warn':'badge--ok'}">${p.stock}</span></td>
            <td>${p.is_active ? 'Activo' : 'Inactivo'}</td>
            <td>${canAdjust ? `<button class="btn btn--ghost btn--sm" data-adjust="${esc(p.id)}" data-name="${esc(p.name)}" data-stock="${p.stock}" type="button">Ajustar stock</button>` : ''}</td>
          </tr>`).join('')}</tbody>
        </table></div>
      </section>
      <section class="card">
        <div class="card__header"><h3>Últimos movimientos de inventario</h3></div>
        <div class="table-wrap"><table>
          <thead><tr><th>Fecha</th><th>Producto</th><th>Cambio</th><th>Antes → Después</th><th>Motivo</th><th>Nota</th></tr></thead>
          <tbody>${movements.length ? movements.map(m => `<tr>
            <td>${formatDate(m.created_at)}</td><td>${esc(m.product_id)}</td>
            <td><span class="badge ${m.delta >= 0 ? 'badge--ok' : 'badge--danger'}">${m.delta > 0 ? '+' : ''}${m.delta}</span></td>
            <td>${m.stock_before} → ${m.stock_after}</td><td>${esc(m.reason)}</td><td>${esc(m.note)}</td>
          </tr>`).join('') : '<tr><td colspan="6" class="muted">Sin movimientos registrados.</td></tr>'}</tbody>
        </table></div>
      </section>`;
    el.addEventListener('click', e => {
      const btn = e.target.closest('[data-adjust]');
      if (!btn) return;
      openModal(`Ajustar stock: ${btn.dataset.name}`, `
        <form id="adj-form" class="auth-form">
          <p class="muted">Stock actual: <strong>${btn.dataset.stock}</strong></p>
          <div class="field-row">
            <div class="field"><label>Modo</label><select name="mode"><option value="delta">Sumar / restar (+/-)</option><option value="set">Fijar cantidad exacta</option></select></div>
            <div class="field"><label>Cantidad</label><input name="quantity" type="number" required value="1"></div>
          </div>
          <div class="field"><label>Motivo</label><select name="reason"><option value="reposicion">Reposición de proveedor</option><option value="ajuste">Ajuste de conteo</option><option value="devolucion">Devolución</option><option value="merma">Merma / daño</option><option value="correccion">Corrección</option></select></div>
          <div class="field"><label>Nota</label><input name="note" placeholder="Ej. Factura proveedor #..."></div>
          <div class="modal__actions"><button class="btn btn--ghost" type="button" id="adj-cancel">Cancelar</button><button class="btn btn--primary" type="submit">Aplicar ajuste</button></div>
        </form>`);
      $('#adj-cancel').onclick = closeModal;
      $('#adj-form').addEventListener('submit', async ev => {
        ev.preventDefault();
        const fd = new FormData(ev.target);
        try {
          await api('inventory.adjust', { productId: btn.dataset.adjust, mode: fd.get('mode'), quantity: Number(fd.get('quantity')), reason: fd.get('reason'), note: fd.get('note') });
          closeModal(); showToast('Inventario actualizado.'); renderInventory(el);
        } catch (err) { showToast(err.message); }
      });
    });
  }

  // ---- 5) CLIENTES ----
  async function renderCustomers(el, search = '') {
    const data = await api('customers.list', { search, limit: 50, offset: 0 });
    el.innerHTML = `
      <section class="card">
        <div class="toolbar">
          <input type="search" id="cust-q" placeholder="Buscar por nombre, correo o teléfono" value="${esc(search)}">
          <button id="cust-go" class="btn btn--primary btn--sm" type="button">Buscar</button>
          <span class="muted">${data.total || 0} clientes</span>
        </div>
        <div class="table-wrap"><table>
          <thead><tr><th>Cliente</th><th>Contacto</th><th>Ubicación</th><th>Pedidos</th><th>Total comprado</th><th></th></tr></thead>
          <tbody>${(data.rows || []).map(c => `<tr>
            <td><strong>${esc(c.name)}</strong></td>
            <td>${esc(c.email)}<br><small class="muted">${esc(c.phone)}</small></td>
            <td>${esc(c.city)}, ${esc(c.department)}</td>
            <td>${c.orders_count}</td>
            <td>${formatCOP(c.total_spent)}</td>
            <td><button class="btn btn--ghost btn--sm" data-cust="${esc(c.id)}" type="button">Historial</button></td>
          </tr>`).join('') || '<tr><td colspan="6" class="muted">Sin clientes registrados.</td></tr>'}</tbody>
        </table></div>
      </section>`;
    $('#cust-go', el).addEventListener('click', () => renderCustomers(el, $('#cust-q', el).value.trim()));
    el.addEventListener('click', async e => {
      const btn = e.target.closest('[data-cust]');
      if (!btn) return;
      const d = await api('customers.detail', { customerId: btn.dataset.cust });
      const c = d.customer || {};
      openModal(`${c.first_name || ''} ${c.last_name || ''}`, `
        <p>${esc(c.email)} · ${esc(c.phone)}<br><span class="muted">${esc(c.address)} (${esc(c.city)}, ${esc(c.department)})</span></p>
        <div class="table-wrap"><table><thead><tr><th>Orden</th><th>Fecha</th><th>Estado</th><th>Pago</th><th>Total</th></tr></thead><tbody>
          ${(d.orders || []).map(o => `<tr><td><strong>${esc(o.order_number)}</strong></td><td>${formatDate(o.created_at)}</td><td>${esc(o.status)}</td><td>${esc(o.payment_status)}</td><td>${formatCOP(o.total)}</td></tr>`).join('') || '<tr><td colspan="5" class="muted">Sin pedidos.</td></tr>'}
        </tbody></table></div>`);
    });
  }

  // ---- 6) PROMOCIONES ----
  async function renderPromotions(el) {
    const { promotions } = await api('promotions.list');
    const canWrite = hasPerm('promotions.write');
    el.innerHTML = `
      <section class="card">
        <div class="card__header"><h3>Cupones y promociones</h3>${canWrite ? '<button id="promo-new" class="btn btn--primary btn--sm" type="button">+ Nuevo cupón</button>' : ''}</div>
        <div class="table-wrap"><table>
          <thead><tr><th>Código</th><th>Nombre</th><th>Tipo / Valor</th><th>Estado</th><th>Acciones</th></tr></thead>
          <tbody>${promotions.map(p => `<tr>
            <td><strong>${esc(p.code)}</strong></td>
            <td>${esc(p.name || '—')}</td>
            <td>${esc(p.type || '—')} ${p.value !== undefined ? `(${p.value})` : ''}</td>
            <td><span class="badge ${p.is_active ? 'badge--ok' : 'badge--danger'}">${p.is_active ? 'Activo' : 'Pausado'}</span></td>
            <td class="actions-cell">
              ${canWrite ? `<button class="btn btn--ghost btn--sm" data-ptog="${esc(p.id)}" data-active="${p.is_active}" type="button">${p.is_active ? 'Pausar' : 'Activar'}</button>` : ''}
              ${canWrite ? `<button class="btn btn--danger btn--sm" data-pdel="${esc(p.id)}" data-code="${esc(p.code)}" type="button">Eliminar</button>` : ''}
            </td>
          </tr>`).join('') || '<tr><td colspan="5" class="muted">Sin cupones creados.</td></tr>'}</tbody>
        </table></div>
      </section>`;
    $('#promo-new', el)?.addEventListener('click', () => {
      openModal('Nuevo cupón', `
        <form id="promo-form" class="auth-form">
          <div class="field-row">
            <div class="field"><label>Código *</label><input name="code" required placeholder="YCZ10"></div>
            <div class="field"><label>Nombre *</label><input name="name" required placeholder="Descuento bienvenida"></div>
          </div>
          <div class="field-row">
            <div class="field"><label>Tipo</label><select name="type"><option value="percentage">Porcentaje (%)</option><option value="fixed">Valor fijo (COP)</option><option value="free_shipping">Envío gratis</option></select></div>
            <div class="field"><label>Valor</label><input name="value" type="number" min="0" value="10"></div>
          </div>
          <div class="modal__actions"><button class="btn btn--ghost" type="button" id="pr-cancel">Cancelar</button><button class="btn btn--primary" type="submit">Guardar cupón</button></div>
        </form>`);
      $('#pr-cancel').onclick = closeModal;
      $('#promo-form').addEventListener('submit', async ev => {
        ev.preventDefault();
        const fd = new FormData(ev.target);
        try { await api('promotions.save', Object.fromEntries(fd.entries())); closeModal(); showToast('Cupón guardado.'); renderPromotions(el); }
        catch (err) { showToast(err.message); }
      });
    });
    el.addEventListener('click', async e => {
      const tog = e.target.closest('[data-ptog]');
      if (tog) { await api('promotions.toggle', { id: tog.dataset.ptog, is_active: tog.dataset.active !== 'true' }); showToast('Estado actualizado.'); return renderPromotions(el); }
      const del = e.target.closest('[data-pdel]');
      if (del) {
        if (!(await confirmCritical('Eliminar cupón', `¿Eliminar el cupón ${del.dataset.code}?`))) return;
        await api('promotions.delete', { id: del.dataset.pdel }); showToast('Cupón eliminado.'); renderPromotions(el);
      }
    });
  }

  // ---- 7) PQR (Fase 5) ----
  async function renderPqr(el) {
    try {
      const { cases } = await api('pqr.list');
      el.innerHTML = `
        <section class="card">
          <div class="card__header"><h3>Solicitudes PQR y garantías</h3></div>
          <div class="table-wrap"><table>
            <thead><tr><th>Radicado</th><th>Tipo</th><th>Cliente</th><th>Pedido</th><th>Estado</th><th>Fecha</th><th></th></tr></thead>
            <tbody>${cases.map(c => `<tr>
              <td><strong>${esc(c.radicado)}</strong></td><td>${esc(c.type)}</td>
              <td>${esc(c.customer_name)}<br><small class="muted">${esc(c.customer_email)}</small></td>
              <td>${esc(c.order_number || '—')}</td>
              <td><span class="badge ${c.status==='cerrado'||c.status==='resuelto'?'badge--ok':'badge--warn'}">${esc(c.status)}</span></td>
              <td>${formatDate(c.created_at)}</td>
              <td><button class="btn btn--ghost btn--sm" data-pqr="${esc(c.radicado)}" type="button">Gestionar</button></td>
            </tr>`).join('') || '<tr><td colspan="7" class="muted">Sin solicitudes registradas.</td></tr>'}</tbody>
          </table></div>
        </section>`;
      el.addEventListener('click', async e => {
        const btn = e.target.closest('[data-pqr]');
        if (!btn) return;
        const d = await api('pqr.detail', { radicado: btn.dataset.pqr });
        const c = d.case;
        openModal(`Radicado ${c.radicado}`, `
          <p><strong>${esc(c.subject)}</strong> · <span class="badge">${esc(c.type)}</span> · <span class="badge">${esc(c.status)}</span></p>
          <p>${esc(c.description)}</p>
          <p class="muted">Cliente: ${esc(c.customer_name)} (${esc(c.customer_email)} · ${esc(c.customer_phone)}) · Pedido: ${esc(c.order_number || 'N/A')}</p>
          ${hasPerm('pqr.manage') ? `
            <div class="card">
              <div class="field-row">
                <div class="field"><label>Estado</label><select id="pqr-st">${['recibido','en_revision','esperando_cliente','resuelto','cerrado','rechazado'].map(s => `<option ${c.status===s?'selected':''}>${s}</option>`).join('')}</select></div>
                <div class="field"><label>Prioridad</label><select id="pqr-pr">${['baja','media','alta','urgente'].map(s => `<option ${c.priority===s?'selected':''}>${s}</option>`).join('')}</select></div>
              </div>
              <button id="pqr-st-save" class="btn btn--ghost btn--sm" type="button" style="margin-top:8px">Actualizar estado</button>
            </div>
            <form id="pqr-reply-form" class="card auth-form">
              <div class="field"><label>Responder al cliente</label><textarea name="message" rows="3" required placeholder="Escribe la respuesta oficial…"></textarea></div>
              <label class="checkbox-row"><input type="checkbox" name="isPublic" checked> Visible para el cliente (envía notificación)</label>
              <button class="btn btn--primary btn--sm" type="submit">Registrar respuesta</button>
            </form>` : ''}
          <div><h4>Historial del caso</h4>${(d.messages || []).map(m => `<p><small class="muted">${formatDate(m.created_at)} · ${esc(m.author_role)} ${m.is_public ? '' : '(interno)'}</small><br>${esc(m.message)}</p>`).join('') || '<p class="muted">Sin respuestas aún.</p>'}</div>
        `);
        $('#pqr-st-save')?.addEventListener('click', async () => {
          await api('pqr.update', { radicado: c.radicado, status: $('#pqr-st').value, priority: $('#pqr-pr').value });
          showToast('Caso actualizado.'); closeModal(); renderPqr(el);
        });
        $('#pqr-reply-form')?.addEventListener('submit', async ev => {
          ev.preventDefault();
          const fd = new FormData(ev.target);
          await api('pqr.reply', { radicado: c.radicado, message: fd.get('message'), isPublic: fd.has('isPublic') });
          showToast('Respuesta guardada.'); closeModal(); renderPqr(el);
        });
      });
    } catch (err) {
      el.innerHTML = `<div class="card"><p class="muted">Aplica la migración de Fase 5 (PQR) para activar este módulo. (${esc(err.message)})</p></div>`;
    }
  }

  // ---- 8) ENVÍOS Y ZONAS (Fase 4) ----
  async function renderShipping(el) {
    try {
      const [{ zones }, { carriers }] = await Promise.all([api('shipping.zones.list'), api('shipping.carriers.list')]);
      el.innerHTML = `
        <section class="card">
          <div class="card__header"><h3>Tarifas por zona geográfica</h3></div>
          <div class="table-wrap"><table>
            <thead><tr><th>Zona</th><th>Tarifa (COP)</th><th>Días estimados</th><th>Estado</th><th></th></tr></thead>
            <tbody>${zones.map(z => `<tr>
              <td><strong>${esc(z.name)}</strong><br><small class="muted">${esc(z.code)}</small></td>
              <td><input type="number" min="0" value="${z.fee}" data-zf="${esc(z.code)}" style="width:110px"></td>
              <td><input type="number" min="0" value="${z.min_days}" data-zmin="${esc(z.code)}" style="width:60px"> – <input type="number" min="0" value="${z.max_days}" data-zmax="${esc(z.code)}" style="width:60px"> días</td>
              <td>${z.is_active ? '<span class="badge badge--ok">Activa</span>' : '<span class="badge badge--danger">Inactiva</span>'}</td>
              <td><button class="btn btn--primary btn--sm" data-zsave="${esc(z.code)}" data-zname="${esc(z.name)}" type="button">Guardar</button></td>
            </tr>`).join('')}</tbody>
          </table></div>
        </section>
        <section class="card">
          <div class="card__header"><h3>Transportadoras</h3></div>
          <div class="table-wrap"><table>
            <thead><tr><th>Código</th><th>Nombre</th><th>URL de rastreo</th><th>Estado</th></tr></thead>
            <tbody>${carriers.map(c => `<tr><td>${esc(c.code)}</td><td><strong>${esc(c.name)}</strong></td><td><small class="muted">${esc(c.tracking_url_template || '—')}</small></td><td><span class="badge ${c.is_active?'badge--ok':'badge--danger'}">${c.is_active?'Activa':'Inactiva'}</span></td></tr>`).join('')}</tbody>
          </table></div>
        </section>`;
      el.addEventListener('click', async e => {
        const btn = e.target.closest('[data-zsave]');
        if (!btn) return;
        const code = btn.dataset.zsave;
        await api('shipping.zones.save', {
          code, name: btn.dataset.zname,
          fee: Number($(`[data-zf="${code}"]`, el).value),
          min_days: Number($(`[data-zmin="${code}"]`, el).value),
          max_days: Number($(`[data-zmax="${code}"]`, el).value)
        });
        showToast('Tarifa actualizada.');
      });
    } catch (err) {
      el.innerHTML = `<div class="card"><p class="muted">Aplica la migración de Fase 4 (Ubicaciones y envíos) para activar este módulo. (${esc(err.message)})</p></div>`;
    }
  }

  // ---- 9) CONFIGURACIÓN ----
  async function renderSettings(el) {
    const { settings } = await api('settings.list');
    const byKey = Object.fromEntries(settings.map(s => [s.key, s.value]));
    const p = byKey['store.profile'] || {};
    const threshold = Number(byKey['inventory.low_stock_threshold'] ?? 3);
    const canWrite = hasPerm('settings.write');
    el.innerHTML = `
      <form id="settings-form" class="card auth-form">
        <h3>Datos de la tienda y del vendedor (Ley 1480)</h3>
        <div class="field-row">
          <div class="field"><label>Nombre comercial</label><input name="trade_name" value="${esc(p.trade_name || 'YCZ 110 Colombia')}"></div>
          <div class="field"><label>Razón social / Nombre legal</label><input name="legal_name" value="${esc(p.legal_name || '')}"></div>
          <div class="field"><label>NIT / Cédula</label><input name="nit" value="${esc(p.nit || '')}"></div>
        </div>
        <div class="field-row">
          <div class="field"><label>WhatsApp comercial (57 + 10 dígitos)</label><input name="whatsapp" value="${esc(p.whatsapp || '')}" placeholder="573001234567"></div>
          <div class="field"><label>Teléfono</label><input name="phone" value="${esc(p.phone || '')}"></div>
          <div class="field"><label>Correo de atención</label><input name="email" type="email" value="${esc(p.email || '')}"></div>
        </div>
        <div class="field-row">
          <div class="field"><label>Dirección de notificación</label><input name="notification_address" value="${esc(p.notification_address || p.address || '')}"></div>
          <div class="field"><label>Ciudad / Departamento</label><input name="city" value="${esc(p.city || '')}"></div>
          <div class="field"><label>Umbral de alerta de stock bajo</label><input name="threshold" type="number" min="0" value="${threshold}"></div>
        </div>
        ${canWrite ? '<div><button class="btn btn--primary" type="submit">Guardar configuración</button></div>' : ''}
      </form>`;
    $('#settings-form', el).addEventListener('submit', async e => {
      e.preventDefault();
      const fd = new FormData(e.target);
      const profile = {
        ...p,
        trade_name: fd.get('trade_name'), legal_name: fd.get('legal_name'), nit: fd.get('nit'),
        whatsapp: String(fd.get('whatsapp') || '').replace(/\D/g, ''),
        phone: fd.get('phone'), email: fd.get('email'),
        notification_address: fd.get('notification_address'), city: fd.get('city')
      };
      await api('settings.save', { key: 'store.profile', value: profile, is_public: true, description: 'Datos del vendedor y contacto' });
      await api('settings.save', { key: 'inventory.low_stock_threshold', value: Math.max(0, Number(fd.get('threshold') || 3)), is_public: false, description: 'Umbral de stock bajo' });
      showToast('Configuración guardada.');
    });
  }

  // ---- 11) USUARIOS ----
  async function renderUsers(el) {
    const { users } = await api('users.list');
    el.innerHTML = `
      <section class="card">
        <div class="card__header"><h3>Administradores del panel</h3><button id="usr-new" class="btn btn--primary btn--sm" type="button">+ Crear administrador</button></div>
        <div class="table-wrap"><table>
          <thead><tr><th>Nombre</th><th>Correo</th><th>Rol</th><th>Estado</th><th>Último ingreso</th><th>Acciones</th></tr></thead>
          <tbody>${users.map(u => `<tr>
            <td><strong>${esc(u.full_name || '—')}</strong></td>
            <td>${esc(u.email)}</td>
            <td><span class="badge">${esc(u.role)}</span></td>
            <td><span class="badge ${u.is_active ? 'badge--ok' : 'badge--danger'}">${u.is_active ? 'Activo' : 'Inactivo'}</span></td>
            <td>${formatDate(u.last_login_at)}</td>
            <td class="actions-cell">
              <button class="btn btn--ghost btn--sm" data-utog="${esc(u.user_id)}" data-active="${u.is_active}" type="button">${u.is_active ? 'Desactivar' : 'Activar'}</button>
            </td>
          </tr>`).join('')}</tbody>
        </table></div>
      </section>`;
    $('#usr-new', el).addEventListener('click', () => {
      openModal('Crear administrador', `
        <form id="usr-form" class="auth-form">
          <div class="field"><label>Nombre completo *</label><input name="fullName" required></div>
          <div class="field"><label>Correo electrónico *</label><input name="email" type="email" required></div>
          <div class="field"><label>Rol *</label><select name="role"><option value="operaciones">Operaciones (pedidos, productos, inventario)</option><option value="soporte">Soporte (PQR, clientes)</option><option value="marketing">Marketing (promociones)</option><option value="lectura">Solo lectura</option><option value="admin">Administrador general</option></select></div>
          <div class="field"><label>Contraseña temporal (mín. 10 caracteres) *</label><input name="password" type="password" minlength="10" required></div>
          <div class="modal__actions"><button class="btn btn--ghost" type="button" id="u-cancel">Cancelar</button><button class="btn btn--primary" type="submit">Crear cuenta</button></div>
        </form>`);
      $('#u-cancel').onclick = closeModal;
      $('#usr-form').addEventListener('submit', async ev => {
        ev.preventDefault();
        try { await api('users.create', Object.fromEntries(new FormData(ev.target).entries())); closeModal(); showToast('Administrador creado.'); renderUsers(el); }
        catch (err) { showToast(err.message); }
      });
    });
    el.addEventListener('click', async e => {
      const btn = e.target.closest('[data-utog]');
      if (!btn) return;
      const next = btn.dataset.active !== 'true';
      if (!(await confirmCritical(next ? 'Activar usuario' : 'Desactivar usuario', `¿Confirmas ${next ? 'activar' : 'desactivar'} esta cuenta administrativa?`))) return;
      try { await api('users.update', { userId: btn.dataset.utog, is_active: next }); showToast('Cuenta actualizada.'); renderUsers(el); }
      catch (err) { showToast(err.message); }
    });
  }

  // ---- 12) AUDITORÍA Y ERRORES ----
  async function renderAudit(el) {
    const [{ logs }, { errors }] = await Promise.all([api('audit.list'), api('errors.list')]);
    el.innerHTML = `
      <section class="card">
        <div class="card__header"><h3>Bitácora administrativa (inmutable)</h3></div>
        <div class="table-wrap"><table>
          <thead><tr><th>Fecha</th><th>Actor</th><th>Acción</th><th>Entidad</th><th>ID</th></tr></thead>
          <tbody>${logs.map(l => `<tr><td>${formatDate(l.created_at)}</td><td>${esc(l.actor_email || 'sistema')}</td><td><span class="badge">${esc(l.action)}</span></td><td>${esc(l.entity)}</td><td><small class="muted">${esc(l.entity_id || '—')}</small></td></tr>`).join('') || '<tr><td colspan="5" class="muted">Sin registros.</td></tr>'}</tbody>
        </table></div>
      </section>
      <section class="card">
        <div class="card__header"><h3>Errores recientes del servidor</h3></div>
        <div class="table-wrap"><table>
          <thead><tr><th>Fecha</th><th>Origen</th><th>Nivel</th><th>Mensaje</th></tr></thead>
          <tbody>${errors.map(er => `<tr><td>${formatDate(er.created_at)}</td><td>${esc(er.source)}</td><td><span class="badge badge--danger">${esc(er.level)}</span></td><td>${esc(er.message)}</td></tr>`).join('') || '<tr><td colspan="4" class="muted">Sin errores registrados.</td></tr>'}</tbody>
        </table></div>
      </section>`;
  }

  // ---- Inicialización ----
  async function boot() {
    if (!sb) { showAuthError('Falta configuración de Supabase en supabase-config.js.'); return; }
    sb.auth.onAuthStateChange((event, session) => {
      if (event === 'PASSWORD_RECOVERY') {
        $('#app-shell').hidden = true;
        $('#auth-view').hidden = false;
        toggleAuthForm('password');
      }
      if (event === 'SIGNED_OUT') { state.session = null; state.admin = null; }
    });
    const { data: { session } } = await sb.auth.getSession();
    if (session) await enterPanel(session, false);
  }
  boot();
})();
