-- PRUEBAS FASE 2 (roles, permisos, RLS, auditoría, inventario, pedidos, dashboard)
do $$
declare
  u_owner uuid := gen_random_uuid(); u_ops uuid := gen_random_uuid(); u_support uuid := gen_random_uuid();
  u_read uuid := gen_random_uuid(); u_client uuid := gen_random_uuid();
  v_customer jsonb := '{"nombre":"Ana","apellidos":"Pérez","correo":"ana.p2@example.com","telefono":"3001234567","departamento":"Antioquia","ciudad":"Medellín","direccion":"Calle 1 # 2-3"}';
  v_order jsonb; v_order2 jsonb; v_n int; v_msg text; v_res jsonb; v_stock int; v_after int;
begin
  insert into auth.users (id, email) values
    (u_owner, 'owner@ycz.test'), (u_ops, 'ops@ycz.test'), (u_support, 'soporte@ycz.test'),
    (u_read, 'lectura@ycz.test'), (u_client, 'cliente@ycz.test');

  -- 1) bootstrap del propietario
  assert public.admin_bootstrap_owner('owner@ycz.test') like 'Propietario creado%', 'bootstrap owner';
  begin perform public.admin_bootstrap_owner('ops@ycz.test'); v_msg := null;
  exception when others then v_msg := sqlerrm; end;
  assert v_msg like 'Ya existe un propietario%', 'solo un bootstrap';
  -- ni anon ni authenticated ni service_role pueden ejecutar el bootstrap
  set local role anon;
  begin perform public.admin_bootstrap_owner('x@y.z'); v_msg := null; exception when insufficient_privilege then v_msg := 'denied'; end;
  reset role; assert v_msg = 'denied', 'anon no ejecuta bootstrap';
  set local role authenticated;
  begin perform public.admin_bootstrap_owner('x@y.z'); v_msg := null; exception when insufficient_privilege then v_msg := 'denied'; end;
  reset role; assert v_msg = 'denied', 'authenticated no ejecuta bootstrap';

  insert into public.admin_profiles (user_id, email, role) values
    (u_ops, 'ops@ycz.test', 'operaciones'), (u_support, 'soporte@ycz.test', 'soporte'), (u_read, 'lectura@ycz.test', 'lectura');

  -- 2) anon: sin acceso a datos sensibles ni funciones administrativas
  set local role anon;
  begin perform 1 from public.orders limit 1; v_msg := null; exception when insufficient_privilege then v_msg := 'denied'; end;
  assert v_msg = 'denied', 'anon no lee orders';
  begin perform 1 from public.customers limit 1; v_msg := null; exception when insufficient_privilege then v_msg := 'denied'; end;
  assert v_msg = 'denied', 'anon no lee customers';
  begin perform 1 from public.audit_log limit 1; v_msg := null; exception when insufficient_privilege then v_msg := 'denied'; end;
  assert v_msg = 'denied', 'anon no lee audit_log';
  begin perform public.admin_dashboard(7); v_msg := null; exception when insufficient_privilege then v_msg := 'denied'; end;
  assert v_msg = 'denied', 'anon no ejecuta admin_dashboard';
  select count(*) into v_n from public.store_settings; -- solo públicos
  assert v_n = 1, 'anon ve solo ajustes públicos (' || v_n || ')';
  select count(*) into v_n from public.products where is_active = false; assert v_n = 0;
  reset role;

  -- 3) usuario autenticado que NO es administrador
  perform set_config('request.jwt.claim.sub', u_client::text, true);
  set local role authenticated;
  select count(*) into v_n from public.orders; assert v_n = 0, 'cliente autenticado no ve pedidos';
  select count(*) into v_n from public.customers; assert v_n = 0, 'cliente autenticado no ve clientes';
  begin perform public.admin_dashboard(7); v_msg := null; exception when others then v_msg := sqlerrm; end;
  assert v_msg = 'FORBIDDEN', 'no admin no ve dashboard';
  begin insert into public.products (id, name, category, price, sale_type, stock, reference, image) values ('hack','x','x',1,'stock',1,'x','x'); v_msg := null;
  exception when others then v_msg := sqlerrm; end;
  assert v_msg like '%row-level security%', 'no admin no inserta productos: ' || coalesce(v_msg, 'sin error');
  update public.products set price = 1 where id = 'bujia-encendido'; get diagnostics v_n = row_count; assert v_n = 0, 'no admin no actualiza productos';
  reset role;
  assert public.admin_me() is null or true;

  -- 4) administrador de operaciones
  perform set_config('request.jwt.claim.sub', u_ops::text, true);
  set local role authenticated;
  v_res := public.admin_me();
  assert v_res->>'role' = 'operaciones' and (v_res->'permissions') ? 'orders.update', 'admin_me ops';
  assert not ((v_res->'permissions') ? 'users.manage'), 'ops sin users.manage';
  update public.products set price = 20000 where id = 'bujia-encendido'; get diagnostics v_n = row_count; assert v_n = 1, 'ops actualiza precio';
  v_res := public.admin_adjust_stock('bujia-encendido', 'delta', 5, 'reposicion', 'Llegó pedido');
  assert (v_res->>'after')::int - (v_res->>'before')::int = 5, 'ajuste +5';
  begin perform public.admin_adjust_stock('bujia-encendido', 'delta', -9999, 'ajuste', ''); v_msg := null; exception when others then v_msg := sqlerrm; end;
  assert v_msg like 'El ajuste dejaría el stock en negativo%', 'no stock negativo';
  begin perform public.admin_adjust_stock('farola-original-ycz110', 'delta', 1, 'ajuste', ''); v_msg := null; exception when others then v_msg := sqlerrm; end;
  assert v_msg like 'Este producto es bajo pedido%', 'bajo pedido no maneja stock';
  delete from public.products where id = 'asiento-ycz110'; get diagnostics v_n = row_count; assert v_n = 0, 'ops no elimina (sin products.delete)';
  reset role;
  select count(*) into v_n from public.audit_log where entity = 'products' and entity_id = 'bujia-encendido' and actor_email = 'ops@ycz.test' and after ? 'price';
  assert v_n = 1, 'auditoría del cambio de precio con actor';
  select count(*) into v_n from public.inventory_movements where product_id = 'bujia-encendido' and reason = 'reposicion' and delta = 5 and created_by = u_ops;
  assert v_n = 1, 'movimiento de reposición registrado';

  -- 5) compra del cliente (service_role): reserva stock y deja movimiento 'venta'
  perform set_config('request.jwt.claim.sub', '', true);
  select stock into v_stock from public.products where id = 'bujia-encendido';
  set local role service_role;
  v_order := public.checkout_create_order(v_customer, '[{"id":"bujia-encendido","quantity":2}]', 'recoger', '', null, null);
  v_order2 := public.checkout_create_order(v_customer, '[{"id":"bujia-encendido","quantity":1}]', 'recoger', '', null, null);
  reset role;
  select count(*) into v_n from public.inventory_movements where product_id = 'bujia-encendido' and reason = 'venta' and delta = -2;
  assert v_n >= 1, 'movimiento de venta registrado por el sistema';
  select count(*) into v_n from public.audit_log where entity = 'products' and entity_id = 'bujia-encendido' and after ? 'stock' and actor_id is null;
  assert v_n = 0, 'el stock del sistema no ensucia la auditoría';

  -- 6) flujo de pedido con permisos
  perform set_config('request.jwt.claim.sub', u_support::text, true);
  set local role authenticated;
  select count(*) into v_n from public.orders; assert v_n >= 2, 'soporte ve pedidos';
  begin perform public.admin_set_order_status(v_order->>'order_number', 'En preparación', ''); v_msg := null; exception when others then v_msg := sqlerrm; end;
  assert v_msg = 'FORBIDDEN', 'soporte no cambia estados';
  begin perform public.admin_adjust_stock('bujia-encendido', 'delta', 1, 'ajuste', ''); v_msg := null; exception when others then v_msg := sqlerrm; end;
  assert v_msg = 'FORBIDDEN', 'soporte no ajusta stock';
  reset role;

  perform set_config('request.jwt.claim.sub', u_ops::text, true);
  set local role authenticated;
  begin perform public.admin_set_order_status(v_order->>'order_number', 'En preparación', ''); v_msg := null; exception when others then v_msg := sqlerrm; end;
  assert v_msg like 'Verifica el pago%', 'requiere pago verificado: ' || coalesce(v_msg, '');
  begin perform public.admin_set_order_status(v_order->>'order_number', 'Entregado', ''); v_msg := null; exception when others then v_msg := sqlerrm; end;
  assert v_msg like 'Transición no permitida%', 'transición inválida bloqueada';
  perform public.admin_set_payment_status(v_order->>'order_number', 'Verificado', 'Transferencia #123');
  perform public.admin_set_order_status(v_order->>'order_number', 'En preparación', 'Empacando');
  begin perform public.admin_set_order_status(v_order->>'order_number', 'Cancelada', ''); v_msg := null; exception when others then v_msg := sqlerrm; end;
  assert v_msg like 'Indica el motivo%', 'cancelar exige motivo';
  select stock into v_stock from public.products where id = 'bujia-encendido';
  perform public.admin_set_order_status(v_order->>'order_number', 'Cancelada', 'Cliente se arrepintió', 'cliente');
  select stock into v_after from public.products where id = 'bujia-encendido';
  assert v_after = v_stock + 2, 'cancelación desde preparación devuelve stock';
  -- cancelar un pedido pendiente reutiliza cancel_order_and_restore_stock
  perform public.admin_set_order_status(v_order2->>'order_number', 'Cancelada', 'Pago no recibido', 'sin_pago');
  select stock into v_stock from public.products where id = 'bujia-encendido';
  assert v_stock = v_after + 1, 'cancelación pendiente devuelve stock';
  begin perform public.admin_set_order_status(v_order2->>'order_number', 'Cancelada', 'otra vez'); v_msg := null; exception when others then v_msg := sqlerrm; end;
  assert v_msg like 'El pedido ya está en estado%', 'no se cancela dos veces';
  v_res := public.admin_order_detail(v_order->>'order_number');
  assert jsonb_array_length(v_res->'history') >= 3 and (v_res->'cancellation'->>'reason_code') = 'cliente', 'detalle con historial y cancelación';
  v_res := public.admin_list_orders('Cancelada', null, 'ana.p2@example', null, null, 10, 0);
  assert (v_res->>'total')::int = 2, 'filtros de lista de pedidos';
  v_res := public.admin_list_customers('ana.p2', 10, 0);
  assert (v_res->>'total')::int = 1 and (v_res->'rows'->0->>'orders_count')::int = 0, 'clientes con conteo (pedidos cancelados no cuentan)';
  reset role;
  select count(*) into v_n from public.inventory_movements where product_id = 'bujia-encendido' and reason = 'cancelacion';
  assert v_n = 2, 'dos movimientos de cancelación';

  -- 7) auditoría inmutable
  begin update public.audit_log set action = 'x' where id = 1; v_msg := null; exception when others then v_msg := sqlerrm; end;
  assert v_msg like 'La bitácora de auditoría es inmutable%', 'audit_log no se actualiza';
  begin delete from public.audit_log; v_msg := null; exception when others then v_msg := sqlerrm; end;
  assert v_msg like 'La bitácora de auditoría es inmutable%', 'audit_log no se borra';
  set local role service_role;
  begin delete from public.audit_log; v_msg := null; exception when others then v_msg := sqlerrm; end;
  reset role;
  assert v_msg like 'La bitácora de auditoría es inmutable%', 'ni service_role borra audit_log';

  -- 8) dashboard, ajustes, perfiles
  perform set_config('request.jwt.claim.sub', u_read::text, true);
  set local role authenticated;
  v_res := public.admin_dashboard(30);
  assert v_res->'kpis' ? 'orders_pending' and jsonb_typeof(v_res->'daily') = 'array' and jsonb_array_length(v_res->'daily') = 30, 'dashboard estructura';
  assert jsonb_array_length(v_res->'top_products') >= 0;
  begin update public.store_settings set value = '99'::jsonb where key = 'inventory.low_stock_threshold'; get diagnostics v_n = row_count; end;
  assert v_n = 0, 'lectura no modifica ajustes';
  select count(*) into v_n from public.admin_profiles; assert v_n = 1, 'sin users.manage solo ve su propio perfil';
  reset role;
  perform set_config('request.jwt.claim.sub', u_owner::text, true);
  set local role authenticated;
  select count(*) into v_n from public.admin_profiles; assert v_n = 4, 'owner ve todos los perfiles';
  update public.store_settings set value = '5'::jsonb where key = 'inventory.low_stock_threshold'; get diagnostics v_n = row_count; assert v_n = 1, 'owner edita ajustes';
  delete from public.products where id = 'asiento-ycz110'; get diagnostics v_n = row_count; assert v_n = 1, 'owner elimina producto sin ventas';
  delete from public.products where id = 'bujia-encendido'; get diagnostics v_n = row_count; assert v_n = 0, 'nadie elimina producto con ventas';
  perform public.admin_log_event('login', 'session', null, '{"ip":"1.2.3.4"}');
  reset role;
  select count(*) into v_n from public.audit_log where action = 'login' and actor_email = 'owner@ycz.test'; assert v_n = 1, 'evento login auditado';
  select count(*) into v_n from public.audit_log where entity = 'store_settings' and actor_email = 'owner@ycz.test'; assert v_n = 1, 'cambio de ajuste auditado';
  raise notice 'FASE 2 SQL: OK';
end $$;
