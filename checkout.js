(() => {
  'use strict';
  const CART_KEY = 'ycz110_cart_v1';

  /* CONFIGURACIÓN OBLIGATORIA ANTES DE PUBLICAR */
  const WHATSAPP_COMMERCE_NUMBER = '57XXXXXXXXXX'; // Reemplazar por el número real, con indicativo, solo dígitos.
  const EMAILJS_PUBLIC_KEY = 'PPpAhPQgC2dp_QB_T';
  const EMAILJS_SERVICE_ID = 'service_yna4twf';
  const EMAILJS_TEMPLATE_ID = 'template_bh684oa';

  const $ = (selector, scope = document) => scope.querySelector(selector);
  const $$ = (selector, scope = document) => [...scope.querySelectorAll(selector)];
  let products = Array.isArray(window.PRODUCTOS) ? window.PRODUCTOS : [];
  const formatCOP = value => new Intl.NumberFormat('es-CO', { style: 'currency', currency: 'COP', maximumFractionDigits: 0 }).format(value);
  const escapeHTML = value => String(value ?? '').replace(/[&<>"']/g, character => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[character]));
  const departmentCities = {
    'Antioquia': ['Medellín', 'Bello', 'Itagüí', 'Envigado', 'Rionegro', 'Apartadó', 'Sabaneta', 'La Estrella', 'Copacabana', 'Caldas', 'Guarne'],
    'Cundinamarca': ['Soacha', 'Chía', 'Zipaquirá', 'Facatativá', 'Fusagasugá', 'Girardot', 'Madrid', 'Mosquera', 'Funza', 'Cajicá'],
    'Valle del Cauca': ['Cali', 'Palmira', 'Buenaventura', 'Tuluá', 'Buga', 'Jamundí', 'Yumbo', 'Cartago', 'Candelaria'],
    'Atlántico': ['Barranquilla', 'Soledad', 'Malambo', 'Puerto Colombia', 'Sabanalarga'],
    'Bogotá D.C.': ['Bogotá'],
    'Bolívar': ['Cartagena', 'Turbaco', 'Magangué', 'Arjona'],
    'Boyacá': ['Tunja', 'Duitama', 'Sogamoso', 'Chiquinquirá'],
    'Caldas': ['Manizales', 'La Dorada', 'Chinchiná', 'Villamaría'],
    'Nariño': ['Pasto', 'Ipiales', 'Tumaco', 'Túquerres'],
    'Risaralda': ['Pereira', 'Dosquebradas', 'Santa Rosa de Cabal'],
    'Santander': ['Bucaramanga', 'Floridablanca', 'Girón', 'Piedecuesta', 'Barrancabermeja'],
    'Tolima': ['Ibagué', 'Espinal', 'Melgar', 'Honda']
  };
  const deliveryOptions = {
    metropolitana: { label: 'Domicilio área metropolitana', fee: 15000 },
    nacional: { label: 'Envío nacional', fee: 25000 },
    recoger: { label: 'Recoger en tienda', fee: 0 }
  };

  const form = $('#checkout-form');
  if (!form) return;
  const emptyState = $('#empty-state');
  const orderConfirmation = $('#order-confirmation');
  const orderItems = $('#order-items');
  const departmentSelect = $('#department');
  const citySelect = $('#city');
  const citySearchInput = $('#city-search');
  const manualCityToggle = $('#manual-city-toggle');
  const manualCityInput = $('#manual-city');
  const deliveryEstimate = $('#delivery-estimate');
  let divipolaZones = {
    recoger: { name: 'Recoger en tienda', fee: 0, min_days: 0, max_days: 1, delivery_method: 'recoger' },
    metropolitana: { name: 'Área metropolitana', fee: 15000, min_days: 1, max_days: 2, delivery_method: 'metropolitana' },
    principales: { name: 'Ciudades principales', fee: 20000, min_days: 2, max_days: 4, delivery_method: 'nacional' },
    nacional: { name: 'Destinos nacionales', fee: 25000, min_days: 3, max_days: 6, delivery_method: 'nacional' },
    especial: { name: 'Destinos especiales', fee: 38000, min_days: 5, max_days: 10, delivery_method: 'nacional' }
  };
  let municipalityMeta = new Map(); // "Depto|Mpio" -> { code, zone }
  const confirmButton = $('#confirm-order');
  const emailStatus = $('#email-status');
  const checkoutError = $('#checkout-error');
  const whatsappFallbackLink = $('#whatsapp-fallback-link');
  const whatsappFallbackNote = $('#whatsapp-fallback-note');
  const couponInput = $('#coupon-code');
  const applyCouponButton = $('#apply-coupon');
  const removeCouponButton = $('#remove-coupon');
  const couponMessage = $('#coupon-message');
  let currentCart = [];
  let orderIsBeingCreated = false;
  let couponIsBeingValidated = false;
  let appliedPromotion = null;
  let activeOrder = null;
  let activeWhatsAppURL = '';

  function readCart() {
    try {
      const parsed = JSON.parse(localStorage.getItem(CART_KEY) || '[]');
      if (!Array.isArray(parsed)) return [];
      return parsed.map(line => {
        const product = products.find(item => item.id === line.id);
        if (!product) return null;
        if (product.tipoVenta !== 'bajo-pedido' && Number(product.stock) <= 0) return null;
        const max = product.tipoVenta === 'bajo-pedido' ? 99 : product.stock;
        return { id: product.id, cantidad: Math.max(1, Math.min(max, Math.floor(Number(line.cantidad) || 1))) };
      }).filter(Boolean);
    } catch (error) {
      console.warn('No fue posible leer el carrito.', error);
      return [];
    }
  }
  function saveCart(cart) {
    currentCart = cart;
    try {
      localStorage.setItem(CART_KEY, JSON.stringify(cart));
      window.dispatchEvent(new CustomEvent('ycz:cart-updated'));
    } catch (error) {
      console.warn('No fue posible guardar el carrito.', error);
    }
  }
  function findProduct(id) { return products.find(item => item.id === id); }
  function getCartLines() {
    return currentCart.map(line => {
      const product = findProduct(line.id);
      return product ? { ...line, product, subtotal: product.precio * line.cantidad } : null;
    }).filter(Boolean);
  }
  function getSubtotal() { return getCartLines().reduce((sum, line) => sum + line.subtotal, 0); }
  function getShipping() {
    const selected = $('input[name="deliveryMethod"]:checked', form);
    const option = selected ? deliveryOptions[selected.value] : null;
    return option ? option.fee : 0;
  }
  function getSelectedDelivery() {
    const selected = $('input[name="deliveryMethod"]:checked', form);
    return selected ? deliveryOptions[selected.value] : null;
  }
  function populateDepartments() {
    const departments = Object.keys(departmentCities).sort((a, b) => a.localeCompare(b, 'es'));
    departmentSelect.innerHTML = '<option value="">Selecciona tu departamento</option>' + departments.map(name => `<option value="${escapeHTML(name)}">${escapeHTML(name)}</option>`).join('');
  }
  const normalizeText = value => String(value || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase();
  function populateCities(department, filterQuery = '') {
    const allCities = departmentCities[department] || [];
    const q = normalizeText(filterQuery.trim());
    const cities = q ? allCities.filter(city => normalizeText(city).includes(q)) : allCities;
    citySelect.innerHTML = allCities.length
      ? (cities.length
        ? '<option value="">Selecciona tu ciudad o municipio</option>' + cities.map(city => `<option value="${escapeHTML(city)}">${escapeHTML(city)}</option>`).join('')
        : '<option value="">Sin coincidencias — activa ingreso manual</option>')
      : '<option value="">Primero selecciona el departamento</option>';
    citySelect.disabled = allCities.length === 0 || Boolean(manualCityToggle?.checked);
    if (citySearchInput) {
      citySearchInput.disabled = allCities.length === 0 || Boolean(manualCityToggle?.checked);
      if (!filterQuery) citySearchInput.value = '';
    }
    citySelect.value = '';
    clearError(citySelect);
    updateDeliveryEstimate();
  }
  function getSelectedCityValue() {
    if (manualCityToggle?.checked) return manualCityInput?.value.trim() || '';
    return citySelect.value;
  }
  function updateDeliveryEstimate() {
    if (!deliveryEstimate) return;
    const dept = departmentSelect.value;
    const city = getSelectedCityValue();
    if (!dept || !city) { deliveryEstimate.textContent = ''; return; }
    const meta = municipalityMeta.get(`${dept}|${city}`);
    const zoneKey = meta?.zone || 'nacional';
    const zone = divipolaZones[zoneKey] || divipolaZones.nacional;
    deliveryEstimate.textContent = `Zona: ${zone.name} · Entrega estimada: ${zone.min_days} a ${zone.max_days} días hábiles.`;
    const radio = $(`input[name="deliveryMethod"][value="${zone.delivery_method}"]`, form);
    const current = $('input[name="deliveryMethod"]:checked', form);
    if (radio && current?.value !== 'recoger' && current?.value !== radio.value) {
      radio.checked = true;
      renderSummary();
    }
  }
  async function loadDivipolaCatalog() {
    try {
      const response = await fetch('data/colombia-divipola.json');
      if (!response.ok) return;
      const data = await response.json();
      if (data.zones) divipolaZones = { ...divipolaZones, ...data.zones };
      const deptByCode = Object.fromEntries((data.departments || []).map(d => [d.code, d.name]));
      const nextMap = {};
      municipalityMeta = new Map();
      (data.departments || []).forEach(d => { nextMap[d.name] = []; });
      (data.municipalities || []).forEach(([code, dcode, name, zone]) => {
        const dname = deptByCode[dcode];
        if (!dname) return;
        nextMap[dname].push(name);
        municipalityMeta.set(`${dname}|${name}`, { code, zone });
      });
      Object.keys(departmentCities).forEach(k => delete departmentCities[k]);
      Object.assign(departmentCities, nextMap);
    } catch (error) {
      console.warn('Usando catálogo reducido de departamentos.', error);
    }
  }
  function renderCartCount() {
    const count = currentCart.reduce((sum, line) => sum + line.cantidad, 0);
    $$('[data-cart-count]').forEach(node => { node.textContent = count > 99 ? '99+' : String(count); });
  }
  function showCouponMessage(message, type = '') {
    if (!couponMessage) return;
    couponMessage.textContent = message;
    couponMessage.classList.remove('is-success', 'is-error');
    if (type === 'success') couponMessage.classList.add('is-success');
    if (type === 'error') couponMessage.classList.add('is-error');
  }
  function clearAppliedPromotion(message = '') {
    if (!appliedPromotion) return;
    appliedPromotion = null;
    if (removeCouponButton) removeCouponButton.hidden = true;
    if (message) showCouponMessage(message);
  }
  function getPromotionDiscounts() {
    if (!appliedPromotion) return { discount: 0, shippingDiscount: 0 };
    return {
      discount: Math.max(0, Number(appliedPromotion.discount_amount) || 0),
      shippingDiscount: Math.max(0, Number(appliedPromotion.shipping_discount) || 0)
    };
  }
  async function applyCoupon() {
    if (couponIsBeingValidated || orderIsBeingCreated || !couponInput) return;
    const code = couponInput.value.trim().toUpperCase();
    if (!code) {
      showCouponMessage('Escribe un código de cupón.', 'error');
      couponInput.focus();
      return;
    }
    if (!currentCart.length) {
      showCouponMessage('Agrega productos al carrito antes de aplicar un cupón.', 'error');
      return;
    }
    if (!window.YCZ_DB?.isConfigured || typeof window.YCZ_DB.validatePromotion !== 'function') {
      showCouponMessage('No está disponible la validación de cupones. Verifica la función de Netlify y vuelve a publicar el sitio.', 'error');
      return;
    }

    couponIsBeingValidated = true;
    const cartSnapshot = JSON.stringify(currentCart.map(line => ({ id: line.id, quantity: line.cantidad })));
    const deliverySnapshot = $('input[name="deliveryMethod"]:checked', form).value;
    applyCouponButton.disabled = true;
    couponInput.disabled = true;
    if (confirmButton) confirmButton.disabled = true;
    applyCouponButton.textContent = 'Validando…';
    if (removeCouponButton) removeCouponButton.hidden = true;
    showCouponMessage('Comprobando vigencia y productos aplicables…');

    try {
      const promotion = await window.YCZ_DB.validatePromotion({
        items: JSON.parse(cartSnapshot),
        deliveryMethod: deliverySnapshot,
        couponCode: code
      });
      const currentSnapshot = JSON.stringify(currentCart.map(line => ({ id: line.id, quantity: line.cantidad })));
      const currentDelivery = $('input[name="deliveryMethod"]:checked', form)?.value;
      if (currentSnapshot !== cartSnapshot || currentDelivery !== deliverySnapshot) {
        throw new Error('El carrito o el método de entrega cambió durante la validación. Vuelve a aplicar el cupón.');
      }
      if (!promotion || !promotion.code) throw new Error('El servidor no devolvió los datos del cupón.');
      appliedPromotion = promotion;
      couponInput.value = promotion.code;
      if (removeCouponButton) removeCouponButton.hidden = false;
      const message = promotion.type === 'free_shipping'
        ? (Number(promotion.shipping_discount) > 0
          ? `Cupón ${promotion.code} aplicado. Ahorras ${formatCOP(Number(promotion.shipping_discount))} en el envío.`
          : `Cupón ${promotion.code} aplicado. Recoger en tienda ya tiene envío gratis.`)
        : `Cupón ${promotion.code} aplicado. Ahorras ${formatCOP(Number(promotion.discount_amount) || 0)}.`;
      showCouponMessage(message, 'success');
      renderSummary();
    } catch (error) {
      appliedPromotion = null;
      if (removeCouponButton) removeCouponButton.hidden = true;
      showCouponMessage(error?.message || 'No fue posible validar el cupón.', 'error');
      renderSummary();
    } finally {
      couponIsBeingValidated = false;
      applyCouponButton.disabled = false;
      couponInput.disabled = false;
      if (confirmButton && !orderIsBeingCreated) confirmButton.disabled = false;
      applyCouponButton.textContent = 'Aplicar';
    }
  }
  function renderSummary() {
    const lines = getCartLines();
    orderItems.innerHTML = lines.map(line => `<article class="order-item"><div class="order-item__image"><img src="${escapeHTML(line.product.imagen)}" alt="Ilustración de ${escapeHTML(line.product.nombre)}" width="640" height="420"></div><div class="order-item__details"><span class="order-item__name">${escapeHTML(line.product.nombre)}</span><span class="order-item__unit">${formatCOP(line.product.precio)} por unidad</span><span class="order-item__commercial ${line.product.tipoVenta === 'bajo-pedido' ? 'order-item__commercial--order' : ''}">${line.product.tipoVenta === 'bajo-pedido' ? 'Bajo pedido · sujeto a disponibilidad' : `Disponible · ${line.product.stock} en inventario`}</span><div class="order-item__bottom"><div class="item-controls"><div class="item-quantity" aria-label="Cantidad de ${escapeHTML(line.product.nombre)}"><button type="button" data-cart-action="minus" data-id="${escapeHTML(line.id)}" aria-label="Restar una unidad">−</button><span>${line.cantidad}</span><button type="button" data-cart-action="plus" data-id="${escapeHTML(line.id)}" aria-label="Añadir una unidad" ${line.product.tipoVenta !== 'bajo-pedido' && line.cantidad >= line.product.stock ? 'disabled' : ''}>+</button></div><button class="item-remove" type="button" data-cart-action="remove" data-id="${escapeHTML(line.id)}" aria-label="Eliminar ${escapeHTML(line.product.nombre)}">×</button></div><strong class="order-item__subtotal">${formatCOP(line.subtotal)}</strong></div></div></article>`).join('');
    const count = lines.reduce((sum, line) => sum + line.cantidad, 0);
    $('#summary-item-count').textContent = `${count} ${count === 1 ? 'ítem' : 'ítems'}`;
    const subtotal = getSubtotal();
    const shipping = getShipping();
    const { discount, shippingDiscount } = getPromotionDiscounts();
    $('#subtotal-value').textContent = formatCOP(subtotal);
    $('#shipping-value').textContent = formatCOP(shipping);
    const promotionRow = $('#promotion-discount-row');
    const shippingDiscountRow = $('#shipping-discount-row');
    if (promotionRow) promotionRow.hidden = discount <= 0;
    if (shippingDiscountRow) shippingDiscountRow.hidden = shippingDiscount <= 0;
    const promotionLabel = $('#promotion-discount-label');
    if (promotionLabel) promotionLabel.textContent = appliedPromotion ? `Cupón ${appliedPromotion.code}` : 'Descuento';
    const promotionValue = $('#promotion-discount-value');
    if (promotionValue) promotionValue.textContent = `− ${formatCOP(discount)}`;
    const shippingDiscountValue = $('#shipping-discount-value');
    if (shippingDiscountValue) shippingDiscountValue.textContent = `− ${formatCOP(shippingDiscount)}`;
    $('#total-value').textContent = formatCOP(Math.max(0, subtotal - discount + shipping - shippingDiscount));
  }
  function renderState() {
    renderCartCount();
    const isEmpty = currentCart.length === 0;
    if (isEmpty) {
      emptyState.hidden = true;
      form.hidden = true;
      if (!orderConfirmation.hidden) return;
      emptyState.hidden = false;
      return;
    }
    orderConfirmation.hidden = true;
    emptyState.hidden = true;
    form.hidden = false;
    renderSummary();
  }
  function clearError(field) {
    if (!field) return;
    field.removeAttribute('aria-invalid');
    const errorNode = $(`#error-${field.id}`);
    if (errorNode) errorNode.textContent = '';
  }
  function setError(field, message) {
    field.setAttribute('aria-invalid', 'true');
    const errorNode = $(`#error-${field.id}`);
    if (errorNode) errorNode.textContent = message;
  }
  function validateField(field) {
    clearError(field);
    const value = field.value.trim();
    const namePattern = /^[\p{L}\p{M}]+(?:[ '\u2019-][\p{L}\p{M}]+)*$/u;
    if (field.id === 'first-name' || field.id === 'last-name') {
      if (!value) setError(field, 'Este campo es obligatorio.');
      else if (!namePattern.test(value)) setError(field, 'Usa solo letras, espacios, apóstrofes o guiones; no uses números.');
      else if (value.replace(/[ '\u2019-]/g, '').length < 2) setError(field, 'Escribe al menos dos letras.');
    } else if (field.id === 'department') {
      if (!value || !departmentCities[value]) setError(field, 'Selecciona un departamento de la lista.');
    } else if (field.id === 'city') {
      if (manualCityToggle?.checked) {
        const manualVal = manualCityInput?.value.trim() || '';
        if (manualVal.length < 2) setError(field, 'Escribe el nombre de tu municipio o localidad.');
      } else if (!value || !(departmentCities[departmentSelect.value] || []).includes(value)) {
        setError(field, 'Selecciona una ciudad válida para el departamento.');
      }
    } else if (field.id === 'address') {
      if (!value) setError(field, 'La dirección es obligatoria.');
      else if (value.length < 5) setError(field, 'Escribe una dirección más completa.');
      else if (/[<>]/.test(value)) setError(field, 'Revisa los caracteres de la dirección.');
    } else if (field.id === 'phone') {
      if (!value) setError(field, 'El teléfono es obligatorio.');
      else if (!/^\d{7,15}$/.test(value)) setError(field, 'Ingresa entre 7 y 15 dígitos, sin espacios ni símbolos.');
    } else if (field.id === 'email') {
      if (!value) setError(field, 'El correo electrónico es obligatorio.');
      else if (!/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(value)) setError(field, 'Escribe un correo electrónico válido.');
    }
    return field.getAttribute('aria-invalid') !== 'true';
  }
  function validateForm() {
    const fields = ['#first-name', '#last-name', '#department', '#city', '#address', '#phone', '#email'].map(selector => $(selector));
    let isValid = true;
    fields.forEach(field => { if (!validateField(field)) isValid = false; });
    if (!getSelectedDelivery()) {
      isValid = false;
      const firstOption = $('input[name="deliveryMethod"]', form);
      firstOption?.focus();
    }
    const acceptTerms = $('#accept-terms');
    const acceptData = $('#accept-data');
    if (acceptTerms) {
      clearError(acceptTerms);
      if (!acceptTerms.checked) { setError(acceptTerms, 'Debes aceptar los Términos y Condiciones para comprar.'); isValid = false; }
    }
    if (acceptData) {
      clearError(acceptData);
      if (!acceptData.checked) { setError(acceptData, 'Debes autorizar el Tratamiento de Datos Personales.'); isValid = false; }
    }
    const invalidField = [...fields, acceptTerms, acceptData].filter(Boolean).find(field => field.getAttribute('aria-invalid') === 'true');
    if (invalidField) {
      invalidField.focus({ preventScroll: true });
      invalidField.scrollIntoView({ behavior: 'smooth', block: 'center' });
    }
    return isValid;
  }
  function collectCustomer() {
    return {
      nombre: $('#first-name').value.trim(),
      apellidos: $('#last-name').value.trim(),
      departamento: departmentSelect.value,
      ciudad: getSelectedCityValue(),
      codigoMunicipio: municipalityMeta.get(`${departmentSelect.value}|${getSelectedCityValue()}`)?.code || '',
      localidadManual: manualCityToggle?.checked ? 'si' : '',
      direccion: $('#address').value.trim(),
      detallesDireccion: $('#address-details').value.trim(),
      telefono: $('#phone').value.trim(),
      correo: $('#email').value.trim(),
      notas: $('#order-notes').value.trim()
    };
  }
  function buildOrderPayload() {
    return {
      customer: collectCustomer(),
      items: currentCart.map(line => ({ id: line.id, quantity: line.cantidad })),
      deliveryMethod: $('input[name="deliveryMethod"]:checked').value,
      orderNotes: $('#order-notes').value.trim(),
      couponCode: appliedPromotion?.code || null,
      consents: {
        terms: Boolean($('#accept-terms')?.checked),
        data: Boolean($('#accept-data')?.checked),
        marketing: Boolean($('#accept-marketing')?.checked)
      }
    };
  }

  // Clave de idempotencia: si la red falla después de crear la orden y el cliente reintenta,
  // el servidor devuelve la MISMA orden en lugar de duplicarla y descontar el stock otra vez.
  const ATTEMPT_KEY = 'ycz110_checkout_attempt_v1';
  function randomUUID() {
    if (window.crypto?.randomUUID) return window.crypto.randomUUID();
    const bytes = new Uint8Array(16);
    window.crypto.getRandomValues(bytes);
    bytes[6] = (bytes[6] & 0x0f) | 0x40; bytes[8] = (bytes[8] & 0x3f) | 0x80;
    const hex = [...bytes].map(byte => byte.toString(16).padStart(2, '0')).join('');
    return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
  }
  function getIdempotencyKey(payload) {
    const fingerprint = JSON.stringify({ c: payload.customer, i: payload.items, d: payload.deliveryMethod, n: payload.orderNotes, k: payload.couponCode });
    try {
      const saved = JSON.parse(sessionStorage.getItem(ATTEMPT_KEY) || 'null');
      if (saved && saved.fingerprint === fingerprint && saved.key) return saved.key;
      const key = randomUUID();
      sessionStorage.setItem(ATTEMPT_KEY, JSON.stringify({ fingerprint, key }));
      return key;
    } catch { return randomUUID(); }
  }
  function clearIdempotencyKey() { try { sessionStorage.removeItem(ATTEMPT_KEY); } catch { /* noop */ } }

  function buildOrderFromDatabase(savedOrder, customer, deliveryMethod) {
    const delivery = deliveryOptions[deliveryMethod];
    const productos = (savedOrder.items || []).map(item => ({
      id: item.id,
      nombre: item.name,
      referencia: item.reference,
      tipoVenta: item.sale_type,
      disponibilidad: item.sale_type === 'bajo-pedido' ? 'Pendiente de confirmar' : 'Reservado en inventario',
      precioUnitario: Number(item.unit_price),
      cantidad: Number(item.quantity),
      subtotal: Number(item.line_total)
    }));
    return {
      id: savedOrder.id,
      numeroOrden: savedOrder.order_number,
      estado: savedOrder.status,
      requiereConfirmacionDisponibilidad: Boolean(savedOrder.requires_availability),
      fechaCreacion: savedOrder.created_at,
      cliente: customer,
      entrega: { metodo: deliveryMethod, nombre: savedOrder.delivery_method || delivery.label, costo: Number(savedOrder.shipping_cost) },
      metodoPago: 'Transferencia bancaria directa',
      productos,
      subtotal: Number(savedOrder.subtotal),
      costoEnvio: Number(savedOrder.shipping_cost),
      descuento: Number(savedOrder.discount_amount || 0),
      descuentoEnvio: Number(savedOrder.shipping_discount || 0),
      promocion: savedOrder.promotion || null,
      total: Number(savedOrder.total)
    };
  }
  // El número puede venir de Supabase (store_settings > store.profile.whatsapp) mediante site.js.
  function getWhatsAppNumber() { return String(window.YCZ_SITE?.whatsapp || WHATSAPP_COMMERCE_NUMBER); }
  function isWhatsAppConfigured() {
    const number = getWhatsAppNumber();
    return /^\d{10,15}$/.test(number) && !/^573000000000$/.test(number);
  }
  function buildWhatsAppURL(order) {
    const items = order.productos.map(item => `${item.nombre} x${item.cantidad} (${formatCOP(item.subtotal)})`).join('; ');
    const hasOnDemand = order.requiereConfirmacionDisponibilidad;
    const intro = hasOnDemand ? `Hola, mi orden es ${order.numeroOrden}. Tengo productos bajo pedido y necesito confirmar disponibilidad y total antes de pagar.` : `Hola, mi orden es ${order.numeroOrden}. Voy a pagar ${formatCOP(order.total)} por transferencia.`;
    const couponDetails = order.promocion ? ` Cupón: ${order.promocion.code}.` : '';
    const discountDetails = order.descuento > 0 ? ` Descuento de productos: ${formatCOP(order.descuento)}.` : '';
    const shippingDetails = order.descuentoEnvio > 0 ? ` Descuento de envío: ${formatCOP(order.descuentoEnvio)}.` : '';
    const mensaje = `${intro} Datos: ${order.cliente.nombre} ${order.cliente.apellidos}, ${order.cliente.ciudad}, ${order.entrega.nombre}. Pedido: ${items}.${couponDetails}${discountDetails}${shippingDetails} Subtotal: ${formatCOP(order.subtotal)}. Envío: ${formatCOP(order.costoEnvio)}. Total calculado: ${formatCOP(order.total)}.`;
    return `https://wa.me/${getWhatsAppNumber()}?text=${encodeURIComponent(mensaje)}`;
  }
  function buildEmailParams(order) {
    return {
      to_email: order.cliente.correo,
      customer_name: `${order.cliente.nombre} ${order.cliente.apellidos}`,
      order_number: order.numeroOrden,
      order_status: order.estado,
      customer_email: order.cliente.correo,
      customer_phone: order.cliente.telefono,
      customer_department: order.cliente.departamento,
      customer_city: order.cliente.ciudad,
      shipping_address: `${order.cliente.direccion}${order.cliente.detallesDireccion ? ', ' + order.cliente.detallesDireccion : ''}`,
      delivery_method: order.entrega.nombre,
      shipping_cost: formatCOP(order.costoEnvio),
      subtotal: formatCOP(order.subtotal),
      promotion_code: order.promocion?.code || 'Sin cupón',
      promotion_name: order.promocion?.name || '',
      discount_amount: formatCOP(order.descuento),
      shipping_discount: formatCOP(order.descuentoEnvio),
      total: formatCOP(order.total),
      payment_method: order.metodoPago,
      order_items: order.productos.map(item => `${item.nombre} — ${item.cantidad} × ${formatCOP(item.precioUnitario)} = ${formatCOP(item.subtotal)}${item.tipoVenta === 'bajo-pedido' ? ' [BAJO PEDIDO: confirmar disponibilidad]' : ''}`).join('\n'),
      availability_notice: order.requiereConfirmacionDisponibilidad ? 'Este pedido contiene productos bajo pedido. Confirmar disponibilidad y valor final con el cliente antes de solicitar el pago.' : 'Los productos fueron verificados contra el inventario al registrar la orden.',
      order_notes: order.cliente.notas || 'Sin notas'
    };
  }
  async function sendConfirmationEmail(order) {
    const isConfigured = EMAILJS_PUBLIC_KEY && EMAILJS_SERVICE_ID && EMAILJS_TEMPLATE_ID && ![EMAILJS_PUBLIC_KEY, EMAILJS_SERVICE_ID, EMAILJS_TEMPLATE_ID].some(value => value.startsWith('TU_'));
    if (!isConfigured) throw new Error('EmailJS está integrado, pero falta configurar la Public Key, Service ID y Template ID en checkout.js.');
    if (!window.emailjs) throw new Error('No se pudo cargar EmailJS. Revisa la conexión a internet o inténtalo más tarde.');
    window.emailjs.init({ publicKey: EMAILJS_PUBLIC_KEY });
    return window.emailjs.send(EMAILJS_SERVICE_ID, EMAILJS_TEMPLATE_ID, buildEmailParams(order));
  }
  // Envío preferente desde el servidor (valida orden + correo). Si no está configurado, se usa EmailJS del navegador.
  async function deliverConfirmationEmail(order) {
    if (window.YCZ_DB?.notifyOrder) {
      const result = await window.YCZ_DB.notifyOrder(order.numeroOrden, order.cliente.correo);
      if (result?.sent || result?.reason === 'already_sent') return result;
    }
    return sendConfirmationEmail(order);
  }
  function showOrderConfirmation(order, popupOpened) {
    form.hidden = true;
    emptyState.hidden = true;
    orderConfirmation.hidden = false;
    $('#confirmation-order-number').textContent = order.numeroOrden;
    const legalLink = $('#confirmation-legal-link');
    if (legalLink) legalLink.href = `legal/terminos.html?order=${encodeURIComponent(order.numeroOrden)}&email=${encodeURIComponent(order.cliente.correo)}`;
    const statusNode = $('#confirmation-status');
    if (statusNode) statusNode.textContent = order.estado;
    const detailNode = $('#confirmation-detail');
    if (detailNode) detailNode.textContent = order.requiereConfirmacionDisponibilidad ? 'Tu solicitud incluye productos bajo pedido. La tienda confirmará disponibilidad y el valor final antes de indicarte cómo realizar el pago.' : 'Tu pedido fue registrado. Revisa los datos de transferencia con la tienda antes de pagar.';
    whatsappFallbackLink.href = activeWhatsAppURL;
    if (popupOpened) {
      whatsappFallbackLink.hidden = true;
      whatsappFallbackNote.hidden = true;
    } else {
      whatsappFallbackLink.hidden = false;
      whatsappFallbackNote.hidden = false;
    }
    orderConfirmation.scrollIntoView({ behavior: 'smooth', block: 'start' });
  }

  function showStockErrorModal(products = []) {
  const modal = document.getElementById('stock-error-modal');
  const productsContainer = document.getElementById('stock-modal-products');
  const closeButton = document.getElementById('stock-modal-close');

  if (!modal || !productsContainer || !closeButton) {
    alert('Uno o más productos ya no tienen existencias suficientes.');
    return;
  }

  productsContainer.innerHTML = '';

  products.forEach(product => {
    const item = document.createElement('div');
    item.className = 'stock-modal__product';

    const name = document.createElement('strong');
    name.textContent = product.name || product.nombre || 'Producto';

    const available = document.createElement('p');
    available.textContent =
      `Unidades disponibles: ${product.available ?? product.disponible ?? 0}`;

    item.append(name, available);
    productsContainer.appendChild(item);
  });

  const previouslyFocused = document.activeElement;
  modal.classList.add('is-visible');
  modal.setAttribute('aria-hidden', 'false');
  closeButton.focus();

  const closeModal = () => {
    modal.classList.remove('is-visible');
    modal.setAttribute('aria-hidden', 'true');
    document.removeEventListener('keydown', onKeydown);
    if (previouslyFocused && previouslyFocused.focus) previouslyFocused.focus();
  };
  const onKeydown = keyEvent => { if (keyEvent.key === 'Escape') closeModal(); };
  document.addEventListener('keydown', onKeydown);
  closeButton.onclick = closeModal;
}

  function clearCartAfterWhatsAppOpen() {
    try { localStorage.removeItem(CART_KEY); } catch (error) { console.warn('No fue posible limpiar el carrito guardado.', error); }
    currentCart = [];
    window.dispatchEvent(new CustomEvent('ycz:cart-updated'));
    renderCartCount();
  }

  // Fallback de WhatsApp: si el navegador bloquea window.open, el cliente abre el enlace con un clic.
  whatsappFallbackLink.addEventListener('click', () => {
    window.setTimeout(() => {
      clearCartAfterWhatsAppOpen();
      whatsappFallbackNote.hidden = true;
      whatsappFallbackLink.textContent = 'Enlace de WhatsApp abierto';
    }, 0);
  });

  applyCouponButton?.addEventListener('click', applyCoupon);
  couponInput?.addEventListener('keydown', event => {
    if (event.key === 'Enter') {
      event.preventDefault();
      applyCoupon();
    }
  });
  couponInput?.addEventListener('input', () => {
    if (appliedPromotion) {
      clearAppliedPromotion('El código cambió. Pulsa Aplicar para validar el nuevo cupón.');
      renderSummary();
    }
  });
  removeCouponButton?.addEventListener('click', () => {
    appliedPromotion = null;
    if (couponInput) couponInput.value = '';
    if (removeCouponButton) removeCouponButton.hidden = true;
    showCouponMessage('Cupón eliminado.');
    renderSummary();
  });

  orderItems.addEventListener('click', event => {
    const button = event.target.closest('[data-cart-action]');
    if (!button) return;
    const { id, cartAction } = button.dataset;
    const product = findProduct(id);
    const line = currentCart.find(item => item.id === id);
    if (!product || !line) return;
    if (cartAction === 'remove') currentCart = currentCart.filter(item => item.id !== id);
    else if (cartAction === 'plus') {
      const max = product.tipoVenta === 'bajo-pedido' ? 99 : product.stock;
      if (line.cantidad >= max) return;
      line.cantidad = Math.min(max, line.cantidad + 1);
    }
    else if (cartAction === 'minus') {
      if (line.cantidad <= 1) currentCart = currentCart.filter(item => item.id !== id);
      else line.cantidad -= 1;
    }
    clearAppliedPromotion('El carrito cambió. Vuelve a aplicar el cupón para recalcular el descuento.');
    saveCart(currentCart);
    renderState();
  });
  form.addEventListener('change', event => {
    if (event.target.name === 'deliveryMethod') {
      clearAppliedPromotion('Cambió el método de entrega. Vuelve a aplicar el cupón para recalcular el descuento.');
      renderSummary();
    }
  });
  form.addEventListener('input', event => {
    if (event.target.id === 'phone') {
      const digitsOnly = event.target.value.replace(/\D/g, '').slice(0, 15);
      if (event.target.value !== digitsOnly) event.target.value = digitsOnly;
    }
    if (event.target.id === 'order-notes') $('#notes-count').textContent = `${event.target.value.length} / 500`;
    if (event.target.matches('input, select') && event.target.hasAttribute('aria-invalid')) validateField(event.target);
  });
  ['first-name', 'last-name', 'department', 'city', 'address', 'phone', 'email'].forEach(id => {
    const field = $(`#${id}`);
    field.addEventListener('blur', () => { if (field.value.trim() || field.hasAttribute('aria-invalid')) validateField(field); });
  });
  departmentSelect.addEventListener('change', () => {
    populateCities(departmentSelect.value);
    validateField(departmentSelect);
  });
  citySelect.addEventListener('change', () => { validateField(citySelect); updateDeliveryEstimate(); });
  citySearchInput?.addEventListener('input', () => populateCities(departmentSelect.value, citySearchInput.value));
  manualCityToggle?.addEventListener('change', () => {
    const isManual = manualCityToggle.checked;
    if (manualCityInput) manualCityInput.hidden = !isManual;
    citySelect.disabled = isManual || !(departmentCities[departmentSelect.value] || []).length;
    if (citySearchInput) citySearchInput.disabled = isManual || !(departmentCities[departmentSelect.value] || []).length;
    clearError(citySelect);
    updateDeliveryEstimate();
  });
  manualCityInput?.addEventListener('input', () => { clearError(citySelect); updateDeliveryEstimate(); });

  form.addEventListener('submit', async event => {
    event.preventDefault();
    if (orderIsBeingCreated) return;
    if (couponIsBeingValidated) {
      showCouponMessage('Espera a que termine la validación del cupón antes de confirmar el pedido.');
      return;
    }
    if (!currentCart.length) { renderState(); return; }
    if (!validateForm()) return;

    if (!window.YCZ_DB?.isConfigured) {
      if (checkoutError) {
        checkoutError.hidden = false;
        checkoutError.textContent = 'La base de datos todavía no está configurada. Sigue los pasos de README.md antes de registrar pedidos reales.';
      }
      return;
    }

    orderIsBeingCreated = true;
    confirmButton.disabled = true;
    confirmButton.textContent = 'Registrando pedido…';
    if (checkoutError) checkoutError.hidden = true;

    const customer = collectCustomer();
    const deliveryMethod = $('input[name="deliveryMethod"]:checked').value;
    const payload = buildOrderPayload();
    payload.idempotencyKey = getIdempotencyKey(payload);
    let whatsappTab = null;

    // Abrir una pestaña vacía durante el gesto del usuario evita el bloqueo del navegador.
    if (isWhatsAppConfigured()) {
      try {
        whatsappTab = window.open('about:blank', '_blank');
        if (whatsappTab) whatsappTab.opener = null;
      } catch (error) {
        console.warn('El navegador no permitió preparar WhatsApp.', error);
      }
    }

    try {
      // La función de Netlify valida el inventario y crea la orden en una sola transacción.
      const savedOrder = await window.YCZ_DB.createOrder(payload);
      clearIdempotencyKey();
      const order = buildOrderFromDatabase(savedOrder, customer, deliveryMethod);
      activeOrder = order;
      activeWhatsAppURL = isWhatsAppConfigured() ? buildWhatsAppURL(order) : '';

      let whatsappOpened = false;
      if (activeWhatsAppURL && whatsappTab) {
        try {
          whatsappTab.location.href = activeWhatsAppURL;
          whatsappOpened = true;
        } catch (error) {
          console.warn('No fue posible redirigir la pestaña a WhatsApp.', error);
          try { whatsappTab.close(); } catch { /* noop */ }
          whatsappTab = null;
        }
      } else if (whatsappTab) {
        try { whatsappTab.close(); } catch { /* noop */ }
        whatsappTab = null;
      }

      showOrderConfirmation(order, whatsappOpened);
      const localNote = $('.order-local-note');
      if (localNote) localNote.textContent = 'Tu orden ya quedó registrada en la base de datos de YCZ 110 Colombia.';

      if (!isWhatsAppConfigured()) {
        whatsappFallbackLink.hidden = true;
        whatsappFallbackNote.hidden = false;
        whatsappFallbackNote.textContent = 'La tienda se pondrá en contacto contigo para coordinar el pago. Tu orden ya quedó guardada en la base de datos.';
      }
      // La orden ya existe en la base de datos: se limpia el carrito siempre. Antes solo se limpiaba si
      // WhatsApp se abría, y al volver al checkout el cliente podía comprar lo mismo dos veces.
      clearCartAfterWhatsAppOpen();

      // El correo se envía después de guardar la orden: un fallo de EmailJS no pierde la venta.
      deliverConfirmationEmail(order).then(() => {
        emailStatus.textContent = `Correo de confirmación enviado a ${order.cliente.correo}.`;
        emailStatus.classList.remove('is-error');
        emailStatus.classList.add('is-success');
      }).catch(error => {
        console.warn('La orden se guardó, pero EmailJS no pudo enviar el correo.', error);
        emailStatus.textContent = `La orden quedó guardada, pero no se pudo enviar el correo. ${error?.message || 'Revisa la configuración de EmailJS.'}`;
        emailStatus.classList.remove('is-success');
        emailStatus.classList.add('is-error');
      });
    } catch (error) {
      if (whatsappTab) {
        try { whatsappTab.close(); } catch { /* noop */ }
      }
      console.error('No se pudo crear la orden:', error);
      if (String(error?.code || '').startsWith('PROMOTION_')) {
        appliedPromotion = null;
        if (removeCouponButton) removeCouponButton.hidden = true;
        showCouponMessage(error?.message || 'El cupón dejó de ser válido. Comprueba el código e inténtalo de nuevo.', 'error');
        renderSummary();
      }
      if (error?.code === 'OUT_OF_STOCK') showStockErrorModal(error.products || []);
      if (error?.code === 'OUT_OF_STOCK' && window.YCZ_DB?.isConfigured) {
        try {
          const refreshedProducts = await window.YCZ_DB.loadProducts();
          if (Array.isArray(refreshedProducts)) products = refreshedProducts;
          currentCart = readCart();
          saveCart(currentCart);
          renderState();
        } catch (refreshError) {
          console.warn('No se pudo actualizar el inventario después del rechazo.', refreshError);
        }
      }
      if (checkoutError) {
        checkoutError.hidden = false;
        checkoutError.textContent = error?.message || 'No fue posible registrar el pedido. Tu carrito se conserva; inténtalo nuevamente.';
      }
      confirmButton.disabled = false;
      confirmButton.textContent = 'Confirmar pedido →';
      orderIsBeingCreated = false;
      checkoutError?.scrollIntoView({ behavior: 'smooth', block: 'center' });
    }
  });

  window.addEventListener('storage', event => {
    if (event.key === CART_KEY || event.key === null) {
      currentCart = readCart();
      renderState();
    }
  });
  window.addEventListener('ycz:cart-updated', renderCartCount);
  $('#current-year').textContent = String(new Date().getFullYear());
  async function initializeCheckout() {
    await loadDivipolaCatalog();
    populateDepartments();
    try { await window.YCZ_SITE?.ready; } catch { /* la configuración pública es opcional */ }
    if (window.YCZ_DB?.isConfigured) {
      try {
        const databaseProducts = await window.YCZ_DB.loadProducts();
        if (Array.isArray(databaseProducts)) products = databaseProducts;
      } catch (error) {
        console.error(error);
        if (checkoutError) {
          checkoutError.hidden = false;
          checkoutError.textContent = 'No se pudo conectar con el inventario. Recarga la página; si el problema continúa, revisa Supabase y la configuración del proyecto.';
        }
      }
    } else if (checkoutError) {
      checkoutError.hidden = false;
      checkoutError.textContent = 'Modo de demostración: configura Supabase y la función de Netlify siguiendo README.md para guardar pedidos e inventario reales.';
    }
    currentCart = readCart();
    renderState();
  }

  initializeCheckout();
})();
