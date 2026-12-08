-- Tipos de producto (perfume, tecnología, otro) y categoría de perfume (dama, caballero, unisex).
-- Ejecutar completo en Supabase > SQL Editor, después de adjustments.sql.
-- Tus productos actuales quedan como "perfume". No borra datos. Se puede repetir.

begin;

-- 1. Tipo de producto: decide qué datos se piden (los ml y la categoría solo aplican a perfumes)
alter table public.products
  add column if not exists kind text not null default 'perfume',
  add column if not exists gender text;

alter table public.products drop constraint if exists products_kind_check;
alter table public.products add constraint products_kind_check
  check (kind in ('perfume', 'tecnologia', 'otro'));

alter table public.products drop constraint if exists products_gender_check;
alter table public.products add constraint products_gender_check
  check (gender is null or gender in ('dama', 'caballero', 'unisex'));

-- 2. Los mililitros pasan a ser opcionales: un producto de tecnología no los tiene
alter table public.products alter column size_ml drop not null;
alter table public.products alter column size_ml drop default;

-- Lo que no es perfume no lleva ml ni categoría
alter table public.products drop constraint if exists products_kind_fields_check;
alter table public.products add constraint products_kind_fields_check
  check (kind = 'perfume' or (size_ml is null and gender is null));

-- 3. Crear producto con tipo y categoría (los parámetros nuevos son opcionales)
do $$
declare f regprocedure;
begin
  for f in select p.oid::regprocedure from pg_proc p join pg_namespace n on n.oid = p.pronamespace
    where n.nspname = 'public' and p.proname = 'create_product'
  loop
    execute format('drop function %s', f);
  end loop;
end $$;

create function public.create_product(
  p_name text,
  p_description text,
  p_image_url text,
  p_unit_cost numeric,
  p_unit_price numeric,
  p_location public.locations.id%type,
  p_stock integer,
  p_brand uuid default null,
  p_barcode text default null,
  p_size_ml integer default 100,
  p_min_stock integer default null,
  p_kind text default 'perfume',
  p_gender text default null
) returns setof public.products language plpgsql security invoker set search_path = '' as $$
declare
  v_product public.products%rowtype;
  v_kind text := coalesce(p_kind, 'perfume');
begin
  if coalesce(trim(p_name), '') = '' then raise exception 'Indica el nombre del producto.'; end if;
  if v_kind not in ('perfume', 'tecnologia', 'otro') then raise exception 'El tipo de producto no es válido.'; end if;
  if p_gender is not null and p_gender not in ('dama', 'caballero', 'unisex') then
    raise exception 'La categoría no es válida.';
  end if;
  if p_unit_cost is null or p_unit_price is null or p_unit_cost < 0 or p_unit_price < 0
     or p_unit_cost = 'NaN' or p_unit_price = 'NaN' then
    raise exception 'Indica el costo y el precio de venta.';
  end if;
  if p_stock is null or p_stock < 0 then raise exception 'El stock inicial no es válido.'; end if;
  if p_size_ml is not null and (p_size_ml < 1 or p_size_ml > 5000) then
    raise exception 'La cantidad de ml no es válida.';
  end if;
  if p_min_stock is not null and (p_min_stock < 0 or p_min_stock > 9999) then
    raise exception 'El stock mínimo no es válido.';
  end if;
  if nullif(trim(p_barcode), '') is not null and exists (
    select 1 from public.products where barcode = trim(p_barcode) and archived_at is null
  ) then
    raise exception 'El código % ya pertenece a otro producto.', trim(p_barcode);
  end if;

  insert into public.products
    (name, description, image_url, unit_cost, unit_price, brand_id, barcode, size_ml, min_stock, kind, gender)
  values (trim(p_name), trim(coalesce(p_description, '')), p_image_url, p_unit_cost, p_unit_price, p_brand,
          nullif(trim(p_barcode), ''),
          case when v_kind = 'perfume' then coalesce(p_size_ml, 100) end,
          p_min_stock, v_kind,
          case when v_kind = 'perfume' then p_gender end)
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

select 'Listo: tipos de producto instalados' as resultado;
