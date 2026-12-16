'use client';

import { useEffect } from 'react';

/**
 * Al tocar un campo de números se selecciona todo su contenido,
 * así lo que escribes reemplaza el valor (evita "010" o "100" al querer poner 10).
 */
export default function SelectOnFocus() {
  useEffect(() => {
    const onFocus = (e: FocusEvent) => {
      const el = e.target;
      if (!(el instanceof HTMLInputElement)) return;
      const mode = el.inputMode;
      if (mode !== 'decimal' && mode !== 'numeric') return;
      // iOS quita la selección al soltar el dedo: se selecciona justo después
      setTimeout(() => {
        if (document.activeElement === el) el.select();
      }, 0);
    };
    document.addEventListener('focusin', onFocus);
    return () => document.removeEventListener('focusin', onFocus);
  }, []);
  return null;
}
