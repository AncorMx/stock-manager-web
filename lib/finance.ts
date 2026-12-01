import type { SupabaseClient } from '@supabase/supabase-js';

export interface Movement {
  id: string;
  product_id: string;
  transaction_type: 'in' | 'out';
  quantity_changed: number;
  sale_price: number | null;
  purchase_cost: number | null;
  date: string;
  cancelled_at: string | null;
  cancel_reason: string | null;
  products: { name: string; description: string | null } | null;
}

export interface Sale extends Movement {
  revenue: number;
  cost: number;
  profit: number;
  /** Alguna unidad vendida no tiene un costo de compra registrado */
  incompleteCost: boolean;
}

export interface MonthSummary {
  month: string; // AAAA-MM
  revenue: number;
  cost: number;
  profit: number;
  margin: number;
  sales: number;
  units: number;
  incomplete: number;
}

const PAGE_SIZE = 1000;

/** Trae todos los movimientos por páginas: Supabase devuelve 1000 filas como máximo. */
export async function loadMovements(supabase: SupabaseClient): Promise<Movement[]> {
  const all: Movement[] = [];
  for (let from = 0; ; ) {
    const { data, error } = await supabase
      .from('transactions')
      .select(
        'id, product_id, transaction_type, quantity_changed, sale_price, purchase_cost, date, cancelled_at, cancel_reason, products (name, description)'
      )
      .order('date', { ascending: true })
      .order('id', { ascending: true })
      .range(from, from + PAGE_SIZE - 1);
    if (error) throw error;
    const rows = (data ?? []) as unknown as Movement[];
    if (rows.length === 0) return all;
    all.push(...rows);
    from += rows.length;
  }
}

/** Ventas con su costo FIFO. Las canceladas no consumen lotes ni generan importes. */
export function computeSales(movements: Movement[]): Sale[] {
  const lots: Record<string, { qty: number; unitCost: number | null }[]> = {};
  const sales: Sale[] = [];

  for (const m of movements) {
    const queue = (lots[m.product_id] ??= []);
    const qty = Number(m.quantity_changed) || 0;

    if (m.transaction_type === 'in') {
      if (qty > 0) {
        queue.push({ qty, unitCost: m.purchase_cost === null ? null : Number(m.purchase_cost) / qty });
      }
      continue;
    }

    if (m.cancelled_at) {
      sales.push({ ...m, revenue: 0, cost: 0, profit: 0, incompleteCost: false });
      continue;
    }

    let pending = qty;
    let cost = 0;
    let incompleteCost = false;
    while (pending > 0 && queue.length > 0) {
      const lot = queue[0];
      const take = Math.min(lot.qty, pending);
      if (lot.unitCost === null) incompleteCost = true;
      cost += take * (lot.unitCost ?? 0);
      lot.qty -= take;
      pending -= take;
      if (lot.qty <= 0) queue.shift();
    }
    if (pending > 0) incompleteCost = true;

    const revenue = Number(m.sale_price) || 0;
    sales.push({ ...m, revenue, cost, profit: revenue - cost, incompleteCost });
  }
  return sales;
}

/** Mes local (AAAA-MM) de una fecha */
export function monthOf(date: string | Date): string {
  const d = typeof date === 'string' ? new Date(date) : date;
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`;
}

export function shiftMonth(month: string, delta: number): string {
  const [y, m] = month.split('-').map(Number);
  return monthOf(new Date(y, m - 1 + delta, 1));
}

export function summarize(month: string, sales: Sale[]): MonthSummary {
  const valid = sales.filter((s) => !s.cancelled_at && monthOf(s.date) === month);
  const sum = (pick: (s: Sale) => number) => valid.reduce((acc, s) => acc + pick(s), 0);
  const revenue = sum((s) => s.revenue);
  const cost = sum((s) => s.cost);
  return {
    month,
    revenue,
    cost,
    profit: revenue - cost,
    margin: revenue > 0 ? ((revenue - cost) / revenue) * 100 : 0,
    sales: valid.length,
    units: sum((s) => Number(s.quantity_changed) || 0),
    incomplete: valid.filter((s) => s.incompleteCost).length,
  };
}

/** Todos los meses desde la primera venta hasta hoy, del más reciente al más antiguo */
export function monthlyHistory(sales: Sale[], today = new Date()): MonthSummary[] {
  const current = monthOf(today);
  const first = sales.reduce((min, s) => {
    const m = monthOf(s.date);
    return m < min ? m : min;
  }, current);
  const months: MonthSummary[] = [];
  for (let m = current; m >= first; m = shiftMonth(m, -1)) months.push(summarize(m, sales));
  return months;
}

export function formatMoney(value: number): string {
  return new Intl.NumberFormat('es-MX', { style: 'currency', currency: 'MXN' }).format(value);
}

export function formatMonth(month: string): string {
  const [y, m] = month.split('-').map(Number);
  const text = new Intl.DateTimeFormat('es-MX', { month: 'long', year: 'numeric' }).format(new Date(y, m - 1, 1));
  return text.charAt(0).toUpperCase() + text.slice(1);
}

/** Convierte el texto de un campo en importe; null si está vacío o no es válido */
export function parseMoney(text: string): number | null {
  if (text.trim() === '') return null;
  const value = Number(text);
  return Number.isFinite(value) && value >= 0 ? value : null;
}

export function errorText(err: unknown, fallback: string): string {
  const message = (err as { message?: unknown } | null)?.message;
  return typeof message === 'string' && message ? message : fallback;
}
