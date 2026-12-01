-- REINICIO: borra todas las ventas y entradas, y deja el stock en 0.
-- Conserva productos, fotos, precios y ubicaciones.
-- Ejecutar UNA vez, después de finance.sql. Guarda antes una copia en el esquema
-- private. Si esa copia ya existe, se detiene para no sobrescribirla.

begin;

lock table public.transactions, public.inventory, public.transaction_audit in access exclusive mode;

create table private.reset_backup_transactions as select * from public.transactions;
create table private.reset_backup_inventory as select * from public.inventory;
create table private.reset_backup_audit as select * from public.transaction_audit;

alter table private.reset_backup_transactions enable row level security;
alter table private.reset_backup_inventory enable row level security;
alter table private.reset_backup_audit enable row level security;
revoke all on private.reset_backup_transactions, private.reset_backup_inventory, private.reset_backup_audit
  from public, anon, authenticated;

do $$
declare
  v_products bigint := (select count(*) from public.products);
  v_locations bigint := (select count(*) from public.locations);
begin
  if (select count(*) from private.reset_backup_transactions) <> (select count(*) from public.transactions)
     or (select count(*) from private.reset_backup_inventory) <> (select count(*) from public.inventory) then
    raise exception 'La copia no coincide: no se borra nada.';
  end if;

  delete from public.transactions where true;
  update public.inventory set quantity = 0 where true;
  delete from public.transaction_audit where true;

  if exists (select 1 from public.transactions) or exists (select 1 from public.inventory where quantity <> 0)
     or (select count(*) from public.products) <> v_products
     or (select count(*) from public.locations) <> v_locations then
    raise exception 'El resultado no es el esperado: no se aplica nada.';
  end if;
end $$;

commit;

select 'Movimientos' as dato, count(*) as total from public.transactions
union all select 'Unidades en stock', coalesce(sum(quantity), 0) from public.inventory
union all select 'Productos conservados', count(*) from public.products
union all select 'Ubicaciones conservadas', count(*) from public.locations
union all select 'Movimientos en la copia', count(*) from private.reset_backup_transactions;
