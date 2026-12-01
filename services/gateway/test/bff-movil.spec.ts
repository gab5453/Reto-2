import type { NestExpressApplication } from '@nestjs/platform-express';
import request from 'supertest';
import { AIRPORTS, BOOKING_ID, HOLD_RESPONSE, msProblem } from '../../../tests/support/bff-movil-fixtures.js';
import { newKey, tokens } from '../../../tests/support/response-service.js';
import { createGatewayApp, type FakeServices, type GatewayTestApp, resetFakeServices, startFakeServices, stopFakeServices } from './support.js';

/**
 * BFF-2 (PLAN/PLAN_RETO3_BFF.md, D62): el gateway ENRUTA `/api/bff/movil/*` al BFF Móvil, haciendo solo lo de la puerta
 * (Semana 8, §8.1): su tabla cerrada (404/405) y el token (401). El resto (rol, límites, contrato y la vista compacta) lo
 * prueba `services/bff/movil/test/movil.spec.ts`; aquí, el camino completo app → gateway → bff-movil → MS de respuesta.
 */
let fakes: FakeServices;
let testApp: GatewayTestApp;
let app: NestExpressApplication;
const http = () => request(app.getHttpServer());
const allCalls = () => Object.values(fakes).flatMap((fake) => fake.calls);
/** Cada petición que llega al BFF Móvil consulta su tabla de rutas: si no se llamó, el gateway la cortó en la puerta. */
const reachedBff = () => vi.spyOn(testApp.bffs.movil.runtime.table, 'match');

beforeAll(async () => {
  fakes = await startFakeServices();
  testApp = await createGatewayApp(fakes, {}, true);
  app = testApp.app;
});
afterAll(async () => {
  await app.close();
  await stopFakeServices(fakes);
});
beforeEach(() => resetFakeServices(fakes));

describe('gateway → BFF Móvil (/api/bff/movil/*)', () => {
  it('★ una petición pública recorre gateway → bff-movil → MS.Vuelos con el MISMO X-Correlation-Id y vuelve compacta', async () => {
    fakes['MS.Vuelos'].on('GET', '/api/v2/ecoairlines/airports', { body: AIRPORTS });
    const response = await http().get('/api/bff/movil/aeropuertos').set('X-Correlation-Id', 'corr-movil-1').expect(200);
    expect(response.body[0]).toEqual({ codigo: 'CUE', ciudad: 'Cuenca', pais: 'EC' });
    expect(response.headers['x-correlation-id']).toBe('corr-movil-1');
    expect(fakes['MS.Vuelos'].last()!.headers['x-correlation-id']).toBe('corr-movil-1');
  });

  it('★ escritura: token, Idempotency-Key y huella llegan al MS; Idempotent-Replayed vuelve a la app', async () => {
    fakes['MS.Reservas'].on('POST', '/api/v2/vuelos/offers/hold', { status: 201, body: HOLD_RESPONSE, headers: { 'idempotent-replayed': 'true' } });
    const customer = tokens.customer();
    const key = newKey();
    const response = await http()
      .post('/api/bff/movil/holds')
      .set('Authorization', customer)
      .set('Idempotency-Key', key)
      .set('X-Device-Fingerprint', 'dispositivo-0001')
      .send({ offerId: 'OFF-1', selecciones: [{ itineraryId: 'ITI-1', cabina: 'ECONOMY', marca: 'SEMILLA' }], pasajeros: { adultos: 1 } })
      .expect(201);
    expect(response.body.holdId).toBe(HOLD_RESPONSE.holdId);
    expect(response.headers['idempotent-replayed']).toBe('true');
    const call = fakes['MS.Reservas'].last()!;
    expect(call.headers).toMatchObject({ authorization: customer, 'idempotency-key': key, 'x-device-fingerprint': 'dispositivo-0001' });
  });

  it('★ en la puerta: ruta inexistente → 404 y otro método → 405 con Allow, sin llegar al BFF', async () => {
    const bff = reachedBff();
    const missing = await http().get('/api/bff/movil/admin/indicadores').expect(404);
    expect(missing.body).toMatchObject({ code: 'NOT_FOUND', instance: '/api/bff/movil/admin/indicadores' });
    const wrong = await http().put('/api/bff/movil/sesion').send({}).expect(405);
    expect(wrong.headers['allow']).toBe('POST');
    expect(bff).not.toHaveBeenCalled();
    expect(allCalls()).toHaveLength(0);
    bff.mockRestore();
  });

  it.each([
    ['sin token', undefined],
    ['vencido', tokens.expired()],
    ['de servicio', tokens.service()],
  ])('★ en la puerta: una operación protegida con un token %s → 401 (WWW-Authenticate), sin llegar al BFF', async (_, token) => {
    const bff = reachedBff();
    const call = http().get('/api/bff/movil/mis-reservas');
    if (token) call.set('Authorization', token);
    const response = await call.expect(401);
    expect(bff).not.toHaveBeenCalled();
    bff.mockRestore();
    expect(response.headers['content-type']).toContain('application/problem+json');
    expect(response.headers['www-authenticate']).toBe('Bearer');
    expect(allCalls()).toHaveLength(0);
  });

  it('★ 1.1.0: las rutas nuevas (asientos y perfil) salen del contrato: el gateway las deja pasar sin cambiar su código', async () => {
    fakes['MS.Vuelos'].on('GET', '/api/v2/vuelos/offers/OFF-1/seatmap', { body: { segmentId: 'S1', cabins: [] } });
    const asientos = await http().get('/api/bff/movil/ofertas/OFF-1/asientos?segmentId=S1').set('Authorization', tokens.customer()).expect(200);
    expect(asientos.body).toEqual({ segmentId: 'S1', cabinas: [] });
    // PUT /perfil existe en la tabla de la puerta (sin token: 401 del gateway, no 404 ni 405).
    const bff = reachedBff();
    await http().put('/api/bff/movil/perfil').send({}).expect(401);
    expect(bff).not.toHaveBeenCalled();
    bff.mockRestore();
  });

  it('el rol lo decide el BFF: un token de ADMIN pasa la puerta y bff-movil responde 403 con su mensaje', async () => {
    const bff = reachedBff();
    const response = await http().get('/api/bff/movil/mis-reservas').set('Authorization', tokens.admin()).expect(403);
    expect(response.body).toMatchObject({ code: 'FORBIDDEN', instance: '/api/bff/movil/mis-reservas' });
    expect(response.body.title).toContain('solo para clientes');
    expect(bff).toHaveBeenCalledOnce();
    bff.mockRestore();
  });

  it('un error de negocio del MS llega igual a la app (code, detail e instance de la ruta móvil)', async () => {
    fakes['MS.Postventa'].on('GET', `/api/v2/vuelos/bookings/${BOOKING_ID}/cancellation-quote`, { status: 409, body: msProblem(409, 'CUTOFF_PASSED', 'Ya no se puede cancelar.', { detail: 'El vuelo sale en menos de 2 h.' }) });
    const response = await http().get(`/api/bff/movil/reservas/${BOOKING_ID}/cotizacion-cancelacion`).set('Authorization', tokens.customer()).expect(409);
    expect(response.body).toMatchObject({ code: 'CUTOFF_PASSED', detail: 'El vuelo sale en menos de 2 h.', instance: `/api/bff/movil/reservas/${BOOKING_ID}/cotizacion-cancelacion` });
  });

  it('★ con el BFF Móvil caído: 503 PROVIDER_UNAVAILABLE con Retry-After, y Booking y la web siguen funcionando', async () => {
    await testApp.bffs.movil.app.close();
    try {
      const down = await http().get('/api/bff/movil/aeropuertos').expect(503);
      expect(down.body).toMatchObject({ code: 'PROVIDER_UNAVAILABLE', instance: '/api/bff/movil/aeropuertos' });
      expect(Number(down.headers['retry-after'])).toBeGreaterThan(0);

      fakes['MS.Vuelos'].on('GET', '/api/v2/vuelos/flights/EA100/status', { body: { flightNumber: 'EA100' } });
      await http().get('/api/v2/vuelos/flights/EA100/status?date=2026-12-01').set('Authorization', tokens.partner()).expect(200);
      fakes['MS.Vuelos'].on('GET', '/api/v2/ecoairlines/airports', { body: AIRPORTS });
      const web = await http().post('/api/bff/web/graphql').set('Content-Type', 'application/json').send({ query: '{ airports { code } }' }).expect(200);
      expect(web.body.data.airports).toHaveLength(4);
    } finally {
      // `app.close()` del gateway vuelve a cerrar el BFF: se reemplaza por uno nuevo para no cerrar dos veces.
      testApp.bffs.movil.app.close = async () => undefined;
    }
  });
});
