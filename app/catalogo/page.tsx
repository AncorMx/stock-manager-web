import type { Metadata, Viewport } from 'next';
import type { Catalog } from '@/lib/catalog';
import CatalogView from './CatalogView';

// Se lee en cada visita para no mostrar nunca un precio viejo; la respuesta es texto y pesa muy poco
export const dynamic = 'force-dynamic';

export const metadata: Metadata = {
  title: 'Catálogo',
  description: 'Productos disponibles y precios actualizados',
  manifest: null,
  // Se comparte por link: no aparece en buscadores
  robots: { index: false, follow: false },
  openGraph: { title: 'Catálogo', description: 'Productos disponibles y precios actualizados', type: 'website' },
};

export const viewport: Viewport = {
  themeColor: '#09090b',
  width: 'device-width',
  initialScale: 1,
  maximumScale: 5,
  userScalable: true,
  viewportFit: 'cover',
};

async function loadCatalog(): Promise<{ catalog: Catalog | null; failed: boolean }> {
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL?.trim();
  const key = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY?.trim();
  if (!url || !key) return { catalog: null, failed: true };
  try {
    const res = await fetch(`${url}/rest/v1/rpc/get_catalog`, {
      method: 'POST',
      headers: { apikey: key, Authorization: `Bearer ${key}`, 'Content-Type': 'application/json' },
      body: '{}',
      cache: 'no-store',
      signal: AbortSignal.timeout(8000),
    });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    return { catalog: (await res.json()) as Catalog | null, failed: false };
  } catch (err) {
    console.error('No se pudo cargar el catálogo:', err);
    return { catalog: null, failed: true };
  }
}

export default async function CatalogPage() {
  const { catalog, failed } = await loadCatalog();
  if (!catalog) {
    return (
      <main className="min-h-screen flex flex-col items-center justify-center gap-3 px-6 text-center">
        <h1 className="text-xl font-semibold">
          {failed ? 'No se pudo cargar el catálogo' : 'El catálogo no está disponible por ahora'}
        </h1>
        <p className="text-sm text-zinc-400">
          {failed ? 'Revisa tu conexión y vuelve a intentarlo.' : 'Vuelve a intentarlo más tarde.'}
        </p>
        {/* Enlace normal: recarga la página completa */}
        {/* eslint-disable-next-line @next/next/no-html-link-for-pages */}
        <a href="/catalogo" className="mt-2 px-5 py-3 rounded-xl bg-zinc-100 text-zinc-950 text-sm font-semibold">
          Reintentar
        </a>
      </main>
    );
  }
  return <CatalogView catalog={catalog} />;
}
