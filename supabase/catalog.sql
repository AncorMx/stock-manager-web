-- Catálogo público con link fijo.
-- Ejecutar completo en Supabase > SQL Editor, después de types.sql.
-- Solo añade estructura: no cambia tus datos. Se puede repetir.
-- El catálogo queda APAGADO hasta que lo enciendas desde la app.

begin;

-- 1. Qué productos se muestran y cuáles dicen "Consultar precio"
alter table public.products
  add column if not exists in_catalog boolean not null default true,
  add column if not exists catalog_hide_price boolean not null default false;

-- 2. Ajustes del catálogo (una sola fila)
create table if not exists public.catalog_settings (
  id boolean primary key default true check (id),
  title text not null default 'Catálogo' check (char_length(trim(title)) between 1 and 60),
  whatsapp text check (whatsapp ~ '^[0-9]{10,15}$'),
  is_published boolean not null default false
);
insert into public.catalog_settings (id) values (true) on conflict do nothing;

alter table public.catalog_settings enable row level security;
revoke all on public.catalog_settings from public, anon, authenticated;
grant select, update on public.catalog_settings to authenticated;
drop policy if exists inventory_members_only on public.catalog_settings;
create policy inventory_members_only on public.catalog_settings for all to authenticated
  using ((select private.is_inventory_member())) with check ((select private.is_inventory_member()));

-- 3. Lo ÚNICO que se puede leer sin iniciar sesión. Las tablas siguen cerradas.
--    No incluye costos, cantidades, ubicaciones, notas ni códigos de barras.
create or replace function public.get_catalog()
returns jsonb language sql stable security definer set search_path = '' as $$
  select jsonb_build_object(
    'title', s.title,
    'whatsapp', s.whatsapp,
    'items', coalesce((
      select jsonb_agg(jsonb_build_object(
        'name', p.name,
        'brand', b.name,
        'kind', p.kind,
        'gender', p.gender,
        'size_ml', p.size_ml,
        'image_url', nullif(trim(p.image_url), ''),
        'price', case when p.catalog_hide_price or p.unit_price <= 0 then null else p.unit_price end
      ) order by lower(p.name), p.id)
      from public.products p
      left join public.brands b on b.id = p.brand_id
      where p.archived_at is null
        and p.in_catalog
        and (select coalesce(sum(i.quantity), 0) from public.inventory i where i.product_id = p.id) > 0
    ), '[]'::jsonb)
  )
  from public.catalog_settings s
  where s.is_published;
$$;
revoke all on function public.get_catalog() from public;
grant execute on function public.get_catalog() to anon, authenticated;

commit;

notify pgrst, 'reload schema';

select 'Listo: catálogo instalado (apagado)' as resultado;
