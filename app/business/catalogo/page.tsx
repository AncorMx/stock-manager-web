'use client';

import Image from 'next/image';
import Link from 'next/link';
import { useCallback, useEffect, useMemo, useState } from 'react';
import BottomNav from '@/app/components/BottomNav';
import ClearSearchButton from '@/app/components/ClearSearchButton';
import { createClient } from '@/utils/supabase/client';
import { errorText, parseMoney } from '@/lib/finance';
import { totalsByProduct, type StockRow } from '@/lib/business';
import { productSubtitle } from '@/lib/productKinds';
import { catalogPhoto, normalizeWhatsapp } from '@/lib/catalog';

const supabase = createClient();

interface Settings {
  title: string;
  whatsapp: string | null;
  is_published: boolean;
}
interface Row {
  id: string;
  name: string;
  brand_id: string | null;
  size_ml: number | null;
  kind: string | null;
  gender: string | null;
  image_url: string | null;
  unit_price: number | string | null;
  in_catalog: boolean;
  catalog_hide_price: boolean;
}

const inputClass =
  'w-full bg-zinc-950 border border-zinc-800 rounded-xl py-3 text-base text-zinc-100 placeholder-zinc-500 focus:outline-none focus:ring-2 focus:ring-zinc-700';
const cardClass = 'bg-zinc-900 rounded-2xl p-4';

function Switch({
  on,
  label,
  onChange,
  disabled,
}: {
  on: boolean;
  label: string;
  onChange: () => void;
  disabled?: boolean;
}) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={on}
      aria-label={label}
      disabled={disabled}
      onClick={onChange}
      className="h-11 w-14 shrink-0 flex items-center justify-center disabled:opacity-50"
    >
      <span className={`w-12 h-7 rounded-full p-0.5 transition-colors ${on ? 'bg-emerald-600' : 'bg-zinc-700'}`}>
        <span className={`block w-6 h-6 rounded-full bg-white transition-transform ${on ? 'translate-x-5' : ''}`} />
      </span>
    </button>
  );
}

/** Precio editable: se guarda al salir del campo */
function PriceField({ row, onSave }: { row: Row; onSave: (price: number | null) => Promise<boolean> }) {
  const saved = row.unit_price === null ? '' : String(Number(row.unit_price));
  const [text, setText] = useState(saved);
  const [state, setState] = useState<'idle' | 'saving' | 'saved' | 'error'>('idle');
  useEffect(() => setText(saved), [saved]);

  const commit = async () => {
    // "1,299" es mil doscientos noventa y nueve, no 1.299
    const price = parseMoney(text.replace(/,(?=\d{3}(\D|$))/g, ''));
    if (text.trim() !== '' && price === null) {
      setState('error');
      return;
    }
    if (price === (saved === '' ? null : Number(saved))) {
      setText(saved);
      setState('idle');
      return;
    }
    setState('saving');
    setState((await onSave(price)) ? 'saved' : 'error');
  };

  return (
    <div className="flex-1 min-w-0">
      <div className="relative">
        <span className="absolute left-3 top-1/2 -translate-y-1/2 text-zinc-500">$</span>
        <input
          type="text"
          inputMode="decimal"
          aria-label={`Precio de ${row.name}`}
          placeholder="Sin precio"
          value={text}
          onChange={(e) => {
            setText(e.target.value);
            setState('idle');
          }}
          onBlur={commit}
          onKeyDown={(e) => e.key === 'Enter' && e.currentTarget.blur()}
          className={`${inputClass} pl-7 pr-3 ${state === 'error' ? 'border-rose-500' : ''}`}
        />
      </div>
      <p aria-live="polite" className={`text-xs mt-1 ${state === 'error' ? 'text-rose-400' : 'text-emerald-400'}`}>
        {state === 'saving' && 'Guardando…'}
        {state === 'saved' && 'Guardado'}
        {state === 'error' && 'No se guardó. Revisa el precio.'}
      </p>
    </div>
  );
}

export default function CatalogAdminPage() {
  const [settings, setSettings] = useState<Settings | null>(null);
  const [title, setTitle] = useState('');
  const [phone, setPhone] = useState('');
  const [rows, setRows] = useState<Row[]>([]);
  const [brands, setBrands] = useState<{ id: string; name: string }[]>([]);
  const [stock, setStock] = useState<StockRow[]>([]);
  const [search, setSearch] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [message, setMessage] = useState<string | null>(null);
  const [isSaving, setIsSaving] = useState(false);
  const [link, setLink] = useState('/catalogo');

  useEffect(() => setLink(`${window.location.origin}/catalogo`), []);

  const load = useCallback(async () => {
    const [set, prod, br, inv] = await Promise.all([
      supabase.from('catalog_settings').select('title, whatsapp, is_published'),
      supabase
        .from('products')
        .select('id, name, brand_id, size_ml, kind, gender, image_url, unit_price, in_catalog, catalog_hide_price')
        .is('archived_at', null)
        .order('name'),
      supabase.from('brands').select('id, name'),
      supabase.from('inventory').select('product_id, location_id, quantity'),
    ]);
    if ([set, prod].some((r) => ['42P01', '42703', 'PGRST205'].includes(r.error?.code ?? ''))) {
      setError('Falta ejecutar supabase/catalog.sql en Supabase.');
      return;
    }
    const failed = [set, prod, br, inv].find((r) => r.error);
    const first = set.data?.[0] as Settings | undefined;
    if (failed || !first) {
      setError(errorText(failed?.error, 'No se pudo cargar el catálogo.'));
      return;
    }
    setSettings(first);
    setTitle(first.title);
    setPhone(first.whatsapp ?? '');
    setRows((prod.data ?? []) as Row[]);
    setBrands(br.data ?? []);
    setStock((inv.data ?? []) as StockRow[]);
  }, []);
  useEffect(() => {
    load();
  }, [load]);

  const saveSettings = async (change: Partial<Settings>, done: string) => {
    setIsSaving(true);
    setMessage(null);
    const { data, error: err } = await supabase.from('catalog_settings').update(change).eq('id', true).select();
    setIsSaving(false);
    if (err || !data?.length) {
      setMessage('No se guardó. Vuelve a intentarlo.');
      return;
    }
    setSettings((s) => (s ? { ...s, ...change } : s));
    setMessage(done);
  };

  const saveInfo = () => {
    const whatsapp = phone.trim() ? normalizeWhatsapp(phone) : null;
    if (!title.trim()) {
      setMessage('Escribe el nombre del catálogo.');
      return;
    }
    if (phone.trim() && !whatsapp) {
      setMessage('El WhatsApp debe tener 10 dígitos, o la lada del país y el número.');
      return;
    }
    setPhone(whatsapp ?? '');
    saveSettings({ title: title.trim(), whatsapp }, 'Datos guardados.');
  };

  const saveRow = async (id: string, change: Partial<Row>) => {
    const { data, error: err } = await supabase.from('products').update(change).eq('id', id).select('id');
    if (err || !data?.length) {
      setMessage('No se guardó el cambio. Vuelve a intentarlo.');
      return false;
    }
    setRows((prev) => prev.map((r) => (r.id === id ? { ...r, ...change } : r)));
    return true;
  };

  const share = async () => {
    try {
      if (navigator.share) {
        await navigator.share({ title: settings?.title, url: link });
      } else {
        await navigator.clipboard.writeText(link);
        setMessage('Link copiado.');
      }
    } catch (err) {
      if ((err as Error).name !== 'AbortError') setMessage(`No se pudo compartir. Copia el link: ${link}`);
    }
  };

  const totals = useMemo(() => totalsByProduct(stock), [stock]);
  const inStock = (r: Row) => (totals.get(String(r.id)) ?? 0) > 0;
  const brandName = (id: string | null) => brands.find((b) => b.id === id)?.name;

  const visible = rows.filter((r) => r.in_catalog && inStock(r));
  const withoutPrice = visible.filter((r) => !r.catalog_hide_price && !(Number(r.unit_price) > 0)).length;
  const withoutPhoto = visible.filter((r) => !catalogPhoto(r.image_url)).length;

  const term = search.trim().toLowerCase();
  const shown = rows
    .filter((r) => `${r.name} ${brandName(r.brand_id) ?? ''}`.toLowerCase().includes(term))
    .sort((a, b) => Number(inStock(b)) - Number(inStock(a)));

  return (
    <div className="min-h-screen bg-zinc-950 text-zinc-100 safe-page">
      <main className="w-full max-w-2xl mx-auto safe-main space-y-4">
        <header>
          <Link href="/business" className="text-xs text-zinc-400 hover:text-zinc-200 font-medium">
            ‹ Volver a Negocio
          </Link>
          <h1 className="mt-2 text-2xl font-bold tracking-tight">Catálogo</h1>
        </header>

        {error ? (
          <p role="alert" className="p-4 rounded-xl bg-rose-500/10 text-sm text-rose-300">
            {error}
          </p>
        ) : !settings ? (
          <p className="text-sm text-zinc-500">Cargando…</p>
        ) : (
          <>
            <section className={`${cardClass} space-y-3`}>
              <div className="flex items-center justify-between gap-3">
                <div>
                  <h2 className="font-semibold">{settings.is_published ? 'Catálogo encendido' : 'Catálogo apagado'}</h2>
                  <p className="text-xs text-zinc-400 mt-0.5">
                    {settings.is_published
                      ? 'Cualquiera con el link puede verlo.'
                      : 'Nadie puede verlo hasta que lo enciendas.'}
                  </p>
                </div>
                <Switch
                  on={settings.is_published}
                  label="Catálogo encendido"
                  disabled={isSaving}
                  onChange={() =>
                    saveSettings(
                      { is_published: !settings.is_published },
                      settings.is_published ? 'Catálogo apagado.' : 'Catálogo encendido.'
                    )
                  }
                />
              </div>
              <p className="text-sm text-zinc-300 break-all">{link}</p>
              <div className="grid grid-cols-2 gap-2">
                <button
                  type="button"
                  onClick={share}
                  className="h-11 rounded-xl bg-zinc-100 text-zinc-950 text-sm font-semibold"
                >
                  Compartir link
                </button>
                <a
                  href="/catalogo"
                  target="_blank"
                  rel="noopener noreferrer"
                  className="h-11 rounded-xl bg-zinc-800 text-sm font-semibold flex items-center justify-center"
                >
                  Ver catálogo
                </a>
              </div>
            </section>

            <section className={`${cardClass} space-y-3`}>
              <label className="block text-xs text-zinc-400">
                Nombre que ven tus clientes
                <input
                  value={title}
                  maxLength={60}
                  onChange={(e) => setTitle(e.target.value)}
                  className={`${inputClass} px-4 mt-1.5`}
                />
              </label>
              <label className="block text-xs text-zinc-400">
                WhatsApp para pedidos
                <input
                  type="tel"
                  value={phone}
                  placeholder="10 dígitos"
                  onChange={(e) => setPhone(e.target.value)}
                  className={`${inputClass} px-4 mt-1.5`}
                />
              </label>
              {!settings.whatsapp && (
                <p className="text-xs text-amber-300">Sin número, el catálogo no muestra el botón Pedir.</p>
              )}
              <button
                type="button"
                disabled={isSaving}
                onClick={saveInfo}
                className="w-full h-11 rounded-xl bg-zinc-800 text-sm font-semibold disabled:opacity-50"
              >
                Guardar datos
              </button>
            </section>

            {message && (
              <p role="status" className="p-3 rounded-xl bg-zinc-800 text-sm">
                {message}
              </p>
            )}

            <section className="space-y-3">
              <div>
                <h2 className="font-semibold">Productos en el catálogo ({visible.length})</h2>
                <p className="text-xs text-zinc-400 mt-1">
                  Los agotados se ocultan solos. Cambiar un precio aquí también lo cambia en tu inventario.
                </p>
                {(withoutPrice > 0 || withoutPhoto > 0) && (
                  <p className="text-xs text-amber-300 mt-1">
                    {[withoutPrice > 0 && `${withoutPrice} sin precio`, withoutPhoto > 0 && `${withoutPhoto} sin foto`]
                      .filter(Boolean)
                      .join(' · ')}
                  </p>
                )}
              </div>
              <div className="relative">
                <input
                  type="search"
                  aria-label="Buscar producto"
                  placeholder="Buscar producto"
                  value={search}
                  onChange={(e) => setSearch(e.target.value)}
                  className={`${inputClass} pl-4 pr-11`}
                />
                <ClearSearchButton value={search} onClear={() => setSearch('')} />
              </div>
              <ul className="space-y-2">
                {shown.map((r) => {
                  const photo = catalogPhoto(r.image_url);
                  return (
                    <li key={r.id} className={cardClass}>
                      <div className="flex items-center gap-3">
                        <div className="relative w-12 h-12 shrink-0 rounded-lg overflow-hidden bg-zinc-800">
                          {photo && <Image src={photo} alt="" fill sizes="48px" quality={60} className="object-cover" />}
                        </div>
                        <div className="min-w-0 flex-1">
                          <h3 className="text-sm font-semibold break-words">{r.name}</h3>
                          <p className="text-xs text-zinc-400">
                            {productSubtitle(r, brandName(r.brand_id))}
                            {!inStock(r) && ' · Agotado'}
                          </p>
                        </div>
                        <Switch
                          on={r.in_catalog}
                          label={`Mostrar ${r.name} en el catálogo`}
                          onChange={() => saveRow(r.id, { in_catalog: !r.in_catalog })}
                        />
                      </div>
                      {r.in_catalog && (
                        <div className="mt-3 flex items-start gap-3">
                          <PriceField row={r} onSave={(unit_price) => saveRow(r.id, { unit_price })} />
                          <button
                            type="button"
                            aria-pressed={r.catalog_hide_price}
                            onClick={() => saveRow(r.id, { catalog_hide_price: !r.catalog_hide_price })}
                            className={`h-12 w-32 shrink-0 rounded-xl text-xs font-semibold ${
                              r.catalog_hide_price ? 'bg-amber-500/15 text-amber-300' : 'bg-zinc-800 text-zinc-300'
                            }`}
                          >
                            {r.catalog_hide_price ? 'Precio oculto' : 'Precio visible'}
                          </button>
                        </div>
                      )}
                    </li>
                  );
                })}
              </ul>
            </section>
          </>
        )}
      </main>
      <BottomNav active="business" />
    </div>
  );
}
