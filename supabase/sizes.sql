-- Contenido del perfume en mililitros (100 ml por defecto).
-- Ejecutar completo en Supabase > SQL Editor, después de barcodes.sql.
-- Los productos que ya existen quedan en 100 ml; luego puedes cambiarlos al editar.
-- Solo añade estructura. Se puede repetir.

begin;

alter table public.products
  add column if not exists size_ml smallint not null default 100
  check (size_ml between 1 and 5000);

-- Crear producto con mililitros; los parámetros nuevos son opcionales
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
  p_size_ml integer default 100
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
  if p_size_ml is not null and (p_size_ml < 1 or p_size_ml > 5000) then
    raise exception 'La cantidad de ml no es válida.';
  end if;
  if nullif(trim(p_barcode), '') is not null and exists (
    select 1 from public.products where barcode = trim(p_barcode) and archived_at is null
  ) then
    raise exception 'El código % ya pertenece a otro producto.', trim(p_barcode);
  end if;

  insert into public.products (name, description, image_url, unit_cost, unit_price, brand_id, barcode, size_ml)
  values (trim(p_name), trim(coalesce(p_description, '')), p_image_url, p_unit_cost, p_unit_price, p_brand,
          nullif(trim(p_barcode), ''), coalesce(p_size_ml, 100))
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

select 'Listo: mililitros instalados' as resultado;
