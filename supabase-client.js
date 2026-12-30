/* Cliente público: lectura del catálogo y conexión con la función segura de Netlify. */
(() => {
  'use strict';

  const config = window.YCZ_SUPABASE_CONFIG || {};
  const url = String(config.url || '').trim();
  const publishableKey = String(config.publishableKey || '').trim();
  const hasSupabaseLibrary = Boolean(window.supabase?.createClient);
  // En producción: https://<proyecto>.supabase.co. En pruebas locales se admite el gateway http://localhost:<puerto>/_sb.
  const isConfigured = /^(https:\/\/[a-z0-9-]+\.supabase\.co|http:\/\/(localhost|127\.0\.0\.1):\d{2,5}\/_sb)$/i.test(url)
    && publishableKey.startsWith('sb_publishable_')
    && !publishableKey.includes('REEMPLAZAR')
    && hasSupabaseLibrary;

  let client = null;
  if (isConfigured) {
    client = window.supabase.createClient(url, publishableKey, {
      auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false }
    });
  }

  function mapProduct(row) {
    return {
      id: row.id,
      nombre: row.name,
      categoria: row.category,
      precio: Number(row.price),
      precioAnterior: Number(row.previous_price || 0),
      tipoVenta: row.sale_type,
      stock: row.stock === null ? null : Number(row.stock),
      referencia: row.reference,
      etiqueta: row.tag || '',
      imagen: row.image,
      descripcion: row.description || '',
      especificaciones: Array.isArray(row.specifications) ? row.specifications : []
    };
  }

  async function loadProducts() {
    if (!isConfigured || !client) return null;
    const { data, error } = await client
      .from('products')
      .select('id,name,category,price,previous_price,sale_type,stock,reference,tag,image,description,specifications')
      .eq('is_active', true)
      .order('name', { ascending: true });
    if (error) throw new Error(`No se pudo cargar el catálogo de Supabase: ${error.message}`);
    return (data || []).map(mapProduct);
  }

  async function postCheckoutRequest(payload, fallbackMessage) {
    if (!isConfigured) throw new Error('Configura primero la URL y la Publishable key de Supabase en supabase-config.js.');
    const response = await fetch('/.netlify/functions/create-order', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload)
    });
    let result = {};
    try { result = await response.json(); } catch { /* respuesta no JSON */ }
    if (!response.ok) {
      const error = new Error(result.error || fallbackMessage);
      error.code = result.code || 'CHECKOUT_REQUEST_FAILED';
      error.status = response.status;
      error.products = Array.isArray(result.products) ? result.products : [];
      throw error;
    }
    return result;
  }

  async function validatePromotion(payload) {
    const result = await postCheckoutRequest({ ...payload, action: 'validate-promotion' }, 'No se pudo validar el cupón.');
    return result.promotion;
  }

  async function createOrder(payload) {
    const result = await postCheckoutRequest({ ...payload, action: 'create-order' }, 'No se pudo registrar la orden.');
    return result.order;
  }

  // Correo de confirmación enviado desde el servidor (si EmailJS del servidor está configurado).
  async function notifyOrder(orderNumber, email) {
    try {
      const response = await fetch('/.netlify/functions/notify-order', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ orderNumber, email })
      });
      return await response.json();
    } catch (error) {
      return { sent: false, reason: 'network_error' };
    }
  }

  window.YCZ_DB = {
    isConfigured,
    loadProducts,
    validatePromotion,
    createOrder,
    notifyOrder
  };
})();
