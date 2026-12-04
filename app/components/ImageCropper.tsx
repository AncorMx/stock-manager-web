'use client';

import React, { useCallback, useEffect, useRef, useState } from 'react';

interface Props {
  /** Imagen original a ajustar (archivo elegido o foto actual descargada) */
  source: Blob;
  /** Datos para la vista previa de la tarjeta */
  previewName?: string;
  previewBrand?: string | null;
  onCancel: () => void;
  onConfirm: (file: File, previewUrl: string) => void;
}

/** Tamaño de la imagen final (cuadrada), suficiente para la vista de detalle */
const OUTPUT_SIZE = 1080;
const MAX_ZOOM = 5;
const BACKGROUNDS = [
  { id: 'dark', label: 'Oscuro', color: '#18181b' },
  { id: 'white', label: 'Blanco', color: '#ffffff' },
] as const;

type Pt = { x: number; y: number };

export default function ImageCropper({ source, previewName, previewBrand, onCancel, onConfirm }: Props) {
  const frameRef = useRef<HTMLDivElement>(null);
  const thumbRef = useRef<HTMLCanvasElement>(null);
  const [img, setImg] = useState<HTMLImageElement | null>(null);
  const [url, setUrl] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [frame, setFrame] = useState(300);
  const [zoom, setZoom] = useState(1);
  const [offset, setOffset] = useState<Pt>({ x: 0, y: 0 });
  const [rotation, setRotation] = useState(0);
  const [bg, setBg] = useState<(typeof BACKGROUNDS)[number]['id']>('dark');
  const [isSaving, setIsSaving] = useState(false);

  const pointers = useRef(new Map<number, Pt>());
  const gesture = useRef<{ dist: number; zoom: number; mid: Pt; offset: Pt } | null>(null);

  // Cargar la imagen
  useEffect(() => {
    const u = URL.createObjectURL(source);
    const el = new Image();
    el.onload = () => setImg(el);
    el.onerror = () => setError('No se pudo leer la imagen. Prueba con otra foto (JPG o PNG).');
    el.src = u;
    setUrl(u);
    return () => URL.revokeObjectURL(u);
  }, [source]);

  // Medir el marco (cambia con el tamaño de pantalla)
  useEffect(() => {
    const el = frameRef.current;
    if (!el) return;
    const ro = new ResizeObserver(() => setFrame(el.clientWidth));
    ro.observe(el);
    setFrame(el.clientWidth);
    return () => ro.disconnect();
  }, []);

  const rotated = rotation % 180 !== 0;
  const w = img ? (rotated ? img.naturalHeight : img.naturalWidth) : 1;
  const h = img ? (rotated ? img.naturalWidth : img.naturalHeight) : 1;
  // zoom 1 = la foto cubre todo el cuadro; el mínimo deja ver la foto completa
  const minZoom = Math.min(w, h) / Math.max(w, h);
  const baseScale = frame / Math.min(w, h);

  const clamp = useCallback(
    (p: Pt, z: number): Pt => {
      const s = baseScale * z;
      const mx = Math.abs(w * s - frame) / 2;
      const my = Math.abs(h * s - frame) / 2;
      return { x: Math.max(-mx, Math.min(mx, p.x)), y: Math.max(-my, Math.min(my, p.y)) };
    },
    [baseScale, w, h, frame]
  );

  const applyZoom = useCallback(
    (z: number, around?: Pt, from?: { zoom: number; offset: Pt }) => {
      const base = from ?? { zoom, offset };
      const nz = Math.max(minZoom, Math.min(MAX_ZOOM, z));
      // Mantener fijo el punto bajo los dedos / el cursor
      const a = around ?? { x: 0, y: 0 };
      const k = nz / base.zoom;
      const next = { x: a.x - (a.x - base.offset.x) * k, y: a.y - (a.y - base.offset.y) * k };
      setZoom(nz);
      setOffset(clamp(next, nz));
    },
    [zoom, offset, minZoom, clamp]
  );

  // Al cambiar de imagen, giro o tamaño de marco, reacomodar dentro de los límites
  useEffect(() => {
    setZoom((z) => Math.max(minZoom, Math.min(MAX_ZOOM, z)));
  }, [minZoom]);
  useEffect(() => {
    setOffset((p) => clamp(p, zoom));
  }, [clamp, zoom]);

  const drawTo = useCallback(
    (ctx: CanvasRenderingContext2D, size: number) => {
      if (!img) return;
      const k = size / frame;
      ctx.fillStyle = BACKGROUNDS.find((b) => b.id === bg)!.color;
      ctx.fillRect(0, 0, size, size);
      ctx.save();
      ctx.translate(size / 2 + offset.x * k, size / 2 + offset.y * k);
      ctx.rotate((rotation * Math.PI) / 180);
      const s = baseScale * zoom * k;
      ctx.scale(s, s);
      ctx.imageSmoothingQuality = 'high';
      ctx.drawImage(img, -img.naturalWidth / 2, -img.naturalHeight / 2);
      ctx.restore();
    },
    [img, frame, bg, offset, rotation, baseScale, zoom]
  );

  // Miniatura de la vista previa
  useEffect(() => {
    const c = thumbRef.current;
    const ctx = c?.getContext('2d');
    if (!c || !ctx) return;
    const id = requestAnimationFrame(() => drawTo(ctx, c.width));
    return () => cancelAnimationFrame(id);
  }, [drawTo]);

  const rel = (e: { clientX: number; clientY: number }): Pt => {
    const r = frameRef.current!.getBoundingClientRect();
    return { x: e.clientX - r.left - r.width / 2, y: e.clientY - r.top - r.height / 2 };
  };

  const startGesture = () => {
    const pts = Array.from(pointers.current.values());
    if (pts.length >= 2) {
      const [a, b] = pts;
      gesture.current = {
        dist: Math.hypot(a.x - b.x, a.y - b.y) || 1,
        zoom,
        mid: { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 },
        offset,
      };
    } else {
      gesture.current = null;
    }
  };

  const onPointerDown = (e: React.PointerEvent) => {
    try {
      (e.currentTarget as Element).setPointerCapture(e.pointerId);
    } catch {
      // Sin captura: el gesto sigue funcionando dentro del marco
    }
    pointers.current.set(e.pointerId, rel(e));
    startGesture();
  };

  const onPointerMove = (e: React.PointerEvent) => {
    const prev = pointers.current.get(e.pointerId);
    if (!prev) return;
    const cur = rel(e);
    pointers.current.set(e.pointerId, cur);
    const g = gesture.current;
    if (g && pointers.current.size >= 2) {
      const [a, b] = Array.from(pointers.current.values());
      const dist = Math.hypot(a.x - b.x, a.y - b.y) || 1;
      const mid = { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 };
      // Pellizco: zoom alrededor del punto medio y arrastre con dos dedos
      const moved = { x: g.offset.x + mid.x - g.mid.x, y: g.offset.y + mid.y - g.mid.y };
      applyZoom(g.zoom * (dist / g.dist), mid, { zoom: g.zoom, offset: moved });
    } else if (pointers.current.size === 1) {
      setOffset((p) => clamp({ x: p.x + cur.x - prev.x, y: p.y + cur.y - prev.y }, zoom));
    }
  };

  const onPointerUp = (e: React.PointerEvent) => {
    pointers.current.delete(e.pointerId);
    startGesture();
  };

  const onWheel = (e: React.WheelEvent) => {
    applyZoom(zoom * Math.exp(-e.deltaY * 0.0015), rel(e));
  };

  const center = () => setOffset({ x: 0, y: 0 });
  const fitWhole = () => {
    setZoom(minZoom);
    setOffset({ x: 0, y: 0 });
  };
  const fill = () => {
    setZoom(1);
    setOffset({ x: 0, y: 0 });
  };
  const rotate = () => {
    setRotation((r) => (r + 90) % 360);
    setOffset({ x: 0, y: 0 });
  };

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !isSaving) onCancel();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onCancel, isSaving]);

  const confirm = async () => {
    if (!img) return;
    setIsSaving(true);
    try {
      const c = document.createElement('canvas');
      c.width = c.height = OUTPUT_SIZE;
      const ctx = c.getContext('2d');
      if (!ctx) throw new Error('canvas');
      drawTo(ctx, OUTPUT_SIZE);
      const blob = await new Promise<Blob | null>((ok) => c.toBlob(ok, 'image/jpeg', 0.88));
      if (!blob) throw new Error('blob');
      const file = new File([blob], 'foto.jpg', { type: 'image/jpeg' });
      onConfirm(file, URL.createObjectURL(blob));
    } catch {
      setError('No se pudo preparar la imagen. Inténtalo de nuevo.');
      setIsSaving(false);
    }
  };

  const s = baseScale * zoom;
  const bgColor = BACKGROUNDS.find((b) => b.id === bg)!.color;
  const zoomPct = Math.round(((zoom - minZoom) / (MAX_ZOOM - minZoom)) * 100);

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label="Ajustar foto"
      className="fixed inset-0 z-[70] bg-zinc-950 flex flex-col safe-overlay overflow-y-auto"
    >
      <div className="w-full max-w-md mx-auto flex flex-col gap-4">
        <div className="flex items-center justify-between gap-3">
          <button type="button" onClick={onCancel} disabled={isSaving} className="px-3 py-2 text-sm text-zinc-400">
            Cancelar
          </button>
          <p className="text-sm font-semibold text-zinc-100">Ajustar foto</p>
          <button
            type="button"
            onClick={confirm}
            disabled={!img || isSaving}
            className="px-4 py-2 rounded-xl bg-emerald-600 text-white text-sm font-semibold disabled:opacity-50"
          >
            {isSaving ? 'Guardando...' : 'Usar foto'}
          </button>
        </div>

        <div
          ref={frameRef}
          onPointerDown={onPointerDown}
          onPointerMove={onPointerMove}
          onPointerUp={onPointerUp}
          onPointerCancel={onPointerUp}
          onWheel={onWheel}
          onDoubleClick={fill}
          className="relative w-full aspect-square rounded-3xl overflow-hidden border border-zinc-700 touch-none select-none cursor-grab active:cursor-grabbing"
          style={{ backgroundColor: bgColor }}
        >
          {img && url && (
            <img
              src={url}
              alt=""
              draggable={false}
              className="absolute max-w-none pointer-events-none"
              style={{
                width: img.naturalWidth,
                height: img.naturalHeight,
                left: frame / 2 - img.naturalWidth / 2,
                top: frame / 2 - img.naturalHeight / 2,
                transform: `translate(${offset.x}px, ${offset.y}px) rotate(${rotation}deg) scale(${s})`,
                willChange: 'transform',
              }}
            />
          )}
          {/* Guía de tercios */}
          <div aria-hidden="true" className="absolute inset-0 pointer-events-none grid grid-cols-3 grid-rows-3">
            {Array.from({ length: 9 }).map((_, i) => (
              <div key={i} className="border border-white/10" />
            ))}
          </div>
          {!img && (
            <p role={error ? 'alert' : 'status'} className={`absolute inset-0 flex items-center justify-center p-6 text-center text-sm ${error ? 'text-rose-300' : 'text-zinc-400'}`}>
              {error ?? 'Cargando imagen...'}
            </p>
          )}
        </div>
        <p className="-mt-2 text-xs text-zinc-500 text-center">
          Arrastra para mover · pellizca o usa la barra para acercar
        </p>

        <label className="flex items-center gap-3 text-xs text-zinc-400">
          <span className="shrink-0">Zoom</span>
          <input
            type="range"
            min={0}
            max={100}
            step={1}
            value={zoomPct}
            onChange={(e) => applyZoom(minZoom + (Number(e.target.value) / 100) * (MAX_ZOOM - minZoom))}
            aria-label="Zoom"
            className="flex-1 accent-emerald-500"
          />
        </label>

        <div className="grid grid-cols-4 gap-2">
          {[
            { label: 'Llenar', onClick: fill },
            { label: 'Completa', onClick: fitWhole },
            { label: 'Centrar', onClick: center },
            { label: 'Girar', onClick: rotate },
          ].map((b) => (
            <button
              key={b.label}
              type="button"
              onClick={b.onClick}
              disabled={!img}
              className="py-2.5 rounded-xl bg-zinc-900 border border-zinc-800 text-zinc-200 text-xs font-semibold disabled:opacity-50"
            >
              {b.label}
            </button>
          ))}
        </div>

        <div className="flex items-center gap-2 text-xs text-zinc-400">
          <span>Fondo</span>
          {BACKGROUNDS.map((b) => (
            <button
              key={b.id}
              type="button"
              onClick={() => setBg(b.id)}
              aria-pressed={bg === b.id}
              className={`flex items-center gap-1.5 px-3 py-1.5 rounded-lg border ${
                bg === b.id ? 'border-emerald-500 text-zinc-100' : 'border-zinc-800 text-zinc-400'
              }`}
            >
              <span className="w-3 h-3 rounded-full border border-zinc-600" style={{ backgroundColor: b.color }} />
              {b.label}
            </button>
          ))}
          <span className="text-zinc-600">(se ve si la foto no llena el cuadro)</span>
        </div>

        <div>
          <p className="text-xs font-semibold text-zinc-300 mb-2">Así se verá en la lista</p>
          <div className="flex items-center gap-3 p-3 bg-zinc-900 border border-zinc-800 rounded-2xl">
            <canvas
              ref={thumbRef}
              width={128}
              height={128}
              className="w-16 h-16 rounded-xl border border-zinc-700/60 shrink-0"
            />
            <div className="min-w-0">
              <p className="font-semibold text-zinc-100 truncate">{previewName?.trim() || 'Nombre del producto'}</p>
              <p className="text-xs text-zinc-500 truncate">{previewBrand || 'Sin marca'}</p>
            </div>
          </div>
        </div>
        {error && img && (
          <p role="alert" className="text-sm text-rose-300 text-center">
            {error}
          </p>
        )}
      </div>
    </div>
  );
}
