# YCZ 110 Colombia — Guía de Despliegue y Documentación de Cambios (Fases 1 a 7)

## 1. Orden de aplicación en Supabase (SQL Editor)
Todas las migraciones son **100 % aditivas e idempotentes**: no sobrescriben ni alteran tu tabla `promotions` ni tus funciones existentes `create_order` / `validate_promotion`.

Ejecuta en **Supabase > SQL Editor > New query**, en este orden:
1. `supabase/migrations/20261230_p1_checkout_hardening.sql` (rate limiting, `error_log`, `notification_log`, `checkout_create_order` idempotente).
2. `supabase/migrations/20261230_p2_admin_core.sql` (roles/permisos RBAC, `admin_profiles`, `audit_log` inmutable, `inventory_movements`, `order_status_history`, `order_cancellations`, `store_settings`, RLS y RPCs del panel).
3. `supabase/migrations/20261230_p3_legal.sql` (documentos legales versionados, `legal_consents` inmutable, `data_subject_requests` Habeas Data).
4. `supabase/migrations/20261230_p4_locations_shipping.sql` (33 departamentos + 1.122 municipios oficiales DANE DIVIPOLA, `shipping_zones`, `shipping_carriers`, `order_shipments`).
5. `supabase/migrations/20261230_p5_pqr.sql` (`pqr_cases`, `pqr_messages`, radicados únicos `PQR-YYYY-NNNNNN`).
6. `supabase/migrations/20261230_p7_commercial.sql` (columnas de marca/compatibilidad/ficha técnica, `product_reviews`, `restock_alerts`, `analytics_events`, `customer_loyalty_points`).

> **Nota sobre tu esquema vivo (`promotions` / `create_order`):** si deseas que en el futuro sincronice `schema.sql` con tu base real, ejecuta `supabase/00_introspect_live_schema.sql` (solo lectura).

## 2. Crear el primer usuario propietario del Panel Administrativo (`/admin/`)
1. En **Supabase > Authentication > Users > Add user**, crea tu cuenta con correo y contraseña y marca **Auto Confirm User**.
2. En **Supabase > SQL Editor**, ejecuta una sola vez:
   ```sql
   select public.admin_bootstrap_owner('tu-correo@dominio.com');
   ```
3. En **Supabase > Authentication > Providers > Email**, desactiva **Allow new users to sign up**.
4. Entra a `https://TU-SITIO.netlify.app/admin/`, inicia sesión y completa tus datos en **Configuración** (razón social, NIT, WhatsApp comercial `57...`, correo y dirección de notificación).

## 3. Variables de entorno en Netlify
En **Site configuration > Environment variables**:
- `SUPABASE_URL`: `https://drejpjtetautlzzxluzr.supabase.co`
- `SUPABASE_SECRET_KEY`: tu Secret key de Supabase (nunca en el frontend).
- `SUPABASE_PUBLISHABLE_KEY`: tu Publishable key.
- `LEGAL_IP_SALT`: cadena aleatoria larga (32+ caracteres) para hashear IPs en `legal_consents`.
- *(Opcional, recomendado para correos desde el servidor)*:
  - `EMAILJS_PRIVATE_KEY` (activar *Allow EmailJS API for non-browser applications* en EmailJS)
  - `EMAILJS_SERVICE_ID`, `EMAILJS_PUBLIC_KEY`, `EMAILJS_TEMPLATE_ORDER`, `EMAILJS_TEMPLATE_CASE`.

## 4. Puntos legales que requieren validación jurídica antes de operar plenamente
- Completar en `/admin/` > **Configuración** los datos obligatorios del vendedor (Art. 50 Ley 1480 de 2011): razón social/titular, NIT, dirección de notificación judicial, teléfono y correo.
- Validar con abogado el término exacto de garantía por categoría de repuesto (originales vs. nacionales vs. piezas de desgaste normal como pastillas, bandas, bujías y guayas) en `legal/garantias.html`.
- Validar cláusula de transferencia internacional de datos (Supabase/Netlify) en `legal/privacidad.html`.

## 5. Respaldos y pruebas automatizadas
- Pruebas unitarias y de seguridad: `npm test`
- Pruebas SQL completas (Fases 1–7, requiere Docker): `npm run test:sql`
- Prueba de respaldo y restauración: `scripts/test-restore.sh`
- Respaldo de producción: `DATABASE_URL="postgres://..." scripts/backup.sh ./backups`
