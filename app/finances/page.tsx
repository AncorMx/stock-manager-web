'use client';

import React, { useCallback, useEffect, useMemo, useState } from 'react';
import Link from 'next/link';
import BottomNav from '@/app/components/BottomNav';
import { createClient } from '@/utils/supabase/client';
import {
  computeSales,
  errorText,
  formatMoney,
  formatMonth,
  loadAdjustments,
  loadMovements,
  monthlyHistory,
  monthOf,
  parseMoney,
  shiftMonth,
  summarize,
  type Sale,
} from '@/lib/finance';

const supabase = createClient();

const cardClass = 'bg-zinc-900 border border-zinc-800 rounded-2xl p-4 sm:p-5 min-w-0';
const smallButton =
  'py-2 px-3 rounded-xl text-xs font-semibold border transition active:scale-95 disabled:opacity-40';

function formatDate(date: string) {
  return new Intl.DateTimeFormat('es-MX', {
    day: '2-digit',
    month: 'short',
    hour: '2-digit',
    minute: '2-digit',
  }).format(new Date(date));
}

const profitColor = (value: number) => (value >= 0 ? 'text-emerald-400' : 'text-rose-400');

export default function FinancesPage() {
  const [sales, setSales] = useState<Sale[]>([]);
  const [month, setMonth] = useState(() => monthOf(new Date()));
  const [isLoading, setIsLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const [editing, setEditing] = useState<{ sale: Sale; mode: 'price' | 'cancel' } | null>(null);
  const [price, setPrice] = useState('');
  const [reason, setReason] = useState('');
  const [isSaving, setIsSaving] = useState(false);
  const [editError, setEditError] = useState<string | null>(null);

  const load = useCallback(async () => {
    try {
      setIsLoading(true);
      setError(null);
      const [moves, adjustments] = await Promise.all([loadMovements(supabase), loadAdjustments(supabase)]);
      setSales(computeSales(moves, adjustments));
    } catch (err: unknown) {
      setError(errorText(err, 'No se pudieron cargar las ventas.'));
    } finally {
      setIsLoading(false);
    }
  }, []);

  useEffect(() => {
    load();
  }, [load]);

  const currentMonth = monthOf(new Date());
  const summary = useMemo(() => summarize(month, sales), [month, sales]);
  const previous = useMemo(() => summarize(shiftMonth(month, -1), sales), [month, sales]);
  const history = useMemo(() => monthlyHistory(sales), [sales]);
  const monthSales = useMemo(() => sales.filter((s) => monthOf(s.date) === month).reverse(), [month, sales]);
  const firstMonth = history[history.length - 1].month;

  const openEditor = (sale: Sale, mode: 'price' | 'cancel') => {
    setEditError(null);
    setPrice(sale.sale_price === null ? '' : String(sale.sale_price));
    setReason('');
    setEditing({ sale, mode });
  };

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!editing) return;
    const { sale, mode } = editing;
    const total = parseMoney(price);
    if (mode === 'price' && total === null) {
      setEditError('Indica un precio válido.');
      return;
    }
    try {
      setIsSaving(true);
      setEditError(null);
      const { error: rpcError } =
        mode === 'price'
          ? await supabase.rpc('correct_sale_price', { p_sale: sale.id, p_total: total })
          : await supabase.rpc('cancel_sale', { p_sale: sale.id, p_reason: reason });
      if (rpcError) throw rpcError;
      setEditing(null);
      await load();
    } catch (err: unknown) {
      setEditError(errorText(err, 'No se pudo guardar el cambio.'));
    } finally {
      setIsSaving(false);
    }
  };

  const difference = summary.profit - previous.profit;

  return (
    <div className="min-h-screen bg-zinc-950 text-zinc-100 flex flex-col font-sans selection:bg-zinc-800 safe-page">
      <main className="w-full max-w-6xl mx-auto safe-main">
        <header className="mb-6 space-y-4">
          <Link href="/business" className="text-xs text-zinc-400 hover:text-zinc-200 font-medium">
            ‹ Volver a Negocio
          </Link>
          <div className="flex items-center justify-between gap-3">
            <h1 className="text-2xl sm:text-3xl font-extrabold tracking-tight">Finanzas</h1>
            <button
              type="button"
              onClick={load}
              disabled={isLoading}
              className={`${smallButton} bg-zinc-900 border-zinc-800 text-zinc-300`}
            >
              {isLoading ? 'Cargando...' : 'Actualizar'}
            </button>
          </div>

          <div className="flex items-center justify-between max-w-sm bg-zinc-900 border border-zinc-800 rounded-2xl p-1.5">
            <button
              type="button"
              aria-label="Mes anterior"
              disabled={month <= firstMonth}
              onClick={() => setMonth(shiftMonth(month, -1))}
              className="w-11 h-11 rounded-xl text-xl text-zinc-300 hover:bg-zinc-800 disabled:opacity-30"
            >
              ‹
            </button>
            <p className="text-sm font-semibold" aria-live="polite">
              {formatMonth(month)}
            </p>
            <button
              type="button"
              aria-label="Mes siguiente"
              disabled={month >= currentMonth}
              onClick={() => setMonth(shiftMonth(month, 1))}
              className="w-11 h-11 rounded-xl text-xl text-zinc-300 hover:bg-zinc-800 disabled:opacity-30"
            >
              ›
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
            <section className="grid grid-cols-2 lg:grid-cols-4 gap-3 mb-4">
              <div className={cardClass}>
                <p className="text-xs text-zinc-400">Ventas del mes</p>
                <p className="text-lg sm:text-2xl font-bold mt-1 break-words">{formatMoney(summary.revenue)}</p>
                <p className="text-xs text-zinc-500 mt-1">
                  {summary.sales} {summary.sales === 1 ? 'venta' : 'ventas'} · {summary.units} uds.
                </p>
              </div>
              <div className={cardClass}>
                <p className="text-xs text-zinc-400">Ganancia bruta</p>
                <p className={`text-lg sm:text-2xl font-bold mt-1 break-words ${profitColor(summary.profit)}`}>
                  {formatMoney(summary.profit)}
                </p>
                <p className="text-xs text-zinc-500 mt-1">Ventas menos costo</p>
              </div>
              <div className={cardClass}>
                <p className="text-xs text-zinc-400">Costo de lo vendido</p>
                <p className="text-lg sm:text-2xl font-bold mt-1 break-words">{formatMoney(summary.cost)}</p>
                <p className="text-xs text-zinc-500 mt-1">Método FIFO</p>
              </div>
              <div className={cardClass}>
                <p className="text-xs text-zinc-400">Margen</p>
                <p className="text-lg sm:text-2xl font-bold mt-1">{summary.margin.toFixed(1)}%</p>
                <p className="text-xs text-zinc-500 mt-1">
                  {month > firstMonth
                    ? `${difference >= 0 ? '+' : ''}${formatMoney(difference)} vs. mes anterior`
                    : 'Primer mes'}
                </p>
              </div>
            </section>

            {summary.incomplete > 0 && (
              <p className="mb-4 p-3 rounded-xl border border-amber-500/20 bg-amber-500/10 text-xs text-amber-300">
                {summary.incomplete} {summary.incomplete === 1 ? 'venta no tiene' : 'ventas no tienen'} el costo completo:
                la ganancia real es menor que la mostrada.
              </p>
            )}

            <section className="bg-zinc-900 border border-zinc-800 rounded-2xl mb-6 overflow-hidden">
              <h2 className="p-4 font-bold border-b border-zinc-800">Ventas de {formatMonth(month).toLowerCase()}</h2>
              {monthSales.length === 0 ? (
                <p className="p-8 text-center text-sm text-zinc-500">
                  {isLoading ? 'Cargando...' : 'No hay ventas en este mes.'}
                </p>
              ) : (
                <ul className="divide-y divide-zinc-800/70">
                  {monthSales.map((sale) => (
                    <li key={sale.id} className={`p-4 ${sale.cancelled_at ? 'text-zinc-500' : ''}`}>
                      <div className="flex justify-between gap-3">
                        <div className="min-w-0">
                          <p className={`font-semibold break-words ${sale.cancelled_at ? 'line-through' : ''}`}>
                            {sale.products?.name ?? 'Producto'}
                          </p>
                          <p className="text-xs text-zinc-500 mt-0.5">
                            {formatDate(sale.date)} · {sale.quantity_changed} ud.
                          </p>
                        </div>
                        <div className="text-right shrink-0">
                          <p className={`font-semibold ${sale.cancelled_at ? 'line-through' : ''}`}>
                            {sale.sale_price === null ? 'Sin precio' : formatMoney(Number(sale.sale_price))}
                          </p>
                          {!sale.cancelled_at && (
                            <p className={`text-xs mt-0.5 ${profitColor(sale.profit)}`}>
                              Ganancia {formatMoney(sale.profit)}
                            </p>
                          )}
                        </div>
                      </div>
                      {sale.cancelled_at ? (
                        <p className="text-xs text-rose-400/80 mt-2 break-words">
                          Cancelada{sale.cancel_reason ? `: ${sale.cancel_reason}` : ''}
                        </p>
                      ) : (
                        <div className="flex items-center justify-between gap-2 mt-3">
                          <p className="text-xs text-zinc-500">
                            Costo {formatMoney(sale.cost)}
                            {sale.incompleteCost ? ' (incompleto)' : ''}
                          </p>
                          <div className="flex gap-2 shrink-0">
                            <button
                              type="button"
                              onClick={() => openEditor(sale, 'price')}
                              className={`${smallButton} border-zinc-700 text-zinc-300`}
                            >
                              Corregir
                            </button>
                            <button
                              type="button"
                              onClick={() => openEditor(sale, 'cancel')}
                              className={`${smallButton} border-rose-500/20 bg-rose-500/10 text-rose-400`}
                            >
                              Cancelar
                            </button>
                          </div>
                        </div>
                      )}
                    </li>
                  ))}
                </ul>
              )}
            </section>

            <section className="bg-zinc-900 border border-zinc-800 rounded-2xl overflow-hidden">
              <h2 className="p-4 font-bold border-b border-zinc-800">Trayectoria mes a mes</h2>
              <ul className="divide-y divide-zinc-800/70">
                {history.map((m) => (
                  <li key={m.month}>
                    <button
                      type="button"
                      aria-current={m.month === month ? 'true' : undefined}
                      onClick={() => {
                        setMonth(m.month);
                        window.scrollTo({ top: 0 });
                      }}
                      className={`w-full p-4 flex justify-between gap-3 text-left hover:bg-zinc-800/40 ${
                        m.month === month ? 'bg-zinc-800/60' : ''
                      }`}
                    >
                      <span>
                        <span className="block text-sm font-semibold">
                          {formatMonth(m.month)}
                          {m.month === currentMonth ? ' (en curso)' : ''}
                        </span>
                        <span className="block text-xs text-zinc-500 mt-0.5">
                          {m.sales} {m.sales === 1 ? 'venta' : 'ventas'} · Margen {m.margin.toFixed(1)}%
                        </span>
                      </span>
                      <span className="text-right">
                        <span className="block text-sm font-semibold">{formatMoney(m.revenue)}</span>
                        <span className={`block text-xs mt-0.5 ${profitColor(m.profit)}`}>
                          Ganancia {formatMoney(m.profit)}
                        </span>
                      </span>
                    </button>
                  </li>
                ))}
              </ul>
            </section>
          </>
        )}
      </main>
      <BottomNav active="business" />

      {editing && (
        <div
          role="dialog"
          aria-modal="true"
          aria-labelledby="sale-editor-title"
          onKeyDown={(e) => {
            if (e.key === 'Escape' && !isSaving) setEditing(null);
          }}
          className="fixed inset-0 z-50 flex items-center justify-center safe-overlay"
        >
          <div className="fixed inset-0 bg-black/75" onClick={() => !isSaving && setEditing(null)} />
          <form
            onSubmit={submit}
            className="relative w-full max-w-sm bg-zinc-900 border border-zinc-800 rounded-3xl p-6 space-y-4 safe-modal overflow-y-auto"
          >
            <div>
              <h2 id="sale-editor-title" className="text-lg font-bold">
                {editing.mode === 'price' ? 'Corregir precio' : 'Cancelar venta'}
              </h2>
              <p className="text-sm text-zinc-400 mt-1 break-words">
                {editing.sale.products?.name} · {editing.sale.quantity_changed} ud.
              </p>
            </div>

            {editing.mode === 'price' ? (
              <label className="block text-sm text-zinc-300">
                Precio de venta total
                <input
                  autoFocus
                  type="text"
                  inputMode="decimal"
                  min="0"
                  step="0.01"
                  required
                  value={price}
                  onChange={(e) => setPrice(e.target.value)}
                  className="mt-1.5 w-full bg-zinc-950 border border-zinc-800 rounded-xl px-4 py-3 text-base"
                />
              </label>
            ) : (
              <>
                <p className="text-sm text-zinc-300">
                  Se {editing.sale.quantity_changed === 1 ? 'devolverá 1 unidad' : `devolverán ${editing.sale.quantity_changed} unidades`} al
                  stock y dejará de contar en tus ganancias. Seguirá visible como cancelada.
                </p>
                <label className="block text-sm text-zinc-300">
                  Motivo (opcional)
                  <input
                    autoFocus
                    value={reason}
                    maxLength={120}
                    onChange={(e) => setReason(e.target.value)}
                    className="mt-1.5 w-full bg-zinc-950 border border-zinc-800 rounded-xl px-4 py-3 text-base"
                  />
                </label>
              </>
            )}

            {editError && (
              <p role="alert" className="text-sm text-rose-400">
                {editError}
              </p>
            )}

            <button
              type="submit"
              disabled={isSaving}
              className={`w-full py-3 rounded-xl text-sm font-semibold disabled:opacity-50 ${
                editing.mode === 'price' ? 'bg-zinc-100 text-zinc-950' : 'bg-rose-600 text-white'
              }`}
            >
              {isSaving ? 'Guardando...' : editing.mode === 'price' ? 'Guardar precio' : 'Sí, cancelar la venta'}
            </button>
            <button
              type="button"
              disabled={isSaving}
              onClick={() => setEditing(null)}
              className="w-full py-2 text-sm text-zinc-400"
            >
              Volver
            </button>
          </form>
        </div>
      )}
    </div>
  );
}
