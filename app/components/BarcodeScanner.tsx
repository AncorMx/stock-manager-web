'use client';

import React, { useEffect, useRef, useState } from 'react';
import type { IScannerControls } from '@zxing/browser';
import { normalizeBarcode } from '@/lib/barcode';

/** Lo que se muestra al reconocer un producto en el escaneo continuo */
export interface ScanFeedback {
  /** Cambia en cada escaneo para repetir la animación aunque sea el mismo producto */
  id: number;
  title: string;
  subtitle?: string;
  imageUrl?: string | null;
  /** Unidades de este producto que ya hay en la lista, contando esta */
  count: number;
  tone: 'sale' | 'in';
  /** Resumen de la lista, por ejemplo "5 productos en el carrito" */
  summary?: string;
  /** Aviso, por ejemplo cuando no alcanza el stock */
  warning?: string | null;
}

/** Tipo de código leído; "manual" si se escribió a mano */
export type BarcodeKind = 'EAN-13' | 'EAN-8' | 'UPC-A' | 'UPC-E' | 'Code 128' | 'QR' | 'manual' | 'otro';

interface Props {
  /** Se llama con cada código distinto detectado */
  onDetected: (code: string, kind: BarcodeKind) => void;
  onClose: () => void;
  /** Escaneo continuo (lista) o de un solo código */
  continuous?: boolean;
  /** Último producto agregado, para confirmarlo en pantalla */
  feedback?: ScanFeedback | null;
}

const REPEAT_DELAY_MS = 1200;
/** Una lectura de la cámara cuenta solo si el mismo código se lee 2 veces seguidas en este tiempo */
const CONFIRM_WINDOW_MS = 1500;

function beep(ctx: AudioContext | null) {
  if (!ctx) return;
  try {
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.frequency.value = 1200;
    gain.gain.value = 0.08;
    osc.connect(gain).connect(ctx.destination);
    osc.start();
    osc.stop(ctx.currentTime + 0.08);
  } catch {
    // Sin sonido: el aviso visual es suficiente
  }
}

export default function BarcodeScanner({ onDetected, onClose, continuous = false, feedback }: Props) {
  const videoRef = useRef<HTMLVideoElement>(null);
  const controlsRef = useRef<IScannerControls | null>(null);
  const lastRef = useRef<{ code: string; at: number }>({ code: '', at: 0 });
  const audioRef = useRef<AudioContext | null>(null);
  const onDetectedRef = useRef(onDetected);
  onDetectedRef.current = onDetected;

  const [error, setError] = useState<string | null>(null);
  const [isStarting, setIsStarting] = useState(true);
  const [hasTorch, setHasTorch] = useState(false);
  const [torchOn, setTorchOn] = useState(false);
  const [flash, setFlash] = useState(false);
  const [manual, setManual] = useState('');
  // El mismo código sigue frente a la cámara: no se vuelve a sumar
  const [holding, setHolding] = useState(false);
  const holdTimer = useRef<ReturnType<typeof setTimeout> | null>(null);

  // Lectura pendiente de confirmar: evita lecturas erróneas o de otro código de la caja
  const candidateRef = useRef<{ code: string; at: number }>({ code: '', at: 0 });

  const accept = (raw: string, kind: BarcodeKind = 'manual') => {
    const code = normalizeBarcode(raw);
    if (!code) return false;
    // Mientras el mismo código siga a la vista no se vuelve a contar: hay que
    // retirarlo de la cámara un momento (por ejemplo, para pasar otro frasco igual)
    const now = Date.now();
    const seenRecently = code === lastRef.current.code && now - lastRef.current.at < REPEAT_DELAY_MS;
    lastRef.current = { code, at: now };
    if (seenRecently) {
      if (continuous) {
        setHolding(true);
        if (holdTimer.current) clearTimeout(holdTimer.current);
        holdTimer.current = setTimeout(() => setHolding(false), 900);
      }
      return true;
    }
    setHolding(false);
    beep(audioRef.current);
    try {
      navigator.vibrate?.(60);
    } catch {
      // Sin vibración en este dispositivo
    }
    setFlash(true);
    setTimeout(() => setFlash(false), 600);
    onDetectedRef.current(code, kind);
    if (!continuous) onClose();
    return true;
  };

  /** Lectura de la cámara: se acepta al leer el mismo código dos veces seguidas */
  const acceptFromCamera = (raw: string, kind: BarcodeKind) => {
    const code = normalizeBarcode(raw);
    if (!code) return;
    const now = Date.now();
    const candidate = candidateRef.current;
    const confirmed = candidate.code === code && now - candidate.at < CONFIRM_WINDOW_MS;
    candidateRef.current = { code, at: now };
    // Un código ya aceptado que sigue a la vista pasa directo (para el aviso "Ya sumado")
    if (confirmed || code === lastRef.current.code) accept(code, kind);
  };
  const acceptRef = useRef(acceptFromCamera);
  acceptRef.current = acceptFromCamera;

  useEffect(() => {
    let cancelled = false;
    try {
      const Ctx = window.AudioContext ?? (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
      audioRef.current = Ctx ? new Ctx() : null;
    } catch {
      audioRef.current = null;
    }

    (async () => {
      try {
        if (!navigator.mediaDevices?.getUserMedia) {
          throw Object.assign(new Error('Este navegador no permite usar la cámara.'), { name: 'NotSupportedError' });
        }
        // La librería se descarga solo al abrir el escáner
        const [{ BrowserMultiFormatReader }, { BarcodeFormat, DecodeHintType }] = await Promise.all([
          import('@zxing/browser'),
          import('@zxing/library'),
        ]);
        const hints = new Map();
        hints.set(DecodeHintType.POSSIBLE_FORMATS, [
          BarcodeFormat.EAN_13,
          BarcodeFormat.EAN_8,
          BarcodeFormat.UPC_A,
          BarcodeFormat.UPC_E,
          BarcodeFormat.CODE_128,
          BarcodeFormat.QR_CODE,
        ]);
        // Code 39 no tiene dígito de control y da lecturas falsas: no se usa
        const kindOf = (format: number): BarcodeKind =>
          format === BarcodeFormat.EAN_13
            ? 'EAN-13'
            : format === BarcodeFormat.EAN_8
            ? 'EAN-8'
            : format === BarcodeFormat.UPC_A
            ? 'UPC-A'
            : format === BarcodeFormat.UPC_E
            ? 'UPC-E'
            : format === BarcodeFormat.CODE_128
            ? 'Code 128'
            : format === BarcodeFormat.QR_CODE
            ? 'QR'
            : 'otro';
        hints.set(DecodeHintType.TRY_HARDER, true);
        const reader = new BrowserMultiFormatReader(hints, { delayBetweenScanAttempts: 120 });
        if (cancelled || !videoRef.current) return;

        const controls = await reader.decodeFromConstraints(
          { audio: false, video: { facingMode: { ideal: 'environment' }, width: { ideal: 1280 }, height: { ideal: 720 } } },
          videoRef.current,
          (result) => {
            if (result) acceptRef.current(result.getText(), kindOf(result.getBarcodeFormat()));
          }
        );
        if (cancelled) {
          controls.stop();
          return;
        }
        controlsRef.current = controls;
        setHasTorch(typeof controls.switchTorch === 'function');
      } catch (err: unknown) {
        if (cancelled) return;
        const name = (err as { name?: string } | null)?.name;
        setError(
          name === 'NotAllowedError'
            ? 'No hay permiso para usar la cámara. Actívalo en Ajustes › Safari › Cámara (o en la configuración del sitio) y vuelve a abrir el escáner.'
            : name === 'NotFoundError' || name === 'OverconstrainedError'
            ? 'No se encontró una cámara disponible.'
            : name === 'NotReadableError'
            ? 'La cámara está ocupada por otra app. Ciérrala e inténtalo de nuevo.'
            : 'No se pudo iniciar la cámara. Puedes escribir el código abajo.'
        );
      } finally {
        if (!cancelled) setIsStarting(false);
      }
    })();

    return () => {
      cancelled = true;
      controlsRef.current?.stop();
      controlsRef.current = null;
      audioRef.current?.close().catch(() => undefined);
      if (holdTimer.current) clearTimeout(holdTimer.current);
    };
  }, []);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);

  const toggleTorch = async () => {
    try {
      await controlsRef.current?.switchTorch?.(!torchOn);
      setTorchOn(!torchOn);
    } catch {
      setHasTorch(false);
    }
  };

  const submitManual = (e: React.FormEvent) => {
    e.preventDefault();
    if (accept(manual)) setManual('');
  };

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label="Escanear código de barras"
      className="fixed inset-0 z-[60] bg-black flex flex-col safe-overlay"
    >
      <div className="flex items-center justify-between gap-3 mb-3">
        <p className="text-sm font-semibold text-zinc-100">
          {continuous ? 'Escanea los productos uno por uno' : 'Escanea el código'}
        </p>
        <button
          type="button"
          onClick={onClose}
          className="px-4 py-2 rounded-xl bg-zinc-100 text-zinc-950 text-sm font-semibold shrink-0"
        >
          {continuous ? 'Listo' : 'Cerrar'}
        </button>
      </div>

      <div className="relative flex-1 min-h-0 rounded-2xl overflow-hidden bg-zinc-900">
        <video ref={videoRef} playsInline muted autoPlay className="absolute inset-0 w-full h-full object-cover" />
        {!error && (
          <div
            aria-hidden="true"
            className={`absolute left-[8%] right-[8%] top-1/2 -translate-y-1/2 h-32 rounded-xl border-2 transition-colors ${
              flash ? 'border-emerald-400 bg-emerald-400/20' : 'border-white/70'
            }`}
          />
        )}
        {(isStarting || error) && (
          <div className="absolute inset-0 flex items-center justify-center p-6 text-center">
            <p role={error ? 'alert' : 'status'} className={`text-sm ${error ? 'text-rose-300' : 'text-zinc-400'}`}>
              {error ?? 'Abriendo la cámara...'}
            </p>
          </div>
        )}
        {flash && feedback !== undefined && (
          <div
            key={feedback?.id ?? 'flash'}
            aria-hidden="true"
            className="scan-flash pointer-events-none absolute inset-0 rounded-2xl border-[6px] border-emerald-400 bg-emerald-400/10"
          />
        )}
        {hasTorch && !error && (
          <button
            type="button"
            onClick={toggleTorch}
            aria-pressed={torchOn}
            className="absolute top-3 right-3 px-3 py-2 rounded-xl bg-black/60 text-white text-xs font-semibold"
          >
            {torchOn ? 'Apagar linterna' : 'Linterna'}
          </button>
        )}
        {holding && feedback && (
          <p className="absolute top-3 left-3 right-28 px-3 py-2 rounded-xl bg-black/70 text-white text-xs font-semibold">
            Ya sumado. Aparta el código y vuelve a escanear para sumar otro.
          </p>
        )}
        {feedback && (
          <div className="absolute left-3 right-3 bottom-3">
            <div
              key={feedback.id}
              role="status"
              aria-live="polite"
              className={`scan-card relative flex items-center gap-3 p-3 rounded-2xl shadow-2xl border ${
                feedback.tone === 'sale' ? 'bg-zinc-950/95 border-rose-500/50' : 'bg-zinc-950/95 border-emerald-500/50'
              }`}
            >
              <span
                aria-hidden="true"
                className={`scan-plus absolute -top-4 right-4 px-3 py-1 rounded-full text-lg font-black text-zinc-950 shadow-lg ${
                  feedback.tone === 'sale' ? 'bg-rose-400' : 'bg-emerald-400'
                }`}
              >
                +1
              </span>
              <div className="relative w-14 h-14 shrink-0 rounded-xl overflow-hidden bg-zinc-800 border border-zinc-700">
                {feedback.imageUrl ? (
                  // eslint-disable-next-line @next/next/no-img-element
                  <img src={feedback.imageUrl} alt="" className="w-full h-full object-cover" />
                ) : (
                  <span className="w-full h-full flex items-center justify-center text-xs font-bold text-zinc-400">
                    {feedback.title.slice(0, 2).toUpperCase()}
                  </span>
                )}
                <span className="absolute bottom-0.5 right-0.5 w-5 h-5 rounded-full bg-emerald-500 text-zinc-950 flex items-center justify-center">
                  <svg className="w-3 h-3 stroke-current" fill="none" viewBox="0 0 24 24" aria-hidden="true">
                    <path strokeLinecap="round" strokeLinejoin="round" strokeWidth="3.5" d="M5 13l4 4L19 7" />
                  </svg>
                </span>
              </div>
              <div className="min-w-0 flex-1">
                <p className={`text-[11px] font-bold uppercase tracking-wide ${feedback.tone === 'sale' ? 'text-rose-300' : 'text-emerald-300'}`}>
                  {feedback.count > 1 ? 'Se sumó otro' : 'Agregado'}
                </p>
                <p className="text-sm font-semibold text-white break-words line-clamp-2">{feedback.title}</p>
                {feedback.subtitle && <p className="text-xs text-zinc-400 line-clamp-1">{feedback.subtitle}</p>}
                {feedback.warning && <p className="text-xs font-semibold text-amber-300 mt-0.5">{feedback.warning}</p>}
              </div>
              <div className="shrink-0 text-center pl-1">
                <span className="block text-3xl font-black leading-none text-white">×{feedback.count}</span>
                <span className="block text-[10px] text-zinc-400 mt-1">en la lista</span>
              </div>
            </div>
          </div>
        )}
      </div>

      {continuous && (
        <p className="mt-3 text-sm text-center break-words text-zinc-400">
          {feedback?.summary ?? 'Apunta al código de barras. Cada lectura suma 1.'}
        </p>
      )}

      <form onSubmit={submitManual} className="mt-3 flex gap-2">
        <input
          inputMode="numeric"
          aria-label="Escribir código manualmente"
          placeholder="O escribe el código"
          value={manual}
          onChange={(e) => setManual(e.target.value)}
          className="flex-1 min-w-0 bg-zinc-900 border border-zinc-800 rounded-xl px-4 py-3 text-base text-zinc-100 placeholder-zinc-500"
        />
        <button type="submit" className="px-4 rounded-xl bg-zinc-800 text-zinc-100 text-sm font-semibold shrink-0">
          Agregar
        </button>
      </form>
    </div>
  );
}
