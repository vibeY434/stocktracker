import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import middleware from '../../middleware';
import { createSessionToken, REDEEM_SECRET_ENV, SESSION_COOKIE } from '../../api/_lib/gateSession';

const SECRET = 'm'.repeat(48);
const IDENTITY = { userId: '0f8fad5b-d9cb-469f-a165-70867728950e', email: 'nutzer@example.org' };

describe('Markets-Middleware', () => {
  beforeEach(() => {
    process.env[REDEEM_SECRET_ENV] = SECRET;
  });
  afterEach(() => {
    delete process.env[REDEEM_SECRET_ENV];
  });

  it('schickt Seiten ohne Sitzung zum Gate', async () => {
    const response = await middleware(new Request('https://stocktracker.w3yh.xyz/?ticker=SAP'));
    expect(response.status).toBe(302);
    const location = new URL(response.headers.get('location')!);
    expect(location.origin).toBe('https://private.w3yh.xyz');
    expect(location.pathname).toBe('/go/stocktracker');
    expect(location.searchParams.get('next')).toBe('/?ticker=SAP');
  });

  it('sperrt Assets und API ohne Sitzung', async () => {
    const asset = await middleware(new Request('https://stocktracker.w3yh.xyz/assets/index.js'));
    expect(asset.status).toBe(302);
    const api = await middleware(new Request('https://stocktracker.w3yh.xyz/api/quote?symbol=SAP'));
    expect(api.status).toBe(401);
  });

  it('lässt eine gültige Sitzung durch', async () => {
    const token = await createSessionToken(IDENTITY, SECRET);
    const response = await middleware(
      new Request('https://stocktracker.w3yh.xyz/api/quote?symbol=SAP', {
        headers: { cookie: `${SESSION_COOKIE}=${token}` },
      }),
    );
    expect(response.status).toBe(200);
    expect(response.headers.get('x-middleware-next')).toBe('1');
  });

  it('bleibt ohne Secret geschlossen, auch mit Cookie', async () => {
    const token = await createSessionToken(IDENTITY, SECRET);
    delete process.env[REDEEM_SECRET_ENV];
    const response = await middleware(
      new Request('https://stocktracker.w3yh.xyz/', {
        headers: { cookie: `${SESSION_COOKIE}=${token}` },
      }),
    );
    expect(response.status).toBe(302);
  });

  it('sperrt Pfade, die nur mit dem Gate-Einstieg beginnen', async () => {
    const response = await middleware(new Request('https://stocktracker.w3yh.xyz/api/auth/gatex'));
    expect(response.status).toBe(401);
  });

  it('lässt den Gate-Einstieg selbst durch', async () => {
    const response = await middleware(
      new Request('https://stocktracker.w3yh.xyz/api/auth/gate', { method: 'POST' }),
    );
    expect(response.headers.get('x-middleware-next')).toBe('1');
  });
});
