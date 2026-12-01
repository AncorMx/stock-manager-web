-- Seguridad del inventario. Ejecutar completo en Supabase > SQL Editor.
-- Es una sola transacción: si algo falla, no se aplica ningún cambio.
-- No borra ni modifica productos, inventario, ubicaciones ni transacciones.
--
-- Antes de ejecutar, cambia TU_CORREO por el correo con el que entras a la app.

begin;

select set_config('app.owner_email', 'TU_CORREO', true);

-- 1. Comprobaciones previas
do $$
begin
  if to_regclass('public.products') is null or to_regclass('public.inventory') is null
     or to_regclass('public.locations') is null or to_regclass('public.transactions') is null then
    raise exception 'Falta alguna de las cuatro tablas del inventario.';
  end if;
  if not exists (
    select 1 from auth.users
    where lower(email) = lower(current_setting('app.owner_email')) and email_confirmed_at is not null
  ) then
    raise exception 'No hay un usuario confirmado con el correo %.', current_setting('app.owner_email');
  end if;
end $$;

-- 2. Lista de personas autorizadas, en un esquema que la API no expone
create schema if not exists private;
revoke all on schema private from public, anon, authenticated;
grant usage on schema private to authenticated;

create table if not exists private.inventory_members (
  user_id uuid primary key references auth.users (id) on delete cascade
);
alter table private.inventory_members enable row level security;
revoke all on private.inventory_members from public, anon, authenticated;

insert into private.inventory_members (user_id)
select id from auth.users where lower(email) = lower(current_setting('app.owner_email'))
on conflict do nothing;

create or replace function private.is_inventory_member()
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select exists (select 1 from private.inventory_members m where m.user_id = auth.uid());
$$;
revoke all on function private.is_inventory_member() from public, anon;
grant execute on function private.is_inventory_member() to authenticated;

-- 3. Copia de las políticas anteriores de las cuatro tablas (solo la primera vez)
create table if not exists private.policy_backup as
select now() as saved_at, p.* from pg_policies p
where schemaname = 'public' and tablename in ('products', 'inventory', 'locations', 'transactions');
alter table private.policy_backup enable row level security;
revoke all on private.policy_backup from public, anon, authenticated;

-- 4. Sustituir esas políticas: solo las personas autorizadas tienen acceso
do $$
declare
  t text;
  p record;
begin
  foreach t in array array['products', 'inventory', 'locations', 'transactions'] loop
    for p in select policyname from pg_policies where schemaname = 'public' and tablename = t loop
      execute format('drop policy %I on public.%I', p.policyname, t);
    end loop;
    execute format('alter table public.%I enable row level security', t);
    execute format('revoke all on public.%I from public, anon, authenticated', t);
    execute format('grant select, insert, update, delete on public.%I to authenticated', t);
    execute format(
      'create policy inventory_members_only on public.%I for all to authenticated '
      'using ((select private.is_inventory_member())) with check ((select private.is_inventory_member()))', t);
  end loop;
end $$;

-- 5. Fotos: las políticas restrictivas se imponen a cualquier otra que exista.
--    El bucket sigue siendo público, así que las fotos se ven con su enlace directo.
drop policy if exists inventory_photos_block_anon on storage.objects;
drop policy if exists inventory_photos_restrict on storage.objects;
drop policy if exists inventory_photos_members on storage.objects;

create policy inventory_photos_block_anon on storage.objects as restrictive for all to anon
  using (bucket_id <> 'product-images') with check (bucket_id <> 'product-images');

create policy inventory_photos_restrict on storage.objects as restrictive for all to authenticated
  using (bucket_id <> 'product-images' or (select private.is_inventory_member()))
  with check (bucket_id <> 'product-images' or (select private.is_inventory_member()));

create policy inventory_photos_members on storage.objects for all to authenticated
  using (bucket_id = 'product-images' and (select private.is_inventory_member()))
  with check (bucket_id = 'product-images' and (select private.is_inventory_member()));

update storage.buckets
set file_size_limit = 20971520,
    allowed_mime_types = array['image/jpeg', 'image/png', 'image/webp', 'image/gif', 'image/heic', 'image/heif', 'image/avif']
where id = 'product-images';

-- 6. Autocomprobación: si algún caso falla, se deshace todo
do $$
declare
  t text;
  total bigint;
  visible bigint;
  owner_id uuid;
  blocked boolean;
begin
  select id into strict owner_id from auth.users where lower(email) = lower(current_setting('app.owner_email'));

  foreach t in array array['products', 'inventory', 'locations', 'transactions'] loop
    execute format('select count(*) from public.%I', t) into total;

    -- Sin sesión: acceso denegado
    blocked := false;
    begin
      perform set_config('role', 'anon', true);
      execute format('select count(*) from public.%I', t) into visible;
    exception when insufficient_privilege then
      blocked := true;
    end;
    perform set_config('role', 'none', true);
    if not blocked then raise exception 'FALLO: % sigue siendo legible sin sesión.', t; end if;

    -- Cuenta ajena: no ve ninguna fila
    perform set_config('request.jwt.claim.sub', '', true);
    perform set_config('request.jwt.claims', json_build_object('sub', gen_random_uuid(), 'role', 'authenticated')::text, true);
    perform set_config('role', 'authenticated', true);
    execute format('select count(*) from public.%I', t) into visible;
    perform set_config('role', 'none', true);
    if visible <> 0 then raise exception 'FALLO: una cuenta ajena ve filas de %.', t; end if;

    -- Cuenta autorizada: ve todas las filas
    perform set_config('request.jwt.claims', json_build_object('sub', owner_id, 'role', 'authenticated')::text, true);
    perform set_config('role', 'authenticated', true);
    execute format('select count(*) from public.%I', t) into visible;
    perform set_config('role', 'none', true);
    if visible <> total then raise exception 'FALLO: tu cuenta ve % de % filas en %.', visible, total, t; end if;
  end loop;

  -- Cuenta ajena: no puede escribir
  blocked := false;
  begin
    perform set_config('request.jwt.claims', json_build_object('sub', gen_random_uuid(), 'role', 'authenticated')::text, true);
    perform set_config('role', 'authenticated', true);
    insert into public.locations (name) values ('prueba de seguridad');
  exception when insufficient_privilege then
    blocked := true;
  end;
  perform set_config('role', 'none', true);
  if not blocked then raise exception 'FALLO: una cuenta ajena puede escribir.'; end if;
end $$;

commit;

-- 7. Resultado: quién tiene acceso y qué más conviene revisar
select 'Autorizado' as tipo, u.email::text as detalle
from private.inventory_members m join auth.users u on u.id = m.user_id
union all
select 'Cuenta registrada SIN acceso', u.email::text
from auth.users u where u.id not in (select user_id from private.inventory_members)
union all
select 'REVISAR: tabla sin RLS', c.relname::text
from pg_class c join pg_namespace n on n.oid = c.relnamespace
where n.nspname = 'public' and c.relkind in ('r', 'p') and not c.relrowsecurity
union all
select 'REVISAR: vista', c.relname::text
from pg_class c join pg_namespace n on n.oid = c.relnamespace
where n.nspname = 'public' and c.relkind in ('v', 'm')
union all
select 'REVISAR: función con privilegios', p.proname::text
from pg_proc p join pg_namespace n on n.oid = p.pronamespace
where n.nspname = 'public' and p.prosecdef;

-- Para autorizar a otra persona más adelante:
--   insert into private.inventory_members
--   select id from auth.users where email = 'persona@ejemplo.com' on conflict do nothing;
-- Para quitarle el acceso:
--   delete from private.inventory_members
--   where user_id = (select id from auth.users where email = 'persona@ejemplo.com');
