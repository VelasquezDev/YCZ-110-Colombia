-- PRUEBAS FASE 7 (reseñas verificadas, recompra rápida, alertas de stock, analítica)
do $$
declare
  v_res jsonb; v_msg text; v_owner uuid;
begin
  set local role service_role;
  -- Reseña de quien NO compró el producto debe rechazarse
  begin perform public.submit_verified_review('bujia-encendido', 'YCZ-000001', 'no-compro@test.co', 'Fake', 5, 'Excelente bujía'); v_msg := null;
  exception when others then v_msg := sqlerrm; end;
  assert v_msg like 'Solo compradores verificados%', 'rechaza reseñas no verificadas';

  -- Comprador verificado de YCZ-000001 (ana@example.com compró bujia-encendido en Fase 1)
  v_res := public.submit_verified_review('bujia-encendido', 'YCZ-000001', 'ana@example.com', 'Ana P.', 5, 'Llegó perfecta y original.');
  assert (v_res->>'verified_purchase')::boolean and v_res->>'status' = 'pending', 'reseña verificada creada';

  -- Recompra rápida
  v_res := public.lookup_order_for_reorder('YCZ-000001', 'ana@example.com');
  assert v_res->>'order_number' = 'YCZ-000001' and jsonb_array_length(v_res->'items') >= 1, 'recompra devuelve ítems';
  assert public.lookup_order_for_reorder('YCZ-000001', 'otro@test.co') is null, 'recompra no revela pedidos ajenos';

  -- Alerta de reposición y analítica
  insert into public.restock_alerts (product_id, email) values ('bujia-encendido', 'alerta@test.co');
  insert into public.analytics_events (event_type, product_id) values ('product_view', 'bujia-encendido');
  reset role;

  select user_id into v_owner from public.admin_profiles where role = 'owner' limit 1;
  perform set_config('request.jwt.claim.sub', v_owner::text, true);
  set local role authenticated;
  v_res := public.admin_analytics_summary(30);
  assert (v_res->'by_type'->>'product_view')::int >= 1, 'resumen de analítica funciona';
  reset role;
  raise notice 'FASE 7 SQL: OK';
end $$;
