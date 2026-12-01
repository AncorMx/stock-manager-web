-- Precios, historial mensual, cancelaciones y correcciones de ventas.
-- Ejecutar completo en Supabase > SQL Editor, después de security.sql.
-- Solo añade estructura: no borra ni cambia tus datos. Se puede repetir.
-- Cada mes se calcula a partir de la fecha de las ventas, así que nada se pierde al cambiar de mes.

begin;

-- 1. Precios por unidad y archivado de productos (para conservar su historial)
alter table public.products
  add column if not exists unit_cost numeric check (unit_cost >= 0),
  add column if not exists unit_price numeric check (unit_price >= 0),
  add column if not exists archived_at timestamptz;

-- 2. Una venta cancelada no se borra: queda marcada y deja de contar
alter table public.transactions
  add column if not exists cancelled_at timestamptz,
  add column if not exists cancel_reason text;

create index if not exists transactions_date_idx on public.transactions (date, id);

-- 3. Registro de cambios: quién corrigió o canceló qué, con el valor anterior
create table if not exists public.transaction_audit (
  id bigint generated always as identity primary key,
  transaction_id text not null,
  changed_at timestamptz not null default now(),
  changed_by uuid,
  action text not null,
  old_data jsonb not null,
  new_data jsonb
);
alter table public.transaction_audit enable row level security;
revoke all on public.transaction_audit from public, anon, authenticated;
grant select on public.transaction_audit to authenticated;
drop policy if exists inventory_members_read on public.transaction_audit;
create policy inventory_members_read on public.transaction_audit for select to authenticated
  using ((select private.is_inventory_member()));

create or replace function private.log_transaction_change()
returns trigger language plpgsql security definer set search_path = '' as $$
begin
  insert into public.transaction_audit (transaction_id, changed_by, action, old_data, new_data)
  values (old.id::text, auth.uid(), tg_op, to_jsonb(old), case when tg_op = 'UPDATE' then to_jsonb(new) end);
  return null;
end $$;
revoke all on function private.log_transaction_change() from public, anon, authenticated;

drop trigger if exists transactions_audit on public.transactions;
create trigger transactions_audit after update or delete on public.transactions
  for each row execute function private.log_transaction_change();

-- 4. Operaciones. Cada una se completa entera o no hace nada.
--    Son "security invoker": se aplican las mismas políticas RLS que a la app.
create or replace function public.register_movement(
  p_product public.products.id%type,
  p_location public.locations.id%type,
  p_type text,
  p_quantity integer,
  p_total numeric
) returns integer language plpgsql security invoker set search_path = '' as $$
declare
  v_inv public.inventory%rowtype;
  v_new integer;
begin
  if p_type is null or p_type not in ('in', 'out') then raise exception 'Tipo de movimiento no válido.'; end if;
  if p_quantity is null or p_quantity <= 0 then raise exception 'La cantidad debe ser mayor que cero.'; end if;
  if p_total is null or p_total < 0 or p_total = 'NaN' then raise exception 'Indica un importe válido.'; end if;

  -- Bloquea el producto para que dos ventas simultáneas no descuadren el stock
  perform 1 from public.products where id = p_product and archived_at is null for update;
  if not found then raise exception 'El producto no existe o está archivado.'; end if;

  select * into v_inv from public.inventory
  where product_id = p_product and location_id = p_location order by id limit 1;

  v_new := coalesce(v_inv.quantity, 0) + case when p_type = 'in' then p_quantity else -p_quantity end;
  if v_new < 0 then
    raise exception 'Stock insuficiente: hay % disponibles.', coalesce(v_inv.quantity, 0);
  end if;

  if v_inv.id is null then
    insert into public.inventory (product_id, location_id, quantity) values (p_product, p_location, v_new);
  else
    update public.inventory set quantity = v_new where id = v_inv.id;
  end if;

  insert into public.transactions
    (product_id, location_id, transaction_type, quantity_changed, date, purchase_cost, sale_price)
  values (p_product, p_location, p_type, p_quantity, clock_timestamp(),
    case when p_type = 'in' then p_total end, case when p_type = 'out' then p_total end);

  return v_new;
end $$;

create or replace function public.create_product(
  p_name text,
  p_description text,
  p_image_url text,
  p_unit_cost numeric,
  p_unit_price numeric,
  p_location public.locations.id%type,
  p_stock integer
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

  insert into public.products (name, description, image_url, unit_cost, unit_price)
  values (trim(p_name), trim(coalesce(p_description, '')), p_image_url, p_unit_cost, p_unit_price)
  returning * into v_product;

  if p_stock > 0 then
    perform public.register_movement(v_product.id, p_location, 'in', p_stock, p_unit_cost * p_stock);
  else
    insert into public.inventory (product_id, location_id, quantity) values (v_product.id, p_location, 0);
  end if;

  return next v_product;
end $$;

create or replace function public.cancel_sale(p_sale public.transactions.id%type, p_reason text default null)
returns void language plpgsql security invoker set search_path = '' as $$
declare
  v_tx public.transactions%rowtype;
  v_inv public.inventory.id%type;
begin
  select * into v_tx from public.transactions where id = p_sale for update;
  if not found or v_tx.transaction_type <> 'out' then raise exception 'La venta no existe.'; end if;
  if v_tx.cancelled_at is not null then raise exception 'Esta venta ya estaba cancelada.'; end if;

  perform 1 from public.products where id = v_tx.product_id for update;

  update public.transactions
  set cancelled_at = now(), cancel_reason = nullif(trim(p_reason), '')
  where id = p_sale;

  -- Devuelve las unidades a la ubicación de la venta
  select id into v_inv from public.inventory
  where product_id = v_tx.product_id and location_id = v_tx.location_id order by id limit 1;
  if v_inv is null then
    insert into public.inventory (product_id, location_id, quantity)
    values (v_tx.product_id, v_tx.location_id, v_tx.quantity_changed);
  else
    update public.inventory set quantity = quantity + v_tx.quantity_changed where id = v_inv;
  end if;
end $$;

create or replace function public.correct_sale_price(p_sale public.transactions.id%type, p_total numeric)
returns void language plpgsql security invoker set search_path = '' as $$
begin
  if p_total is null or p_total < 0 or p_total = 'NaN' then raise exception 'Indica un importe válido.'; end if;
  update public.transactions set sale_price = p_total
  where id = p_sale and transaction_type = 'out' and cancelled_at is null;
  if not found then raise exception 'La venta no existe o está cancelada.'; end if;
end $$;

do $$
declare f regprocedure;
begin
  for f in select p.oid::regprocedure from pg_proc p join pg_namespace n on n.oid = p.pronamespace
    where n.nspname = 'public' and p.proname in ('register_movement', 'create_product', 'cancel_sale', 'correct_sale_price')
  loop
    execute format('revoke all on function %s from public, anon', f);
    execute format('grant execute on function %s to authenticated', f);
  end loop;
end $$;

commit;

notify pgrst, 'reload schema';

select 'Listo: estructura financiera instalada' as resultado;
