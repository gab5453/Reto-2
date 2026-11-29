import { join } from 'node:path';
import { gzipSync } from 'node:zlib';
import type { NestExpressApplication } from '@nestjs/platform-express';
import request from 'supertest';
import { createGatewayApp, type FakeServices, resetFakeServices, startFakeServices, stopFakeServices } from '../../services/gateway/test/support.js';
import { BOARDING_PASSES, BOOKING_ID, bookingDetail, bookingList, flightStatus, OTHER_BOOKING_ID, searchResponse } from '../support/bff-movil-fixtures.js';
import { tokens } from '../support/response-service.js';

/**
 * BFF-2 (PLAN/PLAN_RETO3_BFF.md §3): ¿el BFF Móvil de verdad gasta menos que el BFF Web? Con los MISMOS datos de los MS de
 * respuesta, se compara lo que recibe el teléfono por `/api/bff/movil` con lo que recibe el navegador por `/api/bff/web/graphql`
 * usando los documentos REALES de la web (`ecoairlines-web/src/api/operations.ts`), los dos a través del gateway. Se mide el
 * cuerpo sin comprimir y con gzip (Caddy comprime en la nube), y cuántas peticiones necesita cada uno para la misma pantalla.
 */
const WEB = join(process.cwd(), 'ecoairlines-web', 'src', 'api', 'operations.ts');
type WebOps = Record<string, (...args: unknown[]) => Promise<unknown>>;

let fakes: FakeServices;
let app: NestExpressApplication;
let web: WebOps;
const customer = tokens.customer();
const resultados: Record<string, { web: number; webGzip: number; movil: number; movilGzip: number; peticionesWeb: number; peticionesMovil: number }> = {};

/** Documento y variables que la web enviaría (se intercepta su `fetch`: no sale nada). */
async function webDocument(name: string, ...args: unknown[]): Promise<{ query: string; variables: unknown }> {
  let body = '';
  const original = globalThis.fetch;
  globalThis.fetch = (async (_: unknown, init: RequestInit = {}) => {
    body = String(init.body);
    return new Response('{"data":null}', { status: 200, headers: { 'content-type': 'application/json' } });
  });
  try {
    await web[name](...args).catch(() => undefined);
  } finally {
    globalThis.fetch = original;
  }
  return JSON.parse(body) as { query: string; variables: unknown };
}

const bytes = (text: string) => ({ raw: Buffer.byteLength(text), gzip: gzipSync(text).length });

async function viaWeb(name: string, args: unknown[], fingerprint?: string): Promise<string> {
  const call = request(app.getHttpServer()).post('/api/bff/web/graphql').set('Content-Type', 'application/json').set('Authorization', customer);
  if (fingerprint) call.set('X-Device-Fingerprint', fingerprint);
  const response = await call.send(await webDocument(name, ...args)).expect(200);
  expect(response.body.errors, JSON.stringify(response.body.errors)).toBeUndefined();
  return response.text;
}

beforeAll(async () => {
  web = (await import(/* @vite-ignore */ WEB)) as WebOps;
  fakes = await startFakeServices();
  ({ app } = await createGatewayApp(fakes, { RATE_LIMIT_SEARCH_LIMIT: '100' }, true));
});
afterAll(async () => {
  await app.close();
  await stopFakeServices(fakes);
  // Para el informe (PLAN_RETO3_BFF.md §9): bytes por pantalla, sin comprimir y con gzip.
  process.stdout.write(`Tamaño web vs. móvil (bytes): ${JSON.stringify(resultados)}\n`);
});
beforeEach(() => resetFakeServices(fakes));

describe('BFF Móvil vs. BFF Web con los mismos datos (BFF-2)', () => {
  it('★ búsqueda ida y vuelta (12 ofertas, 3 pasajeros): la respuesta móvil pesa menos de la mitad y < 10 KB con gzip', async () => {
    fakes['MS.Vuelos'].on('POST', '/api/v2/vuelos/search', { body: searchResponse(4, 3) });
    const input = { itineraries: [{ origin: 'UIO', destination: 'GYE', departureDate: '2026-12-09' }, { origin: 'GYE', destination: 'UIO', departureDate: '2026-12-13' }], passengers: { adults: 2, youths: 0, children: 1, infants: 0 } };
    const webText = await viaWeb('searchFlights', [input, 'navegador-0001'], 'navegador-0001');
    const movil = await request(app.getHttpServer())
      .post('/api/bff/movil/vuelos/buscar')
      .set('Authorization', customer)
      .set('X-Device-Fingerprint', 'telefono-0001')
      .send({ origen: 'UIO', destino: 'GYE', fechaIda: '2026-12-09', fechaRegreso: '2026-12-13', pasajeros: { adultos: 2, ninos: 1 } })
      .expect(200);
    expect(movil.body.ofertas).toHaveLength(12);

    const w = bytes(webText);
    const m = bytes(movil.text);
    resultados['buscar'] = { web: w.raw, webGzip: w.gzip, movil: m.raw, movilGzip: m.gzip, peticionesWeb: 1, peticionesMovil: 1 };
    expect(m.raw).toBeLessThan(w.raw / 2);
    expect(m.gzip).toBeLessThan(w.gzip);
    expect(m.gzip).toBeLessThan(10 * 1024);
  });

  it('★ ver una reserva con su voucher: la web hace 2 peticiones (reserva + pases); el móvil 1, mucho más liviana', async () => {
    fakes['MS.Reservas'].on('GET', `/api/v2/vuelos/bookings/${BOOKING_ID}`, { body: bookingDetail() });
    fakes['MS.Reservas'].on('GET', `/api/v2/vuelos/bookings/${BOOKING_ID}/boarding-passes`, { body: BOARDING_PASSES });
    fakes['MS.Reservas'].on('GET', `/api/v2/ecoairlines/bookings/${BOOKING_ID}/refunds`, { body: [] });
    // `BookingDetailPage`: getBooking + getBoardingPasses.
    const webTexts = [await viaWeb('getBooking', [customer, BOOKING_ID]), await viaWeb('getBoardingPasses', [customer, BOOKING_ID])];
    const movil = await request(app.getHttpServer()).get(`/api/bff/movil/reservas/${BOOKING_ID}/voucher`).set('Authorization', customer).expect(200);
    expect(movil.body.pases).toHaveLength(1);

    const w = webTexts.map(bytes).reduce((a, b) => ({ raw: a.raw + b.raw, gzip: a.gzip + b.gzip }));
    const m = bytes(movil.text);
    resultados['voucher'] = { web: w.raw, webGzip: w.gzip, movil: m.raw, movilGzip: m.gzip, peticionesWeb: 2, peticionesMovil: 1 };
    expect(m.raw).toBeLessThan(w.raw / 2);
    expect(m.gzip).toBeLessThan(w.gzip);
  });

  it('★ mis reservas con hora de salida y estado del vuelo: la web necesitaría 1 + 2 por reserva; el móvil, 1 sola petición', async () => {
    fakes['MS.Reservas'].on('GET', '/api/v2/vuelos/bookings', { body: bookingList() });
    fakes['MS.Reservas'].on('GET', `/api/v2/vuelos/bookings/${BOOKING_ID}`, { body: bookingDetail(BOOKING_ID, 10) });
    fakes['MS.Reservas'].on('GET', `/api/v2/vuelos/bookings/${OTHER_BOOKING_ID}`, { body: bookingDetail(OTHER_BOOKING_ID, -20) });
    fakes['MS.Reservas'].on('GET', `/api/v2/ecoairlines/bookings/${BOOKING_ID}/refunds`, { body: [] });
    fakes['MS.Reservas'].on('GET', `/api/v2/ecoairlines/bookings/${OTHER_BOOKING_ID}/refunds`, { body: [] });
    fakes['MS.Vuelos'].on('GET', '/api/v2/vuelos/flights/EA100/status', { body: flightStatus() });
    // La web, para mostrar lo mismo: la lista, el detalle de cada reserva (hora de salida) y el estado del vuelo próximo.
    const webTexts = [
      await viaWeb('listBookings', [customer, { limit: 10 }]),
      await viaWeb('getBooking', [customer, OTHER_BOOKING_ID]),
      await viaWeb('getBooking', [customer, BOOKING_ID]),
      await viaWeb('getFlightStatus', ['EA100', bookingDetail().itineraries[0].segments[0].departure.at.slice(0, 10)]),
    ];
    const movil = await request(app.getHttpServer()).get('/api/bff/movil/mis-reservas').set('Authorization', customer).expect(200);
    expect(movil.body.reservas.map((r: { vuelo: unknown }) => r.vuelo !== null)).toEqual([false, true]);

    const w = webTexts.map(bytes).reduce((a, b) => ({ raw: a.raw + b.raw, gzip: a.gzip + b.gzip }));
    const m = bytes(movil.text);
    resultados['misReservas'] = { web: w.raw, webGzip: w.gzip, movil: m.raw, movilGzip: m.gzip, peticionesWeb: webTexts.length, peticionesMovil: 1 };
    expect(m.raw).toBeLessThan(w.raw / 2);
  });
});
