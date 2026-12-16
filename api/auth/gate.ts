import type { VercelRequest, VercelResponse } from '@vercel/node';
import {
  buildSessionCookie,
  createSessionToken,
  getGateOrigin,
  getSafeNextPath,
  HANDOFF_AUDIENCE,
  isRedeemedIdentity,
  normalizeSecret,
  REDEEM_SECRET_ENV,
} from '../_lib/gateSession.js';

// Einstieg vom w3yh Private Gate: nimmt den Einmal-Code per Formular-POST an,
// löst ihn serverseitig beim Gate ein und setzt die Markets-Sitzung.
// GET zeigt nur einen Hinweis (Fallback, wenn das Gate abgeschaltet ist).

const HANDOFF_CODE_PATTERN = /^[A-Za-z0-9_-]{43}$/;

function setCommonHeaders(res: VercelResponse) {
  res.setHeader('cache-control', 'private, no-store, max-age=0');
  res.setHeader('referrer-policy', 'no-referrer');
  res.setHeader('x-content-type-options', 'nosniff');
  res.setHeader('x-robots-tag', 'noindex, nofollow');
}

function hinweis(res: VercelResponse, status: number, text: string, gateOrigin: string) {
  const link = new URL(`/go/${HANDOFF_AUDIENCE}`, gateOrigin).toString();
  res.setHeader('content-type', 'text/html; charset=utf-8');
  res.status(status).send(`<!doctype html>
<html lang="de"><head><meta charset="utf-8"><meta name="robots" content="noindex, nofollow">
<meta name="viewport" content="width=device-width, initial-scale=1"><title>Markets · w3yh.xyz</title></head>
<body style="font-family:system-ui,sans-serif;max-width:36rem;margin:4rem auto;padding:0 1rem;line-height:1.5">
<h1 style="font-size:1.4rem">Markets</h1>
<p>${text}</p>
<p><a href="${link}">Über das private Gate anmelden</a></p>
<p style="font-size:.85rem;color:#666"><a href="https://w3yh.xyz/impressum">Impressum</a> · <a href="https://w3yh.xyz/datenschutz">Datenschutz</a></p>
</body></html>`);
}

async function redeem(code: string, gateOrigin: string, secret: string) {
  try {
    const response = await fetch(new URL('/api/private/handoff/redeem', gateOrigin), {
      method: 'POST',
      cache: 'no-store',
      headers: {
        authorization: `Bearer ${secret}`,
        'content-type': 'application/json',
        'x-w3yh-handoff-audience': HANDOFF_AUDIENCE,
      },
      body: JSON.stringify({ code }),
      signal: AbortSignal.timeout(8_000),
    });
    if (!response.ok) {
      return null;
    }
    const data: unknown = await response.json();
    return isRedeemedIdentity(data) ? data : null;
  } catch {
    return null;
  }
}

export default async function handler(req: VercelRequest, res: VercelResponse) {
  setCommonHeaders(res);
  const gateOrigin = getGateOrigin(process.env.W3YH_PRIVATE_GATE_ORIGIN);

  if (req.method === 'GET' || req.method === 'HEAD') {
    return hinweis(res, 200, 'Markets ist nur nach Anmeldung über das private Gate erreichbar.', gateOrigin);
  }

  if (req.method !== 'POST') {
    res.setHeader('allow', 'GET, POST');
    return res.status(405).json({ error: 'Methode nicht erlaubt.' });
  }

  if (req.headers.origin !== gateOrigin) {
    return res.status(403).json({ error: 'Nicht autorisierte Herkunft.' });
  }

  const contentType = String(req.headers['content-type'] ?? '').toLowerCase();
  if (!contentType.startsWith('application/x-www-form-urlencoded')) {
    return res.status(415).json({ error: 'Ungültiger Content-Type.' });
  }

  const secret = normalizeSecret(process.env[REDEEM_SECRET_ENV]);
  if (!secret) {
    return hinweis(res, 503, 'Die Anmeldung ist für Markets noch nicht eingerichtet.', gateOrigin);
  }

  const body = (req.body ?? {}) as Record<string, unknown>;
  const code = body.code;
  if (typeof code !== 'string' || !HANDOFF_CODE_PATTERN.test(code)) {
    return hinweis(res, 400, 'Der Anmelde-Code ist ungültig.', gateOrigin);
  }

  const identity = await redeem(code, gateOrigin, secret);
  if (!identity) {
    return hinweis(
      res,
      403,
      'Der Anmelde-Code ist ungültig, abgelaufen oder nicht freigeschaltet.',
      gateOrigin,
    );
  }

  const token = await createSessionToken(
    { userId: identity.userId, email: identity.email.trim().toLowerCase() },
    secret,
  );
  if (!token) {
    return hinweis(res, 503, 'Die Sitzung konnte nicht erstellt werden.', gateOrigin);
  }

  res.setHeader('set-cookie', buildSessionCookie(token));
  res.setHeader('location', getSafeNextPath(identity.nextPath));
  return res.status(303).end();
}
