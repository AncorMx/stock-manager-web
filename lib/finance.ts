import type { SupabaseClient } from '@supabase/supabase-js';

export interface Movement {
  id: string;
  product_id: string;
  location_id?: string | null;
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
        'id, product_id, location_id, transaction_type, quantity_changed, sale_price, purchase_cost, date, cancelled_at, cancel_reason, products (name, description)'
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

export type AdjustmentReason = 'error' | 'merma' | 'regalo' | 'uso' | 'otro';

export const ADJUSTMENT_REASONS: { id: AdjustmentReason; label: string }[] = [
  { id: 'error', label: 'Me equivoqué al registrar' },
  { id: 'merma', label: 'Se rompió o dañó' },
  { id: 'regalo', label: 'Regalo o muestra' },
  { id: 'uso', label: 'Uso personal' },
  { id: 'otro', label: 'Otro motivo' },
];

export const adjustmentLabel = (reason: string) =>
  ADJUSTMENT_REASONS.find((r) => r.id === reason)?.label ?? 'Otro motivo';

/** Unidades quitadas sin venderse */
export interface Adjustment {
  id: number;
  product_id: string;
  location_id: string;
  quantity: number;
  reason: AdjustmentReason;
  note: string | null;
  created_at: string;
}

/** Una salida sin venta con el costo de las unidades que se llevó */
export interface Loss extends Adjustment {
  cost: number;
  incompleteCost: boolean;
  /** Unidades que no tenían una compra registrada de dónde tomar el costo */
  unitsWithoutCost: number;
}

/** Todas las salidas sin venta, de la más antigua a la más reciente. Sin la tabla instalada devuelve []. */
export async function loadAdjustments(supabase: SupabaseClient): Promise<Adjustment[]> {
  const all: Adjustment[] = [];
  for (let from = 0; ; ) {
    const { data, error } = await supabase
      .from('stock_adjustments')
      .select('id, product_id, location_id, quantity, reason, note, created_at')
      .order('created_at', { ascending: true })
      .order('id', { ascending: true })
      .range(from, from + PAGE_SIZE - 1);
    if (error) {
      if (error.code === '42P01' || error.code === 'PGRST205') return [];
      throw error;
    }
    const rows = (data ?? []) as Adjustment[];
    if (rows.length === 0) return all;
    all.push(...rows);
    from += rows.length;
  }
}

/** Ventas con su costo FIFO. Las canceladas no consumen lotes ni generan importes. */
export function computeSales(movements: Movement[], adjustments: Adjustment[] = []): Sale[] {
  return computeFifo(movements, adjustments).sales;
}

/**
 * Recorre compras, ventas y salidas sin venta en orden de fecha.
 * Ventas y mermas toman las unidades más antiguas; un "error" deshace la entrada más reciente.
 */
/** Lo que costaron, según tus entradas, las unidades que siguen en stock de un producto */
export interface StockCost {
  /** Unidades que quedan de entradas con costo */
  units: number;
  /** Suma de lo que pagaste por esas unidades */
  cost: number;
}

export function computeFifo(
  movements: Movement[],
  adjustments: Adjustment[] = []
): { sales: Sale[]; losses: Loss[]; stockCost: Map<string, StockCost> } {
  const lots: Record<string, { qty: number; unitCost: number | null }[]> = {};
  const sales: Sale[] = [];
  const losses: Loss[] = [];

  const removeUnits = (productId: string, quantity: number, newestFirst: boolean) => {
    const queue = (lots[productId] ??= []);
    let pending = quantity;
    let cost = 0;
    let incompleteCost = false;
    while (pending > 0 && queue.length > 0) {
      const lot = newestFirst ? queue[queue.length - 1] : queue[0];
      const take = Math.min(lot.qty, pending);
      if (lot.unitCost === null) incompleteCost = true;
      cost += take * (lot.unitCost ?? 0);
      lot.qty -= take;
      pending -= take;
      if (lot.qty <= 0) {
        if (newestFirst) queue.pop();
        else queue.shift();
      }
    }
    if (pending > 0) incompleteCost = true;
    return { cost, incompleteCost, unitsWithoutCost: pending };
  };

  const applyAdjustment = (a: Adjustment) => {
    const qty = Number(a.quantity) || 0;
    if (qty <= 0) return;
    const isMistake = a.reason === 'error';
    const { cost, incompleteCost, unitsWithoutCost } = removeUnits(String(a.product_id), qty, isMistake);
    losses.push(
      isMistake
        ? { ...a, cost: 0, incompleteCost: false, unitsWithoutCost: 0 }
        : { ...a, cost, incompleteCost, unitsWithoutCost }
    );
  };

  const pendingAdjustments = [...adjustments].sort(
    (a, b) => new Date(a.created_at).getTime() - new Date(b.created_at).getTime() || a.id - b.id
  );
  let next = 0;

  for (const m of movements) {
    const at = new Date(m.date).getTime();
    while (next < pendingAdjustments.length && new Date(pendingAdjustments[next].created_at).getTime() < at) {
      applyAdjustment(pendingAdjustments[next++]);
    }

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

    const { cost, incompleteCost } = removeUnits(String(m.product_id), qty, false);
    const revenue = Number(m.sale_price) || 0;
    sales.push({ ...m, revenue, cost, profit: revenue - cost, incompleteCost });
  }
  while (next < pendingAdjustments.length) applyAdjustment(pendingAdjustments[next++]);

  // Lotes que quedan: el costo real de lo que tienes en stock
  const stockCost = new Map<string, StockCost>();
  for (const [productId, queue] of Object.entries(lots)) {
    const left = { units: 0, cost: 0 };
    for (const lot of queue) {
      if (lot.qty <= 0 || lot.unitCost === null) continue;
      left.units += lot.qty;
      left.cost += lot.qty * lot.unitCost;
    }
    if (left.units > 0) stockCost.set(String(productId), left);
  }
  return { sales, losses, stockCost };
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

/** Costo por unidad de la última entrada con costo de cada producto */
export function lastEntryCostsFrom(movements: Movement[]): Map<string, number> {
  const map = new Map<string, number>();
  for (const m of movements) {
    const qty = Number(m.quantity_changed) || 0;
    if (m.transaction_type !== 'in' || m.purchase_cost === null || qty <= 0) continue;
    map.set(String(m.product_id), Math.round((Number(m.purchase_cost) / qty) * 100) / 100);
  }
  return map;
}

/** Igual que lastEntryCostsFrom, pero consultando solo las entradas recientes */
export async function loadLastEntryCosts(supabase: SupabaseClient): Promise<Map<string, number>> {
  const { data, error } = await supabase
    .from('transactions')
    .select('product_id, quantity_changed, purchase_cost, date')
    .eq('transaction_type', 'in')
    .not('purchase_cost', 'is', null)
    .order('date', { ascending: false })
    .order('id', { ascending: false })
    .limit(PAGE_SIZE);
  if (error) throw error;
  // Se queda con la entrada más reciente de cada producto sin depender del orden recibido
  const latest = new Map<string, { at: number; unit: number }>();
  for (const row of data ?? []) {
    const id = String(row.product_id);
    const qty = Number(row.quantity_changed) || 0;
    const at = new Date(row.date).getTime();
    if (qty <= 0 || row.purchase_cost === null) continue;
    const prev = latest.get(id);
    if (prev && prev.at >= at) continue;
    latest.set(id, { at, unit: Math.round((Number(row.purchase_cost) / qty) * 100) / 100 });
  }
  return new Map(Array.from(latest, ([id, v]) => [id, v.unit]));
}

/**
 * Guarda en la ficha de cada producto el costo por unidad de su última entrada.
 * Si falla no se interrumpe nada: la entrada ya quedó registrada.
 */
export async function rememberEntryCosts(supabase: SupabaseClient, costs: { product: string; unit: number }[]) {
  await Promise.all(
    costs.map(async ({ product, unit }) => {
      const { error } = await supabase.from('products').update({ unit_cost: unit }).eq('id', product);
      if (error) console.error('No se pudo actualizar el costo de la ficha:', error);
    })
  );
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
  const clean = text.trim().replace(/\s/g, '').replace(',', '.');
  if (clean === '') return null;
  const value = Number(clean);
  return Number.isFinite(value) && value >= 0 ? value : null;
}

export function errorText(err: unknown, fallback: string): string {
  const message = (err as { message?: unknown } | null)?.message;
  return typeof message === 'string' && message ? message : fallback;
}
