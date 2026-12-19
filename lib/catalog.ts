export interface CatalogItem {
  name: string;
  brand: string | null;
  kind: string;
  gender: string | null;
  size_ml: number | null;
  image_url: string | null;
  /** null = "Consultar precio" */
  price: number | null;
}

export interface Catalog {
  title: string;
  whatsapp: string | null;
  items: CatalogItem[];
}

/** Solo las fotos de Supabase pasan por el optimizador; cualquier otra dirección se ignora */
export function catalogPhoto(url: string | null | undefined): string | null {
  if (!url) return null;
  if (url.startsWith('/') && !url.startsWith('//')) return url;
  try {
    const u = new URL(url);
    return u.protocol === 'https:' && u.hostname.endsWith('.supabase.co') ? url : null;
  } catch {
    return null;
  }
}

/** Número para wa.me: 10 dígitos se toman como México (52). null si no es válido */
export function normalizeWhatsapp(text: string): string | null {
  const digits = text.replace(/\D/g, '');
  if (digits.length === 10) return `52${digits}`;
  return digits.length >= 11 && digits.length <= 15 ? digits : null;
}

/** Precio sin centavos cuando son cero */
export function catalogPrice(value: number): string {
  return new Intl.NumberFormat('es-MX', {
    style: 'currency',
    currency: 'MXN',
    minimumFractionDigits: Number.isInteger(Number(value)) ? 0 : 2,
    maximumFractionDigits: 2,
  }).format(value);
}
