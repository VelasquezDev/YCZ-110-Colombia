-- PRUEBAS FASE 3 (documentos legales, consentimientos inmutables, Habeas Data)
do $$
declare
  v_res jsonb; v_n int; v_msg text;
begin
  -- 1) Lectura pública de documentos vigentes (8 documentos)
  set local role anon;
  select count(*) into v_n from public.legal_documents;
  assert v_n = 8, 'anon lee los 8 documentos legales vigentes (' || v_n || ')';
  begin perform 1 from public.legal_consents limit 1; v_msg := null; exception when insufficient_privilege then v_msg := 'denied'; end;
  assert v_msg = 'denied', 'anon no lee legal_consents';
  begin perform 1 from public.data_subject_requests limit 1; v_msg := null; exception when insufficient_privilege then v_msg := 'denied'; end;
  assert v_msg = 'denied', 'anon no lee data_subject_requests';
  reset role;

  -- 2) Registro de consentimientos exige términos y datos
  set local role service_role;
  begin perform public.record_order_consents('YCZ-900001', 'a@b.co', false, true, false, 'h', 'ua'); v_msg := null;
  exception when others then v_msg := sqlerrm; end;
  assert v_msg like 'Debes aceptar los Términos%', 'exige términos';
  begin perform public.record_order_consents('YCZ-900001', 'a@b.co', true, false, false, 'h', 'ua'); v_msg := null;
  exception when others then v_msg := sqlerrm; end;
  assert v_msg like 'Debes autorizar el Tratamiento%', 'exige datos';

  v_res := public.record_order_consents('YCZ-900001', 'Cliente@Test.co', true, true, false, 'sha256ip', 'Mozilla/5.0');
  assert v_res->>'terms_version' = '1.0' and (v_res->>'marketing')::boolean = false, 'consentimiento guardado';
  select count(*) into v_n from public.legal_consents where order_number = 'YCZ-900001';
  assert v_n = 3, 'se guardan 3 filas (terminos, datos, marketing)';
  -- Inmutabilidad
  begin delete from public.legal_consents where order_number = 'YCZ-900001'; v_msg := null;
  exception when others then v_msg := sqlerrm; end;
  assert v_msg like 'La bitácora de auditoría es inmutable%', 'legal_consents es inmutable';

  -- 3) Solicitud de Habeas Data genera radicado único
  v_res := public.create_data_subject_request('supresion', 'Carlos Ruiz', '10203040', 'carlos@test.co', '3001112233', 'Solicito suprimir mis datos comerciales.');
  assert v_res->>'radicado' like 'HBD-%', 'radicado HBD generado';
  reset role;
  raise notice 'FASE 3 SQL: OK';
end $$;
