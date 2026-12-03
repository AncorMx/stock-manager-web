-- Códigos de barras y movimientos en lote (venta y recepción rápidas).
-- Ejecutar completo en Supabase > SQL Editor, después de brands.sql.
-- Solo añade estructura: no cambia tus datos. Se puede repetir.

begin;

alter table public.products
  add column if not exists barcode text check (barcode ~ '^[0-9A-Za-z\-\.]{4,64}$');

-- Un mismo código no puede pertenecer a dos productos activos
create unique index if not exists products_barcode_unique
  on public.products (barcode) where barcode is not null and archived_at is null;

-- Crear producto con código de barras opcional; los parámetros nuevos son opcionales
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
  p_barcode text default null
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
  if nullif(trim(p_barcode), '') is not null and exists (
    select 1 from public.products where barcode = trim(p_barcode) and archived_at is null
  ) then
    raise exception 'El código % ya pertenece a otro producto.', trim(p_barcode);
  end if;

  insert into public.products (name, description, image_url, unit_cost, unit_price, brand_id, barcode)
  values (trim(p_name), trim(coalesce(p_description, '')), p_image_url, p_unit_cost, p_unit_price, p_brand,
          nullif(trim(p_barcode), ''))
  returning * into v_product;

  if p_stock > 0 then
    perform public.register_movement(v_product.id, p_location, 'in', p_stock, p_unit_cost * p_stock);
  else
    insert into public.inventory (product_id, location_id, quantity) values (v_product.id, p_location, 0);
  end if;

  return next v_product;
end $$;

-- Varios productos en una sola operación: se registran todos o ninguno.
-- p_items: [{"product": id, "quantity": 2, "total": 500}, ...]
create or replace function public.register_movements(
  p_location public.locations.id%type,
  p_type text,
  p_items jsonb
) returns integer language plpgsql security invoker set search_path = '' as $$
declare
  v_item jsonb;
  v_product public.products.id%type;
  v_name text;
  v_count integer := 0;
begin
  if jsonb_typeof(p_items) is distinct from 'array' or jsonb_array_length(p_items) = 0 then
    raise exception 'No hay productos en la lista.';
  end if;
  if jsonb_array_length(p_items) > 200 then raise exception 'La lista es demasiado larga.'; end if;

  for v_item in select * from jsonb_array_elements(p_items) loop
    v_product := (v_item->>'product');
    select name into v_name from public.products where id = v_product;
    begin
      perform public.register_movement(
        v_product, p_location, p_type, (v_item->>'quantity')::integer, (v_item->>'total')::numeric);
    exception when raise_exception then
      raise exception '%: %', coalesce(v_name, 'Producto'), sqlerrm;
    end;
    v_count := v_count + 1;
  end loop;
  return v_count;
end $$;

do $$
declare f regprocedure;
begin
  for f in select p.oid::regprocedure from pg_proc p join pg_namespace n on n.oid = p.pronamespace
    where n.nspname = 'public' and p.proname in ('create_product', 'register_movements')
  loop
    execute format('revoke all on function %s from public, anon', f);
    execute format('grant execute on function %s to authenticated', f);
  end loop;
end $$;

commit;

notify pgrst, 'reload schema';

select 'Listo: códigos de barras instalados' as resultado;
