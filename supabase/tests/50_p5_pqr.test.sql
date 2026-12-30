-- PRUEBAS FASE 5 (PQR, radicado único, vinculación con pedido, consulta y gestión administrativa)
do $$
declare
  v_res jsonb; v_msg text; v_owner uuid; v_rad text;
begin
  set local role service_role;
  -- Garantía exige pedido válido del mismo correo
  begin perform public.create_pqr_case('garantia', 'Ana Pérez', 'ana@example.com', '3001234567', 'Falla pieza', 'La bujía llegó fracturada en la porcelana.', null, '[]'::jsonb); v_msg := null;
  exception when others then v_msg := sqlerrm; end;
  assert v_msg like 'Para solicitudes de%', 'garantía exige número de pedido';

  v_res := public.create_pqr_case('garantia', 'Ana Pérez', 'ana@example.com', '3001234567', 'Falla pieza', 'La bujía llegó fracturada en el empaque.', 'YCZ-000001', '[]'::jsonb);
  v_rad := v_res->>'radicado';
  assert v_rad like 'PQR-%', 'radicado PQR generado';

  -- Consulta con correo incorrecto no revela el caso
  assert public.lookup_pqr_case(v_rad, 'otro@example.com') is null, 'correo ajeno no ve el caso';
  v_res := public.lookup_pqr_case(v_rad, 'ana@example.com');
  assert v_res->>'radicado' = v_rad and jsonb_array_length(v_res->'messages') = 1, 'consulta pública devuelve caso';
  reset role;

  -- Gestión administrativa
  select user_id into v_owner from public.admin_profiles where role = 'owner' limit 1;
  perform set_config('request.jwt.claim.sub', v_owner::text, true);
  set local role authenticated;
  perform public.admin_pqr_reply(v_rad, 'Nota interna del técnico', false, null);
  perform public.admin_pqr_reply(v_rad, 'Aprobamos el cambio de tu bujía sin costo.', true, null);
  perform public.admin_pqr_update(v_rad, 'resuelto', 'alta', v_owner, 'Cambio aprobado y despachado');
  reset role;

  -- El cliente solo ve mensajes públicos (no la nota interna)
  set local role service_role;
  v_res := public.lookup_pqr_case(v_rad, 'ana@example.com');
  assert jsonb_array_length(v_res->'messages') = 2 and v_res->>'status' = 'resuelto', 'solo mensajes públicos visibles para el cliente';
  reset role;
  raise notice 'FASE 5 SQL: OK';
end $$;
