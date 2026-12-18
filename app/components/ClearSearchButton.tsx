'use client';

/** Botón ✕ dentro de una barra de búsqueda: vacía el campo y deja el cursor en él */
export default function ClearSearchButton({ value, onClear }: { value: string; onClear: () => void }) {
  if (!value) return null;
  return (
    <button
      type="button"
      aria-label="Borrar búsqueda"
      onMouseDown={(e) => e.preventDefault()}
      onClick={(e) => {
        onClear();
        const input = e.currentTarget.parentElement?.querySelector('input');
        input?.focus();
      }}
      className="absolute right-2 top-1/2 -translate-y-1/2 w-8 h-8 flex items-center justify-center rounded-full text-zinc-400 hover:text-zinc-100 hover:bg-zinc-800 active:scale-90 transition"
    >
      <span className="w-5 h-5 flex items-center justify-center rounded-full bg-zinc-700/80">
        <svg className="w-3 h-3" fill="none" stroke="currentColor" viewBox="0 0 24 24" aria-hidden="true">
          <path strokeLinecap="round" strokeWidth="3" d="M6 6l12 12M18 6L6 18" />
        </svg>
      </span>
    </button>
  );
}
