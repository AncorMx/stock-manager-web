import { type NextRequest } from 'next/server';
import { updateSession } from './utils/supabase/middleware';

export async function middleware(request: NextRequest) {
  return await updateSession(request);
}

export const config = {
  matcher: [
    /*
     * Todas las rutas excepto:
     * - catalogo (público: no necesita revisar la sesión y así carga más rápido)
     * - _next/static, _next/image (archivos internos de Next)
     * - favicon.ico, manifest.webmanifest, robots.txt
     * - imágenes (.svg, .png, .jpg, .jpeg, .gif, .webp, .ico)
     */
    '/((?!catalogo$|_next/static|_next/image|favicon.ico|manifest.webmanifest|robots.txt|.*\\.(?:svg|png|jpg|jpeg|gif|webp|ico)$).*)',
  ],
};
