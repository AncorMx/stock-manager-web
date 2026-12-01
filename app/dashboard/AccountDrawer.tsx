'use client';

import React, { useEffect, useRef, useState } from 'react';
import type { User } from '@supabase/supabase-js';
import { createClient } from '@/utils/supabase/client';

const supabase = createClient();

export type ViewMode = 'list' | 'grid';
type Panel = 'menu' | 'settings' | 'security';

interface Props {
  user: User | null;
  viewMode: ViewMode;
  onViewModeChange: (mode: ViewMode) => void;
  onUserChange: (user: User) => void;
  onClose: () => void;
  onSignedOut: () => void;
}

const TITLES: Record<Panel, string> = { menu: 'Mi cuenta', settings: 'Ajustes', security: 'Seguridad' };

const inputClass =
  'w-full bg-zinc-950 border border-zinc-800 rounded-xl px-4 py-3 text-base text-zinc-100 placeholder-zinc-500 focus:outline-none focus:ring-2 focus:ring-zinc-600';
const primaryClass =
  'w-full py-3 rounded-xl bg-zinc-100 text-zinc-950 text-sm font-semibold hover:bg-white disabled:opacity-50';
const rowClass =
  'w-full flex items-center justify-between px-4 py-3.5 rounded-xl bg-zinc-950/60 border border-zinc-800 text-sm font-medium text-zinc-200 hover:border-zinc-700';
const dangerClass =
  'w-full py-3 rounded-xl bg-rose-500/10 border border-rose-500/20 text-sm font-semibold text-rose-400 hover:bg-rose-500/20 disabled:opacity-50';

function Icon({ d, className = 'w-5 h-5' }: { d: string; className?: string }) {
  return (
    <svg className={`${className} stroke-current`} fill="none" viewBox="0 0 24 24" aria-hidden="true">
      <path strokeLinecap="round" strokeLinejoin="round" strokeWidth="2" d={d} />
    </svg>
  );
}

export default function AccountDrawer({
  user,
  viewMode,
  onViewModeChange,
  onUserChange,
  onClose,
  onSignedOut,
}: Props) {
  const dialogRef = useRef<HTMLDialogElement>(null);
  const [panel, setPanel] = useState<Panel>('menu');
  const [name, setName] = useState<string>(user?.user_metadata?.full_name ?? '');
  const [currentPassword, setCurrentPassword] = useState('');
  const [newPassword, setNewPassword] = useState('');
  const [repeatPassword, setRepeatPassword] = useState('');
  const [confirmGlobal, setConfirmGlobal] = useState(false);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<{ text: string; error: boolean } | null>(null);

  // <dialog> modal: gestiona el foco y la tecla Escape de forma nativa
  useEffect(() => {
    const dialog = dialogRef.current;
    if (dialog && !dialog.open) dialog.showModal();
    const previous = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    return () => {
      document.body.style.overflow = previous;
    };
  }, []);

  const openPanel = (next: Panel) => {
    setMessage(null);
    setConfirmGlobal(false);
    setPanel(next);
  };

  const run = async (action: () => Promise<string | null>) => {
    setBusy(true);
    setMessage(null);
    try {
      const text = await action();
      if (text) setMessage({ text, error: false });
    } catch (err: unknown) {
      setMessage({ text: err instanceof Error ? err.message : 'Ocurrió un error', error: true });
    } finally {
      setBusy(false);
    }
  };

  const saveName = (e: React.FormEvent) => {
    e.preventDefault();
    run(async () => {
      const { data, error } = await supabase.auth.updateUser({ data: { full_name: name.trim() } });
      if (error) throw error;
      onUserChange(data.user);
      return 'Nombre guardado.';
    });
  };

  const changePassword = (e: React.FormEvent) => {
    e.preventDefault();
    run(async () => {
      if (!user?.email) throw new Error('No hay una sesión activa.');
      if (newPassword !== repeatPassword) throw new Error('Las contraseñas nuevas no coinciden.');

      // Comprueba la contraseña actual antes de permitir el cambio
      const { error: loginError } = await supabase.auth.signInWithPassword({
        email: user.email,
        password: currentPassword,
      });
      if (loginError) {
        throw loginError.code === 'invalid_credentials'
          ? new Error('La contraseña actual no es correcta.')
          : loginError;
      }

      const { error } = await supabase.auth.updateUser({ password: newPassword });
      if (error) throw error;
      setCurrentPassword('');
      setNewPassword('');
      setRepeatPassword('');
      return 'Contraseña actualizada.';
    });
  };

  // 'local' cierra solo este dispositivo; 'global' cierra todos
  const signOut = (scope: 'local' | 'global') =>
    run(async () => {
      const { error } = await supabase.auth.signOut({ scope });
      if (error) throw error;
      onSignedOut();
      return null;
    });

  return (
    <dialog
      ref={dialogRef}
      aria-label={TITLES[panel]}
      onClose={onClose}
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
      className="account-drawer bg-zinc-900 text-zinc-100 border-l border-zinc-800"
    >
      <div className="account-drawer-body min-h-full flex flex-col">
        <div className="flex items-center gap-2 mb-6">
          {panel !== 'menu' && (
            <button
              type="button"
              onClick={() => openPanel('menu')}
              aria-label="Volver"
              className="p-2.5 rounded-xl text-zinc-400 hover:text-zinc-100"
            >
              <Icon d="M15 19l-7-7 7-7" />
            </button>
          )}
          <h2 className="text-lg font-bold flex-1">{TITLES[panel]}</h2>
          <button
            type="button"
            onClick={onClose}
            aria-label="Cerrar"
            className="p-2.5 rounded-xl text-zinc-400 hover:text-zinc-100"
          >
            <Icon d="M6 18L18 6M6 6l12 12" />
          </button>
        </div>

        {message && (
          <p
            role="status"
            className={`mb-4 p-3 rounded-xl border text-sm ${
              message.error
                ? 'bg-rose-500/10 border-rose-500/20 text-rose-300'
                : 'bg-emerald-500/10 border-emerald-500/20 text-emerald-300'
            }`}
          >
            {message.text}
          </p>
        )}

        {panel === 'menu' && (
          <>
            <div className="flex items-center gap-3 mb-6">
              <div className="w-12 h-12 rounded-full bg-emerald-500/10 border border-emerald-500/20 text-emerald-400 flex items-center justify-center shrink-0">
                <Icon d="M16 7a4 4 0 11-8 0 4 4 0 018 0zM5 21a7 7 0 0114 0" />
              </div>
              <div className="min-w-0">
                <p className="font-semibold break-words">{user?.user_metadata?.full_name || 'Sin nombre'}</p>
                <p className="text-xs text-zinc-400 break-all">{user?.email}</p>
              </div>
            </div>

            <div className="space-y-2">
              <button type="button" className={rowClass} onClick={() => openPanel('settings')}>
                Ajustes
                <Icon d="M9 5l7 7-7 7" className="w-4 h-4 text-zinc-500" />
              </button>
              <button type="button" className={rowClass} onClick={() => openPanel('security')}>
                Seguridad
                <Icon d="M9 5l7 7-7 7" className="w-4 h-4 text-zinc-500" />
              </button>
            </div>

            <div className="mt-auto pt-6">
              <button type="button" disabled={busy} onClick={() => signOut('local')} className={dangerClass}>
                Cerrar sesión
              </button>
            </div>
          </>
        )}

        {panel === 'settings' && (
          <div className="space-y-8">
            <form onSubmit={saveName} className="space-y-3">
              <label className="block text-sm font-medium text-zinc-300">
                Nombre
                <input
                  className={`${inputClass} mt-1.5`}
                  value={name}
                  maxLength={60}
                  autoComplete="name"
                  onChange={(e) => setName(e.target.value)}
                  placeholder="Tu nombre"
                />
              </label>
              <button type="submit" disabled={busy || !user} className={primaryClass}>
                Guardar nombre
              </button>
            </form>

            <div>
              <p className="text-sm font-medium text-zinc-300 mb-2">Vista del inventario</p>
              <div className="grid grid-cols-2 gap-2">
                {(['list', 'grid'] as const).map((mode) => (
                  <button
                    key={mode}
                    type="button"
                    aria-pressed={viewMode === mode}
                    onClick={() => onViewModeChange(mode)}
                    className={`py-3 rounded-xl border text-sm font-medium ${
                      viewMode === mode
                        ? 'bg-emerald-500/10 border-emerald-500/30 text-emerald-400'
                        : 'border-zinc-800 text-zinc-400'
                    }`}
                  >
                    {mode === 'list' ? 'Lista' : 'Cuadrícula'}
                  </button>
                ))}
              </div>
            </div>
          </div>
        )}

        {panel === 'security' && (
          <div className="space-y-8">
            <form onSubmit={changePassword} className="space-y-3">
              <p className="text-sm font-medium text-zinc-300">Cambiar contraseña</p>
              <input type="text" name="username" autoComplete="username" value={user?.email ?? ''} readOnly hidden />
              <input
                type="password"
                required
                aria-label="Contraseña actual"
                placeholder="Contraseña actual"
                autoComplete="current-password"
                value={currentPassword}
                onChange={(e) => setCurrentPassword(e.target.value)}
                className={inputClass}
              />
              <input
                type="password"
                required
                minLength={6}
                aria-label="Contraseña nueva"
                placeholder="Contraseña nueva"
                autoComplete="new-password"
                value={newPassword}
                onChange={(e) => setNewPassword(e.target.value)}
                className={inputClass}
              />
              <input
                type="password"
                required
                minLength={6}
                aria-label="Repetir contraseña nueva"
                placeholder="Repetir contraseña nueva"
                autoComplete="new-password"
                value={repeatPassword}
                onChange={(e) => setRepeatPassword(e.target.value)}
                className={inputClass}
              />
              <button type="submit" disabled={busy || !user} className={primaryClass}>
                Cambiar contraseña
              </button>
            </form>

            <div className="space-y-2">
              <p className="text-sm font-medium text-zinc-300">Sesiones</p>
              <p className="text-xs text-zinc-400">Cierra tu sesión en este y en todos tus demás dispositivos.</p>
              <button
                type="button"
                disabled={busy}
                onClick={() => (confirmGlobal ? signOut('global') : setConfirmGlobal(true))}
                className={dangerClass}
              >
                {confirmGlobal ? 'Confirmar: cerrar todas' : 'Cerrar todas las sesiones'}
              </button>
            </div>
          </div>
        )}
      </div>
    </dialog>
  );
}
