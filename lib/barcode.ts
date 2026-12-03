/**
 * Normaliza un código leído o escrito: quita espacios y convierte UPC-A (12 dígitos)
 * a EAN-13, para que el mismo frasco dé siempre el mismo código.
 */
export function normalizeBarcode(raw: string): string | null {
  const code = raw.trim().replace(/\s+/g, '');
  if (!/^[0-9A-Za-z.\-]{4,64}$/.test(code)) return null;
  return /^\d{12}$/.test(code) ? `0${code}` : code;
}
