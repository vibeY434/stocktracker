// Sitzung für Markets hinter dem w3yh Private Gate.
//
// Ablauf: private.w3yh.xyz/go/stocktracker stellt einen Einmal-Code aus und
// postet ihn an /api/auth/gate. Dort tauscht der Server ihn beim Gate gegen
// die Identität und setzt ein signiertes, HttpOnly-Cookie. Die Middleware
// lässt nur Anfragen mit gültigem Cookie durch.
//
// Der Signaturschlüssel wird aus dem Redeem-Secret abgeleitet, damit pro
// Vercel-Projekt nur ein Secret gepflegt werden muss. Läuft mit Web Crypto,
// also in Node-Funktionen und in der Routing Middleware gleich.

export const SESSION_COOKIE = '__Host-markets_session';
// Kurz gehalten: Ohne Markets-Sitzung leitet die Middleware automatisch über
// das Gate (dessen Sitzung lange hält) zurück. So endet ein entzogener Zugang
// spätestens nach einem Tag.
export const SESSION_MAX_AGE_SECONDS = 24 * 60 * 60;
export const HANDOFF_AUDIENCE = 'stocktracker';
export const REDEEM_SECRET_ENV = 'W3YH_PRIVATE_HANDOFF_STOCKTRACKER_REDEEM_SECRET';

const MIN_SECRET_LENGTH = 32;
const TOKEN_VERSION = 'v1';
const KEY_LABEL = 'markets-session-v1';
const DEFAULT_GATE_ORIGIN = 'https://private.w3yh.xyz';
const SAFE_NEXT_PATH_MAX_LENGTH = 2048;
const UUID_PATTERN =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

export interface MarketsSession {
  userId: string;
  email: string;
  expiresAt: number;
}

const encoder = new TextEncoder();
const decoder = new TextDecoder();

function toBase64Url(bytes: Uint8Array): string {
  let binary = '';
  bytes.forEach((byte) => {
    binary += String.fromCharCode(byte);
  });
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

function fromBase64Url(value: string): Uint8Array<ArrayBuffer> | null {
  if (!/^[A-Za-z0-9_-]*$/.test(value)) {
    return null;
  }
  try {
    const padded = value.replace(/-/g, '+').replace(/_/g, '/');
    const binary = atob(padded + '='.repeat((4 - (padded.length % 4)) % 4));
    const bytes = new Uint8Array(binary.length);
    for (let index = 0; index < binary.length; index += 1) {
      bytes[index] = binary.charCodeAt(index);
    }
    return bytes;
  } catch {
    return null;
  }
}

export function normalizeSecret(secret: string | undefined | null): string | null {
  const trimmed = secret?.trim();
  return trimmed && trimmed.length >= MIN_SECRET_LENGTH ? trimmed : null;
}

async function importHmacKey(raw: Uint8Array<ArrayBuffer>): Promise<CryptoKey> {
  return crypto.subtle.importKey('raw', raw, { name: 'HMAC', hash: 'SHA-256' }, false, [
    'sign',
    'verify',
  ]);
}

async function deriveSessionKey(redeemSecret: string): Promise<CryptoKey> {
  const baseKey = await importHmacKey(encoder.encode(redeemSecret));
  const derived = await crypto.subtle.sign('HMAC', baseKey, encoder.encode(KEY_LABEL));
  return importHmacKey(new Uint8Array(derived));
}

export async function createSessionToken(
  identity: { userId: string; email: string },
  redeemSecret: string | undefined | null,
  nowSeconds = Math.floor(Date.now() / 1000),
): Promise<string | null> {
  const secret = normalizeSecret(redeemSecret);
  if (!secret) {
    return null;
  }
  const payload = toBase64Url(
    encoder.encode(
      JSON.stringify({
        u: identity.userId,
        e: identity.email,
        x: nowSeconds + SESSION_MAX_AGE_SECONDS,
      }),
    ),
  );
  const signedPart = `${TOKEN_VERSION}.${payload}`;
  const key = await deriveSessionKey(secret);
  const signature = await crypto.subtle.sign('HMAC', key, encoder.encode(signedPart));
  return `${signedPart}.${toBase64Url(new Uint8Array(signature))}`;
}

export async function verifySessionToken(
  token: string | null | undefined,
  redeemSecret: string | undefined | null,
  nowSeconds = Math.floor(Date.now() / 1000),
): Promise<MarketsSession | null> {
  const secret = normalizeSecret(redeemSecret);
  if (!secret || !token || token.length > 1024) {
    return null;
  }
  const parts = token.split('.');
  if (parts.length !== 3 || parts[0] !== TOKEN_VERSION) {
    return null;
  }
  const signature = fromBase64Url(parts[2]);
  const payloadBytes = fromBase64Url(parts[1]);
  if (!signature || !payloadBytes) {
    return null;
  }
  const key = await deriveSessionKey(secret);
  const valid = await crypto.subtle.verify(
    'HMAC',
    key,
    signature,
    encoder.encode(`${parts[0]}.${parts[1]}`),
  );
  if (!valid) {
    return null;
  }
  try {
    const payload = JSON.parse(decoder.decode(payloadBytes)) as {
      u?: unknown;
      e?: unknown;
      x?: unknown;
    };
    if (
      typeof payload.u !== 'string' ||
      !UUID_PATTERN.test(payload.u) ||
      typeof payload.e !== 'string' ||
      !payload.e.includes('@') ||
      typeof payload.x !== 'number' ||
      payload.x <= nowSeconds
    ) {
      return null;
    }
    return { userId: payload.u, email: payload.e, expiresAt: payload.x };
  } catch {
    return null;
  }
}

export function readCookie(cookieHeader: string | null | undefined, name: string): string | null {
  if (!cookieHeader) {
    return null;
  }
  for (const entry of cookieHeader.split(';')) {
    const separator = entry.indexOf('=');
    if (separator === -1) {
      continue;
    }
    if (entry.slice(0, separator).trim() === name) {
      return entry.slice(separator + 1).trim();
    }
  }
  return null;
}

export function getGateOrigin(configured: string | undefined): string {
  try {
    const url = new URL(configured?.trim() || DEFAULT_GATE_ORIGIN);
    return url.protocol === 'https:' ? url.origin : DEFAULT_GATE_ORIGIN;
  } catch {
    return DEFAULT_GATE_ORIGIN;
  }
}

function hasUnsafeNextPathSyntax(value: string): boolean {
  let candidate = value;
  for (let pass = 0; pass < 3; pass += 1) {
    if (
      !candidate ||
      candidate.length > SAFE_NEXT_PATH_MAX_LENGTH ||
      candidate[0] !== '/' ||
      candidate[1] === '/' ||
      candidate[1] === '\\' ||
      // eslint-disable-next-line no-control-regex
      /[\\\u0000-\u001f\u007f]/.test(candidate)
    ) {
      return true;
    }
    try {
      const decoded = decodeURIComponent(candidate);
      if (decoded === candidate) {
        return false;
      }
      candidate = decoded;
    } catch {
      return true;
    }
  }
  return true;
}

export function getSafeNextPath(value: unknown): string {
  const fallback = '/';
  const base = new URL('https://markets.invalid');
  if (typeof value !== 'string' || hasUnsafeNextPathSyntax(value)) {
    return fallback;
  }
  try {
    const target = new URL(value, base);
    const normalized = `${target.pathname}${target.search}${target.hash}`;
    if (target.origin !== base.origin || hasUnsafeNextPathSyntax(normalized)) {
      return fallback;
    }
    if (target.pathname.startsWith('/api/')) {
      return fallback;
    }
    return normalized;
  } catch {
    return fallback;
  }
}

export function buildGateUrl(gateOrigin: string, nextPath: string): string {
  const url = new URL(`/go/${HANDOFF_AUDIENCE}`, gateOrigin);
  url.searchParams.set('next', getSafeNextPath(nextPath));
  return url.toString();
}

export function buildSessionCookie(token: string): string {
  return `${SESSION_COOKIE}=${token}; Path=/; Max-Age=${SESSION_MAX_AGE_SECONDS}; HttpOnly; Secure; SameSite=Lax`;
}

export function buildLogoutCookie(): string {
  return `${SESSION_COOKIE}=; Path=/; Max-Age=0; HttpOnly; Secure; SameSite=Lax`;
}

export function isRedeemedIdentity(
  value: unknown,
): value is { audience: string; email: string; nextPath: string; userId: string } {
  if (!value || typeof value !== 'object') {
    return false;
  }
  const candidate = value as Record<string, unknown>;
  return (
    candidate.audience === HANDOFF_AUDIENCE &&
    typeof candidate.email === 'string' &&
    candidate.email.includes('@') &&
    typeof candidate.nextPath === 'string' &&
    typeof candidate.userId === 'string' &&
    UUID_PATTERN.test(candidate.userId)
  );
}
