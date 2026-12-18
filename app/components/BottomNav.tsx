'use client';

import Link from 'next/link';

export type NavTab = 'inventory' | 'history' | 'scan' | 'business' | 'account';

const icons: Record<NavTab, string> = {
  inventory: 'M20 7l-8-4-8 4m16 0l-8 4m8-4v10l-8 4m0-10L4 7m8 4v10M4 7v10l8 4',
  history: 'M12 8v4l3 2m6-2a9 9 0 11-18 0 9 9 0 0118 0z',
  scan: 'M4 7V5a1 1 0 011-1h2M17 4h2a1 1 0 011 1v2M20 17v2a1 1 0 01-1 1h-2M7 20H5a1 1 0 01-1-1v-2M8 8v8M11 8v8M14 8v8M17 8v8',
  business: 'M4 20V10m6 10V4m6 16v-7m4 7H2',
  account: 'M16 7a4 4 0 11-8 0 4 4 0 018 0zM5 21a7 7 0 0114 0',
};

function Icon({ tab, className }: { tab: NavTab; className: string }) {
  return (
    <svg className={`${className} stroke-current`} fill="none" viewBox="0 0 24 24" aria-hidden="true">
      <path strokeLinecap="round" strokeLinejoin="round" strokeWidth="2" d={icons[tab]} />
    </svg>
  );
}

/**
 * Navegación fija abajo, al alcance del pulgar.
 * "Cuenta" abre el panel de la cuenta si la página lo ofrece; si no, lleva al inventario y lo abre ahí.
 */
export default function BottomNav({ active, onAccount }: { active: NavTab; onAccount?: () => void }) {
  const item = (tab: NavTab, label: string, href: string) => {
    const on = active === tab;
    const className = `flex-1 flex flex-col items-center justify-center gap-1 py-2 text-[11px] font-medium transition-colors ${
      on ? 'text-zinc-100' : 'text-zinc-500 hover:text-zinc-300'
    }`;
    const content = (
      <>
        <Icon tab={tab} className="w-6 h-6" />
        {label}
      </>
    );
    if (tab === 'account' && onAccount) {
      return (
        <button type="button" onClick={onAccount} className={className}>
          {content}
        </button>
      );
    }
    return (
      <Link href={href} aria-current={on ? 'page' : undefined} className={className}>
        {content}
      </Link>
    );
  };

  return (
    <nav
      aria-label="Secciones"
      className="fixed inset-x-0 bottom-0 z-40 bg-zinc-950/95 backdrop-blur-md border-t border-zinc-800/80 safe-nav"
    >
      <div className="max-w-xl mx-auto flex items-stretch px-2">
        {item('inventory', 'Inventario', '/dashboard')}
        {item('history', 'Historial', '/history')}
        <div className="flex-1 flex justify-center">
          <Link
            href="/quick"
            aria-label="Escanear y venta rápida"
            aria-current={active === 'scan' ? 'page' : undefined}
            className={`-mt-5 w-14 h-14 rounded-full flex items-center justify-center shadow-lg shadow-black/40 active:scale-95 transition ${
              active === 'scan' ? 'bg-emerald-400 text-zinc-950' : 'bg-zinc-100 text-zinc-950 hover:bg-white'
            }`}
          >
            <Icon tab="scan" className="w-6 h-6" />
          </Link>
        </div>
        {item('business', 'Negocio', '/business')}
        {item('account', 'Cuenta', '/dashboard?cuenta=1')}
      </div>
    </nav>
  );
}
