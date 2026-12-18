'use client';

import ClearSearchButton from '@/app/components/ClearSearchButton';
import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import BottomNav from '@/app/components/BottomNav';
import { createClient } from '@/utils/supabase/client';
import { errorText, formatMoney, loadLastEntryCosts, parseMoney, rememberEntryCosts } from '@/lib/finance';
import BarcodeScanner, { type BarcodeKind, type ScanFeedback } from '@/app/components/BarcodeScanner';
import { productSubtitle } from '@/lib/productKinds';
import BrandSelect, { type Brand } from '@/app/dashboard/BrandSelect';

const supabase = createClient();
const LOCATION_KEY = 'inventory-location';

type Mode = 'out' | 'in';

interface Product {
  id: string;
  name: string;
  barcode: string | null;
  brand_id: string | null;
  unit_cost: number | null;
  unit_price: number | null;
  image_url?: string | null;
  size_ml?: number | null;
  kind?: string | null;
  gender?: string | null;
}

/** Unidades de un producto al mismo precio por unidad */
interface Part {
  quantity: number;
  /** Costo (al recibir) o precio (al vender) por unidad, tal como se escribe */
  unit: string;
}

/** Un producto de la lista; se puede dividir en partes con precios distintos */
interface Line {
  product: Product;
  parts: Part[];
}

const lineQty = (l: Line) => l.parts.reduce((acc, p) => acc + p.quantity, 0);
/** Importe de una parte, redondeado a centavos; null si falta el precio */
const partTotal = (p: Part): number | null => {
  const unit = parseMoney(p.unit);
  return unit === null ? null : Math.round(unit * p.quantity * 100) / 100;
};
const lineTotal = (l: Line) => l.parts.reduce((acc, p) => acc + (partTotal(p) ?? 0), 0);

const inputClass =
  'w-full bg-zinc-950 border border-zinc-800 rounded-xl px-4 py-3 text-base text-zinc-100 placeholder-zinc-500 focus:outline-none focus:ring-2 focus:ring-zinc-700';

const normalize = (text: string) =>
  text.normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase().trim();

export default function QuickPage() {
  const [mode, setMode] = useState<Mode>('out');
  const [locations, setLocations] = useState<{ id: string; name: string }[]>([]);
  const [locationId, setLocationId] = useState('');
  const [products, setProducts] = useState<Product[]>([]);
  const [brands, setBrands] = useState<Brand[]>([]);
  const [stock, setStock] = useState<Record<string, number>>({});
  const [lines, setLines] = useState<Line[]>([]);
  const [loadError, setLoadError] = useState<string | null>(null);

  const [isScanning, setIsScanning] = useState(false);
  const [scanFeedback, setScanFeedback] = useState<ScanFeedback | null>(null);
  const [unknownCode, setUnknownCode] = useState<string | null>(null);
  const [unknownKind, setUnknownKind] = useState<BarcodeKind>('manual');
  const [search, setSearch] = useState('');

  const [newName, setNewName] = useState('');
  const [newBrandId, setNewBrandId] = useState('');
  const [newCost, setNewCost] = useState('');
  const [newPrice, setNewPrice] = useState('');
  const [assignSearch, setAssignSearch] = useState('');

  const [isSaving, setIsSaving] = useState(false);
  const [message, setMessage] = useState<{ text: string; error: boolean } | null>(null);

  const brandName = (id: string | null) => brands.find((b) => b.id === id)?.name;

  // Lo que pagaste la última vez por cada producto (para rellenar el costo al recibir)
  const [lastCost, setLastCost] = useState<Map<string, number>>(new Map());
  useEffect(() => {
    loadLastEntryCosts(supabase)
      .then(setLastCost)
      .catch((err) => console.error('No se pudo leer el último costo:', err));
  }, []);

  const loadCatalog = useCallback(async () => {
    try {
      setLoadError(null);
      const [loc, prod, br] = await Promise.all([
        supabase.from('locations').select('id, name').order('name'),
        supabase
          .from('products')
          .select('id, name, barcode, brand_id, unit_cost, unit_price, image_url, size_ml, kind, gender')
          .is('archived_at', null)
          .order('name'),
        supabase.from('brands').select('id, name').order('name'),
      ]);
      if (loc.error) throw loc.error;
      if (prod.error) throw prod.error;
      if (br.error) throw br.error;
      setLocations(loc.data ?? []);
      setProducts((prod.data ?? []) as Product[]);
      setBrands(br.data ?? []);

      let saved: string | null = null;
      try {
        saved = localStorage.getItem(LOCATION_KEY);
      } catch {
        // Sin almacenamiento: se usa la primera ubicación
      }
      const list = loc.data ?? [];
      setLocationId((current) => current || (list.find((l) => String(l.id) === saved) ?? list[0])?.id || '');
    } catch (err: unknown) {
      setLoadError(errorText(err, 'No se pudo cargar el catálogo.'));
    }
  }, []);

  const loadStock = useCallback(async (location: string) => {
    if (!location) return;
    const { data, error } = await supabase.from('inventory').select('product_id, quantity').eq('location_id', location);
    if (error) {
      setLoadError(errorText(error, 'No se pudo cargar el stock.'));
      return;
    }
    const map: Record<string, number> = {};
    for (const row of data ?? []) map[row.product_id] = (map[row.product_id] ?? 0) + row.quantity;
    setStock(map);
  }, []);

  useEffect(() => {
    loadCatalog();
  }, [loadCatalog]);

  useEffect(() => {
    loadStock(locationId);
  }, [locationId, loadStock]);

  const changeLocation = (id: string) => {
    setLocationId(id);
    try {
      localStorage.setItem(LOCATION_KEY, id);
    } catch {
      // La ubicación cambia aunque no se recuerde
    }
  };

  const unitAmount = useCallback(
    (p: Product, m: Mode) => (m === 'in' ? lastCost.get(String(p.id)) ?? p.unit_cost : p.unit_price),
    [lastCost]
  );
  /** Precio por unidad del catálogo, como texto para el campo */
  const catalogUnit = useCallback(
    (p: Product, m: Mode) => {
      const unit = unitAmount(p, m);
      return unit == null || !(Number(unit) > 0) ? '' : String(Number(unit));
    },
    [unitAmount]
  );

  const addProduct = useCallback(
    (product: Product) => {
      setMessage(null);
      setLines((prev) => {
        const found = prev.find((l) => l.product.id === product.id);
        if (found) {
          // Cada lectura suma a la última parte (la que se está llenando)
          return prev.map((l) => {
            if (l !== found) return l;
            const parts = l.parts.map((p, i) => (i === l.parts.length - 1 ? { ...p, quantity: p.quantity + 1 } : p));
            return { ...l, parts };
          });
        }
        return [...prev, { product, parts: [{ quantity: 1, unit: catalogUnit(product, mode) }] }];
      });
    },
    [mode, catalogUnit]
  );

  // La lista más reciente, para contar bien aunque lleguen dos lecturas seguidas
  const linesRef = useRef(lines);
  linesRef.current = lines;

  const handleCode = (code: string, kind: BarcodeKind = 'manual') => {
    const product = products.find((p) => p.barcode === code);
    if (product) {
      const current = linesRef.current;
      const existing = current.find((l) => l.product.id === product.id);
      const count = (existing ? lineQty(existing) : 0) + 1;
      const units = current.reduce((acc, l) => acc + lineQty(l), 0) + 1;
      linesRef.current = existing
        ? current.map((l) =>
            l === existing
              ? { ...l, parts: l.parts.map((p, i) => (i === l.parts.length - 1 ? { ...p, quantity: p.quantity + 1 } : p)) }
              : l
          )
        : [...current, { product, parts: [{ quantity: 1, unit: '' }] }];
      addProduct(product);
      const available = stock[product.id] ?? 0;
      setScanFeedback({
        id: Date.now(),
        title: product.name,
        subtitle: productSubtitle(product, brandName(product.brand_id)),
        imageUrl: product.image_url,
        count,
        tone: mode === 'out' ? 'sale' : 'in',
        summary: `${units} ${units === 1 ? 'producto' : 'productos'} en ${mode === 'out' ? 'el carrito' : 'la lista'}`,
        warning: mode === 'out' && count > available ? `Solo hay ${available} en stock aquí` : null,
      });
      return;
    }
    // Código desconocido: se cierra la cámara para registrarlo
    setIsScanning(false);
    setUnknownCode(code);
    setUnknownKind(kind);
    setNewName('');
    setNewBrandId('');
    setNewCost('');
    setNewPrice('');
    setAssignSearch('');
  };

  const switchMode = (next: Mode) => {
    if (next === mode) return;
    if (lines.length > 0 && !confirm('Cambiar de modo vacía la lista actual. ¿Continuar?')) return;
    setLines([]);
    setMessage(null);
    setMode(next);
  };

  const changeLine = (id: string, change: (parts: Part[]) => Part[]) =>
    setLines((prev) => prev.map((l) => (l.product.id === id ? { ...l, parts: change(l.parts) } : l)));

  const updatePart = (id: string, index: number, change: Partial<Part>) =>
    changeLine(id, (parts) => parts.map((p, i) => (i === index ? { ...p, ...change } : p)));

  /**
   * En la primera parte, + y − cambian cuántas unidades hay.
   * En una parte extra, mueven unidades desde/hacia la primera: el total escaneado no cambia.
   */
  const increasePart = (id: string, index: number) =>
    changeLine(id, (parts) =>
      parts.map((p, i) => {
        if (i === index) return { ...p, quantity: p.quantity + 1 };
        if (index > 0 && i === 0 && p.quantity > 1) return { ...p, quantity: p.quantity - 1 };
        return p;
      })
    );

  const decreasePart = (id: string, index: number) =>
    changeLine(id, (parts) => {
      if (index === 0) {
        return parts[0].quantity > 1 ? parts.map((p, i) => (i === 0 ? { ...p, quantity: p.quantity - 1 } : p)) : parts;
      }
      const back = parts.map((p, i) => (i === 0 ? { ...p, quantity: p.quantity + 1 } : i === index ? { ...p, quantity: p.quantity - 1 } : p));
      return back.filter((p) => p.quantity > 0);
    });

  /** Dividir: pasa una unidad a una parte nueva con otro precio */
  const splitLine = (id: string) =>
    changeLine(id, (parts) => {
      // La unidad sale de la primera parte (o de otra que tenga más de una)
      const from = parts[0].quantity > 1 ? 0 : parts.findIndex((p) => p.quantity > 1);
      const moved = from === -1 ? parts : parts.map((p, i) => (i === from ? { ...p, quantity: p.quantity - 1 } : p));
      return [...moved, { quantity: 1, unit: '' }];
    });

  /** Quitar una parte extra: sus unidades vuelven a la parte de arriba */
  const mergePart = (id: string, index: number) =>
    changeLine(id, (parts) => {
      if (index === 0 || parts.length < 2) return parts;
      const target = index - 1;
      return parts
        .map((p, i) => (i === target ? { ...p, quantity: p.quantity + parts[index].quantity } : p))
        .filter((_, i) => i !== index);
    });

  const assignCode = async (product: Product) => {
    if (!unknownCode) return;
    try {
      setIsSaving(true);
      const { data, error } = await supabase
        .from('products')
        .update({ barcode: unknownCode })
        .eq('id', product.id)
        .select('id, name, barcode, brand_id, unit_cost, unit_price, image_url, size_ml, kind, gender');
      if (error) throw error.code === '23505' ? new Error('Ese código ya pertenece a otro producto.') : error;
      if (!data?.length) throw new Error('No se guardó el código. Actualiza la página.');
      const updated = data[0] as Product;
      setProducts((prev) => prev.map((p) => (p.id === updated.id ? updated : p)));
      setUnknownCode(null);
      addProduct(updated);
    } catch (err: unknown) {
      setMessage({ text: errorText(err, 'No se pudo asignar el código.'), error: true });
    } finally {
      setIsSaving(false);
    }
  };

  const createProduct = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!unknownCode) return;
    const cost = parseMoney(newCost);
    const price = parseMoney(newPrice);
    if (!newName.trim() || cost === null || price === null) {
      setMessage({ text: 'Indica nombre, costo y precio de venta.', error: true });
      return;
    }
    try {
      setIsSaving(true);
      setMessage(null);
      const { data, error } = await supabase.rpc('create_product', {
        p_name: newName.trim(),
        p_description: '',
        p_image_url: null,
        p_unit_cost: cost,
        p_unit_price: price,
        p_location: locationId,
        p_stock: 0,
        p_brand: newBrandId || null,
        p_barcode: unknownCode,
      });
      if (error) throw error;
      const created = (Array.isArray(data) ? data[0] : data) as Product;
      setProducts((prev) => [...prev, created].sort((a, b) => a.name.localeCompare(b.name, 'es')));
      setUnknownCode(null);
      addProduct(created);
    } catch (err: unknown) {
      setMessage({ text: errorText(err, 'No se pudo crear el producto.'), error: true });
    } finally {
      setIsSaving(false);
    }
  };

  const confirmAll = async () => {
    // Cada parte se guarda como una entrada o venta propia, con su precio
    const items = lines.flatMap((l) =>
      l.parts.map((p) => ({ product: l.product.id, quantity: p.quantity, total: partTotal(p) }))
    );
    const missing = lines.find((l) => l.parts.some((p) => partTotal(p) === null));
    if (missing) {
      setMessage({
        text: `Falta el ${mode === 'out' ? 'precio de venta' : 'costo'} de ${missing.product.name}.`,
        error: true,
      });
      return;
    }
    try {
      setIsSaving(true);
      setMessage(null);
      const { error } = await supabase.rpc('register_movements', { p_location: locationId, p_type: mode, p_items: items });
      if (error) throw error;
      if (mode === 'in') {
        // La ficha y el próximo relleno usan el costo de esta compra (el de la última fila de cada producto)
        const costs = lines
          .map((l) => ({ product: String(l.product.id), unit: parseMoney(l.parts[l.parts.length - 1].unit) }))
          .filter((c): c is { product: string; unit: number } => c.unit !== null);
        await rememberEntryCosts(supabase, costs.filter((c) => Number(products.find((p) => String(p.id) === c.product)?.unit_cost) !== c.unit));
        setLastCost((prev) => {
          const next = new Map(prev);
          for (const c of costs) next.set(c.product, c.unit);
          return next;
        });
        setProducts((prev) =>
          prev.map((p) => {
            const c = costs.find((x) => x.product === String(p.id));
            return c ? { ...p, unit_cost: c.unit } : p;
          })
        );
      }
      const units = lines.reduce((acc, l) => acc + lineQty(l), 0);
      const amount = items.reduce((acc, i) => acc + (i.total ?? 0), 0);
      setMessage({
        text: `${mode === 'out' ? 'Venta registrada' : 'Entrada registrada'}: ${units} ${
          units === 1 ? 'unidad' : 'unidades'
        } por ${formatMoney(amount)}.`,
        error: false,
      });
      setLines([]);
      await loadStock(locationId);
    } catch (err: unknown) {
      setMessage({ text: errorText(err, 'No se pudo registrar. No se guardó nada.'), error: true });
    } finally {
      setIsSaving(false);
    }
  };

  const searchResults = useMemo(() => {
    const terms = normalize(search).split(/\s+/).filter(Boolean);
    if (terms.length === 0) return [];
    return products
      .filter((p) => {
        const text = normalize(`${p.name} ${brandName(p.brand_id) ?? ''} ${p.barcode ?? ''}`);
        return terms.every((t) => text.includes(t));
      })
      .slice(0, 8);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [search, products, brands]);

  const assignResults = useMemo(() => {
    const terms = normalize(assignSearch).split(/\s+/).filter(Boolean);
    return products
      .filter((p) => !p.barcode)
      .filter((p) => terms.every((t) => normalize(`${p.name} ${brandName(p.brand_id) ?? ''}`).includes(t)))
      .slice(0, 8);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [assignSearch, products, brands]);

  const total = lines.reduce((acc, l) => acc + lineTotal(l), 0);
  const units = lines.reduce((acc, l) => acc + lineQty(l), 0);
  const isSale = mode === 'out';

  return (
    <div className="min-h-screen bg-zinc-950 text-zinc-100 flex flex-col font-sans safe-page">
      <main className="w-full max-w-2xl mx-auto safe-main space-y-5">
        <header className="space-y-4">
          <h1 className="text-2xl font-extrabold tracking-tight">{isSale ? 'Venta rápida' : 'Recibir mercancía'}</h1>

          <div role="tablist" aria-label="Tipo de operación" className="grid grid-cols-2 gap-1 p-1 bg-zinc-900 border border-zinc-800 rounded-2xl">
            {(['out', 'in'] as const).map((m) => (
              <button
                key={m}
                type="button"
                role="tab"
                aria-selected={mode === m}
                onClick={() => switchMode(m)}
                className={`py-2.5 rounded-xl text-sm font-semibold ${
                  mode === m ? (m === 'out' ? 'bg-rose-600 text-white' : 'bg-emerald-600 text-white') : 'text-zinc-400'
                }`}
              >
                {m === 'out' ? 'Vender' : 'Recibir'}
              </button>
            ))}
          </div>

          <label className="block text-xs text-zinc-400">
            Ubicación
            <select
              value={locationId}
              onChange={(e) => changeLocation(e.target.value)}
              disabled={lines.length > 0}
              className={`${inputClass} mt-1.5 appearance-none disabled:opacity-60`}
            >
              {locations.map((l) => (
                <option key={l.id} value={l.id}>
                  {l.name}
                </option>
              ))}
            </select>
          </label>
          {lines.length > 0 && <p className="text-xs text-zinc-500 -mt-2">Vacía la lista para cambiar de ubicación.</p>}

          {loadError && (
            <p role="alert" className="p-3 rounded-xl bg-rose-500/10 border border-rose-500/20 text-sm text-rose-300">
              {loadError}
            </p>
          )}
        </header>

        <button
          type="button"
          disabled={!locationId}
          onClick={() => {
            setScanFeedback(null);
            setIsScanning(true);
          }}
          className="w-full py-4 rounded-2xl bg-zinc-100 text-zinc-950 font-bold flex items-center justify-center gap-2 disabled:opacity-50"
        >
          <svg className="w-5 h-5 stroke-current" fill="none" viewBox="0 0 24 24" aria-hidden="true">
            <path strokeLinecap="round" strokeLinejoin="round" strokeWidth="2" d="M4 7V5a1 1 0 011-1h2M17 4h2a1 1 0 011 1v2M20 17v2a1 1 0 01-1 1h-2M7 20H5a1 1 0 01-1-1v-2M8 8v8M11 8v8M14 8v8M17 8v8" />
          </svg>
          Escanear productos
        </button>

        <div className="relative">
          <input
            type="search"
            aria-label="Agregar producto por nombre"
            placeholder="O busca por nombre para agregar"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            className={`${inputClass} pr-11`}
          />
          <ClearSearchButton value={search} onClear={() => setSearch('')} />
          {searchResults.length > 0 && (
            <ul className="absolute z-20 left-0 right-0 mt-1 bg-zinc-900 border border-zinc-800 rounded-xl overflow-hidden shadow-2xl">
              {searchResults.map((p) => (
                <li key={p.id}>
                  <button
                    type="button"
                    onClick={() => {
                      addProduct(p);
                      setSearch('');
                    }}
                    className="w-full px-4 py-3 text-left text-sm hover:bg-zinc-800 flex justify-between gap-3"
                  >
                    <span className="min-w-0 break-words">
                      {p.name}
                      <span className="block text-xs text-zinc-500">{brandName(p.brand_id) ?? 'Sin marca'}</span>
                    </span>
                    {isSale && <span className="text-xs text-zinc-400 shrink-0">{stock[p.id] ?? 0} en stock</span>}
                  </button>
                </li>
              ))}
            </ul>
          )}
        </div>

        {message && (
          <p
            role={message.error ? 'alert' : 'status'}
            className={`p-3 rounded-xl border text-sm ${
              message.error
                ? 'bg-rose-500/10 border-rose-500/20 text-rose-300'
                : 'bg-emerald-500/10 border-emerald-500/20 text-emerald-300'
            }`}
          >
            {message.text}
          </p>
        )}

        <section className="bg-zinc-900 border border-zinc-800 rounded-2xl overflow-hidden">
          <h2 className="p-4 font-bold border-b border-zinc-800">
            {isSale ? 'Carrito' : 'Mercancía recibida'} {lines.length > 0 && `(${units})`}
          </h2>
          {lines.length === 0 ? (
            <p className="p-8 text-center text-sm text-zinc-500">
              Escanea o busca productos para {isSale ? 'venderlos' : 'darles entrada'}.
            </p>
          ) : (
            <ul className="divide-y divide-zinc-800/70">
              {lines.map((l) => {
                const available = stock[l.product.id] ?? 0;
                const qty = lineQty(l);
                const short = isSale && qty > available;
                const isSplit = l.parts.length > 1;
                return (
                  <li key={l.product.id} className="p-4 space-y-3">
                    <div className="flex justify-between gap-3">
                      <div className="w-12 h-12 shrink-0 rounded-xl overflow-hidden bg-zinc-800 border border-zinc-700/60 flex items-center justify-center">
                        {l.product.image_url ? (
                          // eslint-disable-next-line @next/next/no-img-element
                          <img src={l.product.image_url} alt="" className="w-full h-full object-cover" loading="lazy" />
                        ) : (
                          <span className="text-[10px] font-bold text-zinc-400">{l.product.name.slice(0, 2).toUpperCase()}</span>
                        )}
                      </div>
                      <div className="min-w-0 flex-1">
                        <p className="font-semibold break-words">{l.product.name}</p>
                        <p className={`text-xs mt-0.5 ${short ? 'text-rose-400' : 'text-zinc-500'}`}>
                          {brandName(l.product.brand_id) ?? 'Sin marca'} · {available} en stock
                          {short ? ' (insuficiente)' : ''}
                        </p>
                      </div>
                      <button
                        type="button"
                        aria-label={`Quitar ${l.product.name}`}
                        onClick={() => setLines((prev) => prev.filter((x) => x.product.id !== l.product.id))}
                        className="text-xs text-zinc-500 hover:text-rose-400 shrink-0"
                      >
                        Quitar
                      </button>
                    </div>
                    <div className="space-y-2">
                      <div className="flex gap-2 text-[11px] font-semibold text-zinc-500">
                        <span className="w-[8.25rem] shrink-0">Unidades</span>
                        <span className="flex-1">{isSale ? 'Precio por unidad' : 'Costo por unidad'}</span>
                      </div>
                      {l.parts.map((part, index) => {
                        const amount = partTotal(part);
                        return (
                          <div key={index} className="flex items-center gap-2">
                            <div className="flex items-center bg-zinc-950 border border-zinc-800 rounded-xl shrink-0">
                              <button
                                type="button"
                                aria-label="Restar uno"
                                disabled={index === 0 && part.quantity <= 1}
                                onClick={() => decreasePart(l.product.id, index)}
                                className="w-11 h-11 text-xl disabled:opacity-30"
                              >
                                −
                              </button>
                              <span className="w-8 text-center font-bold" aria-label="Cantidad">
                                {part.quantity}
                              </span>
                              <button
                                type="button"
                                aria-label="Sumar uno"
                                onClick={() => increasePart(l.product.id, index)}
                                className="w-11 h-11 text-xl"
                              >
                                +
                              </button>
                            </div>
                            <label className="flex-1 min-w-0 relative">
                              <span className="sr-only">{isSale ? 'Precio por unidad' : 'Costo por unidad'}</span>
                              <span className="absolute left-3 top-1/2 -translate-y-1/2 text-zinc-500 pointer-events-none">$</span>
                              <input
                                type="text"
                                inputMode="decimal"
                                min="0"
                                step="0.01"
                                placeholder="c/u"
                                value={part.unit}
                                autoFocus={isSplit && index === l.parts.length - 1 && part.unit === ''}
                                onChange={(e) => updatePart(l.product.id, index, { unit: e.target.value })}
                                className={`${inputClass} pl-7 pr-10 ${amount === null ? 'border-amber-500/50' : ''}`}
                              />
                              <span className="absolute right-3 top-1/2 -translate-y-1/2 text-xs text-zinc-500 pointer-events-none">c/u</span>
                            </label>
                            {isSplit && index > 0 && (
                              <button
                                type="button"
                                aria-label="Quitar esta división"
                                onClick={() => mergePart(l.product.id, index)}
                                className="w-8 h-11 shrink-0 text-zinc-500 hover:text-rose-400"
                              >
                                ✕
                              </button>
                            )}
                          </div>
                        );
                      })}
                      <div className="flex items-center justify-between gap-3 pt-1">
                        <button
                          type="button"
                          onClick={() => splitLine(l.product.id)}
                          className="text-xs font-semibold text-sky-400 hover:text-sky-300"
                        >
                          ＋ Otro {isSale ? 'precio' : 'costo'}
                        </button>
                        <span className="text-sm text-zinc-400 text-right">
                          {qty} {qty === 1 ? 'ud.' : 'uds.'} ={' '}
                          <b className="text-zinc-100">
                            {l.parts.some((p) => partTotal(p) === null) ? 'falta precio' : formatMoney(lineTotal(l))}
                          </b>
                        </span>
                      </div>
                      {isSplit && (
                        <p className="text-[11px] text-zinc-500">
                          Los + y − de abajo pasan unidades desde el primer {isSale ? 'precio' : 'costo'}.{' '}
                          {l.parts
                            .map((p) => `${p.quantity} a ${parseMoney(p.unit) === null ? '¿?' : formatMoney(parseMoney(p.unit)!)}`)
                            .join(' + ')}
                        </p>
                      )}
                    </div>
                  </li>
                );
              })}
            </ul>
          )}
          {lines.length > 0 && (
            <div className="p-4 border-t border-zinc-800 space-y-3">
              <div className="flex justify-between font-semibold">
                <span>Total</span>
                <span>{formatMoney(total)}</span>
              </div>
              <button
                type="button"
                disabled={isSaving}
                onClick={confirmAll}
                className={`w-full py-4 rounded-xl text-white font-bold disabled:opacity-50 ${
                  isSale ? 'bg-rose-600 hover:bg-rose-500' : 'bg-emerald-600 hover:bg-emerald-500'
                }`}
              >
                {isSaving ? 'Guardando...' : isSale ? `Confirmar venta (${units})` : `Confirmar entrada (${units})`}
              </button>
              <button
                type="button"
                disabled={isSaving}
                onClick={() => confirm('¿Vaciar la lista?') && setLines([])}
                className="w-full py-2 text-sm text-zinc-400"
              >
                Vaciar lista
              </button>
            </div>
          )}
        </section>
      </main>
      <BottomNav active="scan" />

      {isScanning && (
        <BarcodeScanner continuous onDetected={handleCode} onClose={() => setIsScanning(false)} feedback={scanFeedback} />
      )}

      {unknownCode && (
        <div role="dialog" aria-modal="true" aria-labelledby="unknown-title" className="fixed inset-0 z-50 flex items-center justify-center safe-overlay">
          <div className="fixed inset-0 bg-black/75" onClick={() => !isSaving && setUnknownCode(null)} />
          <div className="relative w-full max-w-md bg-zinc-900 border border-zinc-800 rounded-3xl p-6 space-y-5 safe-modal overflow-y-auto">
            <div>
              <h2 id="unknown-title" className="text-lg font-bold">
                Código no registrado
              </h2>
              <p className="text-sm text-zinc-400 mt-1 font-mono break-all">
                {unknownCode}
                {unknownKind !== 'manual' && <span className="ml-2 font-sans text-xs text-zinc-500">({unknownKind})</span>}
              </p>
              {(unknownKind === 'Code 128' || unknownKind === 'QR' || unknownKind === 'otro') && (
                <p className="mt-2 p-3 rounded-xl bg-amber-500/10 border border-amber-500/30 text-xs text-amber-200">
                  Este no parece el código del producto. Si la caja tiene varios códigos, escanea el que tiene 13 números
                  debajo (EAN), normalmente en la parte de atrás. Pulsa «Ignorar este código» y vuelve a intentarlo.
                </p>
              )}
            </div>

            {message?.error && (
              <p role="alert" className="text-sm text-rose-400">
                {message.text}
              </p>
            )}

            <div className="space-y-2">
              <p className="text-sm font-semibold">Asignarlo a un producto existente</p>
              <input
                type="search"
                aria-label="Buscar producto sin código"
                placeholder="Buscar producto sin código"
                value={assignSearch}
                onChange={(e) => setAssignSearch(e.target.value)}
                className={`${inputClass} pr-11`}
              />
              <ul className="max-h-48 overflow-y-auto divide-y divide-zinc-800 border border-zinc-800 rounded-xl">
                {assignResults.length === 0 ? (
                  <li className="p-3 text-sm text-zinc-500">No hay productos sin código que coincidan.</li>
                ) : (
                  assignResults.map((p) => (
                    <li key={p.id}>
                      <button
                        type="button"
                        disabled={isSaving}
                        onClick={() => assignCode(p)}
                        className="w-full p-3 text-left text-sm hover:bg-zinc-800 disabled:opacity-50"
                      >
                        {p.name}
                        <span className="block text-xs text-zinc-500">{brandName(p.brand_id) ?? 'Sin marca'}</span>
                      </button>
                    </li>
                  ))
                )}
              </ul>
            </div>

            {!isSale && (
              <form onSubmit={createProduct} className="space-y-3 pt-4 border-t border-zinc-800">
                <p className="text-sm font-semibold">O crear un producto nuevo</p>
                <input
                  required
                  aria-label="Nombre del producto"
                  placeholder="Nombre del producto"
                  value={newName}
                  onChange={(e) => setNewName(e.target.value)}
                  className={inputClass}
                />
                <BrandSelect
                  label="Marca"
                  brands={brands}
                  value={newBrandId}
                  onChange={setNewBrandId}
                  onBrandCreated={(b) => setBrands((prev) => [...prev, b].sort((x, y) => x.name.localeCompare(y.name, 'es')))}
                  className={inputClass}
                />
                <div className="grid grid-cols-2 gap-3">
                  <label className="text-xs font-semibold text-zinc-300">
                    Costo por unidad
                    <input
                      type="text"
                      inputMode="decimal"
                      min="0"
                      step="0.01"
                      required
                      value={newCost}
                      onChange={(e) => setNewCost(e.target.value)}
                      className={`${inputClass} mt-1.5`}
                    />
                  </label>
                  <label className="text-xs font-semibold text-zinc-300">
                    Precio de venta
                    <input
                      type="text"
                      inputMode="decimal"
                      min="0"
                      step="0.01"
                      required
                      value={newPrice}
                      onChange={(e) => setNewPrice(e.target.value)}
                      className={`${inputClass} mt-1.5`}
                    />
                  </label>
                </div>
                <button type="submit" disabled={isSaving} className="w-full py-3 rounded-xl bg-emerald-600 text-white font-semibold disabled:opacity-50">
                  {isSaving ? 'Guardando...' : 'Crear y agregar a la lista'}
                </button>
              </form>
            )}

            <button type="button" disabled={isSaving} onClick={() => setUnknownCode(null)} className="w-full py-2 text-sm text-zinc-400">
              Ignorar este código
            </button>
          </div>
        </div>
      )}
    </div>
  );
}
