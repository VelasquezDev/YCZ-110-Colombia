-- YCZ 110 Colombia | FASE 7 — Mejoras comerciales, reseñas verificadas, alertas de reposición y analítica
-- Migración ADITIVA e idempotente. Requiere Fases 1 y 2.

-- 1) EXTENSIÓN ADITIVA DE PRODUCTOS (marca, compatibilidad por año/versión, ficha técnica)
alter table public.products add column if not exists brand text not null default '';
alter table public.products add column if not exists compatible_years integer[] not null default '{}';
alter table public.products add column if not exists compatible_versions text[] not null default '{}';
alter table public.products add column if not exists technical_sheet jsonb not null default '{}'::jsonb;

-- 2) OPINIONES VERIFICADAS DE COMPRADORES -------------------------------------------------
create table if not exists public.product_reviews (
  id uuid primary key default gen_random_uuid(),
  product_id text not null references public.products(id) on delete cascade,
  order_number text,
  customer_name text not null,
  customer_email text not null,
  rating integer not null check (rating between 1 and 5),
  comment text not null,
  verified_purchase boolean not null default false,
  status text not null default 'pending' check (status in ('pending', 'approved', 'rejected')),
  created_at timestamptz not null default now()
);
create index if not exists product_reviews_prod_idx on public.product_reviews (product_id, status, created_at desc);

-- 3) ALERTAS DE REPOSICIÓN DE INVENTARIO --------------------------------------------------
create table if not exists public.restock_alerts (
  id uuid primary key default gen_random_uuid(),
  product_id text not null references public.products(id) on delete cascade,
  email text not null,
  notified_at timestamptz,
  created_at timestamptz not null default now(),
  unique (product_id, email)
);

-- 4) ANALÍTICA PROPIA (respeta consentimiento de cookies analíticas) ----------------------
create table if not exists public.analytics_events (
  id bigint generated always as identity primary key,
  created_at timestamptz not null default now(),
  event_type text not null check (event_type in ('page_view', 'product_view', 'search', 'add_to_cart', 'checkout_start')),
  product_id text,
  meta jsonb not null default '{}'::jsonb
);
create index if not exists analytics_events_created_idx on public.analytics_events (created_at desc, event_type);

-- 5) PUNTOS / BENEFICIOS PARA CLIENTES FRECUENTES -----------------------------------------
create table if not exists public.customer_loyalty_points (
  id bigint generated always as identity primary key,
  customer_email text not null,
  order_number text,
  points integer not null,
  reason text not null default 'compra',
  created_at timestamptz not null default now()
);
create index if not exists loyalty_email_idx on public.customer_loyalty_points (lower(customer_email));

-- 6) RLS ----------------------------------------------------------------------------------
alter table public.product_reviews enable row level security;
alter table public.restock_alerts enable row level security;
alter table public.analytics_events enable row level security;
alter table public.customer_loyalty_points enable row level security;

revoke all on table public.product_reviews, public.restock_alerts, public.analytics_events, public.customer_loyalty_points from anon, authenticated;
grant all on table public.product_reviews, public.restock_alerts, public.analytics_events, public.customer_loyalty_points to service_role;

grant select on table public.product_reviews to anon, authenticated;
grant update on table public.product_reviews to authenticated;
drop policy if exists "Public reads approved reviews" on public.product_reviews;
create policy "Public reads approved reviews" on public.product_reviews for select to anon, authenticated using (status = 'approved');
drop policy if exists "Moderators read all reviews" on public.product_reviews;
create policy "Moderators read all reviews" on public.product_reviews for select to authenticated using (public.has_permission('reviews.moderate'));
drop policy if exists "Moderators update reviews" on public.product_reviews;
create policy "Moderators update reviews" on public.product_reviews for update to authenticated
  using (public.has_permission('reviews.moderate')) with check (public.has_permission('reviews.moderate'));

-- 7) FUNCIONES RPC ------------------------------------------------------------------------
create or replace function public.submit_verified_review(
  p_product_id text, p_order_number text, p_email text, p_name text, p_rating integer, p_comment text
)
returns jsonb
language plpgsql
security definer
set search_path = pg_catalog, public
as $$
declare
  v_verified boolean := false;
  v_id uuid;
begin
  if p_rating < 1 or p_rating > 5 then raise exception 'La calificación debe estar entre 1 y 5.'; end if;
  if length(btrim(coalesce(p_comment, ''))) < 8 then raise exception 'Escribe una opinión de al menos 8 caracteres.'; end if;
  if coalesce(btrim(p_order_number), '') <> '' then
    select exists (
      select 1 from public.orders o join public.order_items oi on oi.order_id = o.id
      where o.order_number = upper(btrim(p_order_number))
        and lower(o.customer_email) = lower(btrim(p_email))
        and oi.product_id = p_product_id
        and o.status <> 'Cancelada'
    ) into v_verified;
  end if;
  if not v_verified then
    raise exception 'Solo compradores verificados de este repuesto pueden publicar una opinión. Verifica tu número de pedido y correo.';
  end if;
  insert into public.product_reviews (product_id, order_number, customer_name, customer_email, rating, comment, verified_purchase, status)
    values (p_product_id, upper(btrim(p_order_number)), left(btrim(p_name), 80), lower(btrim(p_email)), p_rating, left(btrim(p_comment), 1200), true, 'pending')
    returning id into v_id;
  return jsonb_build_object('id', v_id, 'verified_purchase', true, 'status', 'pending');
end;
$$;

create or replace function public.lookup_order_for_reorder(p_order_number text, p_email text)
returns jsonb
language plpgsql
stable
security definer
set search_path = pg_catalog, public
as $$
declare
  v_order public.orders%rowtype;
begin
  select * into v_order from public.orders
    where order_number = upper(btrim(p_order_number)) and lower(customer_email) = lower(btrim(p_email));
  if not found then return null; end if;
  return jsonb_build_object(
    'order_number', v_order.order_number, 'created_at', v_order.created_at, 'status', v_order.status, 'total', v_order.total,
    'items', coalesce((
      select jsonb_agg(jsonb_build_object('id', oi.product_id, 'name', oi.product_name, 'quantity', oi.quantity, 'available', coalesce(p.is_active, false)))
      from public.order_items oi left join public.products p on p.id = oi.product_id
      where oi.order_id = v_order.id
    ), '[]'::jsonb)
  );
end;
$$;

create or replace function public.admin_analytics_summary(p_days integer default 30)
returns jsonb
language plpgsql
stable
security definer
set search_path = pg_catalog, public
as $$
declare
  v_since timestamptz := now() - make_interval(days => least(greatest(coalesce(p_days, 30), 1), 365));
begin
  if not public.has_permission('dashboard.view') then raise exception 'FORBIDDEN'; end if;
  return jsonb_build_object(
    'by_type', coalesce((select jsonb_object_agg(event_type, n) from (select event_type, count(*) n from public.analytics_events where created_at >= v_since group by 1) s), '{}'::jsonb),
    'top_viewed', coalesce((select jsonb_agg(t) from (select product_id, count(*) views from public.analytics_events where event_type = 'product_view' and product_id is not null and created_at >= v_since group by 1 order by 2 desc limit 10) t), '[]'::jsonb)
  );
end;
$$;

revoke all on function public.submit_verified_review(text, text, text, text, integer, text),
  public.lookup_order_for_reorder(text, text),
  public.admin_analytics_summary(integer) from public, anon, authenticated;
grant execute on function public.submit_verified_review(text, text, text, text, integer, text),
  public.lookup_order_for_reorder(text, text) to service_role;
grant execute on function public.admin_analytics_summary(integer) to authenticated;
