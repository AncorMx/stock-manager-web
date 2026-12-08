-- Quitar unidades sin venderlas: errores de captura, mermas, regalos o uso personal.
-- Ejecutar completo en Supabase > SQL Editor, después de business.sql.
-- Solo añade estructura: no cambia tus datos. Se puede repetir.

begin;

-- 1. Historial de salidas sin venta. No es una venta: no suma ingresos.
--    "error" deshace la última entrada (su costo deja de contar);
--    los demás motivos consumen las unidades más antiguas y su costo se reporta como pérdida.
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
    create table if not exists public.stock_adjustments (
      id bigint generated always as identity primary key,
      product_id %1$s not null references public.products (id),
      location_id %2$s not null references public.locations (id),
      quantity integer not null check (quantity > 0),
      reason text not null check (reason in ('error', 'merma', 'regalo', 'uso', 'otro')),
      note text check (char_length(note) <= 200),
      created_at timestamptz not null default clock_timestamp(),
      created_by uuid default auth.uid()
    )$f$, v_product_type, v_location_type);
end $$;

create index if not exists stock_adjustments_created_idx on public.stock_adjustments (created_at, id);

alter table public.stock_adjustments enable row level security;
revoke all on public.stock_adjustments from public, anon, authenticated;
grant select, insert on public.stock_adjustments to authenticated;
drop policy if exists inventory_members_only on public.stock_adjustments;
create policy inventory_members_only on public.stock_adjustments for all to authenticated
  using ((select private.is_inventory_member())) with check ((select private.is_inventory_member()));

-- 2. Quitar unidades de una ubicación en una sola operación
create or replace function public.adjust_stock(
  p_product public.products.id%type,
  p_location public.locations.id%type,
  p_quantity integer,
  p_reason text,
  p_note text default null
) returns integer language plpgsql security invoker set search_path = '' as $$
declare
  v_inv public.inventory%rowtype;
begin
  if p_quantity is null or p_quantity <= 0 then raise exception 'La cantidad debe ser mayor que cero.'; end if;
  if p_reason is null or p_reason not in ('error', 'merma', 'regalo', 'uso', 'otro') then
    raise exception 'Elige un motivo.';
  end if;

  -- Bloquea el producto para que una venta simultánea no descuadre el stock
  perform 1 from public.products where id = p_product and archived_at is null for update;
  if not found then raise exception 'El producto no existe o está archivado.'; end if;

  select * into v_inv from public.inventory
  where product_id = p_product and location_id = p_location order by id limit 1;
  if coalesce(v_inv.quantity, 0) < p_quantity then
    raise exception 'Stock insuficiente: hay % disponibles.', coalesce(v_inv.quantity, 0);
  end if;

  update public.inventory set quantity = quantity - p_quantity where id = v_inv.id;

  insert into public.stock_adjustments (product_id, location_id, quantity, reason, note)
  values (p_product, p_location, p_quantity, p_reason, nullif(trim(p_note), ''));

  return v_inv.quantity - p_quantity;
end $$;

do $$
declare f regprocedure;
begin
  for f in select p.oid::regprocedure from pg_proc p join pg_namespace n on n.oid = p.pronamespace
    where n.nspname = 'public' and p.proname = 'adjust_stock'
  loop
    execute format('revoke all on function %s from public, anon', f);
    execute format('grant execute on function %s to authenticated', f);
  end loop;
end $$;

commit;

notify pgrst, 'reload schema';

select 'Listo: quitar sin vender instalado' as resultado;
