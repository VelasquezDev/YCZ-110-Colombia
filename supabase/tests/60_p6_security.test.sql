-- PRUEBAS FASE 6 (auditoría de RLS en TODAS las tablas de public y privilegios de anon)
do $$
declare
  v_unprotected text;
  v_exposed text;
begin
  -- 1) Toda tabla en public debe tener RLS habilitado
  select string_agg(relname, ', ') into v_unprotected
  from pg_class c join pg_namespace n on n.oid = c.relnamespace
  where n.nspname = 'public' and c.relkind = 'r' and not c.relrowsecurity;
  assert v_unprotected is null, 'Tablas sin RLS habilitado: ' || coalesce(v_unprotected, '');

  -- 2) Ninguna tabla sensible puede tener privilegios para anon
  select string_agg(table_name, ', ') into v_exposed
  from information_schema.role_table_grants
  where grantee = 'anon' and table_schema = 'public'
    and table_name in (
      'customers','orders','order_items','promotions','admin_profiles','admin_permissions',
      'admin_role_permissions','audit_log','inventory_movements','order_status_history',
      'order_cancellations','legal_consents','data_subject_requests','pqr_cases','pqr_messages',
      'order_shipments','rate_limits','error_log','notification_log','checkout_idempotency'
    );
  assert v_exposed is null, 'Tablas sensibles expuestas a anon: ' || coalesce(v_exposed, '');

  raise notice 'FASE 6 SQL (RLS + privilegios): OK';
end $$;
