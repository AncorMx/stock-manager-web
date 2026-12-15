import { createServerClient } from '@supabase/ssr';
import { NextResponse, type NextRequest } from 'next/server';

const PROTECTED_PREFIXES = ['/dashboard', '/finances', '/quick', '/business', '/history'];

function isProtected(pathname: string) {
  return pathname === '/' || PROTECTED_PREFIXES.some((p) => pathname.startsWith(p));
}

function redirectTo(request: NextRequest, pathname: string) {
  const url = request.nextUrl.clone();
  url.pathname = pathname;
  url.search = '';
  return NextResponse.redirect(url);
}

// Redirige conservando las cookies de sesión que Supabase haya renovado o
// borrado; sin esto el navegador se quedaría con los tokens anteriores.
function redirectWithCookies(request: NextRequest, pathname: string, source: NextResponse) {
  const redirect = redirectTo(request, pathname);
  source.cookies.getAll().forEach((cookie) => redirect.cookies.set(cookie));
  return redirect;
}

export async function updateSession(request: NextRequest) {
  // Si se desactiva explícitamente la autenticación para desarrollo local
  // (en producción esta variable se ignora)
  if (process.env.NODE_ENV !== 'production' && process.env.NEXT_PUBLIC_DISABLE_AUTH === 'true') {
    return NextResponse.next();
  }

  const pathname = request.nextUrl.pathname;
  const supabaseUrl = process.env.NEXT_PUBLIC_SUPABASE_URL?.trim();
  const supabaseKey = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY?.trim();

  // Sin configuración no podemos validar la sesión: en lugar de tirar el
  // sitio con un 500, mandamos las rutas protegidas a /login y lo registramos.
  if (!supabaseUrl || !supabaseKey) {
    console.error(
      '[middleware] Faltan NEXT_PUBLIC_SUPABASE_URL o NEXT_PUBLIC_SUPABASE_ANON_KEY. ' +
        'Configúralas en Vercel → Settings → Environment Variables (Production) y vuelve a desplegar.'
    );
    return isProtected(pathname) ? redirectTo(request, '/login') : NextResponse.next();
  }

  let response = NextResponse.next({ request });

  try {
    const supabase = createServerClient(supabaseUrl, supabaseKey, {
      cookies: {
        getAll() {
          return request.cookies.getAll();
        },
        setAll(cookiesToSet) {
          cookiesToSet.forEach(({ name, value }) => request.cookies.set(name, value));
          response = NextResponse.next({ request });
          cookiesToSet.forEach(({ name, value, options }) =>
            response.cookies.set(name, value, options)
          );
        },
      },
    });

    const {
      data: { user },
    } = await supabase.auth.getUser();

    // Si no hay usuario autenticado y se intenta acceder a rutas protegidas
    if (!user && isProtected(pathname)) {
      return redirectWithCookies(request, '/login', response);
    }

    // Si ya hay usuario y está en /login (o en la raíz), enviarlo al dashboard
    if (user && (pathname.startsWith('/login') || pathname === '/')) {
      return redirectWithCookies(request, '/dashboard', response);
    }

    return response;
  } catch (error) {
    // Cualquier fallo (URL inválida, red, etc.) no debe tumbar el sitio.
    console.error('[middleware] Error validando la sesión de Supabase:', error);
    return isProtected(pathname) ? redirectTo(request, '/login') : NextResponse.next();
  }
}
