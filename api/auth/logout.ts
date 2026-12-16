import type { VercelRequest, VercelResponse } from '@vercel/node';
import { buildLogoutCookie, getGateOrigin } from '../_lib/gateSession.js';

// Abmelden aus Markets: löscht nur die Markets-Sitzung und führt zurück in den
// privaten Bereich. Die Sitzung des Gates selbst bleibt bestehen.
export default function handler(req: VercelRequest, res: VercelResponse) {
  res.setHeader('cache-control', 'private, no-store, max-age=0');
  res.setHeader('x-robots-tag', 'noindex, nofollow');
  if (req.method !== 'GET' && req.method !== 'POST') {
    res.setHeader('allow', 'GET, POST');
    return res.status(405).json({ error: 'Methode nicht erlaubt.' });
  }
  res.setHeader('set-cookie', buildLogoutCookie());
  res.setHeader('location', `${getGateOrigin(process.env.W3YH_PRIVATE_GATE_ORIGIN)}/`);
  return res.status(303).end();
}
