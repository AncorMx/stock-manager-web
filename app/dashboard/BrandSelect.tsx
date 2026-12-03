'use client';

import React, { useId, useState } from 'react';
import { createClient } from '@/utils/supabase/client';

const supabase = createClient();

export interface Brand {
  id: string;
  name: string;
}

const NEW_BRAND = '__new__';

interface Props {
  label: string;
  brands: Brand[];
  value: string;
  onChange: (brandId: string) => void;
  onBrandCreated: (brand: Brand) => void;
  className: string;
}

/** Selector de marca con opción para registrar una nueva sin salir del formulario */
export default function BrandSelect({ label, brands, value, onChange, onBrandCreated, className }: Props) {
  const id = useId();
  const [isAdding, setIsAdding] = useState(false);
  const [name, setName] = useState('');
  const [isSaving, setIsSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const closeAdding = () => {
    setIsAdding(false);
    setName('');
    setError(null);
  };

  const save = async () => {
    const clean = name.trim().replace(/\s+/g, ' ');
    if (!clean) {
      setError('Escribe el nombre de la marca.');
      return;
    }
    const existing = brands.find((b) => b.name.toLowerCase() === clean.toLowerCase());
    if (existing) {
      onChange(existing.id);
      closeAdding();
      return;
    }
    try {
      setIsSaving(true);
      setError(null);
      const { data, error: insertError } = await supabase.from('brands').insert({ name: clean }).select('id, name').single();
      if (insertError) {
        throw insertError.code === '23505' ? new Error('Esa marca ya existe. Actualiza la página para verla.') : insertError;
      }
      onBrandCreated(data);
      onChange(data.id);
      closeAdding();
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'No se pudo guardar la marca.');
    } finally {
      setIsSaving(false);
    }
  };

  return (
    <div>
      <label htmlFor={id} className="block text-xs font-semibold text-zinc-300 mb-1.5">
        {label}
      </label>
      {isAdding ? (
        <div className="space-y-2">
          <div className="flex gap-2">
            <input
              id={id}
              autoFocus
              value={name}
              maxLength={60}
              placeholder="Nombre de la marca nueva"
              onChange={(e) => setName(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter') {
                  e.preventDefault();
                  save();
                }
                if (e.key === 'Escape') {
                  e.preventDefault();
                  e.stopPropagation();
                  closeAdding();
                }
              }}
              className={`${className} min-w-0`}
            />
            <button
              type="button"
              disabled={isSaving}
              onClick={save}
              className="px-4 rounded-xl bg-emerald-600 text-white text-sm font-semibold disabled:opacity-50 shrink-0"
            >
              {isSaving ? '...' : 'Agregar'}
            </button>
          </div>
          <button type="button" onClick={closeAdding} className="text-xs text-zinc-400 hover:text-zinc-200">
            Elegir una marca existente
          </button>
          {error && (
            <p role="alert" className="text-xs text-rose-400">
              {error}
            </p>
          )}
        </div>
      ) : (
        <select
          id={id}
          value={value}
          onChange={(e) => {
            if (e.target.value === NEW_BRAND) setIsAdding(true);
            else onChange(e.target.value);
          }}
          className={`${className} appearance-none`}
        >
          <option value="">Sin marca</option>
          {brands.map((b) => (
            <option key={b.id} value={b.id}>
              {b.name}
            </option>
          ))}
          <option value={NEW_BRAND}>+ Agregar marca nueva…</option>
        </select>
      )}
    </div>
  );
}
