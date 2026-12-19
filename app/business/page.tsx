'use client';

import React, { useCallback, useEffect, useMemo, useState } from 'react';
import Link from 'next/link';
import BottomNav from '@/app/components/BottomNav';
import { createClient } from '@/utils/supabase/client';
import {
  adjustmentLabel,
  computeFifo,
  errorText,
  formatMoney,
  monthOf,
  summarize,
  loadAdjustments,
  loadMovements,
  type Adjustment,
  type Loss,
  type Movement,
} from '@/lib/finance';
import {
  idleProducts,
  inventoryValue,
  needsRestock,
  rankSales,
  totalsByProduct,
  type BizProduct,
  type StockRow,
} from '@/lib/business';
import { productSubtitle } from '@/lib/productKinds';

const supabase = createClient();

const cardClass = 'bg-zinc-900 border border-zinc-800 rounded-2xl p-4 sm:p-5 min-w-0';
const sectionClass = 'bg-zinc-900 border border-zinc-800 rounded-2xl mb-6 overflow-hidden';
const chipClass = (active: boolean) =>
  `px-3 py-1.5 rounded-full text-xs font-semibold border transition ${
    active ? 'bg-zinc-100 text-zinc-950 border-zinc-100' : 'bg-zinc-950 text-zinc-400 border-zinc-800 hover:text-zinc-200'
  }`;

interface Location {
  id: string;
  name: string;
}
interface Brand {
  id: string;
  name: string;
}
interface Transfer {
  id: number;
  product_id: string;
  from_location: string;
  to_location: string;
  quantity: number;
  note: string | null;
  created_at: string;
}

const PERIODS = [
  { id: 'month', label: 'Este mes' },
  { id: '3m', label: '3 meses' },
  { id: '12m', label: '12 meses' },
  { id: 'all', label: 'Todo' },
] as const;
type Period = (typeof PERIODS)[number]['id'];

const IDLE_DAYS = [30, 60, 90] as const;
const TOP_LIMIT = 10;

function periodStart(period: Period, today = new Date()): Date | null {
  if (period === 'all') return null;
  if (period === 'month') return new Date(today.getFullYear(), today.getMonth(), 1);
  const months = period === '3m' ? 3 : 12;
  return new Date(today.getFullYear(), today.getMonth() - months, today.getDate());
}

function formatDay(date: string | Date) {
  return new Intl.DateTimeFormat('es-MX', { day: '2-digit', month: 'short', year: 'numeric' }).format(new Date(date));
}

const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;

export default function BusinessPage() {
  const [locations, setLocations] = useState<Location[]>([]);
  const [products, setProducts] = useState<BizProduct[]>([]);
  const [brands, setBrands] = useState<Brand[]>([]);
  const [stock, setStock] = useState<StockRow[]>([]);
  const [movements, setMovements] = useState<Movement[]>([]);
  const [adjustments, setAdjustments] = useState<Adjustment[]>([]);
  const [transfers, setTransfers] = useState<Transfer[]>([]);
  const [transfersMissing, setTransfersMissing] = useState(false);
  const [isLoading, setIsLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const [period, setPeriod] = useState<Period>('month');
  const [groupBy, setGroupBy] = useState<'product' | 'brand'>('product');
  const [showAllTop, setShowAllTop] = useState(false);
  const [idleDays, setIdleDays] = useState<(typeof IDLE_DAYS)[number]>(60);

  const load = useCallback(async () => {
    try {
      setIsLoading(true);
      setError(null);
      const [locRes, prodRes, brandRes, invRes, moves, adjusts, trRes] = await Promise.all([
        supabase.from('locations').select('id, name').order('name'),
        supabase
          .from('products')
          .select('id, name, brand_id, size_ml, kind, gender, unit_cost, unit_price, min_stock, archived_at, created_at')
          .order('name'),
        supabase.from('brands').select('id, name').order('name'),
        supabase.from('inventory').select('product_id, location_id, quantity'),
        loadMovements(supabase),
        loadAdjustments(supabase),
        supabase
          .from('stock_transfers')
          .select('id, product_id, from_location, to_location, quantity, note, created_at')
          .order('created_at', { ascending: false })
          .limit(20),
      ]);
      for (const r of [locRes, prodRes, brandRes, invRes]) if (r.error) throw r.error;
      setLocations((locRes.data ?? []) as Location[]);
      setProducts((prodRes.data ?? []) as BizProduct[]);
      setBrands((brandRes.data ?? []) as Brand[]);
      setStock((invRes.data ?? []) as StockRow[]);
      setMovements(moves);
      setAdjustments(adjusts);
      // Sin la tabla de traspasos el resto del reporte sigue funcionando
      setTransfersMissing(!!trRes.error);
      setTransfers(trRes.error ? [] : ((trRes.data ?? []) as Transfer[]));
    } catch (err: unknown) {
      setError(errorText(err, 'No se pudo cargar el reporte.'));
    } finally {
      setIsLoading(false);
    }
  }, []);

  useEffect(() => {
    load();
  }, [load]);

  const productById = useMemo(() => new Map(products.map((p) => [String(p.id), p])), [products]);
  const brandName = useCallback((id?: string | null) => brands.find((b) => b.id === id)?.name, [brands]);
  const locationName = useCallback(
    (id: string) => locations.find((l) => String(l.id) === String(id))?.name ?? 'Ubicación',
    [locations]
  );
  const describe = (p: BizProduct) =>
    productSubtitle(p, brandName(p.brand_id));

  const { sales, losses, stockCost } = useMemo(() => computeFifo(movements, adjustments), [movements, adjustments]);
  // Unidades sin compra registrada se valoran al costo del catálogo
  const lossValue = useCallback(
    (l: Loss) => {
      const unitCost = Number(productById.get(String(l.product_id))?.unit_cost);
      return l.cost + (Number.isFinite(unitCost) ? l.unitsWithoutCost * unitCost : 0);
    },
    [productById]
  );
  const recentLosses = useMemo(() => [...losses].reverse().slice(0, 20), [losses]);
  const monthLoss = useMemo(() => {
    const start = periodStart('month');
    return losses.filter((l) => !start || new Date(l.created_at) >= start).reduce((acc, l) => acc + lossValue(l), 0);
  }, [losses, lossValue]);
  const month = useMemo(() => summarize(monthOf(new Date()), sales), [sales]);
  const totals = useMemo(() => totalsByProduct(stock), [stock]);
  const value = useMemo(() => inventoryValue(products, stock, stockCost), [products, stock, stockCost]);

  const restock = useMemo(
    () =>
      products
        .filter((p) => !p.archived_at)
        .map((p) => ({ product: p, total: totals.get(String(p.id)) ?? 0 }))
        .filter(({ product, total }) => needsRestock(product, total))
        .sort((a, b) => a.total - b.total || a.product.name.localeCompare(b.product.name, 'es')),
    [products, totals]
  );

  const ranking = useMemo(
    () =>
      rankSales(sales, periodStart(period), (s) => {
        const p = productById.get(String(s.product_id));
        if (groupBy === 'brand') {
          const name = brandName(p?.brand_id);
          return { key: p?.brand_id ?? 'none', label: name ?? 'Sin marca' };
        }
        return { key: String(s.product_id), label: p?.name ?? s.products?.name ?? 'Producto' };
      }),
    [sales, period, groupBy, productById, brandName]
  );
  const rankingTotals = useMemo(
    () => ranking.reduce((acc, r) => ({ units: acc.units + r.units, revenue: acc.revenue + r.revenue }), { units: 0, revenue: 0 }),
    [ranking]
  );

  const firstEntry = useMemo(() => {
    const map = new Map<string, Date>();
    for (const m of movements) {
      if (m.transaction_type !== 'in') continue;
      const d = new Date(m.date);
      const prev = map.get(String(m.product_id));
      if (!prev || d < prev) map.set(String(m.product_id), d);
    }
    return map;
  }, [movements]);
  const idle = useMemo(
    () => idleProducts(products, totals, sales, firstEntry, idleDays, new Date(), stockCost),
    [products, totals, sales, firstEntry, idleDays, stockCost]
  );
  const idleValue = idle.reduce((acc, r) => acc + (r.value ?? 0), 0);

  const shownRanking = showAllTop ? ranking : ranking.slice(0, TOP_LIMIT);
  const locationsWithStock = locations.filter((l) => value.byLocation.has(String(l.id)));

  return (
    <div className="min-h-screen bg-zinc-950 text-zinc-100 flex flex-col font-sans selection:bg-zinc-800 safe-page">
      <main className="w-full max-w-6xl mx-auto safe-main">
        <header className="mb-6 space-y-4">
          <div className="flex items-center justify-between gap-3">
            <h1 className="text-2xl sm:text-3xl font-extrabold tracking-tight">Negocio</h1>
            <button
              type="button"
              onClick={load}
              disabled={isLoading}
              className="py-2 px-3 rounded-xl text-xs font-semibold border bg-zinc-900 border-zinc-800 text-zinc-300 disabled:opacity-40"
            >
              {isLoading ? 'Cargando...' : 'Actualizar'}
            </button>
          </div>
          {error && (
            <p role="alert" className="p-3 bg-rose-500/10 border border-rose-500/20 rounded-xl text-sm text-rose-300">
              {error}
            </p>
          )}
        </header>

        {!error && (
          <>
            {/* Ganancia del mes; el detalle está en Finanzas */}
            <Link
              href="/finances"
              className="mb-6 flex items-center justify-between gap-3 p-4 sm:p-5 bg-zinc-900 border border-zinc-800 rounded-2xl hover:border-zinc-700 transition"
            >
              <span className="min-w-0">
                <span className="block text-xs text-zinc-400">Ganancia del mes</span>
                <span
                  className={`block mt-1 text-2xl font-bold break-words ${month.profit < 0 ? 'text-rose-400' : 'text-emerald-400'}`}
                >
                  {formatMoney(month.profit)}
                </span>
                <span className="block text-xs text-zinc-500 mt-0.5">
                  Vendido {formatMoney(month.revenue)} · Costo {formatMoney(month.cost)}
                  {month.incomplete > 0 ? ' (incompleto)' : ''}
                </span>
              </span>
              <span className="shrink-0 text-xs font-medium text-zinc-400">Finanzas ›</span>
            </Link>

            <Link
              href="/business/catalogo"
              className="mb-6 flex items-center justify-between gap-3 p-4 sm:p-5 bg-zinc-900 border border-zinc-800 rounded-2xl hover:border-zinc-700 transition"
            >
              <span className="min-w-0">
                <span className="block text-sm font-semibold">Catálogo para clientes</span>
                <span className="block text-xs text-zinc-500 mt-0.5">Precios, productos visibles y link para compartir</span>
              </span>
              <span className="shrink-0 text-xs font-medium text-zinc-400">Abrir ›</span>
            </Link>

            {/* Valor del inventario */}
            <h2 className="text-sm font-bold text-zinc-300 mb-3">Valor del inventario</h2>
            <section className="grid grid-cols-2 lg:grid-cols-4 gap-3 mb-3">
              <div className={cardClass}>
                <p className="text-xs text-zinc-400">Invertido</p>
                <p className="text-lg sm:text-2xl font-bold mt-1 break-words">{formatMoney(value.total.atCost)}</p>
                <p className="text-xs text-zinc-500 mt-1">
                  {plural(value.total.units, 'unidad', 'unidades')} · lo que pagaste
                </p>
              </div>
              <div className={cardClass}>
                <p className="text-xs text-zinc-400">Si vendes todo</p>
                <p className="text-lg sm:text-2xl font-bold mt-1 break-words">{formatMoney(value.total.atPrice)}</p>
                <p className="text-xs text-zinc-500 mt-1">A tu precio de venta</p>
              </div>
              <div className={`${cardClass} col-span-2 lg:col-span-2`}>
                <p className="text-xs text-zinc-400">Ganancia si vendes todo</p>
                <p
                  className={`text-lg sm:text-2xl font-bold mt-1 break-words ${
                    value.total.profit >= 0 ? 'text-emerald-400' : 'text-rose-400'
                  }`}
                >
                  {formatMoney(value.total.profit)}
                </p>
                <p className="text-xs text-zinc-500 mt-1">
                  Precio de venta menos lo que pagaste, solo de lo que tiene los dos
                </p>
              </div>
            </section>
            {(value.total.unitsWithoutCost > 0 || value.total.unitsWithoutPrice > 0) && (
              <p className="mb-3 p-3 rounded-xl border border-amber-500/20 bg-amber-500/10 text-xs text-amber-300">
                {value.total.unitsWithoutCost > 0 &&
                  `${plural(value.total.unitsWithoutCost, 'unidad no tiene', 'unidades no tienen')} costo. `}
                {value.total.unitsWithoutPrice > 0 &&
                  `${plural(value.total.unitsWithoutPrice, 'unidad no tiene', 'unidades no tienen')} precio. `}
                No se cuentan en estos totales: agrégalos al editar el producto.
              </p>
            )}
            {value.total.unitsCatalogCost > 0 && (
              <p className="mb-3 p-3 rounded-xl border border-zinc-800 bg-zinc-900 text-xs text-zinc-400">
                {plural(value.total.unitsCatalogCost, 'unidad no tiene', 'unidades no tienen')} una entrada con costo
                registrada; para esas se usa el costo de la ficha del producto.
              </p>
            )}
            {locationsWithStock.length > 1 && (
              <section className={sectionClass}>
                <ul className="divide-y divide-zinc-800/70">
                  {locationsWithStock.map((l) => {
                    const v = value.byLocation.get(String(l.id))!;
                    return (
                      <li key={l.id} className="p-4 flex justify-between gap-3">
                        <span className="min-w-0">
                          <span className="block text-sm font-semibold break-words">{l.name}</span>
                          <span className="block text-xs text-zinc-500 mt-0.5">{plural(v.units, 'unidad', 'unidades')}</span>
                        </span>
                        <span className="text-right shrink-0">
                          <span className="block text-sm font-semibold">{formatMoney(v.atCost)}</span>
                          <span className="block text-xs text-zinc-500 mt-0.5">a precio {formatMoney(v.atPrice)}</span>
                        </span>
                      </li>
                    );
                  })}
                </ul>
              </section>
            )}
            {locationsWithStock.length <= 1 && <div className="mb-6" />}

            {/* Por pedir */}
            <section className={sectionClass} aria-labelledby="restock-title">
              <div className="p-4 border-b border-zinc-800">
                <h2 id="restock-title" className="font-bold">
                  Por pedir {restock.length > 0 && <span className="text-amber-400">({restock.length})</span>}
                </h2>
                <p className="text-xs text-zinc-500 mt-0.5">
                  Agotados o en su stock mínimo, sumando todas las ubicaciones. El mínimo se pone al editar cada perfume.
                </p>
              </div>
              {restock.length === 0 ? (
                <p className="p-8 text-center text-sm text-zinc-500">
                  {isLoading ? 'Cargando...' : 'Todo en orden: nada está por debajo de su mínimo.'}
                </p>
              ) : (
                <ul className="divide-y divide-zinc-800/70">
                  {restock.map(({ product, total }) => (
                    <li key={product.id} className="p-4 flex justify-between gap-3">
                      <span className="min-w-0">
                        <span className="block text-sm font-semibold break-words">{product.name}</span>
                        <span className="block text-xs text-zinc-500 mt-0.5">{describe(product)}</span>
                      </span>
                      <span className="text-right shrink-0">
                        <span className={`block text-sm font-bold ${total <= 0 ? 'text-rose-400' : 'text-amber-400'}`}>
                          {total <= 0 ? 'Agotado' : `Quedan ${total}`}
                        </span>
                        <span className="block text-xs text-zinc-500 mt-0.5">
                          {product.min_stock !== null && product.min_stock !== undefined
                            ? `Mínimo ${product.min_stock}`
                            : 'Sin mínimo'}
                        </span>
                      </span>
                    </li>
                  ))}
                </ul>
              )}
            </section>

            {/* Lo que más se vende */}
            <section className={sectionClass} aria-labelledby="top-title">
              <div className="p-4 border-b border-zinc-800 space-y-3">
                <h2 id="top-title" className="font-bold">
                  Lo que más se vende
                </h2>
                <div className="flex flex-wrap gap-2" role="group" aria-label="Periodo">
                  {PERIODS.map((p) => (
                    <button
                      key={p.id}
                      type="button"
                      aria-pressed={period === p.id}
                      onClick={() => setPeriod(p.id)}
                      className={chipClass(period === p.id)}
                    >
                      {p.label}
                    </button>
                  ))}
                </div>
                <div className="flex gap-2" role="group" aria-label="Agrupar por">
                  {(
                    [
                      ['product', 'Por perfume'],
                      ['brand', 'Por marca'],
                    ] as const
                  ).map(([id, label]) => (
                    <button
                      key={id}
                      type="button"
                      aria-pressed={groupBy === id}
                      onClick={() => setGroupBy(id)}
                      className={chipClass(groupBy === id)}
                    >
                      {label}
                    </button>
                  ))}
                </div>
              </div>
              {ranking.length === 0 ? (
                <p className="p-8 text-center text-sm text-zinc-500">
                  {isLoading ? 'Cargando...' : 'No hay ventas en este periodo.'}
                </p>
              ) : (
                <>
                  <ol className="divide-y divide-zinc-800/70">
                    {shownRanking.map((r, i) => {
                      const margin = r.revenue > 0 ? (r.profit / r.revenue) * 100 : 0;
                      const share = rankingTotals.units > 0 ? (r.units / rankingTotals.units) * 100 : 0;
                      return (
                        <li key={r.key} className="p-4">
                          <div className="flex justify-between gap-3">
                            <span className="min-w-0 flex gap-3">
                              <span className="text-xs font-bold text-zinc-500 w-5 shrink-0 pt-0.5">{i + 1}</span>
                              <span className="min-w-0">
                                <span className="block text-sm font-semibold break-words">{r.label}</span>
                                <span className="block text-xs text-zinc-500 mt-0.5">
                                  {plural(r.units, 'unidad', 'unidades')} · {formatMoney(r.revenue)}
                                </span>
                              </span>
                            </span>
                            <span className="text-right shrink-0">
                              <span className={`block text-sm font-semibold ${r.profit >= 0 ? 'text-emerald-400' : 'text-rose-400'}`}>
                                {formatMoney(r.profit)}
                              </span>
                              <span className="block text-xs text-zinc-500 mt-0.5">
                                Margen {margin.toFixed(0)}%{r.incomplete ? '*' : ''}
                              </span>
                            </span>
                          </div>
                          <div className="mt-2 ml-8 h-1.5 rounded-full bg-zinc-800 overflow-hidden" aria-hidden="true">
                            <div className="h-full bg-emerald-500/70 rounded-full" style={{ width: `${Math.max(share, 2)}%` }} />
                          </div>
                        </li>
                      );
                    })}
                  </ol>
                  <div className="p-4 border-t border-zinc-800 flex items-center justify-between gap-3">
                    <p className="text-xs text-zinc-500">
                      {ranking.some((r) => r.incomplete) ? '* Costo incompleto en alguna venta. ' : ''}
                      Total: {plural(rankingTotals.units, 'unidad', 'unidades')}
                    </p>
                    {ranking.length > TOP_LIMIT && (
                      <button
                        type="button"
                        onClick={() => setShowAllTop((v) => !v)}
                        className="text-xs font-semibold text-zinc-300 shrink-0"
                      >
                        {showAllTop ? 'Ver menos' : `Ver todos (${ranking.length})`}
                      </button>
                    )}
                  </div>
                </>
              )}
            </section>

            {/* Sin movimiento */}
            <section className={sectionClass} aria-labelledby="idle-title">
              <div className="p-4 border-b border-zinc-800 space-y-3">
                <div>
                  <h2 id="idle-title" className="font-bold">
                    Sin venderse
                  </h2>
                  <p className="text-xs text-zinc-500 mt-0.5">
                    Perfumes con stock que no se venden desde hace tiempo: dinero parado
                    {idle.length > 0 ? ` de ${formatMoney(idleValue)} a costo.` : '.'}
                  </p>
                </div>
                <div className="flex gap-2" role="group" aria-label="Días sin venta">
                  {IDLE_DAYS.map((d) => (
                    <button
                      key={d}
                      type="button"
                      aria-pressed={idleDays === d}
                      onClick={() => setIdleDays(d)}
                      className={chipClass(idleDays === d)}
                    >
                      +{d} días
                    </button>
                  ))}
                </div>
              </div>
              {idle.length === 0 ? (
                <p className="p-8 text-center text-sm text-zinc-500">
                  {isLoading ? 'Cargando...' : `Todo lo que tienes se ha vendido en los últimos ${idleDays} días.`}
                </p>
              ) : (
                <ul className="divide-y divide-zinc-800/70">
                  {idle.map((r) => (
                    <li key={r.product.id} className="p-4 flex justify-between gap-3">
                      <span className="min-w-0">
                        <span className="block text-sm font-semibold break-words">{r.product.name}</span>
                        <span className="block text-xs text-zinc-500 mt-0.5">
                          {r.lastSale
                            ? `Última venta hace ${r.days} días`
                            : `Sin ventas desde que llegó (${r.days} días)`}
                        </span>
                      </span>
                      <span className="text-right shrink-0">
                        <span className="block text-sm font-semibold">
                          {r.value === null ? 'Sin costo' : formatMoney(r.value)}
                        </span>
                        <span className="block text-xs text-zinc-500 mt-0.5">{plural(r.stock, 'unidad', 'unidades')}</span>
                      </span>
                    </li>
                  ))}
                </ul>
              )}
            </section>

            {/* Quitados sin vender */}
            <section className={sectionClass} aria-labelledby="losses-title">
              <div className="p-4 border-b border-zinc-800 flex items-start justify-between gap-3">
                <div className="min-w-0">
                  <h2 id="losses-title" className="font-bold">
                    Quitados sin vender
                  </h2>
                  <p className="text-xs text-zinc-500 mt-0.5">
                    Mermas, regalos, uso personal y correcciones. Se quitan desde el detalle del perfume.
                  </p>
                </div>
                {monthLoss > 0 && (
                  <span className="text-right shrink-0">
                    <span className="block text-sm font-bold text-rose-300">{formatMoney(monthLoss)}</span>
                    <span className="block text-[11px] text-zinc-500">perdido este mes</span>
                  </span>
                )}
              </div>
              {recentLosses.length === 0 ? (
                <p className="p-8 text-center text-sm text-zinc-500">
                  {isLoading ? 'Cargando...' : 'Todavía no has quitado unidades sin venderlas.'}
                </p>
              ) : (
                <ul className="divide-y divide-zinc-800/70">
                  {recentLosses.map((l) => (
                    <li key={l.id} className="p-4 flex justify-between gap-3">
                      <span className="min-w-0">
                        <span className="block text-sm font-semibold break-words">
                          {productById.get(String(l.product_id))?.name ?? 'Producto'}
                        </span>
                        <span className="block text-xs text-zinc-500 mt-0.5 break-words">
                          {adjustmentLabel(l.reason)} · {locationName(l.location_id)}
                          {l.note ? ` · ${l.note}` : ''}
                        </span>
                      </span>
                      <span className="text-right shrink-0">
                        <span className="block text-sm font-semibold">−{plural(l.quantity, 'ud.', 'uds.')}</span>
                        <span className="block text-xs text-zinc-500 mt-0.5">
                          {l.reason === 'error' ? 'Corrección' : lossValue(l) > 0 ? formatMoney(lossValue(l)) : formatDay(l.created_at)}
                        </span>
                        {l.reason !== 'error' && lossValue(l) > 0 && (
                          <span className="block text-[11px] text-zinc-600">{formatDay(l.created_at)}</span>
                        )}
                      </span>
                    </li>
                  ))}
                </ul>
              )}
            </section>

            {/* Traspasos recientes */}
            <section className={sectionClass} aria-labelledby="transfers-title">
              <div className="p-4 border-b border-zinc-800">
                <h2 id="transfers-title" className="font-bold">
                  Traspasos recientes
                </h2>
                <p className="text-xs text-zinc-500 mt-0.5">
                  Para mover unidades entre ubicaciones, abre el perfume en el inventario y pulsa «Traspasar».
                </p>
              </div>
              {transfers.length === 0 ? (
                <p className="p-8 text-center text-sm text-zinc-500">
                  {isLoading
                    ? 'Cargando...'
                    : transfersMissing
                    ? 'Los traspasos aún no están instalados en la base de datos.'
                    : 'Todavía no hay traspasos.'}
                </p>
              ) : (
                <ul className="divide-y divide-zinc-800/70">
                  {transfers.map((t) => (
                    <li key={t.id} className="p-4 flex justify-between gap-3">
                      <span className="min-w-0">
                        <span className="block text-sm font-semibold break-words">
                          {productById.get(String(t.product_id))?.name ?? 'Producto'}
                        </span>
                        <span className="block text-xs text-zinc-500 mt-0.5 break-words">
                          {locationName(t.from_location)} → {locationName(t.to_location)}
                          {t.note ? ` · ${t.note}` : ''}
                        </span>
                      </span>
                      <span className="text-right shrink-0">
                        <span className="block text-sm font-semibold">{plural(t.quantity, 'ud.', 'uds.')}</span>
                        <span className="block text-xs text-zinc-500 mt-0.5">{formatDay(t.created_at)}</span>
                      </span>
                    </li>
                  ))}
                </ul>
              )}
            </section>
          </>
        )}
      </main>
      <BottomNav active="business" />
    </div>
  );
}
