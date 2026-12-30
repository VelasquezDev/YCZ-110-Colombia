"""Genera el SQL que simula, en la base de pruebas, lo que tu Supabase real ya tiene y schema.sql no:
la tabla promotions y create_order(..., p_coupon_code). Solo para pruebas locales."""
s = open('supabase/schema.sql', encoding='utf-8').read()
start = s.index('create or replace function public.create_order(')
end = s.index('-- 7) CANCELAR')
fn = s[start:end]
fn = fn.replace("p_order_notes text default ''\n)", "p_order_notes text default '',\n  p_coupon_code text default null\n)")
fn = fn.replace("revoke all on function public.create_order(jsonb, jsonb, text, text)", "revoke all on function public.create_order(jsonb, jsonb, text, text, text)")
fn = fn.replace("grant execute on function public.create_order(jsonb, jsonb, text, text)", "grant execute on function public.create_order(jsonb, jsonb, text, text, text)")
print("drop function if exists public.create_order(jsonb, jsonb, text, text);")
print("""create table if not exists public.promotions (
  id uuid primary key default gen_random_uuid(), code text unique not null, name text not null default '',
  type text not null default 'percentage', value integer not null default 0, is_active boolean not null default true,
  starts_at timestamptz, ends_at timestamptz, usage_limit integer, used_count integer not null default 0,
  created_at timestamptz not null default now(), updated_at timestamptz not null default now());
alter table public.promotions enable row level security;
revoke all on table public.promotions from anon, authenticated;
create or replace function public.validate_promotion(p_items jsonb, p_delivery_method text, p_coupon_code text)
returns jsonb language plpgsql security definer set search_path = pg_catalog, public as $v$
declare v_promo public.promotions%rowtype; v_subtotal integer := 0; v_item jsonb; v_price integer;
begin
  select * into v_promo from public.promotions where upper(code) = upper(p_coupon_code) and is_active;
  if not found then raise exception 'PROMOTION_INVALID|El cupón no existe o no está activo.'; end if;
  for v_item in select value from jsonb_array_elements(p_items) loop
    select price into v_price from public.products where id = v_item->>'id';
    v_subtotal := v_subtotal + coalesce(v_price,0) * (v_item->>'quantity')::int;
  end loop;
  return jsonb_build_object('code', v_promo.code, 'name', v_promo.name, 'type', v_promo.type,
    'discount_amount', case when v_promo.type = 'percentage' then v_subtotal * v_promo.value / 100 else 0 end,
    'shipping_discount', 0);
end $v$;
revoke all on function public.validate_promotion(jsonb, text, text) from public, anon, authenticated;
grant execute on function public.validate_promotion(jsonb, text, text) to service_role;
insert into public.promotions (code, name, type, value) values ('YCZ10', 'Diez por ciento', 'percentage', 10) on conflict do nothing;""")
print(fn)
