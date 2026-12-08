-- Control del negocio: stock mínimo (lista "por pedir") y traspasos entre ubicaciones.
-- Ejecutar completo en Supabase > SQL Editor, después de sizes.sql.
-- Solo añade estructura: no cambia tus datos. Se puede repetir.

begin;

-- 1. Stock mínimo por producto: si el total de todas las ubicaciones llega a este número, aparece "por pedir".
--    Vacío = sin aviso (solo se avisa cuando se agota).
alter table public.products
  add column if not exists min_stock smallint check (min_stock between 0 and 9999);

-- 2. Historial de traspasos. Un traspaso no es venta ni compra: no cambia costos ni ganancias.
do $$
declare
  v_product_type text;
  v_location_type text;
begin
  select format_type(atttypid, atttypmod) into v_product_type
  from pg_attribute where attrelid = 'public.products'::regclass and attname = 'id';
  select format_type(atttypid, atttypmod) into v_location_type
  from pg_attribute where attrelid = 'public.locations'::regclass and attname = 'id';

  execute format($f$
    create table if not exists public.stock_transfers (
      id bigint generated always as identity primary key,
      product_id %1$s not null references public.products (id),
      from_location %2$s not null references public.locations (id),
      to_location %2$s not null references public.locations (id),
      quantity integer not null check (quantity > 0),
      note text check (char_length(note) <= 200),
      created_at timestamptz not null default now(),
      created_by uuid default auth.uid(),
      check (from_location <> to_location)
    )$f$, v_product_type, v_location_type);
end $$;

create index if not exists stock_transfers_created_idx on public.stock_transfers (created_at desc);

alter table public.stock_transfers enable row level security;
revoke all on public.stock_transfers from public, anon, authenticated;
grant select, insert on public.stock_transfers to authenticated;
drop policy if exists inventory_members_only on public.stock_transfers;
create policy inventory_members_only on public.stock_transfers for all to authenticated
  using ((select private.is_inventory_member())) with check ((select private.is_inventory_member()));

-- 3. Traspasar unidades: se descuentan del origen y se suman al destino en una sola operación.
create or replace function public.transfer_stock(
  p_product public.products.id%type,
  p_from public.locations.id%type,
  p_to public.locations.id%type,
  p_quantity integer,
  p_note text default null
) returns integer language plpgsql security invoker set search_path = '' as $$
declare
  v_from public.inventory%rowtype;
  v_to public.inventory.id%type;
begin
  if p_quantity is null or p_quantity <= 0 then raise exception 'La cantidad debe ser mayor que cero.'; end if;
  if p_from is null or p_to is null or p_from = p_to then
    raise exception 'Elige dos ubicaciones distintas.';
  end if;
  if not exists (select 1 from public.locations where id = p_to) then
    raise exception 'La ubicación de destino no existe.';
  end if;

  -- Bloquea el producto para que una venta simultánea no descuadre el stock
  perform 1 from public.products where id = p_product and archived_at is null for update;
  if not found then raise exception 'El producto no existe o está archivado.'; end if;

  select * into v_from from public.inventory
  where product_id = p_product and location_id = p_from order by id limit 1;
  if coalesce(v_from.quantity, 0) < p_quantity then
    raise exception 'Stock insuficiente: hay % disponibles en el origen.', coalesce(v_from.quantity, 0);
  end if;

  update public.inventory set quantity = quantity - p_quantity where id = v_from.id;

  select id into v_to from public.inventory
  where product_id = p_product and location_id = p_to order by id limit 1;
  if v_to is null then
    insert into public.inventory (product_id, location_id, quantity) values (p_product, p_to, p_quantity);
  else
    update public.inventory set quantity = quantity + p_quantity where id = v_to;
  end if;

  insert into public.stock_transfers (product_id, from_location, to_location, quantity, note)
  values (p_product, p_from, p_to, p_quantity, nullif(trim(p_note), ''));

  return v_from.quantity - p_quantity;
end $$;

-- 4. Crear producto con stock mínimo opcional (los parámetros nuevos son opcionales)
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
  p_min_stock integer default null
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
  if p_min_stock is not null and (p_min_stock < 0 or p_min_stock > 9999) then
    raise exception 'El stock mínimo no es válido.';
  end if;
  if nullif(trim(p_barcode), '') is not null and exists (
    select 1 from public.products where barcode = trim(p_barcode) and archived_at is null
  ) then
    raise exception 'El código % ya pertenece a otro producto.', trim(p_barcode);
  end if;

  insert into public.products
    (name, description, image_url, unit_cost, unit_price, brand_id, barcode, size_ml, min_stock)
  values (trim(p_name), trim(coalesce(p_description, '')), p_image_url, p_unit_cost, p_unit_price, p_brand,
          nullif(trim(p_barcode), ''), coalesce(p_size_ml, 100), p_min_stock)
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
    where n.nspname = 'public' and p.proname in ('create_product', 'transfer_stock')
  loop
    execute format('revoke all on function %s from public, anon', f);
    execute format('grant execute on function %s to authenticated', f);
  end loop;
end $$;

commit;

notify pgrst, 'reload schema';

select 'Listo: control del negocio instalado' as resultado;
