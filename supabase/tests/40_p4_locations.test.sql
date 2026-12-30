-- PRUEBAS FASE 4 (DIVIPOLA completo 33/1122, zonas de envío, transportadoras y guías)
do $$
declare
  v_n int; v_res jsonb; v_owner uuid;
begin
  set local role anon;
  select count(*) into v_n from public.co_departments;
  assert v_n = 33, 'debe haber 32 departamentos + Bogotá D.C. = 33 (hay ' || v_n || ')';
  select count(*) into v_n from public.co_municipalities;
  assert v_n = 1122, 'debe haber 1122 municipios/localidades DIVIPOLA (hay ' || v_n || ')';
  select count(*) into v_n from public.shipping_zones;
  assert v_n = 5, '5 zonas de envío públicas';
  select count(*) into v_n from public.shipping_carriers;
  assert v_n >= 5, 'transportadoras cargadas';
  reset role;

  -- Registro de guía y evidencia de entrega por administrador con permiso shipping.manage
  select user_id into v_owner from public.admin_profiles where role = 'owner' limit 1;
  perform set_config('request.jwt.claim.sub', v_owner::text, true);
  set local role authenticated;
  v_res := public.admin_save_shipment('YCZ-000001', 'servientrega', 'GUIA-998877', 'https://servientrega.com/998877', 'entregado', 'https://evidencia.test/foto.jpg', 'Juan Pérez', 'Entregado sin novedad');
  assert v_res->>'tracking_number' = 'GUIA-998877' and v_res->>'status' = 'entregado' and v_res->>'delivered_at' is not null, 'guía y evidencia guardadas';
  reset role;
  raise notice 'FASE 4 SQL: OK';
end $$;
