-- Marcas de producto. Ejecutar completo en Supabase > SQL Editor, después de finance.sql.
-- Crea las marcas a partir del campo "Marca / Notas" de tus productos actuales.
-- Guarda antes una copia de ese campo en private.brands_backup. Se puede repetir.

begin;

create table if not exists public.brands (
  id uuid primary key default gen_random_uuid(),
  name text not null check (length(trim(name)) between 1 and 60),
  created_at timestamptz not null default now()
);
create unique index if not exists brands_name_unique on public.brands (lower(trim(name)));

alter table public.brands enable row level security;
revoke all on public.brands from public, anon, authenticated;
grant select, insert, update, delete on public.brands to authenticated;
drop policy if exists inventory_members_only on public.brands;
create policy inventory_members_only on public.brands for all to authenticated
  using ((select private.is_inventory_member())) with check ((select private.is_inventory_member()));

alter table public.products
  add column if not exists brand_id uuid references public.brands (id) on delete set null;
create index if not exists products_brand_idx on public.products (brand_id);

-- Copia del campo original (solo la primera vez)
create table if not exists private.brands_backup as
select id::text as product_id, description, now() as saved_at from public.products;
alter table private.brands_backup enable row level security;
revoke all on private.brands_backup from public, anon, authenticated;

-- Marcas a partir del texto actual, sin duplicados por mayúsculas o espacios
insert into public.brands (name)
select distinct on (lower(trim(description))) trim(description)
from public.products
where brand_id is null and length(trim(coalesce(description, ''))) between 1 and 60
order by lower(trim(description)), trim(description)
on conflict do nothing;

update public.products p
set brand_id = b.id
from public.brands b
where p.brand_id is null and lower(trim(p.description)) = lower(trim(b.name));

-- Si el texto era solo la marca, deja de repetirse como nota
update public.products p
set description = ''
from public.brands b
where p.brand_id = b.id and lower(trim(p.description)) = lower(trim(b.name));

-- Crear producto con marca. El parámetro nuevo es opcional: la versión anterior de la app sigue funcionando.
drop function if exists public.create_product(text, text, text, numeric, numeric, uuid, integer);
drop function if exists public.create_product(text, text, text, numeric, numeric, bigint, integer);
drop function if exists public.create_product(text, text, text, numeric, numeric, text, integer);

create or replace function public.create_product(
  p_name text,
  p_description text,
  p_image_url text,
  p_unit_cost numeric,
  p_unit_price numeric,
  p_location public.locations.id%type,
  p_stock integer,
  p_brand uuid default null
) returns setof public.products language plpgsql security invoker set search_path = '' as $$
declare
  v_product public.products%rowtype;
begin
  if coalesce(trim(p_name), '') = '' then raise exception 'Indica el nombre del producto.'; end if;
  if p_unit_cost is null or p_unit_price is null or p_unit_cost < 0 or p_unit_price < 0
     or p_unit_cost = 'NaN' or p_unit_price = 'NaN' then
    raise exception 'Indica el costo y el precio de venta.';
  end if;
  if p_stock is null or p_stock < 0 then raise exception 'El stock inicial no es válido.'; end if;

  insert into public.products (name, description, image_url, unit_cost, unit_price, brand_id)
  values (trim(p_name), trim(coalesce(p_description, '')), p_image_url, p_unit_cost, p_unit_price, p_brand)
  returning * into v_product;

  if p_stock > 0 then
    perform public.register_movement(v_product.id, p_location, 'in', p_stock, p_unit_cost * p_stock);
  else
    insert into public.inventory (product_id, location_id, quantity) values (v_product.id, p_location, 0);
  end if;

  return next v_product;
end $$;

do $$
declare f regprocedure;
begin
  for f in select p.oid::regprocedure from pg_proc p join pg_namespace n on n.oid = p.pronamespace
    where n.nspname = 'public' and p.proname = 'create_product'
  loop
    execute format('revoke all on function %s from public, anon', f);
    execute format('grant execute on function %s to authenticated', f);
  end loop;
end $$;

commit;

notify pgrst, 'reload schema';

-- Revisa las marcas creadas. Si alguna era una nota y no una marca, bórrala en
-- Table Editor > brands: sus productos quedan sin marca y la nota original está en la copia.
select b.name as marca, count(p.id) as productos
from public.brands b left join public.products p on p.brand_id = b.id
group by b.name order by b.name;
