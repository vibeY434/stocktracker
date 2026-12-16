import { describe, expect, it } from 'vitest';
import {
  buildGateUrl,
  buildLogoutCookie,
  buildSessionCookie,
  createSessionToken,
  getGateOrigin,
  getSafeNextPath,
  isRedeemedIdentity,
  readCookie,
  SESSION_COOKIE,
  verifySessionToken,
} from '../../api/_lib/gateSession';

const SECRET = 's'.repeat(48);
const IDENTITY = { userId: '0f8fad5b-d9cb-469f-a165-70867728950e', email: 'nutzer@example.org' };
const NOW = 1_800_000_000;

describe('Markets-Sitzung hinter dem Private Gate', () => {
  it('erstellt ein Token, das mit demselben Secret gültig ist', async () => {
    const token = await createSessionToken(IDENTITY, SECRET, NOW);
    expect(token).toBeTypeOf('string');
    const session = await verifySessionToken(token, SECRET, NOW + 60);
    expect(session?.userId).toBe(IDENTITY.userId);
    expect(session?.email).toBe(IDENTITY.email);
  });

  it('lehnt fremdes Secret, Manipulation und Ablauf ab', async () => {
    const token = (await createSessionToken(IDENTITY, SECRET, NOW))!;
    expect(await verifySessionToken(token, 't'.repeat(48), NOW + 60)).toBeNull();
    const [version, payload, signature] = token.split('.');
    const tampered = `${version}.${payload}A.${signature}`;
    expect(await verifySessionToken(tampered, SECRET, NOW + 60)).toBeNull();
    expect(await verifySessionToken(`${version}.${payload}.`, SECRET, NOW + 60)).toBeNull();
    expect(await verifySessionToken(token, SECRET, NOW + 25 * 60 * 60)).toBeNull();
  });

  it('ist ohne oder mit zu kurzem Secret geschlossen', async () => {
    expect(await createSessionToken(IDENTITY, undefined, NOW)).toBeNull();
    expect(await createSessionToken(IDENTITY, 'kurz', NOW)).toBeNull();
    const token = await createSessionToken(IDENTITY, SECRET, NOW);
    expect(await verifySessionToken(token, undefined, NOW)).toBeNull();
    expect(await verifySessionToken(token, '   ', NOW)).toBeNull();
    expect(await verifySessionToken(null, SECRET, NOW)).toBeNull();
    expect(await verifySessionToken('kein.gueltiges.token', SECRET, NOW)).toBeNull();
  });

  it('liest das Cookie und setzt es HttpOnly, Secure, ohne Domain', () => {
    expect(readCookie(`a=1; ${SESSION_COOKIE}=abc.def.ghi; b=2`, SESSION_COOKIE)).toBe('abc.def.ghi');
    expect(readCookie('a=1', SESSION_COOKIE)).toBeNull();
    const cookie = buildSessionCookie('x.y.z');
    expect(cookie).toContain('HttpOnly');
    expect(cookie).toContain('Secure');
    expect(cookie).toContain('Path=/');
    expect(cookie).not.toMatch(/Domain=/i);
    expect(SESSION_COOKIE.startsWith('__Host-')).toBe(true);
    expect(buildLogoutCookie()).toContain('Max-Age=0');
  });

  it('lässt als Rücksprung nur eigene Pfade außerhalb von /api zu', () => {
    expect(getSafeNextPath('/?ticker=SAP')).toBe('/?ticker=SAP');
    expect(getSafeNextPath('//evil.example')).toBe('/');
    expect(getSafeNextPath('https://evil.example/')).toBe('/');
    expect(getSafeNextPath('/%2F%2Fevil.example')).toBe('/');
    expect(getSafeNextPath('/\\evil')).toBe('/');
    expect(getSafeNextPath('/api/quote?symbol=X')).toBe('/');
    expect(getSafeNextPath(undefined)).toBe('/');
  });

  it('leitet zum Gate mit der Ziel-App stocktracker', () => {
    const url = new URL(buildGateUrl(getGateOrigin(undefined), '/watchlist?x=1'));
    expect(url.origin).toBe('https://private.w3yh.xyz');
    expect(url.pathname).toBe('/go/stocktracker');
    expect(url.searchParams.get('next')).toBe('/watchlist?x=1');
    expect(getGateOrigin('http://unsicher.example')).toBe('https://private.w3yh.xyz');
  });

  it('akzeptiert nur Antworten für die Audience stocktracker', () => {
    const ok = { audience: 'stocktracker', email: 'a@b.de', nextPath: '/', userId: IDENTITY.userId };
    expect(isRedeemedIdentity(ok)).toBe(true);
    expect(isRedeemedIdentity({ ...ok, audience: 'gym' })).toBe(false);
    expect(isRedeemedIdentity({ ...ok, userId: 'kein-uuid' })).toBe(false);
    expect(isRedeemedIdentity(null)).toBe(false);
  });
});
