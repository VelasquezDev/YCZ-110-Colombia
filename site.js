/* YCZ 110 Colombia — comportamiento compartido por todas las páginas públicas.
   - Datos públicos de la tienda (WhatsApp, vendedor) desde la tabla store_settings de Supabase.
   - Botón flotante de WhatsApp: se oculta mientras el número no esté configurado.
   - Imágenes de producto: si un archivo no existe, se muestra el logo en lugar de una imagen rota. */
(() => {
  'use strict';
  const FALLBACK_IMAGE = 'assets/logo-ycz.png';
  const site = window.YCZ_SITE = Object.assign({
    whatsapp: '57XXXXXXXXXX', // Respaldo: se sobrescribe con store_settings > store.profile.whatsapp
    profile: {},
    ready: null
  }, window.YCZ_SITE || {});

  const isValidWhatsApp = value => /^\d{10,15}$/.test(String(value || '')) && !/^57X+$/i.test(String(value)) && !/^573000000000$/.test(String(value));
  site.hasWhatsApp = () => isValidWhatsApp(site.whatsapp);
  site.whatsappLink = (text = '') => `https://wa.me/${site.whatsapp}${text ? `?text=${encodeURIComponent(text)}` : ''}`;

  function applyWhatsAppFloat() {
    document.querySelectorAll('.whatsapp-float').forEach(link => {
      if (site.hasWhatsApp()) { link.href = site.whatsappLink(); link.hidden = false; }
      else { link.hidden = true; } // evita un enlace roto a wa.me/57XXXXXXXXXX
    });
  }

  // Fallback de imágenes (el evento error no burbujea: se captura en la fase de captura).
  document.addEventListener('error', event => {
    const image = event.target;
    if (!(image instanceof HTMLImageElement) || image.dataset.fallbackApplied) return;
    if (!image.closest('.product-card, .order-item, .dialog-product')) return;
    image.dataset.fallbackApplied = '1';
    image.src = FALLBACK_IMAGE;
    image.classList.add('is-image-fallback');
  }, true);

  async function loadPublicSettings() {
    const cfg = window.YCZ_SUPABASE_CONFIG || {};
    if (!cfg.url || !cfg.publishableKey || !window.supabase?.createClient) return;
    try {
      const client = window.supabase.createClient(cfg.url, cfg.publishableKey, { auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false } });
      const { data, error } = await client.from('store_settings').select('key,value').eq('is_public', true);
      if (error || !Array.isArray(data)) return; // la tabla se crea en la Fase 2; hasta entonces se usan los valores locales
      data.forEach(row => { site[row.key] = row.value; });
      const profile = site['store.profile'] || {};
      site.profile = profile;
      if (profile.whatsapp) site.whatsapp = String(profile.whatsapp).replace(/\D/g, '');
    } catch (error) {
      console.warn('No se pudieron cargar los ajustes públicos de la tienda.', error);
    }
  }

  function initCookieBanner() {
    const KEY = 'ycz110_cookies_v1';
    if (localStorage.getItem(KEY) || location.pathname.startsWith('/admin') || location.pathname.startsWith('/legal')) return;
    const banner = document.createElement('aside');
    banner.className = 'cookie-banner';
    banner.setAttribute('aria-label', 'Preferencias de cookies');
    banner.innerHTML = `
      <div>Usamos almacenamiento necesario para tu carrito y, solo con tu permiso, cookies analíticas o publicitarias. <a href="legal/cookies.html">Política de cookies</a>.</div>
      <div class="cookie-banner__actions">
        <button type="button" class="button button--secondary" data-ck="necessary">Solo necesarias</button>
        <button type="button" class="button button--primary" data-ck="all">Aceptar todas</button>
      </div>`;
    banner.addEventListener('click', e => {
      const btn = e.target.closest('[data-ck]');
      if (!btn) return;
      const all = btn.dataset.ck === 'all';
      const prefs = { necessary: true, analytics: all, marketing: all, updatedAt: new Date().toISOString() };
      try { localStorage.setItem(KEY, JSON.stringify(prefs)); } catch { /* noop */ }
      fetch('/.netlify/functions/legal-api', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ action: 'cookie-consent', ...prefs }) }).catch(() => {});
      banner.remove();
    });
    document.body.append(banner);
  }

  const start = () => {
    applyWhatsAppFloat();
    initCookieBanner();
    site.ready = loadPublicSettings().then(() => { applyWhatsAppFloat(); document.dispatchEvent(new CustomEvent('ycz:site-ready')); });
  };
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', start); else start();
})();
