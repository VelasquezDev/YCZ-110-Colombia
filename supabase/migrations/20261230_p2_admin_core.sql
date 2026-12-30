-- YCZ 110 Colombia | FASE 2 — Panel administrativo: autenticación, roles, permisos, auditoría e inventario
-- Migración ADITIVA e idempotente. Requiere haber aplicado supabase/schema.sql y la migración de Fase 1.
-- No modifica create_order, cancel_order_and_restore_stock ni las columnas existentes de products/orders/customers.
--
-- Principios:
--   * El panel NUNCA habla directo con las tablas: llama a /.netlify/functions/admin-api, que valida la sesión
--     y el permiso y luego ejecuta la operación con el JWT del administrador. PostgreSQL vuelve a validar el
--     permiso mediante RLS / funciones SECURITY DEFINER (doble barrera).
--   * Los clientes (anon) siguen sin acceso a customers, orders y order_items.
--
-- PRIMER ADMINISTRADOR (una sola vez):
--   1. Supabase > Authentication > Users > Add user (correo + contraseña, "Auto Confirm User").
--   2. Supabase > SQL Editor:  select public.admin_bootstrap_owner('tu-correo@dominio.com');
--   3. Supabase > Authentication > Providers > Email: desactiva "Allow new users to sign up".

-- 1) PERMISOS Y ROLES ------------------------------------------------------------------
create table if not exists public.admin_permissions (
  permission text primary key,
  description text not null
);
insert into public.admin_permissions (permission, description) values
  ('dashboard.view',   'Ver indicadores del panel'),
  ('products.read',    'Consultar productos (incluidos los inactivos)'),
  ('products.write',   'Crear y editar productos, activar/desactivar'),
  ('products.delete',  'Eliminar productos sin ventas'),
  ('inventory.read',   'Consultar existencias y movimientos'),
  ('inventory.adjust', 'Ajustar existencias'),
  ('orders.read',      'Consultar pedidos y clientes del pedido'),
  ('orders.update',    'Cambiar estados de pedido y de pago'),
  ('customers.read',   'Consultar clientes e historial de compras'),
  ('promotions.read',  'Consultar cupones'),
  ('promotions.write', 'Crear, editar, pausar y eliminar cupones'),
  ('pqr.read',         'Consultar PQR y casos'),
  ('pqr.manage',       'Responder, asignar y cerrar PQR y casos'),
  ('shipping.manage',  'Gestionar tarifas, zonas, transportadoras y guías'),
  ('settings.read',    'Ver configuración de la tienda'),
  ('settings.write',   'Modificar configuración de la tienda'),
  ('legal.manage',     'Publicar versiones de documentos legales'),
  ('reviews.moderate', 'Moderar opiniones de compradores'),
  ('audit.read',       'Consultar la bitácora de auditoría y errores'),
  ('users.manage',     'Crear administradores y asignar permisos')
on conflict (permission) do update set description = excluded.description;

create table if not exists public.admin_role_permissions (
  role text not null check (role in ('owner', 'admin', 'operaciones', 'soporte', 'marketing', 'lectura')),
  permission text not null references public.admin_permissions(permission) on delete cascade,
  primary key (role, permission)
);
-- owner = todos (se resuelve en has_permission); el resto según esta matriz.
insert into public.admin_role_permissions (role, permission)
select 'admin', permission from public.admin_permissions where permission <> 'users.manage'
on conflict do nothing;
insert into public.admin_role_permissions (role, permission) values
  ('operaciones','dashboard.view'),('operaciones','products.read'),('operaciones','products.write'),
  ('operaciones','inventory.read'),('operaciones','inventory.adjust'),('operaciones','orders.read'),
  ('operaciones','orders.update'),('operaciones','customers.read'),('operaciones','shipping.manage'),
  ('soporte','dashboard.view'),('soporte','orders.read'),('soporte','customers.read'),
  ('soporte','pqr.read'),('soporte','pqr.manage'),('soporte','reviews.moderate'),
  ('marketing','dashboard.view'),('marketing','products.read'),('marketing','promotions.read'),
  ('marketing','promotions.write'),('marketing','reviews.moderate'),
  ('lectura','dashboard.view'),('lectura','products.read'),('lectura','inventory.read'),
  ('lectura','orders.read'),('lectura','customers.read'),('lectura','promotions.read'),('lectura','pqr.read')
on conflict do nothing;

create table if not exists public.admin_profiles (
  user_id uuid primary key references auth.users(id) on delete cascade,
  email text not null,
  full_name text not null default '',
  role text not null check (role in ('owner', 'admin', 'operaciones', 'soporte', 'marketing', 'lectura')),
  permissions text[] not null default '{}',          -- permisos adicionales por usuario
  is_active boolean not null default true,
  must_change_password boolean not null default false,
  require_mfa boolean not null default false,
  created_by uuid,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  last_login_at timestamptz
);
create index if not exists admin_profiles_email_idx on public.admin_profiles (lower(email));

drop trigger if exists admin_profiles_touch_updated_at on public.admin_profiles;
create trigger admin_profiles_touch_updated_at before update on public.admin_profiles
  for each row execute function public.touch_updated_at();

create or replace function public.has_permission(p_permission text)
returns boolean
language sql
stable
security definer
set search_path = pg_catalog, public
as $$
  select exists (
    select 1 from public.admin_profiles a
    where a.user_id = auth.uid() and a.is_active
      and (
        a.role = 'owner'
        or p_permission = any (a.permissions)
        or exists (select 1 from public.admin_role_permissions r
                   where r.role = a.role and r.permission = p_permission)
      )
  );
$$;

create or replace function public.is_admin()
returns boolean
language sql
stable
security definer
set search_path = pg_catalog, public
as $$
  select exists (select 1 from public.admin_profiles a where a.user_id = auth.uid() and a.is_active);
$$;

-- Perfil + permisos efectivos del administrador autenticado (null si no es administrador).
create or replace function public.admin_me()
returns jsonb
language plpgsql
stable
security definer
set search_path = pg_catalog, public
as $$
declare
  v_profile public.admin_profiles%rowtype;
  v_permissions text[];
begin
  select * into v_profile from public.admin_profiles where user_id = auth.uid() and is_active;
  if not found then return null; end if;
  if v_profile.role = 'owner' then
    select array_agg(permission order by permission) into v_permissions from public.admin_permissions;
  else
    select array_agg(distinct p order by p) into v_permissions from (
      select permission as p from public.admin_role_permissions where role = v_profile.role
      union select unnest(v_profile.permissions)
    ) s;
  end if;
  return jsonb_build_object(
    'user_id', v_profile.user_id, 'email', v_profile.email, 'full_name', v_profile.full_name,
    'role', v_profile.role, 'permissions', coalesce(v_permissions, '{}'),
    'must_change_password', v_profile.must_change_password, 'require_mfa', v_profile.require_mfa
  );
end;
$$;

-- 2) BITÁCORA DE AUDITORÍA (inmutable) ---------------------------------------------------
create table if not exists public.audit_log (
  id bigint generated always as identity primary key,
  created_at timestamptz not null default now(),
  actor_id uuid,
  actor_email text,
  action text not null,
  entity text not null,
  entity_id text,
  before jsonb,
  after jsonb,
  meta jsonb not null default '{}'::jsonb
);
create index if not exists audit_log_created_idx on public.audit_log (created_at desc);
create index if not exists audit_log_entity_idx on public.audit_log (entity, entity_id);
create index if not exists audit_log_actor_idx on public.audit_log (actor_id);

create or replace function public.audit_log_immutable()
returns trigger
language plpgsql
set search_path = pg_catalog
as $$
begin
  raise exception 'La bitácora de auditoría es inmutable (no se puede % filas).', lower(tg_op);
end;
$$;
drop trigger if exists audit_log_no_update on public.audit_log;
create trigger audit_log_no_update before update or delete on public.audit_log
  for each row execute function public.audit_log_immutable();

-- Registra cambios de filas. TG_ARGV[0] = columnas "ruidosas" que se ignoran cuando cambia el sistema
-- (p. ej. stock en cada venta, que ya queda en inventory_movements).
create or replace function public.audit_row_change()
returns trigger
language plpgsql
security definer
set search_path = pg_catalog, public
as $$
declare
  v_old jsonb; v_new jsonb; v_row jsonb;
  v_before jsonb := '{}'::jsonb; v_after jsonb := '{}'::jsonb;
  v_key text; v_actor uuid := auth.uid(); v_email text;
  v_ignore text[] := coalesce(string_to_array(tg_argv[0], ','), '{}');
begin
  if v_actor is not null then
    select email into v_email from public.admin_profiles where user_id = v_actor;
  end if;

  if tg_op = 'INSERT' then
    v_row := to_jsonb(new);
    insert into public.audit_log (actor_id, actor_email, action, entity, entity_id, after)
      values (v_actor, v_email, 'insert', tg_table_name, coalesce(v_row->>'id', v_row->>'key', v_row->>'user_id', v_row->>'code'), v_row);
    return new;
  elsif tg_op = 'DELETE' then
    v_row := to_jsonb(old);
    insert into public.audit_log (actor_id, actor_email, action, entity, entity_id, before)
      values (v_actor, v_email, 'delete', tg_table_name, coalesce(v_row->>'id', v_row->>'key', v_row->>'user_id', v_row->>'code'), v_row);
    return old;
  end if;

  v_old := to_jsonb(old); v_new := to_jsonb(new);
  for v_key in select jsonb_object_keys(v_new) loop
    continue when v_key = 'updated_at';
    if v_old -> v_key is distinct from v_new -> v_key then
      v_before := v_before || jsonb_build_object(v_key, v_old -> v_key);
      v_after := v_after || jsonb_build_object(v_key, v_new -> v_key);
    end if;
  end loop;
  if v_after = '{}'::jsonb then return new; end if;
  if v_actor is null and not exists (select 1 from jsonb_object_keys(v_after) k where k <> all (v_ignore)) then
    return new;
  end if;
  insert into public.audit_log (actor_id, actor_email, action, entity, entity_id, before, after)
    values (v_actor, v_email, 'update', tg_table_name, coalesce(v_new->>'id', v_new->>'key', v_new->>'user_id', v_new->>'code'), v_before, v_after);
  return new;
end;
$$;

-- Evento administrativo manual (inicio de sesión, exportaciones, creación de usuarios…).
create or replace function public.admin_log_event(p_action text, p_entity text, p_entity_id text default null, p_meta jsonb default '{}'::jsonb)
returns void
language plpgsql
security definer
set search_path = pg_catalog, public
as $$
begin
  if not public.is_admin() then raise exception 'FORBIDDEN'; end if;
  insert into public.audit_log (actor_id, actor_email, action, entity, entity_id, meta)
    select auth.uid(), a.email, left(p_action, 80), left(p_entity, 80), left(p_entity_id, 120), coalesce(p_meta, '{}'::jsonb)
    from public.admin_profiles a where a.user_id = auth.uid();
  if p_action = 'login' then
    update public.admin_profiles set last_login_at = now() where user_id = auth.uid();
  end if;
end;
$$;

-- 3) MOVIMIENTOS DE INVENTARIO ------------------------------------------------------------
create table if not exists public.inventory_movements (
  id bigint generated always as identity primary key,
  created_at timestamptz not null default now(),
  product_id text not null,
  delta integer not null,
  stock_before integer not null,
  stock_after integer not null,
  reason text not null check (reason in ('inicial', 'venta', 'cancelacion', 'reposicion', 'ajuste', 'merma', 'devolucion', 'correccion')),
  note text not null default '',
  created_by uuid
);
create index if not exists inventory_movements_product_idx on public.inventory_movements (product_id, created_at desc);
create index if not exists inventory_movements_created_idx on public.inventory_movements (created_at desc);

create or replace function public.log_stock_movement()
returns trigger
language plpgsql
security definer
set search_path = pg_catalog, public
as $$
declare
  v_delta integer;
  v_reason text;
begin
  if tg_op = 'INSERT' then
    if new.sale_type = 'stock' and coalesce(new.stock, 0) > 0 then
      insert into public.inventory_movements (product_id, delta, stock_before, stock_after, reason, note, created_by)
        values (new.id, new.stock, 0, new.stock, 'inicial', 'Alta del producto', auth.uid());
    end if;
    return new;
  end if;
  if new.stock is null or old.stock is null or new.stock = old.stock then return new; end if;
  v_delta := new.stock - old.stock;
  v_reason := nullif(current_setting('app.movement_reason', true), '');
  if v_reason is null then
    -- Sin actor administrativo: lo hizo el sistema (create_order descuenta; cancelación devuelve).
    v_reason := case when auth.uid() is not null then 'ajuste' when v_delta < 0 then 'venta' else 'cancelacion' end;
  end if;
  insert into public.inventory_movements (product_id, delta, stock_before, stock_after, reason, note, created_by)
    values (new.id, v_delta, old.stock, new.stock, v_reason, coalesce(nullif(current_setting('app.movement_note', true), ''), ''), auth.uid());
  return new;
end;
$$;

drop trigger if exists products_log_stock on public.products;
create trigger products_log_stock after insert or update of stock on public.products
  for each row execute function public.log_stock_movement();

drop trigger if exists products_audit on public.products;
create trigger products_audit after insert or update or delete on public.products
  for each row execute function public.audit_row_change('stock');   -- el stock del sistema va a inventory_movements

drop trigger if exists orders_audit on public.orders;
create trigger orders_audit after update on public.orders
  for each row execute function public.audit_row_change();

-- La tabla promotions ya existe en tu base real (no se redefine aquí).
do $$ begin
  if to_regclass('public.promotions') is not null then
    drop trigger if exists promotions_audit on public.promotions;
    create trigger promotions_audit after insert or update or delete on public.promotions
      for each row execute function public.audit_row_change('used_count,times_used,redemptions');
  end if;
end $$;

drop trigger if exists admin_profiles_audit on public.admin_profiles;
create trigger admin_profiles_audit after insert or update or delete on public.admin_profiles
  for each row execute function public.audit_row_change('last_login_at');

-- 4) HISTORIAL DE PEDIDOS -----------------------------------------------------------------
create table if not exists public.order_status_history (
  id bigint generated always as identity primary key,
  created_at timestamptz not null default now(),
  order_id uuid not null references public.orders(id) on delete cascade,
  order_number text not null,
  from_status text,
  to_status text not null,
  note text not null default '',
  changed_by uuid,
  changed_by_email text
);
create index if not exists order_status_history_order_idx on public.order_status_history (order_id, created_at);

create table if not exists public.order_cancellations (
  id bigint generated always as identity primary key,
  created_at timestamptz not null default now(),
  order_id uuid not null references public.orders(id) on delete cascade,
  order_number text not null,
  reason_code text not null default 'otro',
  reason_text text not null default '',
  requested_by text not null default 'tienda' check (requested_by in ('tienda', 'cliente', 'sistema')),
  cancelled_by uuid,
  stock_restored boolean not null default false
);
create index if not exists order_cancellations_order_idx on public.order_cancellations (order_id);

-- 5) AJUSTES DE LA TIENDA ------------------------------------------------------------------
create table if not exists public.store_settings (
  key text primary key,
  value jsonb not null,
  is_public boolean not null default false,
  description text not null default '',
  updated_by uuid,
  updated_at timestamptz not null default now()
);
drop trigger if exists store_settings_touch_updated_at on public.store_settings;
create trigger store_settings_touch_updated_at before update on public.store_settings
  for each row execute function public.touch_updated_at();
drop trigger if exists store_settings_audit on public.store_settings;
create trigger store_settings_audit after insert or update or delete on public.store_settings
  for each row execute function public.audit_row_change();

insert into public.store_settings (key, value, is_public, description) values
  ('store.profile', jsonb_build_object(
      'trade_name', 'YCZ 110 Colombia',
      'legal_name', '', 'nit', '', 'address', '', 'city', '', 'department', '',
      'phone', '', 'email', '', 'whatsapp', '', 'notification_address', '',
      'hours', ''),
   true, 'Datos del vendedor y de contacto (se muestran en los documentos legales y en el pie del sitio).'),
  ('inventory.low_stock_threshold', '3'::jsonb, false, 'Unidades a partir de las cuales un producto aparece en alertas de stock bajo.')
on conflict (key) do nothing;

-- 6) SEGURIDAD (RLS) PARA EL PANEL -------------------------------------------------------------
alter table public.admin_permissions enable row level security;
alter table public.admin_role_permissions enable row level security;
alter table public.admin_profiles enable row level security;
alter table public.audit_log enable row level security;
alter table public.inventory_movements enable row level security;
alter table public.order_status_history enable row level security;
alter table public.order_cancellations enable row level security;
alter table public.store_settings enable row level security;

revoke all on table public.admin_permissions, public.admin_role_permissions, public.admin_profiles,
  public.audit_log, public.inventory_movements, public.order_status_history,
  public.order_cancellations, public.store_settings from anon, authenticated;
grant all on table public.admin_permissions, public.admin_role_permissions, public.admin_profiles,
  public.audit_log, public.inventory_movements, public.order_status_history,
  public.order_cancellations, public.store_settings to service_role;

-- Lecturas para administradores autenticados (cada política exige su permiso).
grant select on table public.admin_permissions, public.admin_role_permissions to authenticated;
drop policy if exists "Admins read permission catalog" on public.admin_permissions;
create policy "Admins read permission catalog" on public.admin_permissions for select to authenticated using (public.is_admin());
drop policy if exists "Admins read role matrix" on public.admin_role_permissions;
create policy "Admins read role matrix" on public.admin_role_permissions for select to authenticated using (public.is_admin());

grant select on table public.admin_profiles to authenticated;
drop policy if exists "Admins read own profile or manage users" on public.admin_profiles;
create policy "Admins read own profile or manage users" on public.admin_profiles for select to authenticated
  using (user_id = auth.uid() or public.has_permission('users.manage'));

grant select on table public.audit_log to authenticated;
drop policy if exists "Auditors read audit log" on public.audit_log;
create policy "Auditors read audit log" on public.audit_log for select to authenticated using (public.has_permission('audit.read'));

grant select on table public.inventory_movements to authenticated;
drop policy if exists "Inventory staff read movements" on public.inventory_movements;
create policy "Inventory staff read movements" on public.inventory_movements for select to authenticated using (public.has_permission('inventory.read'));

grant select on table public.order_status_history, public.order_cancellations to authenticated;
drop policy if exists "Order staff read history" on public.order_status_history;
create policy "Order staff read history" on public.order_status_history for select to authenticated using (public.has_permission('orders.read'));
drop policy if exists "Order staff read cancellations" on public.order_cancellations;
create policy "Order staff read cancellations" on public.order_cancellations for select to authenticated using (public.has_permission('orders.read'));

grant select on table public.store_settings to anon, authenticated;
grant insert, update, delete on table public.store_settings to authenticated;
drop policy if exists "Public reads public settings" on public.store_settings;
create policy "Public reads public settings" on public.store_settings for select to anon, authenticated using (is_public = true);
drop policy if exists "Admins read all settings" on public.store_settings;
create policy "Admins read all settings" on public.store_settings for select to authenticated using (public.has_permission('settings.read'));
drop policy if exists "Admins write settings" on public.store_settings;
create policy "Admins write settings" on public.store_settings for insert to authenticated with check (public.has_permission('settings.write'));
drop policy if exists "Admins update settings" on public.store_settings;
create policy "Admins update settings" on public.store_settings for update to authenticated
  using (public.has_permission('settings.write')) with check (public.has_permission('settings.write'));
drop policy if exists "Admins delete settings" on public.store_settings;
create policy "Admins delete settings" on public.store_settings for delete to authenticated using (public.has_permission('settings.write'));

-- Tablas existentes: se AÑADEN políticas para administradores; el acceso público no cambia.
grant select on table public.orders, public.order_items, public.customers to authenticated;
drop policy if exists "Admins read orders" on public.orders;
create policy "Admins read orders" on public.orders for select to authenticated using (public.has_permission('orders.read'));
drop policy if exists "Admins read order items" on public.order_items;
create policy "Admins read order items" on public.order_items for select to authenticated using (public.has_permission('orders.read'));
drop policy if exists "Admins read customers" on public.customers;
create policy "Admins read customers" on public.customers for select to authenticated
  using (public.has_permission('customers.read') or public.has_permission('orders.read'));

grant select, insert, update, delete on table public.products to authenticated;
drop policy if exists "Admins read all products" on public.products;
create policy "Admins read all products" on public.products for select to authenticated using (public.has_permission('products.read'));
drop policy if exists "Admins insert products" on public.products;
create policy "Admins insert products" on public.products for insert to authenticated with check (public.has_permission('products.write'));
drop policy if exists "Admins update products" on public.products;
create policy "Admins update products" on public.products for update to authenticated
  using (public.has_permission('products.write')) with check (public.has_permission('products.write'));
drop policy if exists "Admins delete unsold products" on public.products;
create policy "Admins delete unsold products" on public.products for delete to authenticated
  using (public.has_permission('products.delete')
         and not exists (select 1 from public.order_items oi where oi.product_id = products.id));

do $$ begin
  if to_regclass('public.promotions') is not null then
    execute 'grant select, insert, update, delete on table public.promotions to authenticated';
    execute 'drop policy if exists "Admins read promotions" on public.promotions';
    execute 'create policy "Admins read promotions" on public.promotions for select to authenticated using (public.has_permission(''promotions.read'') or public.has_permission(''promotions.write''))';
    execute 'drop policy if exists "Admins insert promotions" on public.promotions';
    execute 'create policy "Admins insert promotions" on public.promotions for insert to authenticated with check (public.has_permission(''promotions.write''))';
    execute 'drop policy if exists "Admins update promotions" on public.promotions';
    execute 'create policy "Admins update promotions" on public.promotions for update to authenticated using (public.has_permission(''promotions.write'')) with check (public.has_permission(''promotions.write''))';
    execute 'drop policy if exists "Admins delete promotions" on public.promotions';
    execute 'create policy "Admins delete promotions" on public.promotions for delete to authenticated using (public.has_permission(''promotions.write''))';
  end if;
end $$;

grant select on table public.notification_log, public.error_log to authenticated;
drop policy if exists "Staff read notification log" on public.notification_log;
create policy "Staff read notification log" on public.notification_log for select to authenticated
  using (public.has_permission('orders.read') or public.has_permission('pqr.read'));
drop policy if exists "Auditors read error log" on public.error_log;
create policy "Auditors read error log" on public.error_log for select to authenticated using (public.has_permission('audit.read'));

-- 7) OPERACIONES ADMINISTRATIVAS (SECURITY DEFINER; cada una exige su permiso) ------------------
create or replace function public.admin_adjust_stock(
  p_product_id text, p_mode text, p_quantity integer, p_reason text, p_note text default ''
)
returns jsonb
language plpgsql
security definer
set search_path = pg_catalog, public
as $$
declare
  v_product public.products%rowtype;
  v_new integer;
begin
  if not public.has_permission('inventory.adjust') then raise exception 'FORBIDDEN'; end if;
  if p_mode not in ('delta', 'set') then raise exception 'Modo de ajuste inválido'; end if;
  if p_reason not in ('reposicion', 'ajuste', 'merma', 'devolucion', 'correccion') then raise exception 'Motivo de ajuste inválido'; end if;
  if p_quantity is null or abs(p_quantity) > 100000 then raise exception 'Cantidad inválida'; end if;
  select * into v_product from public.products where id = p_product_id for update;
  if not found then raise exception 'Producto no encontrado'; end if;
  if v_product.sale_type <> 'stock' then raise exception 'Este producto es bajo pedido y no maneja existencias'; end if;
  v_new := case p_mode when 'set' then p_quantity else v_product.stock + p_quantity end;
  if v_new < 0 then raise exception 'El ajuste dejaría el stock en negativo (%).', v_new; end if;
  perform set_config('app.movement_reason', p_reason, true);
  perform set_config('app.movement_note', left(coalesce(p_note, ''), 300), true);
  update public.products set stock = v_new where id = p_product_id;
  return jsonb_build_object('id', p_product_id, 'before', v_product.stock, 'after', v_new);
end;
$$;

create or replace function public.admin_set_order_status(
  p_order_number text, p_status text, p_note text default '', p_reason_code text default null
)
returns jsonb
language plpgsql
security definer
set search_path = pg_catalog, public
as $$
declare
  v_order public.orders%rowtype;
  v_line public.order_items%rowtype;
  v_pending constant text[] := array['Esperando pago', 'Pendiente de confirmar disponibilidad'];
  v_email text;
  v_restored boolean := false;
begin
  if not public.has_permission('orders.update') then raise exception 'FORBIDDEN'; end if;
  select * into v_order from public.orders where order_number = p_order_number for update;
  if not found then raise exception 'No existe el pedido %', p_order_number; end if;
  if v_order.status = p_status then raise exception 'El pedido ya está en estado %', p_status; end if;
  select email into v_email from public.admin_profiles where user_id = auth.uid();

  if not (
    (v_order.status = 'Pendiente de confirmar disponibilidad' and p_status in ('Esperando pago', 'En preparación', 'Cancelada'))
    or (v_order.status = 'Esperando pago' and p_status in ('En preparación', 'Cancelada'))
    or (v_order.status = 'En preparación' and p_status in ('Enviado', 'Cancelada'))
    or (v_order.status = 'Enviado' and p_status = 'Entregado')
  ) then
    raise exception 'Transición no permitida: % → %', v_order.status, p_status;
  end if;
  if p_status = 'En preparación' and v_order.payment_status <> 'Verificado' then
    raise exception 'Verifica el pago antes de pasar el pedido a preparación';
  end if;
  if p_status = 'Cancelada' and length(btrim(coalesce(p_note, ''))) < 5 then
    raise exception 'Indica el motivo de la cancelación (mínimo 5 caracteres)';
  end if;

  if p_status = 'Cancelada' then
    perform set_config('app.movement_reason', 'cancelacion', true);
    perform set_config('app.movement_note', 'Cancelación pedido ' || p_order_number, true);
    if v_order.status = any (v_pending) then
      -- Reutiliza la función real (también libera lo que ella gestione, p. ej. cupones).
      perform public.cancel_order_and_restore_stock(p_order_number);
    else
      for v_line in select * from public.order_items where order_id = v_order.id loop
        if v_line.sale_type = 'stock' and v_line.product_id is not null then
          update public.products set stock = stock + v_line.quantity where id = v_line.product_id and sale_type = 'stock';
        end if;
      end loop;
      update public.orders set status = 'Cancelada' where id = v_order.id;
    end if;
    v_restored := true;
    insert into public.order_cancellations (order_id, order_number, reason_code, reason_text, requested_by, cancelled_by, stock_restored)
      values (v_order.id, p_order_number, coalesce(nullif(p_reason_code, ''), 'otro'), left(p_note, 500), 'tienda', auth.uid(), true);
  else
    update public.orders set status = p_status where id = v_order.id;
  end if;

  insert into public.order_status_history (order_id, order_number, from_status, to_status, note, changed_by, changed_by_email)
    values (v_order.id, p_order_number, v_order.status, p_status, left(coalesce(p_note, ''), 500), auth.uid(), v_email);
  return jsonb_build_object('order_number', p_order_number, 'from', v_order.status, 'to', p_status, 'stock_restored', v_restored);
end;
$$;

create or replace function public.admin_set_payment_status(p_order_number text, p_payment_status text, p_note text default '')
returns jsonb
language plpgsql
security definer
set search_path = pg_catalog, public
as $$
declare
  v_order public.orders%rowtype;
  v_email text;
begin
  if not public.has_permission('orders.update') then raise exception 'FORBIDDEN'; end if;
  if p_payment_status not in ('Pendiente', 'Verificado', 'Rechazado', 'Reembolsado') then raise exception 'Estado de pago inválido'; end if;
  select * into v_order from public.orders where order_number = p_order_number for update;
  if not found then raise exception 'No existe el pedido %', p_order_number; end if;
  if v_order.payment_status = p_payment_status then raise exception 'El pago ya está %', p_payment_status; end if;
  if p_payment_status = 'Verificado' and v_order.status in ('Pendiente de confirmar disponibilidad', 'Cancelada') then
    raise exception 'No se puede verificar el pago de un pedido % ', lower(v_order.status);
  end if;
  select email into v_email from public.admin_profiles where user_id = auth.uid();
  update public.orders set payment_status = p_payment_status where id = v_order.id;
  insert into public.order_status_history (order_id, order_number, from_status, to_status, note, changed_by, changed_by_email)
    values (v_order.id, p_order_number, v_order.status, v_order.status,
            'Pago: ' || v_order.payment_status || ' → ' || p_payment_status || case when coalesce(p_note, '') = '' then '' else '. ' || left(p_note, 400) end,
            auth.uid(), v_email);
  return jsonb_build_object('order_number', p_order_number, 'payment_status', p_payment_status);
end;
$$;

create or replace function public.admin_list_orders(
  p_status text default null, p_payment_status text default null, p_search text default null,
  p_from date default null, p_to date default null, p_limit integer default 25, p_offset integer default 0
)
returns jsonb
language plpgsql
stable
security definer
set search_path = pg_catalog, public
as $$
declare
  v_search text := nullif(btrim(coalesce(p_search, '')), '');
  v_total integer; v_rows jsonb;
begin
  if not public.has_permission('orders.read') then raise exception 'FORBIDDEN'; end if;
  p_limit := least(greatest(coalesce(p_limit, 25), 1), 100); p_offset := greatest(coalesce(p_offset, 0), 0);
  with filtered as (
    select o.* from public.orders o
    where (p_status is null or o.status = p_status)
      and (p_payment_status is null or o.payment_status = p_payment_status)
      and (p_from is null or (o.created_at at time zone 'America/Bogota')::date >= p_from)
      and (p_to is null or (o.created_at at time zone 'America/Bogota')::date <= p_to)
      and (v_search is null or o.order_number ilike '%' || v_search || '%' or o.customer_name ilike '%' || v_search || '%'
           or o.customer_email ilike '%' || v_search || '%' or o.customer_phone like '%' || v_search || '%')
  )
  select (select count(*) from filtered),
         coalesce((select jsonb_agg(jsonb_build_object(
            'order_number', f.order_number, 'created_at', f.created_at, 'status', f.status,
            'payment_status', f.payment_status, 'customer_name', f.customer_name, 'customer_email', f.customer_email,
            'customer_phone', f.customer_phone, 'shipping_city', f.shipping_city, 'shipping_department', f.shipping_department,
            'delivery_method', f.delivery_method, 'total', f.total, 'requires_availability', f.requires_availability)
            order by f.created_at desc)
          from (select * from filtered order by created_at desc limit p_limit offset p_offset) f), '[]'::jsonb)
  into v_total, v_rows;
  return jsonb_build_object('total', v_total, 'rows', v_rows);
end;
$$;

create or replace function public.admin_order_detail(p_order_number text)
returns jsonb
language plpgsql
stable
security definer
set search_path = pg_catalog, public
as $$
declare
  v_order public.orders%rowtype;
begin
  if not public.has_permission('orders.read') then raise exception 'FORBIDDEN'; end if;
  select * into v_order from public.orders where order_number = p_order_number;
  if not found then raise exception 'No existe el pedido %', p_order_number; end if;
  return jsonb_build_object(
    'order', to_jsonb(v_order),
    'customer', (select to_jsonb(c) from public.customers c where c.id = v_order.customer_id),
    'items', coalesce((select jsonb_agg(to_jsonb(i) order by i.created_at) from public.order_items i where i.order_id = v_order.id), '[]'::jsonb),
    'history', coalesce((select jsonb_agg(to_jsonb(h) order by h.created_at) from public.order_status_history h where h.order_id = v_order.id), '[]'::jsonb),
    'cancellation', (select to_jsonb(x) from public.order_cancellations x where x.order_id = v_order.id order by x.id desc limit 1),
    'notifications', coalesce((select jsonb_agg(jsonb_build_object('created_at', n.created_at, 'template', n.template, 'status', n.status, 'channel', n.channel) order by n.created_at desc)
                               from public.notification_log n where n.order_number = v_order.order_number), '[]'::jsonb)
  );
end;
$$;

create or replace function public.admin_list_customers(p_search text default null, p_limit integer default 25, p_offset integer default 0)
returns jsonb
language plpgsql
stable
security definer
set search_path = pg_catalog, public
as $$
declare
  v_search text := nullif(btrim(coalesce(p_search, '')), '');
  v_total integer; v_rows jsonb;
begin
  if not (public.has_permission('customers.read')) then raise exception 'FORBIDDEN'; end if;
  p_limit := least(greatest(coalesce(p_limit, 25), 1), 100); p_offset := greatest(coalesce(p_offset, 0), 0);
  with stats as (
    select c.*, count(o.id) filter (where o.status <> 'Cancelada') as orders_count,
           coalesce(sum(o.total) filter (where o.status <> 'Cancelada'), 0) as total_spent,
           max(o.created_at) as last_order_at
    from public.customers c left join public.orders o on o.customer_id = c.id
    where v_search is null or c.first_name || ' ' || c.last_name ilike '%' || v_search || '%'
          or c.email ilike '%' || v_search || '%' or c.phone like '%' || v_search || '%'
    group by c.id
  )
  select (select count(*) from stats),
         coalesce((select jsonb_agg(jsonb_build_object(
            'id', s.id, 'name', s.first_name || ' ' || s.last_name, 'email', s.email, 'phone', s.phone,
            'city', s.city, 'department', s.department, 'orders_count', s.orders_count,
            'total_spent', s.total_spent, 'last_order_at', s.last_order_at, 'created_at', s.created_at)
            order by s.last_order_at desc nulls last)
          from (select * from stats order by last_order_at desc nulls last limit p_limit offset p_offset) s), '[]'::jsonb)
  into v_total, v_rows;
  return jsonb_build_object('total', v_total, 'rows', v_rows);
end;
$$;

create or replace function public.admin_customer_detail(p_customer_id uuid)
returns jsonb
language plpgsql
stable
security definer
set search_path = pg_catalog, public
as $$
begin
  if not public.has_permission('customers.read') then raise exception 'FORBIDDEN'; end if;
  return jsonb_build_object(
    'customer', (select to_jsonb(c) from public.customers c where c.id = p_customer_id),
    'orders', coalesce((select jsonb_agg(jsonb_build_object(
        'order_number', o.order_number, 'created_at', o.created_at, 'status', o.status,
        'payment_status', o.payment_status, 'total', o.total, 'delivery_method', o.delivery_method) order by o.created_at desc)
      from public.orders o where o.customer_id = p_customer_id), '[]'::jsonb)
  );
end;
$$;

create or replace function public.admin_dashboard(p_days integer default 30)
returns jsonb
language plpgsql
stable
security definer
set search_path = pg_catalog, public
as $$
declare
  v_days integer := least(greatest(coalesce(p_days, 30), 1), 365);
  v_today date := (now() at time zone 'America/Bogota')::date;
  v_from date;
  v_threshold integer := coalesce((select (value #>> '{}')::integer from public.store_settings where key = 'inventory.low_stock_threshold'), 3);
  v_kpis jsonb; v_by_status jsonb; v_daily jsonb; v_top jsonb; v_low jsonb;
begin
  if not public.has_permission('dashboard.view') then raise exception 'FORBIDDEN'; end if;
  v_from := v_today - (v_days - 1);

  select jsonb_build_object(
    'orders_period', count(*) filter (where d >= v_from and status <> 'Cancelada'),
    'sales_period', coalesce(sum(total) filter (where d >= v_from and status <> 'Cancelada'), 0),
    'revenue_verified_period', coalesce(sum(total) filter (where d >= v_from and status <> 'Cancelada' and payment_status = 'Verificado'), 0),
    'avg_ticket_period', coalesce(round(avg(total) filter (where d >= v_from and status <> 'Cancelada')), 0),
    'orders_pending', count(*) filter (where status in ('Esperando pago', 'Pendiente de confirmar disponibilidad')),
    'pending_amount', coalesce(sum(total) filter (where status in ('Esperando pago', 'Pendiente de confirmar disponibilidad')), 0),
    'orders_to_ship', count(*) filter (where status = 'En preparación'),
    'orders_shipped', count(*) filter (where status = 'Enviado'),
    'payments_to_verify', count(*) filter (where payment_status = 'Pendiente' and status <> 'Cancelada'),
    'cancelled_period', count(*) filter (where d >= v_from and status = 'Cancelada')
  ) into v_kpis
  from (select status, payment_status, total, (created_at at time zone 'America/Bogota')::date as d from public.orders) o;

  v_kpis := v_kpis || jsonb_build_object(
    'customers_total', (select count(*) from public.customers),
    'new_customers_period', (select count(*) from public.customers where (created_at at time zone 'America/Bogota')::date >= v_from));

  select coalesce(jsonb_object_agg(status, n), '{}'::jsonb) into v_by_status
    from (select status, count(*) n from public.orders group by status) s;

  select coalesce(jsonb_agg(jsonb_build_object('day', g.day, 'orders', coalesce(o.n, 0), 'sales', coalesce(o.s, 0), 'revenue', coalesce(o.r, 0)) order by g.day), '[]'::jsonb)
  into v_daily
  from generate_series(v_from, v_today, interval '1 day') as g(day)
  left join (
    select (created_at at time zone 'America/Bogota')::date as day, count(*) n, sum(total) s,
           sum(total) filter (where payment_status = 'Verificado') r
    from public.orders where status <> 'Cancelada' group by 1
  ) o on o.day = g.day::date;

  select coalesce(jsonb_agg(t order by t.units desc), '[]'::jsonb) into v_top from (
    select i.product_name as name, i.product_id, sum(i.quantity)::int as units, sum(i.line_total)::bigint as revenue
    from public.order_items i join public.orders o on o.id = i.order_id
    where o.status <> 'Cancelada' and (o.created_at at time zone 'America/Bogota')::date >= v_from
    group by i.product_name, i.product_id order by sum(i.quantity) desc limit 8) t;

  select coalesce(jsonb_agg(jsonb_build_object('id', p.id, 'name', p.name, 'stock', p.stock, 'reference', p.reference) order by p.stock, p.name), '[]'::jsonb)
  into v_low from public.products p
  where p.is_active and p.sale_type = 'stock' and p.stock <= v_threshold;

  return jsonb_build_object('period_days', v_days, 'from', v_from, 'to', v_today, 'low_stock_threshold', v_threshold,
    'kpis', v_kpis, 'by_status', v_by_status, 'daily', v_daily, 'top_products', v_top, 'low_stock', v_low);
end;
$$;

-- Primer propietario: solo se puede ejecutar desde el SQL Editor (rol postgres) y únicamente si aún no hay owners.
create or replace function public.admin_bootstrap_owner(p_email text)
returns text
language plpgsql
security definer
set search_path = pg_catalog, public
as $$
declare
  v_user auth.users%rowtype;
begin
  if exists (select 1 from public.admin_profiles where role = 'owner') then
    raise exception 'Ya existe un propietario. Usa el módulo Usuarios del panel para crear más administradores.';
  end if;
  select * into v_user from auth.users where lower(email) = lower(btrim(p_email));
  if not found then
    raise exception 'No existe un usuario de Authentication con el correo %. Créalo primero en Authentication > Users.', p_email;
  end if;
  insert into public.admin_profiles (user_id, email, full_name, role)
    values (v_user.id, lower(v_user.email), coalesce(v_user.raw_user_meta_data->>'full_name', ''), 'owner');
  return 'Propietario creado: ' || v_user.email;
end;
$$;

-- 8) PERMISOS DE EJECUCIÓN: ninguna función administrativa queda disponible para anon ---------------
revoke all on function public.has_permission(text), public.is_admin(), public.admin_me(),
  public.audit_row_change(), public.log_stock_movement(), public.audit_log_immutable(),
  public.admin_log_event(text, text, text, jsonb),
  public.admin_adjust_stock(text, text, integer, text, text),
  public.admin_set_order_status(text, text, text, text),
  public.admin_set_payment_status(text, text, text),
  public.admin_list_orders(text, text, text, date, date, integer, integer),
  public.admin_order_detail(text),
  public.admin_list_customers(text, integer, integer),
  public.admin_customer_detail(uuid),
  public.admin_dashboard(integer),
  public.admin_bootstrap_owner(text)
  from public, anon, authenticated, service_role;

-- RLS evalúa has_permission/is_admin con el rol del usuario: necesitan EXECUTE para authenticated.
grant execute on function public.has_permission(text), public.is_admin(), public.admin_me(),
  public.admin_log_event(text, text, text, jsonb),
  public.admin_adjust_stock(text, text, integer, text, text),
  public.admin_set_order_status(text, text, text, text),
  public.admin_set_payment_status(text, text, text),
  public.admin_list_orders(text, text, text, date, date, integer, integer),
  public.admin_order_detail(text),
  public.admin_list_customers(text, integer, integer),
  public.admin_customer_detail(uuid),
  public.admin_dashboard(integer)
  to authenticated;
-- service_role necesita has_permission porque el trigger de auditoría y algunos procesos la consultan.
grant execute on function public.has_permission(text), public.is_admin() to service_role;
