-- YCZ 110 Colombia | FASE 1 — Endurecimiento del checkout y pedidos
-- Migración ADITIVA e idempotente: no modifica create_order, products, orders ni promotions.
-- Ejecutar en Supabase > SQL Editor (después de supabase/schema.sql que ya tienes aplicado).
--
-- Qué agrega:
--   1) rate_limits + rate_limit_hit(): limitador de peticiones compartido entre instancias de Netlify.
--   2) error_log: registro centralizado de errores del servidor (Netlify/Supabase).
--   3) checkout_idempotency + checkout_create_order(): envoltorio idempotente que reutiliza la
--      función create_order EXISTENTE (con cupones). Si el cliente reintenta por un corte de red,
--      NO se crea una segunda orden ni se descuenta el stock dos veces.
--
-- REVISAR contra la versión real: checkout_create_order llama a
--   public.create_order(p_customer, p_items, p_delivery_method, p_order_notes, p_coupon_code)
-- que es la firma que usa hoy netlify/functions/create-order.mjs.

-- 1) LIMITADOR DE PETICIONES ------------------------------------------------------
create table if not exists public.rate_limits (
  key text not null,
  window_start timestamptz not null,
  hits integer not null default 0,
  primary key (key, window_start)
);
alter table public.rate_limits enable row level security;
revoke all on table public.rate_limits from anon, authenticated;
grant all on table public.rate_limits to service_role;

create or replace function public.rate_limit_hit(p_key text, p_max integer, p_window_seconds integer)
returns boolean
language plpgsql
security definer
set search_path = pg_catalog, public
as $$
declare
  v_window timestamptz;
  v_hits integer;
begin
  if p_key is null or p_max < 1 or p_window_seconds < 1 then
    raise exception 'Parámetros de límite inválidos';
  end if;
  v_window := to_timestamp(floor(extract(epoch from now()) / p_window_seconds) * p_window_seconds);
  insert into public.rate_limits as r (key, window_start, hits)
    values (left(p_key, 200), v_window, 1)
  on conflict (key, window_start) do update set hits = r.hits + 1
  returning hits into v_hits;
  -- Limpieza oportunista de ventanas viejas (1 % de las llamadas).
  if random() < 0.01 then
    delete from public.rate_limits where window_start < now() - interval '2 days';
  end if;
  return v_hits <= p_max;
end;
$$;
revoke all on function public.rate_limit_hit(text, integer, integer) from public, anon, authenticated;
grant execute on function public.rate_limit_hit(text, integer, integer) to service_role;

-- 2) REGISTRO DE ERRORES ----------------------------------------------------------
create table if not exists public.error_log (
  id bigint generated always as identity primary key,
  created_at timestamptz not null default now(),
  source text not null default 'netlify',
  level text not null default 'error' check (level in ('debug', 'info', 'warn', 'error', 'fatal')),
  message text not null,
  context jsonb not null default '{}'::jsonb
);
create index if not exists error_log_created_idx on public.error_log (created_at desc);
alter table public.error_log enable row level security;
revoke all on table public.error_log from anon, authenticated;
grant all on table public.error_log to service_role;

-- 3) CHECKOUT IDEMPOTENTE ---------------------------------------------------------
create table if not exists public.checkout_idempotency (
  idempotency_key uuid primary key,
  order_number text not null,
  response jsonb not null,
  created_at timestamptz not null default now()
);
alter table public.checkout_idempotency enable row level security;
revoke all on table public.checkout_idempotency from anon, authenticated;
grant all on table public.checkout_idempotency to service_role;

create or replace function public.checkout_create_order(
  p_customer jsonb,
  p_items jsonb,
  p_delivery_method text,
  p_order_notes text default '',
  p_coupon_code text default null,
  p_idempotency_key uuid default null
)
returns jsonb
language plpgsql
security definer
set search_path = pg_catalog, public
as $$
declare
  v_previous jsonb;
  v_order jsonb;
begin
  if p_idempotency_key is not null then
    -- Serializa reintentos con la misma clave: el segundo espera al primero.
    perform pg_advisory_xact_lock(hashtextextended('checkout:' || p_idempotency_key::text, 0));
    select response into v_previous from public.checkout_idempotency
      where idempotency_key = p_idempotency_key;
    if found then
      return v_previous || jsonb_build_object('idempotent_replay', true);
    end if;
  end if;

  perform set_config('app.movement_reason', 'venta', true);
  v_order := public.create_order(
    p_customer := p_customer,
    p_items := p_items,
    p_delivery_method := p_delivery_method,
    p_order_notes := p_order_notes,
    p_coupon_code := p_coupon_code
  );
  perform set_config('app.movement_reason', '', true);

  if p_idempotency_key is not null then
    insert into public.checkout_idempotency (idempotency_key, order_number, response)
      values (p_idempotency_key, v_order->>'order_number', v_order);
  end if;
  return v_order;
end;
$$;
revoke all on function public.checkout_create_order(jsonb, jsonb, text, text, text, uuid) from public, anon, authenticated;
grant execute on function public.checkout_create_order(jsonb, jsonb, text, text, text, uuid) to service_role;

-- 4) BITÁCORA DE NOTIFICACIONES ----------------------------------------------------
-- Cada correo/WhatsApp que el sistema intenta enviar deja rastro (y evita duplicados).
create table if not exists public.notification_log (
  id bigint generated always as identity primary key,
  created_at timestamptz not null default now(),
  channel text not null default 'email' check (channel in ('email', 'whatsapp', 'sms')),
  template text not null,
  recipient text not null,
  subject text not null default '',
  status text not null check (status in ('sent', 'failed', 'skipped', 'pending')),
  error text not null default '',
  order_number text,
  case_radicado text,
  context jsonb not null default '{}'::jsonb
);
create index if not exists notification_log_order_idx on public.notification_log (order_number, template);
create index if not exists notification_log_created_idx on public.notification_log (created_at desc);
alter table public.notification_log enable row level security;
revoke all on table public.notification_log from anon, authenticated;
grant all on table public.notification_log to service_role;
