import type { NestExpressApplication } from '@nestjs/platform-express';
import request from 'supertest';
import {
  AIRPORTS,
  BOARDING_PASSES,
  BOOKING_ID,
  bookingDetail,
  bookingList,
  CANCELLED,
  CHECK_IN_RESPONSE,
  flightStatus,
  HOLD_ID,
  HOLD_RESPONSE,
  msProblem,
  OTHER_BOOKING_ID,
  PASSENGER,
  PROFILE,
  QUOTE,
  SEAT_MAP,
  searchResponse,
  TOKEN_RESPONSE,
} from '../../../../tests/support/bff-movil-fixtures.js';
import { contractValidator } from '../../../../tests/support/openapi-contract.js';
import { newKey, testVerifier, tokens } from '../../../../tests/support/response-service.js';
import { HANDLERS } from '../src/handlers.js';
import { loadConfig, MovilRuntime } from '../src/app.js';
import { allCalls, createMovilApp, type FakeServices, resetFakeServices, startFakeServices, stopFakeServices } from './support.js';

/**
 * BFF Móvil (PLAN/PLAN_RETO3_BFF.md, BFF-2; D62): el REST compacto de la app React Native, contra MS de respuesta falsos.
 * Cada respuesta se valida contra `contract/bff-movil.openapi.yaml` (status, Content-Type y cuerpo con `additionalProperties:
 * false`): si el BFF deja pasar un campo de más, la prueba falla.
 */
const expectContract = contractValidator('bff-movil.openapi.yaml');
const P = '/api/bff/movil';
const FP = 'dispositivo-prueba-0001';

let fakes: FakeServices;
let app: NestExpressApplication;
const http = () => request(app.getHttpServer());

beforeAll(async () => {
  fakes = await startFakeServices();
  ({ app } = await createMovilApp(fakes, { RATE_LIMIT_SEARCH_LIMIT: '5' }));
});
afterAll(async () => {
  await app.close();
  await stopFakeServices(fakes);
});
beforeEach(() => resetFakeServices(fakes));

const SEARCH = { origen: 'UIO', destino: 'GYE', fechaIda: '2026-12-09', fechaRegreso: '2026-12-13', pasajeros: { adultos: 2, ninos: 1 } };

describe('arranque', () => {
  it('★ el BFF no arranca si sobra o falta un handler respecto del contrato', () => {
    const config = loadConfig({ NODE_ENV: 'test' });
    const { cancelarReserva: _omitido, ...sinUno } = HANDLERS;
    expect(() => new MovilRuntime(config, testVerifier, sinUno)).toThrow(/Faltan: cancelarReserva/);
    expect(() => new MovilRuntime(config, testVerifier, { ...HANDLERS, borrarTodo: async () => ({ status: 200 }) })).toThrow(/sobran: borrarTodo/);
  });

  it('ruta inexistente → 404; otro método → 405 (ProblemDetails, sin llamar a ningún MS)', async () => {
    const missing = await http().get(`${P}/no-existe`).expect(404);
    expect(missing.body).toMatchObject({ code: 'NOT_FOUND', instance: `${P}/no-existe` });
    expect((await http().delete(`${P}/aeropuertos`).expect(405)).body.code).toBe('VALIDATION_FAILED');
    expect(allCalls(fakes)).toHaveLength(0);
  });
});

describe('sesión (solo CLIENTE)', () => {
  it('★ iniciar sesión: reenvía las credenciales a MS.Clientes y devuelve solo token, vencimiento, nombre y email', async () => {
    fakes['MS.Clientes'].on('POST', '/api/v2/ecoairlines/auth/login', { body: TOKEN_RESPONSE() });
    const response = await http().post(`${P}/sesion`).set('X-Correlation-Id', 'corr-app-1').send({ email: 'ana.paz@ecoairlines.test', password: 'Clave-Segura-1' }).expect(200);
    expectContract('POST', '/sesion', response);
    expect(response.body).toEqual({ token: 'eyJ.token.de-prueba', expiraEn: 3600, usuario: { nombre: 'Ana Paz', email: 'ana.paz@ecoairlines.test' } });
    expect(response.headers['x-correlation-id']).toBe('corr-app-1');
    const call = fakes['MS.Clientes'].last()!;
    expect(call.json).toEqual({ email: 'ana.paz@ecoairlines.test', password: 'Clave-Segura-1' });
    expect(call.headers['x-correlation-id']).toBe('corr-app-1');
  });

  it('★ un ADMINISTRADOR no inicia sesión en la app: 403 sin token en la respuesta', async () => {
    fakes['MS.Clientes'].on('POST', '/api/v2/ecoairlines/auth/login', { body: TOKEN_RESPONSE('ADMIN') });
    const response = await http().post(`${P}/sesion`).send({ email: 'admin@ecoairlines.test', password: 'Clave-Segura-1' }).expect(403);
    expectContract('POST', '/sesion', response);
    expect(response.body.code).toBe('FORBIDDEN');
    expect(JSON.stringify(response.body)).not.toContain('eyJ');
  });

  it('registrarse → 201 con la sesión; credenciales incorrectas → el 401 del MS con su code e instance móvil', async () => {
    fakes['MS.Clientes'].on('POST', '/api/v2/ecoairlines/auth/register', { status: 201, body: TOKEN_RESPONSE() });
    const created = await http().post(`${P}/registro`).send({ fullName: 'Ana Paz', email: 'ana.paz@ecoairlines.test', password: 'Clave-Segura-1' }).expect(201);
    expectContract('POST', '/registro', created);
    fakes['MS.Clientes'].on('POST', '/api/v2/ecoairlines/auth/login', { status: 401, body: msProblem(401, 'UNAUTHORIZED', 'Credenciales inválidas.') });
    const denied = await http().post(`${P}/sesion`).send({ email: 'ana.paz@ecoairlines.test', password: 'otra' }).expect(401);
    expectContract('POST', '/sesion', denied);
    expect(denied.body).toMatchObject({ code: 'UNAUTHORIZED', title: 'Credenciales inválidas.', instance: `${P}/sesion` });
  });

  it('★ un cuerpo fuera del contrato → 400 con invalidParams, sin llamar a MS.Clientes', async () => {
    const response = await http().post(`${P}/sesion`).send({ email: 'no-es-email', rol: 'ADMIN' }).expect(400);
    expectContract('POST', '/sesion', response);
    expect(response.body.invalidParams.map((p: { name: string }) => p.name).sort()).toEqual(['email', 'password', 'rol']);
    expect(allCalls(fakes)).toHaveLength(0);
  });
});

describe('autenticación y rol', () => {
  it.each([
    ['sin token', undefined, 401],
    ['vencido', tokens.expired(), 401],
    ['firmado con otra clave', tokens.otherKey(), 401],
    ['de servicio', tokens.service(), 401],
    ['de partner (Booking)', tokens.partner(), 403],
    ['de ADMINISTRADOR', tokens.admin(), 403],
  ])('★ token %s → %s, sin llamar a ningún MS', async (_, token, status) => {
    const call = http().get(`${P}/mis-reservas`);
    if (token) call.set('Authorization', token);
    const response = await call.expect(status);
    expectContract('GET', '/mis-reservas', response);
    if (status === 401) expect(response.headers['www-authenticate']).toBe('Bearer');
    expect(allCalls(fakes)).toHaveLength(0);
  });
});

describe('catálogo', () => {
  it('aeropuertos: solo los activos, con código, ciudad y país, ordenados por ciudad (público)', async () => {
    fakes['MS.Vuelos'].on('GET', '/api/v2/ecoairlines/airports', { body: AIRPORTS });
    const response = await http().get(`${P}/aeropuertos`).expect(200);
    expectContract('GET', '/aeropuertos', response);
    expect(response.body).toEqual([
      { codigo: 'CUE', ciudad: 'Cuenca', pais: 'EC' },
      { codigo: 'GYE', ciudad: 'Guayaquil', pais: 'EC' },
      { codigo: 'UIO', ciudad: 'Quito', pais: 'EC' },
    ]);
  });

  it('★ buscar: arma la búsqueda del contrato v2 (ida y vuelta) y recorta cada oferta a lo que muestra la app', async () => {
    fakes['MS.Vuelos'].on('POST', '/api/v2/vuelos/search', { body: searchResponse(2, 2) });
    const customer = tokens.customer();
    const response = await http().post(`${P}/vuelos/buscar`).set('Authorization', customer).set('X-Device-Fingerprint', FP).send(SEARCH).expect(200);
    expectContract('POST', '/vuelos/buscar', response);

    const call = fakes['MS.Vuelos'].last()!;
    expect(call.json).toEqual({
      itineraries: [
        { origin: 'UIO', destination: 'GYE', departureDate: '2026-12-09' },
        { origin: 'GYE', destination: 'UIO', departureDate: '2026-12-13' },
      ],
      passengers: { adults: 2, youths: 0, children: 1, infants: 0 },
    });
    expect(call.headers['authorization']).toBe(customer);
    expect(call.headers['x-device-fingerprint']).toBe(FP);

    expect(response.body.ofertas).toHaveLength(4);
    const [ida] = response.body.ofertas[0].itinerarios;
    // La cabina sin cupos (FIRST) no llega; el total es del GRUPO: 2 adultos × 89.00 + 1 niño × 66.75.
    expect(ida.tarifas.map((t: { cabina: string }) => t.cabina)).toEqual(['ECONOMY', 'PREMIUM_ECONOMY', 'BUSINESS']);
    expect(ida.tarifas[0]).toEqual({ cabina: 'ECONOMY', marca: 'SEMILLA', total: { moneda: 'USD', total: '244.75' }, cupos: 42 });
    expect(ida).toMatchObject({ itineraryId: 'ITI-O0', escalas: 0, duracionMinutos: 55, vuelos: ['EA100'], salida: { aeropuerto: 'UIO' }, llegada: { aeropuerto: 'GYE' } });
    // 1.1.0: cada vuelo con su segmentId (para el mapa de asientos y `assignedSeats`).
    expect(ida.tramos).toEqual([{ segmentId: expect.stringMatching(/^SEG-EA100-\d{8}$/), vuelo: 'EA100' }]);
    const text = JSON.stringify(response.body);
    for (const internal of ['airline', 'fareRules', 'baggageAllowance', 'pricePerPassengerType', 'extraCheckedBaggagePrice', 'marketingCarrier', 'aircraft', 'segments']) expect(text).not.toContain(internal);
  });

  it('buscar sin X-Device-Fingerprint → 400 sin llamar a MS.Vuelos; demasiadas búsquedas desde un dispositivo → 429 con Retry-After', async () => {
    const customer = tokens.customer();
    const missing = await http().post(`${P}/vuelos/buscar`).set('Authorization', customer).send(SEARCH).expect(400);
    expect(missing.body.invalidParams).toEqual([expect.objectContaining({ name: 'X-Device-Fingerprint' })]);
    expect(allCalls(fakes)).toHaveLength(0);

    fakes['MS.Vuelos'].on('POST', '/api/v2/vuelos/search', { body: searchResponse(1, 0) });
    const device = `${FP}-limite`;
    for (let i = 0; i < 5; i++) await http().post(`${P}/vuelos/buscar`).set('Authorization', customer).set('X-Device-Fingerprint', device).send(SEARCH).expect(200);
    const limited = await http().post(`${P}/vuelos/buscar`).set('Authorization', customer).set('X-Device-Fingerprint', device).send(SEARCH).expect(429);
    expectContract('POST', '/vuelos/buscar', limited);
    expect(Number(limited.headers['retry-after'])).toBeGreaterThan(0);
    expect(fakes['MS.Vuelos'].calls).toHaveLength(5);
  });
});

describe('reserva (Idempotency-Key obligatoria; la tarjeta nunca pasa por el BFF)', () => {
  it.each([
    ['POST', '/holds', { offerId: 'OFF-1', selecciones: [{ itineraryId: 'ITI-1', cabina: 'ECONOMY', marca: 'SEMILLA' }], pasajeros: { adultos: 1 } }],
    ['POST', '/reservas', { holdId: HOLD_ID, pasajeros: [PASSENGER], paymentReference: 'PAY-WEB-1' }],
    ['POST', `/reservas/${BOOKING_ID}/check-in`, undefined],
    ['POST', `/reservas/${BOOKING_ID}/cancelar`, { quoteId: 'QTE-1' }],
  ])('★ %s %s sin Idempotency-Key → 400 sin llamar a ningún MS', async (_, path, body) => {
    const response = await http().post(`${P}${path}`).set('Authorization', tokens.customer()).send(body).expect(400);
    expect(response.body.invalidParams).toEqual([expect.objectContaining({ name: 'Idempotency-Key' })]);
    expect(allCalls(fakes)).toHaveLength(0);
  });

  it('★ retener: traduce la selección al HoldRequest v2, reenvía la Idempotency-Key y devuelve id, vencimiento y total', async () => {
    fakes['MS.Reservas'].on('POST', '/api/v2/vuelos/offers/hold', { status: 201, body: HOLD_RESPONSE, headers: { 'idempotent-replayed': 'true' } });
    const key = newKey();
    const response = await http()
      .post(`${P}/holds`)
      .set('Authorization', tokens.customer())
      .set('Idempotency-Key', key)
      .send({ offerId: 'OFF-UIO-GYE-00', selecciones: [{ itineraryId: 'ITI-O0', cabina: 'ECONOMY', marca: 'SEMILLA' }], pasajeros: { adultos: 2, ninos: 1 } })
      .expect(201);
    expectContract('POST', '/holds', response);
    expect(response.body).toEqual({ holdId: HOLD_ID, expiraEn: '2026-12-01T10:15:00Z', total: { moneda: 'USD', total: '178.00' } });
    expect(response.headers['idempotent-replayed']).toBe('true');
    const call = fakes['MS.Reservas'].last()!;
    expect(call.headers['idempotency-key']).toBe(key);
    expect(call.json).toEqual({ offerId: 'OFF-UIO-GYE-00', itinerarySelections: [{ itineraryId: 'ITI-O0', cabinClass: 'ECONOMY', fareBrand: 'SEMILLA' }], passengersBreakdown: { adults: 2, youths: 0, children: 1, infants: 0 } });
  });

  it('★ crear la reserva: misma saga que la web (createWebBooking) con el paymentReference de la Payment API; 201 o 202 si sigue en curso', async () => {
    fakes['MS.Reservas'].on('POST', '/api/v2/ecoairlines/bookings', { status: 201, body: bookingDetail() });
    const body = { holdId: HOLD_ID, pasajeros: [PASSENGER], paymentReference: 'PAY-WEB-000981' };
    const created = await http().post(`${P}/reservas`).set('Authorization', tokens.customer()).set('Idempotency-Key', newKey()).send(body).expect(201);
    expectContract('POST', '/reservas', created);
    expect(created.body).toEqual({ bookingId: BOOKING_ID, pnr: 'XK7P2Q', estado: 'CONFIRMED', total: { moneda: 'USD', total: '178.00' } });
    expect(fakes['MS.Reservas'].last()!.json).toEqual({ booking: { holdId: HOLD_ID, passengers: [PASSENGER], payment: { paymentReference: 'PAY-WEB-000981', provider: 'AIRLINE_DIRECT' } } });

    fakes['MS.Reservas'].on('POST', '/api/v2/ecoairlines/bookings', { status: 202, body: bookingDetail(BOOKING_ID, 10, 'TICKET_ISSUING') });
    const pending = await http().post(`${P}/reservas`).set('Authorization', tokens.customer()).set('Idempotency-Key', newKey()).send(body).expect(202);
    expectContract('POST', '/reservas', pending);
    expect(pending.body.estado).toBe('TICKET_ISSUING');
  });

  it('★ datos de tarjeta en el cuerpo → 400 (el contrato no los admite) sin llamar a MS.Reservas', async () => {
    const response = await http()
      .post(`${P}/reservas`)
      .set('Authorization', tokens.customer())
      .set('Idempotency-Key', newKey())
      .send({ holdId: HOLD_ID, pasajeros: [PASSENGER], paymentReference: 'PAY-1', tarjeta: { numero: '4111111111111111', cvv: '123' } })
      .expect(400);
    expect(response.body.invalidParams).toEqual([expect.objectContaining({ name: 'tarjeta', reason: 'propiedad no permitida' })]);
    expect(JSON.stringify(response.body)).not.toContain('4111');
    expect(allCalls(fakes)).toHaveLength(0);
  });

  it('★ los invalidParams del MS llegan con los nombres que envió la app (cédula inválida → pasajeros[0].documentNumber)', async () => {
    const invalid = (name: string) => ({ status: 400, body: msProblem(400, 'VALIDATION_FAILED', 'La cédula ecuatoriana no es válida.', { invalidParams: [{ name, reason: 'dígito verificador incorrecto' }] }) });
    fakes['MS.Reservas'].on('POST', '/api/v2/ecoairlines/bookings', invalid('passengers[0].documentNumber'));
    const booking = await http().post(`${P}/reservas`).set('Authorization', tokens.customer()).set('Idempotency-Key', newKey()).send({ holdId: HOLD_ID, pasajeros: [PASSENGER], paymentReference: 'PAY-1' }).expect(400);
    expectContract('POST', '/reservas', booking);
    expect(booking.body).toMatchObject({ title: 'La cédula ecuatoriana no es válida.', invalidParams: [{ name: 'pasajeros[0].documentNumber', reason: 'dígito verificador incorrecto' }] });

    fakes['MS.Vuelos'].on('POST', '/api/v2/vuelos/search', invalid('itineraries[1].departureDate'));
    const search = await http().post(`${P}/vuelos/buscar`).set('Authorization', tokens.customer()).set('X-Device-Fingerprint', `${FP}-nombres`).send(SEARCH).expect(400);
    expect(search.body.invalidParams[0].name).toBe('fechaRegreso');
  });

  it('un error de negocio del MS (409 IDEMPOTENCY_KEY_REUSED, 410 HOLD_EXPIRED) llega con su code y su detail', async () => {
    fakes['MS.Reservas'].on('POST', '/api/v2/vuelos/offers/hold', { status: 409, body: msProblem(409, 'IDEMPOTENCY_KEY_REUSED', 'La clave ya se usó con otro cuerpo.', { detail: 'Genere una clave nueva.' }) });
    const reused = await http().post(`${P}/holds`).set('Authorization', tokens.customer()).set('Idempotency-Key', newKey()).send({ offerId: 'O', selecciones: [{ itineraryId: 'I', cabina: 'ECONOMY', marca: 'SEMILLA' }], pasajeros: { adultos: 1 } }).expect(409);
    expectContract('POST', '/holds', reused);
    expect(reused.body).toMatchObject({ code: 'IDEMPOTENCY_KEY_REUSED', detail: 'Genere una clave nueva.', instance: `${P}/holds` });

    fakes['MS.Reservas'].on('POST', '/api/v2/ecoairlines/bookings', { status: 410, body: msProblem(410, 'HOLD_EXPIRED', 'El hold venció.') });
    const expired = await http().post(`${P}/reservas`).set('Authorization', tokens.customer()).set('Idempotency-Key', newKey()).send({ holdId: HOLD_ID, pasajeros: [PASSENGER], paymentReference: 'PAY-1' }).expect(410);
    expect(expired.body.code).toBe('HOLD_EXPIRED');
  });
});

describe('mis reservas (agregación en el servidor)', () => {
  const programarReservas = () => {
    fakes['MS.Reservas'].on('GET', '/api/v2/vuelos/bookings', { body: bookingList() });
    fakes['MS.Reservas'].on('GET', `/api/v2/vuelos/bookings/${BOOKING_ID}`, { body: bookingDetail(BOOKING_ID, 10) });
    fakes['MS.Reservas'].on('GET', `/api/v2/vuelos/bookings/${OTHER_BOOKING_ID}`, { body: bookingDetail(OTHER_BOOKING_ID, -20) });
  };

  it('★ en UNA respuesta: cada reserva con su hora de salida y, si es futura, el estado de su vuelo; ordenadas por salida', async () => {
    programarReservas();
    fakes['MS.Vuelos'].on('GET', '/api/v2/vuelos/flights/EA100/status', { body: flightStatus('EA100', 25, 'DELAYED') });
    const response = await http().get(`${P}/mis-reservas?limite=5&cursor=c1`).set('Authorization', tokens.customer()).expect(200);
    expectContract('GET', '/mis-reservas', response);

    expect(fakes['MS.Reservas'].last('GET', '/api/v2/vuelos/bookings')!.path).toBe('/api/v2/vuelos/bookings?limit=5&cursor=c1');
    const [pasada, proxima] = response.body.reservas;
    expect(pasada).toMatchObject({ bookingId: OTHER_BOOKING_ID, vuelo: null });
    expect(proxima).toMatchObject({ bookingId: BOOKING_ID, pnr: 'XK7P2Q', estado: 'CONFIRMED', origen: 'UIO', destino: 'GYE', total: { moneda: 'USD', total: '178.00' }, vuelo: { numero: 'EA100', estado: 'DELAYED', demoraMinutos: 25 } });
    expect(proxima.salida).toMatch(/T06:00:00-05:00$/);
    expect(response.body.siguienteCursor).toBe('cursor-2');
    // El estado del vuelo se pide con la fecha LOCAL de la salida, y solo el de la reserva futura.
    expect(fakes['MS.Vuelos'].calls.map((c) => c.path)).toEqual([`/api/v2/vuelos/flights/EA100/status?date=${proxima.salida.slice(0, 10)}`]);
  });

  it('★ si un detalle o el estado de un vuelo fallan, esa reserva llega con null y la lista no falla', async () => {
    fakes['MS.Reservas'].on('GET', '/api/v2/vuelos/bookings', { body: bookingList() });
    fakes['MS.Reservas'].on('GET', `/api/v2/vuelos/bookings/${BOOKING_ID}`, { body: bookingDetail(BOOKING_ID, 10) });
    fakes['MS.Reservas'].on('GET', `/api/v2/vuelos/bookings/${OTHER_BOOKING_ID}`, { status: 500, body: msProblem(500, 'INTERNAL_ERROR', 'Error.') });
    fakes['MS.Vuelos'].on('GET', '/api/v2/vuelos/flights/EA100/status', { status: 503, body: msProblem(503, 'PROVIDER_UNAVAILABLE', 'No disponible.') });
    const response = await http().get(`${P}/mis-reservas`).set('Authorization', tokens.customer()).expect(200);
    expectContract('GET', '/mis-reservas', response);
    expect(response.body.reservas.map((r: { pnr: string; salida: unknown; vuelo: unknown }) => [r.pnr, r.salida === null, r.vuelo])).toEqual([
      ['XK7P2Q', false, null],
      ['MN4R8T', true, null],
    ]);
  });

  it('no consulta el vuelo de una reserva cancelada; limite > 20 → 400', async () => {
    fakes['MS.Reservas'].on('GET', '/api/v2/vuelos/bookings', { body: { items: [{ ...bookingList().items[1], status: 'CANCELLED' }], nextCursor: null } });
    fakes['MS.Reservas'].on('GET', `/api/v2/vuelos/bookings/${BOOKING_ID}`, { body: bookingDetail(BOOKING_ID, 10, 'CANCELLED') });
    const response = await http().get(`${P}/mis-reservas`).set('Authorization', tokens.customer()).expect(200);
    expect(response.body.reservas[0].vuelo).toBeNull();
    expect(fakes['MS.Vuelos'].calls).toHaveLength(0);
    expect((await http().get(`${P}/mis-reservas?limite=50`).set('Authorization', tokens.customer()).expect(400)).body.invalidParams[0].name).toBe('limite');
  });
});

describe('voucher, check-in y cancelación', () => {
  it('★ voucher antes del check-in: tramos y solo el NOMBRE de cada pasajero (sin documento, contacto ni asistencia); pases vacíos', async () => {
    fakes['MS.Reservas'].on('GET', `/api/v2/vuelos/bookings/${BOOKING_ID}`, { body: { ...bookingDetail(), assistance: [{ passengerId: 'PAX-1', type: 'WHEELCHAIR' }] } });
    fakes['MS.Reservas'].on('GET', `/api/v2/vuelos/bookings/${BOOKING_ID}/boarding-passes`, { status: 409, body: msProblem(409, 'BOARDING_PASS_NOT_AVAILABLE', 'Aún sin check-in.') });
    const response = await http().get(`${P}/reservas/${BOOKING_ID}/voucher`).set('Authorization', tokens.customer()).expect(200);
    expectContract('GET', '/reservas/{bookingId}/voucher', response);
    expect(response.body).toMatchObject({ bookingId: BOOKING_ID, pnr: 'XK7P2Q', pasajeros: [{ passengerId: 'PAX-1', nombre: 'Ana Paz' }], pases: [] });
    expect(response.body.tramos.map((t: { vuelo: string }) => t.vuelo)).toEqual(['EA100', 'EA200']);
    const text = JSON.stringify(response.body);
    for (const sensitive of ['1723456789', 'ana.paz@', '+593', 'WHEELCHAIR', 'PAY-WEB']) expect(text).not.toContain(sensitive);
  });

  it('★ check-in: reenvía la Idempotency-Key y devuelve el voucher YA con los pases (código BCBP del QR)', async () => {
    fakes['MS.Reservas'].on('POST', `/api/v2/vuelos/bookings/${BOOKING_ID}/check-in`, { body: CHECK_IN_RESPONSE });
    fakes['MS.Reservas'].on('GET', `/api/v2/vuelos/bookings/${BOOKING_ID}`, { body: bookingDetail() });
    fakes['MS.Reservas'].on('GET', `/api/v2/vuelos/bookings/${BOOKING_ID}/boarding-passes`, { body: BOARDING_PASSES });
    const key = newKey();
    const response = await http().post(`${P}/reservas/${BOOKING_ID}/check-in`).set('Authorization', tokens.customer()).set('Idempotency-Key', key).expect(200);
    expectContract('POST', '/reservas/{bookingId}/check-in', response);
    expect(fakes['MS.Reservas'].last('POST')!.headers['idempotency-key']).toBe(key);
    expect(response.body.pases).toEqual([{ passengerId: 'PAX-1', segmentId: 'SEG-EA100', asiento: '14C', puerta: 'A4', grupo: 'B', codigo: BOARDING_PASSES.boardingPasses[0].barcode, tipoCodigo: 'PDF417' }]);
  });

  it('una reserva ajena (el MS responde 404) → 404 NOT_FOUND; un bookingId que no es UUID → 400 sin llamar al MS', async () => {
    fakes['MS.Reservas'].on('GET', `/api/v2/vuelos/bookings/${BOOKING_ID}`, { status: 404, body: msProblem(404, 'NOT_FOUND', 'La reserva no existe.') });
    const response = await http().get(`${P}/reservas/${BOOKING_ID}/voucher`).set('Authorization', tokens.customer()).expect(404);
    expectContract('GET', '/reservas/{bookingId}/voucher', response);
    fakes['MS.Reservas'].reset();
    expect((await http().get(`${P}/reservas/no-uuid/voucher`).set('Authorization', tokens.customer()).expect(400)).body.invalidParams[0].name).toBe('bookingId');
    expect(allCalls(fakes)).toHaveLength(0);
  });

  it('cotizar: importes siempre con 2 decimales (el MS puede mandar "94.5")', async () => {
    fakes['MS.Postventa'].on('GET', `/api/v2/vuelos/bookings/${BOOKING_ID}/cancellation-quote`, { body: QUOTE });
    const response = await http().get(`${P}/reservas/${BOOKING_ID}/cotizacion-cancelacion`).set('Authorization', tokens.customer()).expect(200);
    expectContract('GET', '/reservas/{bookingId}/cotizacion-cancelacion', response);
    expect(response.body).toEqual({ quoteId: 'QTE-55102', reembolsable: true, reembolso: { moneda: 'USD', total: '94.50' }, penalidad: { moneda: 'USD', total: '25.00' }, expiraEn: '2026-12-01T10:30:00Z' });
  });

  it('★ cancelar: el BFF fija reasonCode = CUSTOMER_REQUEST (la app no puede elegir otro motivo) y reenvía la Idempotency-Key', async () => {
    fakes['MS.Postventa'].on('POST', `/api/v2/vuelos/bookings/${BOOKING_ID}/cancel`, { body: CANCELLED });
    const key = newKey();
    const response = await http().post(`${P}/reservas/${BOOKING_ID}/cancelar`).set('Authorization', tokens.customer()).set('Idempotency-Key', key).send({ quoteId: 'QTE-55102', motivo: 'Cambio de planes' }).expect(200);
    expectContract('POST', '/reservas/{bookingId}/cancelar', response);
    expect(response.body).toEqual({ bookingId: BOOKING_ID, pnr: 'XK7P2Q', estado: 'CANCELLED', reembolso: { moneda: 'USD', total: '94.50' } });
    const call = fakes['MS.Postventa'].last()!;
    expect(call.json).toEqual({ quoteId: 'QTE-55102', reasonCode: 'CUSTOMER_REQUEST', reason: 'Cambio de planes' });
    expect(call.headers['idempotency-key']).toBe(key);

    const forced = await http().post(`${P}/reservas/${BOOKING_ID}/cancelar`).set('Authorization', tokens.customer()).set('Idempotency-Key', newKey()).send({ quoteId: 'Q', reasonCode: 'FLIGHT_CANCELLED' }).expect(400);
    expect(forced.body.invalidParams).toEqual([expect.objectContaining({ name: 'reasonCode' })]);
  });

  it('★ un MS que no responde → 503 PROVIDER_UNAVAILABLE con Retry-After', async () => {
    fakes['MS.Postventa'].down = true;
    const response = await http().get(`${P}/reservas/${BOOKING_ID}/cotizacion-cancelacion`).set('Authorization', tokens.customer()).expect(503);
    expectContract('GET', '/reservas/{bookingId}/cotizacion-cancelacion', response);
    expect(response.body.code).toBe('PROVIDER_UNAVAILABLE');
    expect(Number(response.headers['retry-after'])).toBeGreaterThan(0);
  });
});

describe('1.1.0: asientos, boletos y perfil (Reto 3, fase 2)', () => {
  it('★ mapa de asientos: solo la cabina pedida, compacto (número, libre y características si tiene)', async () => {
    fakes['MS.Vuelos'].on('GET', '/api/v2/vuelos/offers/OFF-1/seatmap', { body: SEAT_MAP });
    const response = await http().get(`${P}/ofertas/OFF-1/asientos?segmentId=SEG-EA100&cabina=ECONOMY`).set('Authorization', tokens.customer()).expect(200);
    expectContract('GET', '/ofertas/{offerId}/asientos', response);
    expect(fakes['MS.Vuelos'].last()!.path).toBe('/api/v2/vuelos/offers/OFF-1/seatmap?segmentId=SEG-EA100');
    expect(response.body).toEqual({
      segmentId: 'SEG-EA100',
      cabinas: [{ cabina: 'ECONOMY', filas: [{ fila: 14, asientos: [{ numero: '14A', disponible: true, caracteristicas: ['WINDOW'] }, { numero: '14B', disponible: false }] }] }],
    });
    const todas = await http().get(`${P}/ofertas/OFF-1/asientos?segmentId=SEG-EA100`).set('Authorization', tokens.customer()).expect(200);
    expect(todas.body.cabinas.map((c: { cabina: string }) => c.cabina)).toEqual(['ECONOMY', 'BUSINESS']);
  });

  it('mapa de asientos sin segmentId o con una cabina inválida → 400 sin llamar a MS.Vuelos', async () => {
    expect((await http().get(`${P}/ofertas/OFF-1/asientos`).set('Authorization', tokens.customer()).expect(400)).body.invalidParams[0].name).toBe('segmentId');
    await http().get(`${P}/ofertas/OFF-1/asientos?segmentId=S&cabina=TURISTA`).set('Authorization', tokens.customer()).expect(400);
    expect(allCalls(fakes)).toHaveLength(0);
  });

  it('★ el asiento elegido viaja en assignedSeats del pasajero hasta MS.Reservas (la saga lo valida antes de cobrar)', async () => {
    fakes['MS.Reservas'].on('POST', '/api/v2/ecoairlines/bookings', { status: 201, body: bookingDetail() });
    const conAsiento = { ...PASSENGER, assignedSeats: [{ segmentId: 'SEG-EA100', seatNumber: '14A' }] };
    await http().post(`${P}/reservas`).set('Authorization', tokens.customer()).set('Idempotency-Key', newKey()).send({ holdId: HOLD_ID, pasajeros: [conAsiento], paymentReference: 'PAY-1' }).expect(201);
    expect(fakes['MS.Reservas'].last()!.json.booking.passengers[0].assignedSeats).toEqual([{ segmentId: 'SEG-EA100', seatNumber: '14A' }]);
  });

  it('★ el voucher trae el boleto electrónico de cada pasajero', async () => {
    fakes['MS.Reservas'].on('GET', `/api/v2/vuelos/bookings/${BOOKING_ID}`, { body: bookingDetail() });
    fakes['MS.Reservas'].on('GET', `/api/v2/vuelos/bookings/${BOOKING_ID}/boarding-passes`, { status: 409, body: msProblem(409, 'BOARDING_PASS_NOT_AVAILABLE', 'Aún sin check-in.') });
    const response = await http().get(`${P}/reservas/${BOOKING_ID}/voucher`).set('Authorization', tokens.customer()).expect(200);
    expectContract('GET', '/reservas/{bookingId}/voucher', response);
    expect(response.body.boletos).toEqual([{ passengerId: 'PAX-1', numero: '2391234567890', estado: 'ISSUED' }]);
  });

  it('★ perfil: sin la asistencia médica (dato de salud); 404 si todavía no lo guardó', async () => {
    fakes['MS.Clientes'].on('GET', '/api/v2/ecoairlines/customers/me', { body: PROFILE });
    const response = await http().get(`${P}/perfil`).set('Authorization', tokens.customer()).expect(200);
    expectContract('GET', '/perfil', response);
    expect(response.body).toMatchObject({ firstName: 'Ana', documentType: 'PASSPORT', actualizado: '2026-11-30T15:00:00Z' });
    expect(JSON.stringify(response.body)).not.toMatch(/WHEELCHAIR|defaultAssistance|Silla/);

    fakes['MS.Clientes'].on('GET', '/api/v2/ecoairlines/customers/me', { status: 404, body: msProblem(404, 'NOT_FOUND', 'Sin perfil.') });
    expectContract('GET', '/perfil', await http().get(`${P}/perfil`).set('Authorization', tokens.customer()).expect(404));
  });

  const { defaultAssistance: _salud, updatedAt: _fecha, ...datosPerfil } = PROFILE;

  it('★ guardar el perfil CONSERVA la asistencia que el cliente guardó en la web (el backend reemplaza el perfil completo)', async () => {
    fakes['MS.Clientes'].on('GET', '/api/v2/ecoairlines/customers/me', { body: PROFILE });
    fakes['MS.Clientes'].on('PUT', '/api/v2/ecoairlines/customers/me', (call) => ({ body: { ...call.json, updatedAt: '2026-12-01T10:00:00Z' } }));
    const response = await http().put(`${P}/perfil`).set('Authorization', tokens.customer()).send({ ...datosPerfil, firstName: 'Ana María' }).expect(200);
    expectContract('PUT', '/perfil', response);
    const enviado = fakes['MS.Clientes'].last('PUT')!.json;
    expect(enviado).toMatchObject({ firstName: 'Ana María', defaultAssistance: PROFILE.defaultAssistance });
    expect(JSON.stringify(response.body)).not.toMatch(/WHEELCHAIR/);
  });

  it('primer guardado (no había perfil, 404): se guarda tal cual; si el MS no responde al leer, NO se guarda (no se borra la asistencia)', async () => {
    fakes['MS.Clientes'].on('GET', '/api/v2/ecoairlines/customers/me', { status: 404, body: msProblem(404, 'NOT_FOUND', 'Sin perfil.') });
    fakes['MS.Clientes'].on('PUT', '/api/v2/ecoairlines/customers/me', (call) => ({ body: { ...call.json, updatedAt: '2026-12-01T10:00:00Z' } }));
    await http().put(`${P}/perfil`).set('Authorization', tokens.customer()).send(datosPerfil).expect(200);
    expect(fakes['MS.Clientes'].last('PUT')!.json).not.toHaveProperty('defaultAssistance');

    fakes['MS.Clientes'].reset();
    fakes['MS.Clientes'].on('GET', '/api/v2/ecoairlines/customers/me', { status: 503, body: msProblem(503, 'PROVIDER_UNAVAILABLE', 'No disponible.') });
    await http().put(`${P}/perfil`).set('Authorization', tokens.customer()).send(datosPerfil).expect(503);
    expect(fakes['MS.Clientes'].last('PUT')).toBeUndefined();
  });

  it('★ la app no puede enviar datos de salud en el perfil: defaultAssistance → 400 sin llamar a MS.Clientes', async () => {
    const response = await http().put(`${P}/perfil`).set('Authorization', tokens.customer()).send({ ...datosPerfil, defaultAssistance: { type: 'WHEELCHAIR' } }).expect(400);
    expect(response.body.invalidParams).toEqual([expect.objectContaining({ name: 'defaultAssistance' })]);
    expect(allCalls(fakes)).toHaveLength(0);
  });
});
