'use client';

import ClearSearchButton from '@/app/components/ClearSearchButton';
import React, { useCallback, useEffect, useMemo, useState } from 'react';
import BottomNav from '@/app/components/BottomNav';
import { createClient } from '@/utils/supabase/client';
import {
  adjustmentLabel,
  computeFifo,
  errorText,
  formatMoney,
  loadAdjustments,
  loadMovements,
  type Adjustment,
  type Movement,
} from '@/lib/finance';
import { productSubtitle } from '@/lib/productKinds';

const supabase = createClient();

interface Product {
  id: string;
  name: string;
  brand_id?: string | null;
  size_ml?: number | null;
  kind?: string | null;
  gender?: string | null;
  image_url?: string | null;
}
interface Named {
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

type EventType = 'sale' | 'in' | 'adjust' | 'transfer';

interface HistoryEvent {
  key: string;
  type: EventType;
  date: Date;
  productId: string;
  quantity: number;
  /** Importe total: venta cobrada o compra pagada */
  amount: number | null;
  profit: number | null;
  /** La ganancia no es exacta porque falta el costo de alguna unidad */
  incompleteCost: boolean;
  cancelled: boolean;
  place: string;
  detail: string | null;
}

const TYPES: { id: EventType | 'all'; label: string }[] = [
  { id: 'all', label: 'Todo' },
  { id: 'sale', label: 'Ventas' },
  { id: 'in', label: 'Entradas' },
  { id: 'adjust', label: 'Quitados' },
  { id: 'transfer', label: 'Traspasos' },
];

const PERIODS = [
  { id: 'today', label: 'Hoy' },
  { id: '7d', label: '7 días' },
  { id: 'month', label: 'Este mes' },
  { id: 'all', label: 'Todo' },
] as const;
type Period = (typeof PERIODS)[number]['id'];

const PAGE = 60;

const TYPE_STYLE: Record<EventType, { label: string; icon: string; color: string }> = {
  sale: { label: 'Venta', icon: '−', color: 'bg-rose-500/15 text-rose-300' },
  in: { label: 'Entrada', icon: '+', color: 'bg-emerald-500/15 text-emerald-300' },
  adjust: { label: 'Quitado', icon: '×', color: 'bg-amber-500/15 text-amber-300' },
  transfer: { label: 'Traspaso', icon: '⇄', color: 'bg-sky-500/15 text-sky-300' },
};

const chipClass = (active: boolean) =>
  `shrink-0 px-3 py-1.5 rounded-full text-xs font-semibold border transition ${
    active ? 'bg-zinc-100 text-zinc-950 border-zinc-100' : 'bg-zinc-950 text-zinc-400 border-zinc-800 hover:text-zinc-200'
  }`;

function periodStart(period: Period, now = new Date()): Date | null {
  if (period === 'all') return null;
  if (period === 'today') return new Date(now.getFullYear(), now.getMonth(), now.getDate());
  if (period === 'month') return new Date(now.getFullYear(), now.getMonth(), 1);
  return new Date(now.getFullYear(), now.getMonth(), now.getDate() - 6);
}

const dayKey = (d: Date) => `${d.getFullYear()}-${d.getMonth()}-${d.getDate()}`;

function dayLabel(d: Date, now = new Date()) {
  const today = new Date(now.getFullYear(), now.getMonth(), now.getDate());
  const diff = Math.round((today.getTime() - new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime()) / 86_400_000);
  if (diff === 0) return 'Hoy';
  if (diff === 1) return 'Ayer';
  const text = new Intl.DateTimeFormat('es-MX', {
    weekday: 'long',
    day: 'numeric',
    month: 'long',
    year: d.getFullYear() === now.getFullYear() ? undefined : 'numeric',
  }).format(d);
  return text.charAt(0).toUpperCase() + text.slice(1);
}

const timeOf = (d: Date) => new Intl.DateTimeFormat('es-MX', { hour: '2-digit', minute: '2-digit' }).format(d);
const units = (n: number) => `${n} ${n === 1 ? 'ud.' : 'uds.'}`;
const normalize = (text: string) => text.normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase().trim();

export default function HistoryPage() {
  const [products, setProducts] = useState<Product[]>([]);
  const [locations, setLocations] = useState<Named[]>([]);
  const [brands, setBrands] = useState<Named[]>([]);
  const [movements, setMovements] = useState<Movement[]>([]);
  const [adjustments, setAdjustments] = useState<Adjustment[]>([]);
  const [transfers, setTransfers] = useState<Transfer[]>([]);
  const [isLoading, setIsLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const [type, setType] = useState<EventType | 'all'>('all');
  const [period, setPeriod] = useState<Period>('all');
  const [search, setSearch] = useState('');
  const [productFilter, setProductFilter] = useState<string | null>(null);
  const [shown, setShown] = useState(PAGE);

  // ?product=ID llega desde el detalle de un producto
  useEffect(() => {
    const id = new URLSearchParams(window.location.search).get('product');
    if (id) setProductFilter(id);
  }, []);

  const load = useCallback(async () => {
    try {
      setIsLoading(true);
      setError(null);
      const [prodRes, locRes, brandRes, moves, adjusts, trRes] = await Promise.all([
        supabase.from('products').select('id, name, brand_id, size_ml, kind, gender, image_url'),
        supabase.from('locations').select('id, name'),
        supabase.from('brands').select('id, name'),
        loadMovements(supabase),
        loadAdjustments(supabase),
        supabase
          .from('stock_transfers')
          .select('id, product_id, from_location, to_location, quantity, note, created_at')
          .order('created_at', { ascending: false })
          .limit(1000),
      ]);
      for (const r of [prodRes, locRes, brandRes]) if (r.error) throw r.error;
      setProducts((prodRes.data ?? []) as Product[]);
      setLocations((locRes.data ?? []) as Named[]);
      setBrands((brandRes.data ?? []) as Named[]);
      setMovements(moves);
      setAdjustments(adjusts);
      setTransfers(trRes.error ? [] : ((trRes.data ?? []) as Transfer[]));
    } catch (err: unknown) {
      setError(errorText(err, 'No se pudo cargar el historial.'));
    } finally {
      setIsLoading(false);
    }
  }, []);

  useEffect(() => {
    load();
  }, [load]);

  const productById = useMemo(() => new Map(products.map((p) => [String(p.id), p])), [products]);
  const locationName = useCallback(
    (id?: string | null) => (id ? locations.find((l) => String(l.id) === String(id))?.name : undefined) ?? 'Ubicación',
    [locations]
  );
  const brandName = useCallback((id?: string | null) => brands.find((b) => b.id === id)?.name, [brands]);

  const events = useMemo(() => {
    const { sales } = computeFifo(movements, adjustments);
    const saleById = new Map(sales.map((s) => [String(s.id), s]));
    const list: HistoryEvent[] = [];
    for (const m of movements) {
      const qty = Number(m.quantity_changed) || 0;
      if (m.transaction_type === 'in') {
        list.push({
          key: `t${m.id}`,
          type: 'in',
          date: new Date(m.date),
          productId: String(m.product_id),
          quantity: qty,
          amount: m.purchase_cost === null ? null : Number(m.purchase_cost),
          profit: null,
          incompleteCost: false,
          cancelled: false,
          place: locationName(m.location_id),
          detail: null,
        });
      } else {
        const sale = saleById.get(String(m.id));
        list.push({
          key: `t${m.id}`,
          type: 'sale',
          date: new Date(m.date),
          productId: String(m.product_id),
          quantity: qty,
          amount: m.sale_price === null ? null : Number(m.sale_price),
          profit: m.cancelled_at || !sale ? null : sale.profit,
          incompleteCost: !!sale?.incompleteCost,
          cancelled: !!m.cancelled_at,
          place: locationName(m.location_id),
          detail: m.cancelled_at ? `Cancelada${m.cancel_reason ? `: ${m.cancel_reason}` : ''}` : null,
        });
      }
    }
    for (const a of adjustments) {
      list.push({
        key: `a${a.id}`,
        type: 'adjust',
        date: new Date(a.created_at),
        productId: String(a.product_id),
        quantity: Number(a.quantity) || 0,
        amount: null,
        profit: null,
        incompleteCost: false,
        cancelled: false,
        place: locationName(a.location_id),
        detail: [adjustmentLabel(a.reason), a.note].filter(Boolean).join(' · '),
      });
    }
    for (const t of transfers) {
      list.push({
        key: `s${t.id}`,
        type: 'transfer',
        date: new Date(t.created_at),
        productId: String(t.product_id),
        quantity: Number(t.quantity) || 0,
        amount: null,
        profit: null,
        incompleteCost: false,
        cancelled: false,
        place: `${locationName(t.from_location)} → ${locationName(t.to_location)}`,
        detail: t.note,
      });
    }
    return list.sort((a, b) => b.date.getTime() - a.date.getTime() || b.key.localeCompare(a.key));
  }, [movements, adjustments, transfers, locationName]);

  const filtered = useMemo(() => {
    const start = periodStart(period);
    const terms = normalize(search).split(/\s+/).filter(Boolean);
    return events.filter((e) => {
      if (type !== 'all' && e.type !== type) return false;
      if (start && e.date < start) return false;
      if (productFilter && e.productId !== productFilter) return false;
      if (terms.length) {
        const p = productById.get(e.productId);
        const text = normalize(`${p?.name ?? ''} ${brandName(p?.brand_id) ?? ''} ${e.place} ${e.detail ?? ''}`);
        if (!terms.every((t) => text.includes(t))) return false;
      }
      return true;
    });
  }, [events, type, period, search, productFilter, productById, brandName]);

  useEffect(() => setShown(PAGE), [type, period, search, productFilter]);

  const totals = useMemo(() => {
    let sold = 0;
    let bought = 0;
    let profit = 0;
    let sales = 0;
    for (const e of filtered) {
      if (e.type === 'sale' && !e.cancelled) {
        sold += e.amount ?? 0;
        profit += e.profit ?? 0;
        sales += 1;
      } else if (e.type === 'in') bought += e.amount ?? 0;
    }
    return { sold, bought, profit, sales };
  }, [filtered]);

  const visible = filtered.slice(0, shown);
  const filteredProduct = productFilter ? productById.get(productFilter) : undefined;

  return (
    <div className="min-h-screen bg-zinc-950 text-zinc-100 flex flex-col font-sans selection:bg-zinc-800 safe-page">
      <main className="w-full max-w-3xl mx-auto safe-main">
        <header className="mb-5 space-y-4">
          <div className="flex items-center justify-between gap-3">
            <h1 className="text-2xl sm:text-3xl font-extrabold tracking-tight">Historial</h1>
            <button
              type="button"
              onClick={load}
              disabled={isLoading}
              className="py-2 px-3 rounded-xl text-xs font-semibold border bg-zinc-900 border-zinc-800 text-zinc-300 disabled:opacity-40"
            >
              {isLoading ? 'Cargando...' : 'Actualizar'}
            </button>
          </div>

          <div className="relative">
            <svg
              className="absolute left-4 top-1/2 -translate-y-1/2 w-4 h-4 text-zinc-500 stroke-current"
              fill="none"
              viewBox="0 0 24 24"
              aria-hidden="true"
            >
              <path strokeLinecap="round" strokeLinejoin="round" strokeWidth="2" d="M21 21l-4.35-4.35M17 11a6 6 0 11-12 0 6 6 0 0112 0z" />
            </svg>
            <input
              type="search"
              aria-label="Buscar en el historial"
              placeholder="Buscar producto, marca o ubicación"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              className="w-full bg-zinc-900 border border-zinc-800 rounded-xl pl-11 pr-11 py-3 text-base text-zinc-100 placeholder-zinc-500 focus:outline-none focus:ring-2 focus:ring-zinc-700"
            />
            <ClearSearchButton value={search} onClear={() => setSearch('')} />
          </div>

          {productFilter && (
            <div className="flex items-center justify-between gap-3 px-3 py-2 bg-zinc-900 border border-zinc-800 rounded-xl">
              <span className="text-sm text-zinc-300 min-w-0 break-words">
                Solo: <b className="text-zinc-100">{filteredProduct?.name ?? 'Producto'}</b>
              </span>
              <button
                type="button"
                onClick={() => {
                  setProductFilter(null);
                  window.history.replaceState(null, '', '/history');
                }}
                className="shrink-0 text-xs font-semibold text-zinc-400 hover:text-zinc-200"
              >
                Ver todos ✕
              </button>
            </div>
          )}

          <div role="group" aria-label="Tipo de movimiento" className="flex gap-2 overflow-x-auto -mx-1 px-1 pb-1">
            {TYPES.map((t) => (
              <button key={t.id} type="button" aria-pressed={type === t.id} onClick={() => setType(t.id)} className={chipClass(type === t.id)}>
                {t.label}
              </button>
            ))}
          </div>
          <div role="group" aria-label="Periodo" className="flex gap-1 p-1 bg-zinc-900 border border-zinc-800 rounded-xl">
            {PERIODS.map((p) => (
              <button
                key={p.id}
                type="button"
                aria-pressed={period === p.id}
                onClick={() => setPeriod(p.id)}
                className={`flex-1 min-w-0 px-1 py-2 rounded-lg text-xs font-semibold transition ${
                  period === p.id ? 'bg-zinc-100 text-zinc-950' : 'text-zinc-400 hover:text-zinc-200'
                }`}
              >
                {p.label}
              </button>
            ))}
          </div>
        </header>

        {error && (
          <p role="alert" className="mb-4 p-3 rounded-xl bg-rose-500/10 border border-rose-500/30 text-sm text-rose-300">
            {error}
          </p>
        )}

        {(type === 'all' || type === 'sale' || type === 'in') && filtered.length > 0 && (
          <div className="grid grid-cols-2 gap-3 mb-5">
            {type !== 'in' && (
              <div className="p-3.5 bg-zinc-900 border border-zinc-800 rounded-2xl min-w-0">
                <span className="block text-xs text-zinc-400">Vendido</span>
                <span className="block text-lg font-bold text-zinc-100 break-words">{formatMoney(totals.sold)}</span>
                <span className="block text-xs text-zinc-500 break-words">
                  {totals.sales} {totals.sales === 1 ? 'venta' : 'ventas'} · ganancia{' '}
                  <span className={totals.profit >= 0 ? 'text-emerald-400' : 'text-rose-400'}>{formatMoney(totals.profit)}</span>
                </span>
              </div>
            )}
            {type !== 'sale' && (
              <div className="p-3.5 bg-zinc-900 border border-zinc-800 rounded-2xl min-w-0">
                <span className="block text-xs text-zinc-400">Comprado</span>
                <span className="block text-lg font-bold text-zinc-100 break-words">{formatMoney(totals.bought)}</span>
                <span className="block text-xs text-zinc-500">Costo de las entradas</span>
              </div>
            )}
          </div>
        )}

        {isLoading && events.length === 0 ? (
          <div className="space-y-2">
            {[1, 2, 3, 4, 5].map((n) => (
              <div key={n} className="h-16 bg-zinc-900/60 border border-zinc-800/60 rounded-2xl animate-pulse" />
            ))}
          </div>
        ) : filtered.length === 0 ? (
          <p className="py-16 text-center text-sm text-zinc-500">No hay movimientos con estos filtros.</p>
        ) : (
          <ol className="space-y-5">
            {visible.map((e, i) => {
              const showDay = i === 0 || dayKey(visible[i - 1].date) !== dayKey(e.date);
              const p = productById.get(e.productId);
              const style = TYPE_STYLE[e.type];
              const unitAmount = e.amount !== null && e.quantity > 1 ? e.amount / e.quantity : null;
              return (
                <li key={e.key} className={showDay ? '' : '!mt-2'}>
                  {showDay && <h2 className="text-xs font-semibold text-zinc-500 uppercase tracking-wider mb-2">{dayLabel(e.date)}</h2>}
                  <div
                    className={`flex items-center gap-3 p-3 bg-zinc-900 border border-zinc-800 rounded-2xl ${
                      e.cancelled ? 'opacity-50' : ''
                    }`}
                  >
                    <span
                      className={`w-10 h-10 shrink-0 rounded-xl flex items-center justify-center text-lg font-bold ${style.color}`}
                      aria-hidden="true"
                    >
                      {style.icon}
                    </span>
                    <span className="min-w-0 flex-1">
                      <span className={`block text-sm font-semibold break-words ${e.cancelled ? 'line-through' : ''}`}>
                        {p?.name ?? 'Producto eliminado'}
                      </span>
                      <span className="block text-xs text-zinc-500 mt-0.5 break-words">
                        {style.label} · {units(e.quantity)} · {e.place} · {timeOf(e.date)}
                      </span>
                      {p && <span className="block text-[11px] text-zinc-600 break-words">{productSubtitle(p, brandName(p.brand_id))}</span>}
                      {e.detail && <span className="block text-xs text-zinc-400 mt-0.5 break-words">{e.detail}</span>}
                    </span>
                    <span className="text-right shrink-0">
                      {e.type === 'sale' || e.type === 'in' ? (
                        <>
                          <span
                            className={`block text-sm font-bold ${
                              e.cancelled ? 'text-zinc-500 line-through' : e.type === 'sale' ? 'text-emerald-400' : 'text-zinc-100'
                            }`}
                          >
                            {e.amount === null ? 'Sin precio' : formatMoney(e.amount)}
                          </span>
                          {unitAmount !== null && (
                            <span className="block text-[11px] text-zinc-500">{formatMoney(unitAmount)} c/u</span>
                          )}
                          {e.type === 'sale' && e.profit !== null && (
                            <span className={`block text-[11px] ${e.profit >= 0 ? 'text-emerald-400/80' : 'text-rose-400'}`}>
                              {e.incompleteCost ? '≈ ' : ''}ganancia {formatMoney(e.profit)}
                            </span>
                          )}
                        </>
                      ) : (
                        <span className="block text-sm font-semibold text-zinc-300">
                          {e.type === 'adjust' ? `−${e.quantity}` : e.quantity}
                        </span>
                      )}
                    </span>
                  </div>
                </li>
              );
            })}
          </ol>
        )}

        {filtered.length > shown && (
          <button
            type="button"
            onClick={() => setShown((n) => n + PAGE)}
            className="mt-5 w-full py-3 rounded-xl text-sm font-semibold bg-zinc-900 border border-zinc-800 text-zinc-300 hover:bg-zinc-800"
          >
            Ver más ({filtered.length - shown} restantes)
          </button>
        )}
      </main>
      <BottomNav active="history" />
    </div>
  );
}
