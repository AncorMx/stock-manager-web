import type { Sale, StockCost } from '@/lib/finance';

export interface BizProduct {
  id: string;
  name: string;
  brand_id?: string | null;
  size_ml?: number | null;
  kind?: string | null;
  gender?: string | null;
  unit_cost?: number | string | null;
  unit_price?: number | string | null;
  min_stock?: number | null;
  archived_at?: string | null;
  created_at?: string | null;
}

export interface StockRow {
  product_id: string;
  location_id: string;
  quantity: number;
}

const num = (v: unknown): number | null => {
  if (v === null || v === undefined || v === '') return null;
  const n = Number(v);
  return Number.isFinite(n) ? n : null;
};

/** Unidades totales por producto, sumando todas las ubicaciones */
export function totalsByProduct(stock: StockRow[]): Map<string, number> {
  const totals = new Map<string, number>();
  for (const s of stock) totals.set(String(s.product_id), (totals.get(String(s.product_id)) ?? 0) + (Number(s.quantity) || 0));
  return totals;
}

/** Hay que volver a comprar: se agotó o llegó a su mínimo */
export function needsRestock(product: BizProduct, total: number): boolean {
  return total <= 0 || (product.min_stock !== null && product.min_stock !== undefined && total <= product.min_stock);
}

export interface StockValue {
  units: number;
  atCost: number;
  atPrice: number;
  /** Unidades de productos sin costo o sin precio registrado */
  unitsWithoutCost: number;
  unitsWithoutPrice: number;
  /** Unidades sin entradas con costo: se valoran con el costo de su ficha */
  unitsCatalogCost: number;
  /** Ganancia si vendes todo, contando solo unidades con costo y precio */
  profit: number;
}

const emptyValue = (): StockValue => ({
  units: 0,
  atCost: 0,
  atPrice: 0,
  unitsWithoutCost: 0,
  unitsWithoutPrice: 0,
  unitsCatalogCost: 0,
  profit: 0,
});

/**
 * Costo por unidad de lo que tienes en stock: el promedio de lo que pagaste en tus entradas
 * (las unidades que quedan). Si un producto no tiene entradas con costo, se usa el de su ficha.
 */
export function unitCostOf(product: BizProduct, stockCost?: Map<string, StockCost>): number | null {
  const real = stockCost?.get(String(product.id));
  if (real && real.units > 0) return real.cost / real.units;
  return num(product.unit_cost);
}

/** Valor del inventario (costo de tus entradas y precio de venta × unidades), total y por ubicación */
export function inventoryValue(products: BizProduct[], stock: StockRow[], stockCost?: Map<string, StockCost>) {
  const byId = new Map(products.filter((p) => !p.archived_at).map((p) => [String(p.id), p]));
  const total = emptyValue();
  const byLocation = new Map<string, StockValue>();
  for (const s of stock) {
    const p = byId.get(String(s.product_id));
    const qty = Number(s.quantity) || 0;
    if (!p || qty <= 0) continue;
    const loc = byLocation.get(String(s.location_id)) ?? emptyValue();
    byLocation.set(String(s.location_id), loc);
    const cost = unitCostOf(p, stockCost);
    const price = num(p.unit_price);
    const fromCatalog = cost !== null && !((stockCost?.get(String(p.id))?.units ?? 0) > 0);
    for (const v of [total, loc]) {
      v.units += qty;
      if (fromCatalog) v.unitsCatalogCost += qty;
      if (cost === null) v.unitsWithoutCost += qty;
      else v.atCost += cost * qty;
      if (price === null) v.unitsWithoutPrice += qty;
      else v.atPrice += price * qty;
      if (cost !== null && price !== null) v.profit += (price - cost) * qty;
    }
  }
  return { total, byLocation };
}

export interface RankRow {
  key: string;
  label: string;
  units: number;
  revenue: number;
  profit: number;
  incomplete: boolean;
}

/** Ventas agrupadas por producto o por marca desde una fecha, de más a menos unidades */
export function rankSales(
  sales: Sale[],
  since: Date | null,
  groupBy: (s: Sale) => { key: string; label: string }
): RankRow[] {
  const rows = new Map<string, RankRow>();
  for (const s of sales) {
    if (s.cancelled_at || (since && new Date(s.date) < since)) continue;
    const { key, label } = groupBy(s);
    const row = rows.get(key) ?? { key, label, units: 0, revenue: 0, profit: 0, incomplete: false };
    row.units += Number(s.quantity_changed) || 0;
    row.revenue += s.revenue;
    row.profit += s.profit;
    row.incomplete ||= s.incompleteCost;
    rows.set(key, row);
  }
  return Array.from(rows.values()).sort((a, b) => b.units - a.units || b.revenue - a.revenue);
}

export interface IdleRow {
  product: BizProduct;
  stock: number;
  value: number | null;
  /** Fecha de la última venta; null si nunca se ha vendido */
  lastSale: Date | null;
  /** Desde cuándo se cuenta la inactividad (última venta, o la primera entrada si nunca se vendió) */
  since: Date;
  days: number;
}

/** Productos con stock que no se han vendido en los últimos `minDays` días */
export function idleProducts(
  products: BizProduct[],
  totals: Map<string, number>,
  sales: Sale[],
  firstEntry: Map<string, Date>,
  minDays: number,
  today = new Date(),
  stockCost?: Map<string, StockCost>
): IdleRow[] {
  const lastSale = new Map<string, Date>();
  for (const s of sales) {
    if (s.cancelled_at) continue;
    const d = new Date(s.date);
    const prev = lastSale.get(String(s.product_id));
    if (!prev || d > prev) lastSale.set(String(s.product_id), d);
  }
  const rows: IdleRow[] = [];
  for (const p of products) {
    if (p.archived_at) continue;
    const stock = totals.get(String(p.id)) ?? 0;
    if (stock <= 0) continue;
    const last = lastSale.get(String(p.id)) ?? null;
    const since = last ?? firstEntry.get(String(p.id)) ?? (p.created_at ? new Date(p.created_at) : today);
    const days = Math.floor((today.getTime() - since.getTime()) / 86_400_000);
    if (days < minDays) continue;
    const cost = unitCostOf(p, stockCost);
    rows.push({ product: p, stock, value: cost === null ? null : cost * stock, lastSale: last, since, days });
  }
  return rows.sort((a, b) => (b.value ?? 0) - (a.value ?? 0) || b.days - a.days);
}
