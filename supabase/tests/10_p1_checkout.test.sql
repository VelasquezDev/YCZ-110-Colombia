-- PRUEBAS FASE 1 (checkout idempotente, limitador, permisos)
do $$
declare
  v_customer jsonb := '{"nombre":"Ana","apellidos":"Pérez","correo":"ana@example.com","telefono":"3001234567","departamento":"Antioquia","ciudad":"Medellín","direccion":"Calle 1 # 2-3"}';
  v_items jsonb := '[{"id":"bujia-encendido","quantity":2}]';
  v_key uuid := gen_random_uuid();
  v_a jsonb; v_b jsonb; v_stock_before int; v_stock_after int; v_orders int; v_ok boolean; v_failed boolean;
begin
  -- 1) anon y authenticated NO pueden crear órdenes ni usar el limitador
  set local role anon;
  begin
    perform public.checkout_create_order(v_customer, v_items, 'recoger', '', null, v_key);
    v_failed := false;
  exception when insufficient_privilege then v_failed := true; end;
  reset role;
  assert v_failed, 'anon no debe ejecutar checkout_create_order';
  set local role authenticated;
  begin perform public.rate_limit_hit('x', 1, 10); v_failed := false;
  exception when insufficient_privilege then v_failed := true; end;
  reset role;
  assert v_failed, 'authenticated no debe ejecutar rate_limit_hit';

  -- 2) idempotencia: dos llamadas con la misma clave = una sola orden y un solo descuento
  select stock into v_stock_before from public.products where id = 'bujia-encendido';
  set local role service_role;
  v_a := public.checkout_create_order(v_customer, v_items, 'recoger', 'nota', null, v_key);
  v_b := public.checkout_create_order(v_customer, v_items, 'recoger', 'nota', null, v_key);
  reset role;
  select stock into v_stock_after from public.products where id = 'bujia-encendido';
  select count(*) into v_orders from public.orders where customer_email = 'ana@example.com';
  assert v_a->>'order_number' = v_b->>'order_number', 'misma clave debe devolver la misma orden';
  assert (v_b->>'idempotent_replay')::boolean, 'segunda respuesta marcada como replay';
  assert v_stock_before - v_stock_after = 2, 'el stock se descuenta una sola vez';
  assert v_orders = 1, 'solo una orden creada';

  -- 3) sin clave: dos órdenes distintas
  set local role service_role;
  v_a := public.checkout_create_order(v_customer, v_items, 'recoger', '', null, null);
  v_b := public.checkout_create_order(v_customer, v_items, 'recoger', '', null, null);
  reset role;
  assert v_a->>'order_number' <> v_b->>'order_number', 'sin clave se crean órdenes distintas';

  -- 4) stock insuficiente conserva el mensaje estructurado OUT_OF_STOCK
  begin
    set local role service_role;
    perform public.checkout_create_order(v_customer, '[{"id":"bujia-encendido","quantity":99}]', 'recoger', '', null, null);
    v_failed := false;
  exception when others then v_failed := sqlerrm like 'OUT_OF_STOCK|%'; end;
  reset role;
  assert v_failed, 'debe lanzar OUT_OF_STOCK|nombre|stock';

  -- 5) limitador
  set local role service_role;
  v_ok := public.rate_limit_hit('t:ip1', 2, 60) and public.rate_limit_hit('t:ip1', 2, 60);
  assert v_ok, 'dos primeros golpes permitidos';
  assert not public.rate_limit_hit('t:ip1', 2, 60), 'tercer golpe bloqueado';
  assert public.rate_limit_hit('t:ip2', 2, 60), 'otra clave no afectada';
  reset role;
  raise notice 'FASE 1 SQL: OK';
end $$;
