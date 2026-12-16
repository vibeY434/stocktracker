import { next } from '@vercel/functions';
import {
  buildGateUrl,
  getGateOrigin,
  readCookie,
  REDEEM_SECRET_ENV,
  SESSION_COOKIE,
  verifySessionToken,
} from './api/_lib/gateSession.js';

// Markets liegt seit 16.12.2026 vollständig hinter dem w3yh Private Gate:
// Seiten, Assets und /api/* nur mit gültiger Sitzung. Frei bleibt nur der
// Einstieg, über den das Gate den Einmal-Code übergibt.
// Läuft auf allen Pfaden; die einzige Ausnahme ist der exakte Gate-Einstieg
// weiter unten (kein Präfix-Ausschluss im Matcher).
export const config = {
  matcher: ['/:path*'],
};

const NO_STORE = 'private, no-store, max-age=0';

export default async function middleware(request: Request): Promise<Response> {
  const url = new URL(request.url);

  if (url.pathname === '/api/auth/gate') {
    return next();
  }

  const session = await verifySessionToken(
    readCookie(request.headers.get('cookie'), SESSION_COOKIE),
    process.env[REDEEM_SECRET_ENV],
  );

  if (session) {
    return next();
  }

  if (url.pathname.startsWith('/api/')) {
    return new Response(JSON.stringify({ error: 'Nicht angemeldet.' }), {
      status: 401,
      headers: {
        'cache-control': NO_STORE,
        'content-type': 'application/json; charset=utf-8',
        'x-robots-tag': 'noindex, nofollow',
      },
    });
  }

  return new Response(null, {
    status: 302,
    headers: {
      'cache-control': NO_STORE,
      location: buildGateUrl(
        getGateOrigin(process.env.W3YH_PRIVATE_GATE_ORIGIN),
        `${url.pathname}${url.search}`,
      ),
      'x-robots-tag': 'noindex, nofollow',
    },
  });
}
