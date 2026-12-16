import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { VercelRequest, VercelResponse } from '@vercel/node';
import handler from '../../api/auth/gate';
import {
  REDEEM_SECRET_ENV,
  SESSION_COOKIE,
  readCookie,
  verifySessionToken,
} from '../../api/_lib/gateSession';

// Der POST-Weg des Gate-Einstiegs: Origin, Secret, Code, Einlösen beim Gate,
// Cookie und Weiterleitung. fetch ist gestubbt, es geht nichts ins Netz.

const SECRET = 'g'.repeat(48);
const CODE = 'a'.repeat(43);
const GATE = 'https://private.w3yh.xyz';

type Antwort = {
  status: number;
  headers: Record<string, string>;
  body: unknown;
};

function fakeRes() {
  const antwort: Antwort = { status: 200, headers: {}, body: undefined };
  const res = {
    setHeader(name: string, value: string) {
      antwort.headers[name.toLowerCase()] = value;
      return res;
    },
    status(code: number) {
      antwort.status = code;
      return res;
    },
    json(body: unknown) {
      antwort.body = body;
      return res;
    },
    send(body: unknown) {
      antwort.body = body;
      return res;
    },
    end() {
      return res;
    },
  };
  return { res: res as unknown as VercelResponse, antwort };
}

function fakeReq(options: { origin?: string; contentType?: string; code?: unknown; method?: string }) {
  return {
    method: options.method ?? 'POST',
    headers: {
      ...(options.origin !== undefined ? { origin: options.origin } : {}),
      'content-type': options.contentType ?? 'application/x-www-form-urlencoded',
    },
    body: options.code === undefined ? {} : { code: options.code },
  } as unknown as VercelRequest;
}

function redeemAntwort(body: unknown, status = 200) {
  return vi.fn(async () =>
    new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } }),
  );
}

describe('Gate-Einstieg POST /api/auth/gate', () => {
  beforeEach(() => {
    process.env[REDEEM_SECRET_ENV] = SECRET;
  });
  afterEach(() => {
    delete process.env[REDEEM_SECRET_ENV];
    vi.unstubAllGlobals();
  });

  it('setzt nach erfolgreichem Einlösen die Sitzung und leitet weiter', async () => {
    const fetchMock = redeemAntwort({
      audience: 'stocktracker',
      email: 'Nutzer@Example.org',
      nextPath: '/?ticker=SAP',
      userId: '0f8fad5b-d9cb-469f-a165-70867728950e',
    });
    vi.stubGlobal('fetch', fetchMock);
    const { res, antwort } = fakeRes();
    await handler(fakeReq({ origin: GATE, code: CODE }), res);

    expect(antwort.status).toBe(303);
    expect(antwort.headers.location).toBe('/?ticker=SAP');
    const cookie = antwort.headers['set-cookie'];
    expect(cookie).toContain(`${SESSION_COOKIE}=`);
    expect(cookie).toContain('HttpOnly');
    expect(cookie).toContain('Secure');
    const token = readCookie(cookie.split(';')[0], SESSION_COOKIE);
    const sitzung = await verifySessionToken(token!, SECRET);
    expect(sitzung?.email).toBe('nutzer@example.org');

    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [url, init] = fetchMock.mock.calls[0] as unknown as [URL, RequestInit];
    expect(String(url)).toBe(`${GATE}/api/private/handoff/redeem`);
    const headers = init.headers as Record<string, string>;
    expect(headers.authorization).toBe(`Bearer ${SECRET}`);
    expect(headers['x-w3yh-handoff-audience']).toBe('stocktracker');
    expect(JSON.parse(String(init.body))).toEqual({ code: CODE });
  });

  it('lehnt "Origin: null" und fremde Herkunft ab, ohne einzulösen', async () => {
    const fetchMock = redeemAntwort({});
    vi.stubGlobal('fetch', fetchMock);
    for (const origin of ['null', 'https://evil.example', undefined]) {
      const { res, antwort } = fakeRes();
      await handler(fakeReq({ origin, code: CODE }), res);
      expect(antwort.status).toBe(403);
      expect(antwort.headers['set-cookie']).toBeUndefined();
    }
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('bleibt ohne Secret geschlossen (503)', async () => {
    delete process.env[REDEEM_SECRET_ENV];
    const fetchMock = redeemAntwort({});
    vi.stubGlobal('fetch', fetchMock);
    const { res, antwort } = fakeRes();
    await handler(fakeReq({ origin: GATE, code: CODE }), res);
    expect(antwort.status).toBe(503);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('prüft Content-Type und Code-Format vor dem Einlösen', async () => {
    const fetchMock = redeemAntwort({});
    vi.stubGlobal('fetch', fetchMock);
    const json = fakeRes();
    await handler(fakeReq({ origin: GATE, code: CODE, contentType: 'application/json' }), json.res);
    expect(json.antwort.status).toBe(415);
    const kaputt = fakeRes();
    await handler(fakeReq({ origin: GATE, code: 'zu-kurz' }), kaputt.res);
    expect(kaputt.antwort.status).toBe(400);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('setzt kein Cookie, wenn das Gate den Code ablehnt oder Unsinn liefert', async () => {
    for (const fetchMock of [
      redeemAntwort({ error: 'nein' }, 403),
      redeemAntwort({ email: 'x@example.org' }),
      vi.fn(async () => {
        throw new Error('timeout');
      }),
    ]) {
      vi.stubGlobal('fetch', fetchMock);
      const { res, antwort } = fakeRes();
      await handler(fakeReq({ origin: GATE, code: CODE }), res);
      expect(antwort.status).toBe(403);
      expect(antwort.headers['set-cookie']).toBeUndefined();
    }
  });

  it('leitet nie auf fremde Ziele oder die API weiter', async () => {
    for (const [nextPath, erwartet] of [
      ['//evil.example/x', '/'],
      ['https://evil.example', '/'],
      ['/api/quote?symbol=SAP', '/'],
    ] as const) {
      vi.stubGlobal(
        'fetch',
        redeemAntwort({
          audience: 'stocktracker',
          email: 'nutzer@example.org',
          nextPath,
          userId: '0f8fad5b-d9cb-469f-a165-70867728950e',
        }),
      );
      const { res, antwort } = fakeRes();
      await handler(fakeReq({ origin: GATE, code: CODE }), res);
      expect(antwort.status).toBe(303);
      expect(antwort.headers.location).toBe(erwartet);
    }
  });
});
