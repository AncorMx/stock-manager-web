'use client';

import Image from 'next/image';
import { useMemo, useState } from 'react';
import ClearSearchButton from '@/app/components/ClearSearchButton';
import { catalogPhoto, catalogPrice, type Catalog, type CatalogItem } from '@/lib/catalog';

const SECTIONS = [
  { id: 'dama', label: 'Dama', match: (i: CatalogItem) => i.gender === 'dama' },
  { id: 'caballero', label: 'Caballero', match: (i: CatalogItem) => i.gender === 'caballero' },
  { id: 'unisex', label: 'Unisex', match: (i: CatalogItem) => i.gender === 'unisex' },
  { id: 'tecnologia', label: 'Tecnología', match: (i: CatalogItem) => i.kind === 'tecnologia' },
  { id: 'otro', label: 'Otros', match: (i: CatalogItem) => i.kind === 'otro' },
];

const normalize = (text: string) =>
  text
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase();

const details = (i: CatalogItem) => [i.brand, i.size_ml ? `${i.size_ml} ml` : null].filter(Boolean).join(' · ');

export default function CatalogView({ catalog }: { catalog: Catalog }) {
  const { title, whatsapp, items } = catalog;
  const [search, setSearch] = useState('');
  const [section, setSection] = useState('');
  const [brand, setBrand] = useState('');

  const sections = useMemo(() => SECTIONS.filter((s) => items.some(s.match)), [items]);
  const brands = useMemo(
    () =>
      Array.from(new Set(items.map((i) => i.brand).filter((b): b is string => !!b))).sort((a, b) =>
        a.localeCompare(b, 'es')
      ),
    [items]
  );
  const shown = useMemo(() => {
    const terms = normalize(search).split(/\s+/).filter(Boolean);
    const match = SECTIONS.find((s) => s.id === section)?.match;
    return items.filter((i) => {
      if (match && !match(i)) return false;
      if (brand && i.brand !== brand) return false;
      const text = normalize(`${i.name} ${i.brand ?? ''}`);
      return terms.every((t) => text.includes(t));
    });
  }, [items, search, section, brand]);

  const orderLink = (i: CatalogItem) => {
    const info = details(i);
    const text = `Hola, me interesa ${i.name}${info ? ` (${info})` : ''}${
      i.price === null ? '. ¿Qué precio tiene?' : `, lo vi en ${catalogPrice(i.price)}. ¿Está disponible?`
    }`;
    return `https://wa.me/${whatsapp}?text=${encodeURIComponent(text)}`;
  };

  const chip = (active: boolean) =>
    `shrink-0 h-10 px-4 rounded-full text-sm font-medium transition-colors ${
      active ? 'bg-zinc-100 text-zinc-950' : 'bg-zinc-900 text-zinc-300'
    }`;

  return (
    <main className="max-w-5xl mx-auto pb-12">
      <header className="px-4 pb-1" style={{ paddingTop: 'calc(1.25rem + var(--sat))' }}>
        <h1 className="text-2xl font-bold tracking-tight break-words">{title}</h1>
        <p className="mt-1 text-sm text-zinc-400">Precios actualizados. Pueden cambiar sin previo aviso.</p>
      </header>

      <div className="sticky z-20 bg-zinc-950 px-4 py-3 space-y-3" style={{ top: 'var(--sat)' }}>
        <div className="flex gap-2">
          <div className="relative flex-1 min-w-0">
            <input
              type="search"
              enterKeyHint="search"
              aria-label="Buscar en el catálogo"
              placeholder="Buscar"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              className="w-full h-12 bg-zinc-900 rounded-xl pl-4 pr-11 text-base placeholder-zinc-500 focus:outline-none focus:ring-2 focus:ring-zinc-600"
            />
            <ClearSearchButton value={search} onClear={() => setSearch('')} />
          </div>
          {brands.length > 1 && (
            <select
              aria-label="Marca"
              value={brand}
              onChange={(e) => setBrand(e.target.value)}
              className="w-32 h-12 shrink-0 bg-zinc-900 rounded-xl px-3 text-base text-zinc-200 truncate focus:outline-none focus:ring-2 focus:ring-zinc-600"
            >
              <option value="">Marcas</option>
              {brands.map((b) => (
                <option key={b} value={b}>
                  {b}
                </option>
              ))}
            </select>
          )}
        </div>
        {sections.length > 1 && (
          <div className="flex flex-wrap gap-2" role="group" aria-label="Categoría">
            <button type="button" aria-pressed={!section} onClick={() => setSection('')} className={chip(!section)}>
              Todo
            </button>
            {sections.map((s) => (
              <button
                key={s.id}
                type="button"
                aria-pressed={section === s.id}
                onClick={() => setSection(section === s.id ? '' : s.id)}
                className={chip(section === s.id)}
              >
                {s.label}
              </button>
            ))}
          </div>
        )}
      </div>

      <p className="px-4 pb-3 text-xs text-zinc-400" aria-live="polite">
        {shown.length} {shown.length === 1 ? 'producto disponible' : 'productos disponibles'}
      </p>

      {shown.length === 0 ? (
        <div className="px-4 py-12 text-center">
          <p className="text-zinc-300">
            {items.length === 0 ? 'Por ahora no hay productos disponibles.' : 'Ningún producto coincide.'}
          </p>
          {items.length > 0 && (
            <button
              type="button"
              onClick={() => {
                setSearch('');
                setSection('');
                setBrand('');
              }}
              className="mt-3 h-11 px-4 text-sm font-semibold text-emerald-400"
            >
              Ver todo
            </button>
          )}
        </div>
      ) : (
        <ul className="px-4 grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-4 gap-x-3 gap-y-6">
          {shown.map((i) => {
            const photo = catalogPhoto(i.image_url);
            const index = items.indexOf(i);
            return (
              <li key={index} className="min-w-0 flex flex-col">
                <div className="relative aspect-square rounded-2xl overflow-hidden bg-zinc-900">
                  {photo ? (
                    <Image
                      src={photo}
                      alt={i.name}
                      fill
                      // Menor que el tamaño real a propósito: en pantallas 3x evita bajar fotos enormes
                      sizes="(max-width: 640px) 33vw, 240px"
                      quality={60}
                      priority={index < 2}
                      className="object-cover"
                    />
                  ) : (
                    <span className="absolute inset-0 flex items-center justify-center p-4 text-center text-sm text-zinc-500">
                      Sin foto
                    </span>
                  )}
                </div>
                <h2 className="mt-2.5 text-sm font-medium leading-snug break-words">{i.name}</h2>
                <p className="text-xs text-zinc-400 mt-0.5 break-words">{details(i)}</p>
                <p className={`mt-1.5 mb-2.5 ${i.price === null ? 'text-sm text-zinc-300' : 'text-lg font-bold'}`}>
                  {i.price === null ? 'Consultar precio' : catalogPrice(i.price)}
                </p>
                {whatsapp && (
                  <a
                    href={orderLink(i)}
                    target="_blank"
                    rel="noopener noreferrer"
                    aria-label={`Pedir ${i.name} por WhatsApp`}
                    className="mt-auto h-11 rounded-xl bg-emerald-700 hover:bg-emerald-600 text-white text-sm font-semibold flex items-center justify-center"
                  >
                    Pedir
                  </a>
                )}
              </li>
            );
          })}
        </ul>
      )}
    </main>
  );
}
