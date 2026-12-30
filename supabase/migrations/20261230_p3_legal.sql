-- YCZ 110 Colombia | FASE 3 — Cumplimiento legal y protección al consumidor (Colombia)
-- Normativa de referencia: Ley 1480 de 2011 (Estatuto del Consumidor), Ley 1581 de 2012 y
-- Decreto 1377 de 2013 (Protección de Datos Personales).
-- Migración ADITIVA e idempotente. Requiere Fases 1 y 2.

create sequence if not exists public.habeas_data_seq start 1;

-- 1) DOCUMENTOS LEGALES VERSIONADOS -------------------------------------------------------
create table if not exists public.legal_documents (
  id uuid primary key default gen_random_uuid(),
  slug text not null check (slug in (
    'terminos-y-condiciones', 'politica-de-privacidad', 'autorizacion-datos',
    'politica-de-cookies', 'cambios-y-devoluciones', 'garantias',
    'derecho-de-retracto', 'politica-de-promociones'
  )),
  version text not null,
  title text not null,
  summary text not null default '',
  content_md text not null,
  sha256 text not null default '',
  is_current boolean not null default true,
  requires_legal_review boolean not null default true,
  published_at timestamptz not null default now(),
  unique (slug, version)
);
create index if not exists legal_documents_current_idx on public.legal_documents (slug) where is_current;

-- Garantiza una sola versión vigente por slug y calcula la huella SHA-256 nativa de PostgreSQL.
create or replace function public.legal_documents_single_current()
returns trigger
language plpgsql
security definer
set search_path = pg_catalog, public
as $$
begin
  new.sha256 := encode(pg_catalog.sha256(convert_to(coalesce(new.content_md, ''), 'UTF8')), 'hex');
  if new.is_current then
    update public.legal_documents set is_current = false
      where slug = new.slug and id <> new.id and is_current;
  end if;
  return new;
end;
$$;
drop trigger if exists legal_documents_single_current_trg on public.legal_documents;
create trigger legal_documents_single_current_trg before insert or update of is_current, content_md on public.legal_documents
  for each row execute function public.legal_documents_single_current();

-- 2) EVIDENCIA VERIFICABLE DE ACEPTACIÓN / AUTORIZACIÓN -----------------------------------
create table if not exists public.legal_consents (
  id uuid primary key default gen_random_uuid(),
  created_at timestamptz not null default now(),
  order_number text,
  customer_email text not null,
  document_slug text not null,
  document_version text not null,
  document_sha256 text not null default '',
  purpose text not null check (purpose in ('terminos_compra', 'tratamiento_datos', 'marketing_publicidad', 'cookies')),
  accepted boolean not null,
  ip_hash text not null default '',
  user_agent text not null default '',
  terms_snapshot text not null default ''
);
create index if not exists legal_consents_order_idx on public.legal_consents (order_number);
create index if not exists legal_consents_email_idx on public.legal_consents (lower(customer_email), created_at desc);

-- Inmutabilidad de la prueba de consentimiento (Decreto 1377 de 2013, Art. 8).
drop trigger if exists legal_consents_immutable on public.legal_consents;
create trigger legal_consents_immutable before update or delete on public.legal_consents
  for each row execute function public.audit_log_immutable();

-- 3) SOLICITUDES DE HABEAS DATA (consulta, rectificación, supresión, revocatoria) ----------
create table if not exists public.data_subject_requests (
  id uuid primary key default gen_random_uuid(),
  radicado text not null unique,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  request_type text not null check (request_type in ('consulta', 'actualizacion', 'rectificacion', 'supresion', 'revocatoria')),
  full_name text not null,
  document_id text not null default '',
  email text not null,
  phone text not null default '',
  details text not null,
  status text not null default 'recibido' check (status in ('recibido', 'en_tramite', 'respondido', 'cerrado')),
  due_date date not null,
  response_text text not null default '',
  responded_at timestamptz
);
create index if not exists dsr_email_idx on public.data_subject_requests (lower(email));
drop trigger if exists dsr_touch_updated_at on public.data_subject_requests;
create trigger dsr_touch_updated_at before update on public.data_subject_requests
  for each row execute function public.touch_updated_at();

-- 4) RLS Y PERMISOS -----------------------------------------------------------------------
alter table public.legal_documents enable row level security;
alter table public.legal_consents enable row level security;
alter table public.data_subject_requests enable row level security;

revoke all on table public.legal_documents, public.legal_consents, public.data_subject_requests from anon, authenticated;
grant all on table public.legal_documents, public.legal_consents, public.data_subject_requests to service_role;

grant select on table public.legal_documents to anon, authenticated;
grant insert, update on table public.legal_documents to authenticated;
drop policy if exists "Public reads current legal docs" on public.legal_documents;
create policy "Public reads current legal docs" on public.legal_documents for select to anon, authenticated using (is_current = true);
drop policy if exists "Legal managers read all docs" on public.legal_documents;
create policy "Legal managers read all docs" on public.legal_documents for select to authenticated using (public.has_permission('legal.manage'));
drop policy if exists "Legal managers write docs" on public.legal_documents;
create policy "Legal managers write docs" on public.legal_documents for insert to authenticated with check (public.has_permission('legal.manage'));
drop policy if exists "Legal managers update docs" on public.legal_documents;
create policy "Legal managers update docs" on public.legal_documents for update to authenticated
  using (public.has_permission('legal.manage')) with check (public.has_permission('legal.manage'));

grant select on table public.legal_consents, public.data_subject_requests to authenticated;
grant update on table public.data_subject_requests to authenticated;
drop policy if exists "Legal managers read consents" on public.legal_consents;
create policy "Legal managers read consents" on public.legal_consents for select to authenticated using (public.has_permission('legal.manage'));
drop policy if exists "Legal managers read dsr" on public.data_subject_requests;
create policy "Legal managers read dsr" on public.data_subject_requests for select to authenticated
  using (public.has_permission('legal.manage') or public.has_permission('pqr.read'));
drop policy if exists "Legal managers update dsr" on public.data_subject_requests;
create policy "Legal managers update dsr" on public.data_subject_requests for update to authenticated
  using (public.has_permission('legal.manage') or public.has_permission('pqr.manage'))
  with check (public.has_permission('legal.manage') or public.has_permission('pqr.manage'));

-- 5) FUNCIÓN DE REGISTRO DE CONSENTIMIENTOS DE COMPRA (solo service_role) -----------------
create or replace function public.record_order_consents(
  p_order_number text,
  p_customer_email text,
  p_accept_terms boolean,
  p_accept_data boolean,
  p_accept_marketing boolean default false,
  p_ip_hash text default '',
  p_user_agent text default ''
)
returns jsonb
language plpgsql
security definer
set search_path = pg_catalog, public
as $$
declare
  v_terms public.legal_documents%rowtype;
  v_data public.legal_documents%rowtype;
begin
  if not coalesce(p_accept_terms, false) then raise exception 'Debes aceptar los Términos y Condiciones.'; end if;
  if not coalesce(p_accept_data, false) then raise exception 'Debes autorizar el Tratamiento de Datos Personales.'; end if;

  select * into v_terms from public.legal_documents where slug = 'terminos-y-condiciones' and is_current limit 1;
  select * into v_data from public.legal_documents where slug = 'autorizacion-datos' and is_current limit 1;

  insert into public.legal_consents (
    order_number, customer_email, document_slug, document_version, document_sha256,
    purpose, accepted, ip_hash, user_agent, terms_snapshot
  ) values
  (
    p_order_number, lower(btrim(p_customer_email)), 'terminos-y-condiciones',
    coalesce(v_terms.version, '1.0'), coalesce(v_terms.sha256, ''),
    'terminos_compra', true, left(coalesce(p_ip_hash, ''), 64), left(coalesce(p_user_agent, ''), 240),
    coalesce(v_terms.content_md, '')
  ),
  (
    p_order_number, lower(btrim(p_customer_email)), 'autorizacion-datos',
    coalesce(v_data.version, '1.0'), coalesce(v_data.sha256, ''),
    'tratamiento_datos', true, left(coalesce(p_ip_hash, ''), 64), left(coalesce(p_user_agent, ''), 240),
    coalesce(v_data.summary, '')
  ),
  (
    p_order_number, lower(btrim(p_customer_email)), 'autorizacion-datos',
    coalesce(v_data.version, '1.0'), coalesce(v_data.sha256, ''),
    'marketing_publicidad', coalesce(p_accept_marketing, false),
    left(coalesce(p_ip_hash, ''), 64), left(coalesce(p_user_agent, ''), 240), ''
  );

  return jsonb_build_object(
    'order_number', p_order_number,
    'terms_version', coalesce(v_terms.version, '1.0'),
    'data_version', coalesce(v_data.version, '1.0'),
    'marketing', coalesce(p_accept_marketing, false)
  );
end;
$$;

create or replace function public.create_data_subject_request(
  p_request_type text, p_full_name text, p_document_id text,
  p_email text, p_phone text, p_details text
)
returns jsonb
language plpgsql
security definer
set search_path = pg_catalog, public
as $$
declare
  v_radicado text;
  -- Ley 1581 de 2012: consultas 10 días hábiles (~14 calendario), reclamos 15 días hábiles (~21 calendario).
  v_days integer := case when p_request_type = 'consulta' then 14 else 21 end;
  v_due date := (now() at time zone 'America/Bogota')::date + v_days;
begin
  if p_request_type not in ('consulta', 'actualizacion', 'rectificacion', 'supresion', 'revocatoria') then
    raise exception 'Tipo de solicitud inválido.';
  end if;
  if length(btrim(coalesce(p_full_name, ''))) < 3 or length(btrim(coalesce(p_details, ''))) < 10 then
    raise exception 'Completa tu nombre y el detalle de tu solicitud.';
  end if;
  v_radicado := 'HBD-' || to_char(now() at time zone 'America/Bogota', 'YYYY') || '-' || lpad(nextval('public.habeas_data_seq')::text, 6, '0');
  insert into public.data_subject_requests (radicado, request_type, full_name, document_id, email, phone, details, due_date)
    values (v_radicado, p_request_type, left(btrim(p_full_name), 120), left(btrim(coalesce(p_document_id, '')), 40),
            lower(btrim(p_email)), left(btrim(coalesce(p_phone, '')), 20), left(btrim(p_details), 3000), v_due);
  return jsonb_build_object('radicado', v_radicado, 'status', 'recibido', 'due_date', v_due);
end;
$$;

revoke all on function public.legal_documents_single_current(),
  public.record_order_consents(text, text, boolean, boolean, boolean, text, text),
  public.create_data_subject_request(text, text, text, text, text, text)
  from public, anon, authenticated;
grant execute on function public.record_order_consents(text, text, boolean, boolean, boolean, text, text),
  public.create_data_subject_request(text, text, text, text, text, text)
  to service_role;

-- 6) VERSIONES INICIALES (v1.0 — marcadas para revisión jurídica antes de operar plenamente)
insert into public.legal_documents (slug, version, title, summary, content_md, is_current, requires_legal_review) values
('terminos-y-condiciones', '1.0', 'Términos y Condiciones de Compra',
 'Reglas de compra, precios en COP, disponibilidad, entrega, pagos, garantías y responsabilidad conforme a la Ley 1480 de 2011.',
 '# Términos y Condiciones — YCZ 110 Colombia (v1.0)\n\n> [PENDIENTE DE VALIDACIÓN JURÍDICA Y DATOS DEL VENDEDOR ANTES DE PUBLICAR]\n\n1. **Identificación del vendedor**: YCZ 110 Colombia (completar razón social, NIT y dirección de notificación en Panel > Configuración).\n2. **Precios y moneda**: Todos los precios se expresan en pesos colombianos (COP) e incluyen los impuestos aplicables salvo indicación expresa.\n3. **Disponibilidad**: Los repuestos en inventario se reservan al registrar el pedido; los repuestos bajo pedido están sujetos a confirmación de proveedor antes del pago.\n4. **Medios de pago**: Transferencia bancaria directa sujeta a verificación.\n5. **Entregas**: Los tiempos y costos se informan antes de confirmar la compra según la zona geográfica.\n6. **Retracto y garantías**: Aplican los derechos de la Ley 1480 de 2011 (5 días hábiles para retracto en compras a distancia).\n7. **Autoridad competente**: Superintendencia de Industria y Comercio (https://www.sic.gov.co).',
 true, true),
('politica-de-privacidad', '1.0', 'Política de Privacidad y Tratamiento de Datos Personales',
 'Tratamiento de datos personales conforme a la Ley 1581 de 2012 y el Decreto 1377 de 2013.',
 '# Política de Privacidad — YCZ 110 Colombia (v1.0)\n\n> [PENDIENTE DE VALIDACIÓN JURÍDICA]\n\nTratamos tus datos (nombre, teléfono, correo, dirección y pedidos) para procesar compras, coordinar envíos, atender PQR/garantías y cumplir obligaciones legales. Puedes ejercer tus derechos de conocer, actualizar, rectificar y suprimir datos en /legal/habeas-data.html.',
 true, true),
('autorizacion-datos', '1.0', 'Autorización para el Tratamiento de Datos Personales',
 'Autorización previa, expresa e informada conforme al artículo 9 de la Ley 1581 de 2012.',
 'Autorizo de manera previa, expresa e informada a YCZ 110 Colombia para recolectar, almacenar y usar mis datos personales con el fin de gestionar mi pedido, envío, facturación, garantías y atención posventa, conforme a la Política de Privacidad.',
 true, true),
('politica-de-cookies', '1.0', 'Política de Cookies',
 'Uso de cookies y almacenamiento local necesarios, analíticos y publicitarios.',
 '# Política de Cookies (v1.0)\n\nUtilizamos almacenamiento local esencial para conservar tu carrito de compras y preferencias. Las analíticas y publicitarias solo se activan si las autorizas expresamente.',
 true, true),
('cambios-y-devoluciones', '1.0', 'Política de Cambios y Devoluciones',
 'Condiciones y procedimiento para solicitar cambios o devoluciones de repuestos.',
 '# Política de Cambios y Devoluciones (v1.0)\n\n> [REVISAR PLAZOS Y EXCEPCIONES DE REPUESTOS ELÉCTRICOS CON ABOGADO]\n\nPara cambios voluntarios el repuesto debe estar sin instalar, en su empaque original y con soporte de compra. Para garantías legales aplica la Ley 1480 de 2011.',
 true, true),
('garantias', '1.0', 'Política de Garantías',
 'Cobertura, término y trámite de garantía legal conforme a los artículos 7 a 17 de la Ley 1480 de 2011.',
 '# Política de Garantías (v1.0)\n\n> [DEFINIR TÉRMINO EXACTO POR CATEGORÍA DE REPUESTO CON ABOGADO]\n\nTodo repuesto cuenta con garantía legal por defectos de fabricación o calidad. Puedes radicar tu solicitud en /pqr.html adjuntando tu número de pedido.',
 true, true),
('derecho-de-retracto', '1.0', 'Política de Derecho de Retracto',
 'Ejercicio del derecho de retracto en ventas a distancia (Art. 47, Ley 1480 de 2011).',
 '# Derecho de Retracto (v1.0)\n\nConforme al artículo 47 de la Ley 1480 de 2011, cuentas con cinco (5) días hábiles contados a partir de la entrega del bien para ejercer el derecho de retracto. El producto debe devolverse en las mismas condiciones en que se recibió y el reembolso se efectuará dentro de los 30 días calendario siguientes.',
 true, true),
('politica-de-promociones', '1.0', 'Política de Promociones y Cupones',
 'Vigencia, restricciones y reglas de uso de cupones promocionales.',
 '# Política de Promociones y Cupones (v1.0)\n\nLos cupones aplican únicamente durante su vigencia, hasta agotar existencias o límite de usos, y no son acumulables salvo indicación expresa.',
 true, true)
on conflict (slug, version) do nothing;
