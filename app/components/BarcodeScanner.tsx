'use client';

import React, { useEffect, useRef, useState } from 'react';
import type { IScannerControls } from '@zxing/browser';
import { normalizeBarcode } from '@/lib/barcode';

interface Props {
  /** Se llama con cada código distinto detectado */
  onDetected: (code: string) => void;
  onClose: () => void;
  /** Escaneo continuo (lista) o de un solo código */
  continuous?: boolean;
  /** Texto bajo la imagen, por ejemplo el último producto agregado */
  status?: string;
}

const REPEAT_DELAY_MS = 1200;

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

export default function BarcodeScanner({ onDetected, onClose, continuous = false, status }: Props) {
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

  const accept = (raw: string) => {
    const code = normalizeBarcode(raw);
    if (!code) return false;
    // Mientras el mismo código siga a la vista no se vuelve a contar: hay que
    // retirarlo de la cámara un momento (por ejemplo, para pasar otro frasco igual)
    const now = Date.now();
    const seenRecently = code === lastRef.current.code && now - lastRef.current.at < REPEAT_DELAY_MS;
    lastRef.current = { code, at: now };
    if (seenRecently) return true;
    beep(audioRef.current);
    setFlash(true);
    setTimeout(() => setFlash(false), 250);
    onDetectedRef.current(code);
    if (!continuous) onClose();
    return true;
  };
  const acceptRef = useRef(accept);
  acceptRef.current = accept;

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
          BarcodeFormat.CODE_39,
          BarcodeFormat.QR_CODE,
        ]);
        hints.set(DecodeHintType.TRY_HARDER, true);
        const reader = new BrowserMultiFormatReader(hints, { delayBetweenScanAttempts: 120 });
        if (cancelled || !videoRef.current) return;

        const controls = await reader.decodeFromConstraints(
          { audio: false, video: { facingMode: { ideal: 'environment' }, width: { ideal: 1280 }, height: { ideal: 720 } } },
          videoRef.current,
          (result) => {
            if (result) acceptRef.current(result.getText());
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
        {hasTorch && !error && (
          <button
            type="button"
            onClick={toggleTorch}
            aria-pressed={torchOn}
            className="absolute bottom-3 right-3 px-3 py-2 rounded-xl bg-black/60 text-white text-xs font-semibold"
          >
            {torchOn ? 'Apagar linterna' : 'Linterna'}
          </button>
        )}
      </div>

      {status && (
        <p role="status" aria-live="polite" className="mt-3 text-sm text-emerald-300 text-center break-words">
          {status}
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
