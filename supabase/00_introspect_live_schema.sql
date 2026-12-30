-- YCZ 110 Colombia | Introspección de SOLO LECTURA del esquema real de Supabase.
-- Ejecuta en Supabase > SQL Editor > New query y copia el resultado (una sola celda JSON).
-- No modifica nada. Sirve para que las migraciones nuevas encajen con lo que YA existe
-- (tabla promotions, funciones create_order / validate_promotion, políticas RLS, etc.).
select jsonb_pretty(jsonb_build_object(
  'tables', (
    select jsonb_agg(jsonb_build_object(
      'table', c.table_name, 'column', c.column_name, 'type', c.data_type,
      'nullable', c.is_nullable, 'default', c.column_default
    ) order by c.table_name, c.ordinal_position)
    from information_schema.columns c where c.table_schema = 'public'
  ),
  'constraints', (
    select jsonb_agg(jsonb_build_object(
      'table', conrelid::regclass::text, 'name', conname, 'definition', pg_get_constraintdef(oid)
    )) from pg_constraint where connamespace = 'public'::regnamespace
  ),
  'indexes', (
    select jsonb_agg(indexdef) from pg_indexes where schemaname = 'public'
  ),
  'rls_enabled', (
    select jsonb_agg(jsonb_build_object('table', relname, 'rls', relrowsecurity))
    from pg_class where relnamespace = 'public'::regnamespace and relkind = 'r'
  ),
  'policies', (
    select jsonb_agg(jsonb_build_object(
      'table', tablename, 'name', policyname, 'cmd', cmd, 'roles', roles,
      'using', qual, 'check', with_check
    )) from pg_policies where schemaname = 'public'
  ),
  'functions', (
    select jsonb_agg(jsonb_build_object('name', proname, 'definition', pg_get_functiondef(oid)))
    from pg_proc where pronamespace = 'public'::regnamespace and prokind = 'f'
  ),
  'triggers', (
    select jsonb_agg(pg_get_triggerdef(oid)) from pg_trigger
    where not tgisinternal and tgrelid in (
      select oid from pg_class where relnamespace = 'public'::regnamespace)
  )
)) as live_schema;
