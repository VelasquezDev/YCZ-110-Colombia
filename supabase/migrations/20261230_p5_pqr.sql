-- YCZ 110 Colombia | FASE 5 — Atención al cliente, PQR y posventa
-- Migración ADITIVA e idempotente. Requiere Fases 1 y 2.

create sequence if not exists public.pqr_radicado_seq start 1;

create table if not exists public.pqr_cases (
  id uuid primary key default gen_random_uuid(),
  radicado text not null unique,
  type text not null check (type in ('contacto', 'peticion', 'queja', 'reclamo', 'garantia', 'retracto', 'devolucion', 'cancelacion')),
  status text not null default 'recibido' check (status in ('recibido', 'en_revision', 'esperando_cliente', 'resuelto', 'cerrado', 'rechazado')),
  priority text not null default 'media' check (priority in ('baja', 'media', 'alta', 'urgente')),
  order_number text,
  customer_name text not null,
  customer_email text not null,
  customer_phone text not null default '',
  subject text not null,
  description text not null,
  evidence_urls jsonb not null default '[]'::jsonb,
  assigned_to uuid references public.admin_profiles(user_id) on delete set null,
  due_date date not null,
  resolution text not null default '',
  resolved_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index if not exists pqr_cases_status_idx on public.pqr_cases (status, created_at desc);
create index if not exists pqr_cases_email_idx on public.pqr_cases (lower(customer_email));
create index if not exists pqr_cases_order_idx on public.pqr_cases (order_number);

drop trigger if exists pqr_cases_touch on public.pqr_cases;
create trigger pqr_cases_touch before update on public.pqr_cases for each row execute function public.touch_updated_at();
drop trigger if exists pqr_cases_audit on public.pqr_cases;
create trigger pqr_cases_audit after update on public.pqr_cases for each row execute function public.audit_row_change();

create table if not exists public.pqr_messages (
  id bigint generated always as identity primary key,
  case_id uuid not null references public.pqr_cases(id) on delete cascade,
  author_role text not null check (author_role in ('cliente', 'admin', 'sistema')),
  author_id uuid,
  author_name text not null default '',
  message text not null,
  is_public boolean not null default true,
  evidence_url text,
  created_at timestamptz not null default now()
);
create index if not exists pqr_messages_case_idx on public.pqr_messages (case_id, created_at);

-- RLS
alter table public.pqr_cases enable row level security;
alter table public.pqr_messages enable row level security;
revoke all on table public.pqr_cases, public.pqr_messages from anon, authenticated;
grant all on table public.pqr_cases, public.pqr_messages to service_role;

grant select on table public.pqr_cases, public.pqr_messages to authenticated;
drop policy if exists "Support reads pqr cases" on public.pqr_cases;
create policy "Support reads pqr cases" on public.pqr_cases for select to authenticated using (public.has_permission('pqr.read'));
drop policy if exists "Support reads pqr messages" on public.pqr_messages;
create policy "Support reads pqr messages" on public.pqr_messages for select to authenticated using (public.has_permission('pqr.read'));

-- Funciones públicas (vía service_role en pqr-api.mjs)
create or replace function public.create_pqr_case(
  p_type text, p_customer_name text, p_customer_email text, p_customer_phone text,
  p_subject text, p_description text, p_order_number text default null, p_evidence_urls jsonb default '[]'::jsonb
)
returns jsonb
language plpgsql
security definer
set search_path = pg_catalog, public
as $$
declare
  v_radicado text;
  v_case_id uuid;
  v_order text := nullif(upper(btrim(coalesce(p_order_number, ''))), '');
  v_email text := lower(btrim(coalesce(p_customer_email, '')));
  v_due date := (now() at time zone 'America/Bogota')::date + 21; -- 15 días hábiles aprox. (Ley 1480/1755)
  v_priority text := case when p_type in ('garantia', 'retracto', 'cancelacion') then 'alta' else 'media' end;
begin
  if p_type not in ('contacto', 'peticion', 'queja', 'reclamo', 'garantia', 'retracto', 'devolucion', 'cancelacion') then
    raise exception 'Tipo de solicitud inválido.';
  end if;
  if length(btrim(coalesce(p_customer_name, ''))) < 3 or length(btrim(coalesce(p_subject, ''))) < 4 or length(btrim(coalesce(p_description, ''))) < 10 then
    raise exception 'Completa nombre, asunto y descripción (mínimo 10 caracteres).';
  end if;
  if v_order is not null then
    if not exists (select 1 from public.orders where order_number = v_order and lower(customer_email) = v_email) then
      raise exception 'El pedido % no coincide con el correo electrónico suministrado.', v_order;
    end if;
  elsif p_type in ('garantia', 'retracto', 'devolucion', 'cancelacion') then
    raise exception 'Para solicitudes de %, debes indicar tu número de pedido.', p_type;
  end if;

  v_radicado := 'PQR-' || to_char(now() at time zone 'America/Bogota', 'YYYY') || '-' || lpad(nextval('public.pqr_radicado_seq')::text, 6, '0');
  insert into public.pqr_cases (
    radicado, type, priority, order_number, customer_name, customer_email, customer_phone,
    subject, description, evidence_urls, due_date
  ) values (
    v_radicado, p_type, v_priority, v_order, left(btrim(p_customer_name), 120), v_email,
    left(btrim(coalesce(p_customer_phone, '')), 20), left(btrim(p_subject), 160),
    left(btrim(p_description), 4000), coalesce(p_evidence_urls, '[]'::jsonb), v_due
  ) returning id into v_case_id;

  insert into public.pqr_messages (case_id, author_role, author_name, message, is_public)
    values (v_case_id, 'sistema', 'YCZ 110 Colombia', 'Solicitud radicada con número ' || v_radicado || '. Nuestro equipo la revisará a la brevedad.', true);

  return jsonb_build_object('radicado', v_radicado, 'status', 'recibido', 'due_date', v_due, 'order_number', v_order);
end;
$$;

create or replace function public.lookup_pqr_case(p_radicado text, p_email text)
returns jsonb
language plpgsql
stable
security definer
set search_path = pg_catalog, public
as $$
declare
  v_case public.pqr_cases%rowtype;
begin
  select * into v_case from public.pqr_cases
    where upper(radicado) = upper(btrim(p_radicado)) and lower(customer_email) = lower(btrim(p_email));
  if not found then return null; end if;
  return jsonb_build_object(
    'radicado', v_case.radicado, 'type', v_case.type, 'status', v_case.status,
    'order_number', v_case.order_number, 'subject', v_case.subject,
    'created_at', v_case.created_at, 'due_date', v_case.due_date, 'resolution', v_case.resolution,
    'messages', coalesce((
      select jsonb_agg(jsonb_build_object('created_at', m.created_at, 'author_role', m.author_role, 'author_name', m.author_name, 'message', m.message, 'evidence_url', m.evidence_url) order by m.created_at)
      from public.pqr_messages m where m.case_id = v_case.id and m.is_public = true
    ), '[]'::jsonb)
  );
end;
$$;

-- Funciones administrativas (authenticated con permisos pqr.read / pqr.manage)
create or replace function public.admin_pqr_detail(p_radicado text)
returns jsonb
language plpgsql
stable
security definer
set search_path = pg_catalog, public
as $$
declare
  v_case public.pqr_cases%rowtype;
begin
  if not public.has_permission('pqr.read') then raise exception 'FORBIDDEN'; end if;
  select * into v_case from public.pqr_cases where upper(radicado) = upper(btrim(p_radicado));
  if not found then raise exception 'No existe el radicado %', p_radicado; end if;
  return jsonb_build_object(
    'case', to_jsonb(v_case),
    'messages', coalesce((select jsonb_agg(to_jsonb(m) order by m.created_at) from public.pqr_messages m where m.case_id = v_case.id), '[]'::jsonb)
  );
end;
$$;

create or replace function public.admin_pqr_update(
  p_radicado text, p_status text default null, p_priority text default null,
  p_assigned_to uuid default null, p_resolution text default null
)
returns jsonb
language plpgsql
security definer
set search_path = pg_catalog, public
as $$
declare
  v_case public.pqr_cases%rowtype;
begin
  if not public.has_permission('pqr.manage') then raise exception 'FORBIDDEN'; end if;
  select * into v_case from public.pqr_cases where upper(radicado) = upper(btrim(p_radicado)) for update;
  if not found then raise exception 'No existe el radicado %', p_radicado; end if;
  update public.pqr_cases set
    status = coalesce(p_status, status),
    priority = coalesce(p_priority, priority),
    assigned_to = coalesce(p_assigned_to, assigned_to),
    resolution = coalesce(p_resolution, resolution),
    resolved_at = case when coalesce(p_status, status) in ('resuelto', 'cerrado') then coalesce(resolved_at, now()) else resolved_at end
  where id = v_case.id returning * into v_case;
  return to_jsonb(v_case);
end;
$$;

create or replace function public.admin_pqr_reply(
  p_radicado text, p_message text, p_is_public boolean default true, p_evidence_url text default null
)
returns jsonb
language plpgsql
security definer
set search_path = pg_catalog, public
as $$
declare
  v_case public.pqr_cases%rowtype;
  v_author text;
begin
  if not public.has_permission('pqr.manage') then raise exception 'FORBIDDEN'; end if;
  if length(btrim(coalesce(p_message, ''))) < 2 then raise exception 'Escribe una respuesta.'; end if;
  select * into v_case from public.pqr_cases where upper(radicado) = upper(btrim(p_radicado));
  if not found then raise exception 'No existe el radicado %', p_radicado; end if;
  select coalesce(nullif(full_name, ''), email) into v_author from public.admin_profiles where user_id = auth.uid();
  insert into public.pqr_messages (case_id, author_role, author_id, author_name, message, is_public, evidence_url)
    values (v_case.id, 'admin', auth.uid(), coalesce(v_author, 'Soporte YCZ 110'), left(btrim(p_message), 3000), coalesce(p_is_public, true), p_evidence_url);
  return jsonb_build_object('radicado', v_case.radicado, 'customer_email', v_case.customer_email, 'customer_name', v_case.customer_name, 'is_public', coalesce(p_is_public, true));
end;
$$;

revoke all on function public.create_pqr_case(text, text, text, text, text, text, text, jsonb),
  public.lookup_pqr_case(text, text),
  public.admin_pqr_detail(text),
  public.admin_pqr_update(text, text, text, uuid, text),
  public.admin_pqr_reply(text, text, boolean, text)
  from public, anon, authenticated;
grant execute on function public.create_pqr_case(text, text, text, text, text, text, text, jsonb),
  public.lookup_pqr_case(text, text) to service_role;
grant execute on function public.admin_pqr_detail(text),
  public.admin_pqr_update(text, text, text, uuid, text),
  public.admin_pqr_reply(text, text, boolean, text) to authenticated;
