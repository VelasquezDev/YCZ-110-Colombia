/* Carga los datos públicos del vendedor desde Supabase (store_settings) y habilita impresión y consulta de aceptación. */
(() => {
  'use strict';
  const $ = s => document.querySelector(s);
  const esc = v => String(v ?? '').replace(/[&<>"']/g, c => ({ '&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;' }[c]));

  document.querySelectorAll('[data-print-doc]').forEach(btn => btn.addEventListener('click', () => window.print()));

  async function fillSeller() {
    const box = $('#seller-info');
    if (!box) return;
    const cfg = window.YCZ_SUPABASE_CONFIG || {};
    let p = {};
    if (cfg.url && cfg.publishableKey && window.supabase?.createClient) {
      try {
        const sb = window.supabase.createClient(cfg.url, cfg.publishableKey, { auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false } });
        const { data } = await sb.from('store_settings').select('value').eq('key', 'store.profile').eq('is_public', true).maybeSingle();
        if (data?.value) p = data.value;
      } catch { /* fallback */ }
    }
    const missing = label => `<span style="color:#f1c27b">[Completar ${label} en Panel > Configuración]</span>`;
    box.innerHTML = `
      <strong>Identificación del vendedor (Art. 50 Ley 1480 de 2011)</strong>
      <span><strong>Nombre comercial:</strong> ${esc(p.trade_name || 'YCZ 110 Colombia')}</span>
      <span><strong>Razón social / Titular:</strong> ${p.legal_name ? esc(p.legal_name) : missing('razón social')}</span>
      <span><strong>NIT / Documento:</strong> ${p.nit ? esc(p.nit) : missing('NIT')}</span>
      <span><strong>Dirección de notificación:</strong> ${p.notification_address || p.address ? esc(p.notification_address || p.address) : missing('dirección')} ${p.city ? `(${esc(p.city)})` : ''}</span>
      <span><strong>Teléfono / WhatsApp:</strong> ${p.phone || p.whatsapp ? esc(p.phone || p.whatsapp) : missing('teléfono')}</span>
      <span><strong>Correo de atención y notificaciones:</strong> ${p.email ? esc(p.email) : missing('correo')}</span>`;
  }

  // Si viene ?order=YCZ-...&email=... en terminos.html, consulta e imprime la copia exacta aceptada en esa compra.
  async function loadOrderSnapshot() {
    const slot = $('#order-terms-snapshot');
    if (!slot) return;
    const params = new URLSearchParams(location.search);
    const order = params.get('order'); const email = params.get('email');
    if (!order || !email) return;
    slot.hidden = false;
    slot.innerHTML = '<p>Consultando copia de los términos aceptados en tu compra…</p>';
    try {
      const r = await fetch(`/.netlify/functions/legal-api?order=${encodeURIComponent(order)}&email=${encodeURIComponent(email)}`);
      const d = await r.json();
      if (!r.ok) throw new Error(d.error || 'No encontrado');
      const items = d.consents || [];
      const terms = items.find(i => i.purpose === 'terminos_compra');
      slot.innerHTML = `
        <h3>Constancia de aceptación — Pedido ${esc(d.orderNumber)}</h3>
        <ul>${items.map(i => `<li><strong>${esc(i.purpose)}</strong>: ${i.accepted ? 'Aceptado' : 'No aceptado'} · ${esc(i.document_slug)} v${esc(i.document_version)} · ${new Date(i.created_at).toLocaleString('es-CO')}</li>`).join('')}</ul>
        ${terms?.terms_snapshot ? `<pre style="white-space:pre-wrap;font-family:inherit;background:rgba(0,0,0,.2);padding:12px;border-radius:10px">${esc(terms.terms_snapshot)}</pre>` : ''}`;
    } catch (err) {
      slot.innerHTML = `<p class="msg err">${esc(err.message)}</p>`;
    }
  }

  fillSeller();
  loadOrderSnapshot();
})();
