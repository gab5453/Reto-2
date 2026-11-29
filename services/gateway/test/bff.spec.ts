import type { AddressInfo } from 'node:net';
import type { NestExpressApplication } from '@nestjs/platform-express';
import request from 'supertest';
import WebSocket from 'ws';
import { CUSTOMER_SUB, tokens } from '../../../tests/support/response-service.js';
import { createGatewayApp, type FakeServices, type GatewayTestApp, resetFakeServices, startFakeServices, stopFakeServices } from './support.js';

/**
 * BFF-1 (PLAN/PLAN_RETO3_BFF.md, D58–D61): el gateway solo ENRUTA el GraphQL de la web hacia dos BFF dedicados.
 * - `/api/bff/web/graphql` → bff-web (solo CLIENTE, sin campos del panel).
 * - `/api/bff/admin/graphql` → bff-admin (solo ADMIN, sin compras).
 * - `/api/graphql` (D61) se reparte: por los campos pedidos o, si son comunes, por el rol del token.
 * El resto del comportamiento del GraphQL (errores, límites, cada campo → su operación) lo cubren `graphql.spec.ts`,
 * `subscriptions.spec.ts` y `live-topics.spec.ts`, que ahora recorren gateway → BFF → MS.
 */
let fakes: FakeServices;
let testApp: GatewayTestApp;
let app: NestExpressApplication;

const MONEY = { currency: 'USD', baseFare: '80.00', taxes: '20.00', total: '100.00' };
const post = (path: string, query: string, authorization?: string) => {
  const call = request(app.getHttpServer()).post(path).set('Content-Type', 'application/json');
  if (authorization) call.set('Authorization', authorization);
  return call.send({ query });
};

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

describe('BFF Web (/api/bff/web/graphql): solo el cliente', () => {
  it('★ un cliente consulta sus reservas; el BFF llama a MS.Reservas con su token', async () => {
    fakes['MS.Reservas'].on('GET', '/api/v2/vuelos/bookings', { body: { items: [{ bookingId: 'b1', pnr: 'ABC234', status: 'CONFIRMED', origin: 'UIO', destination: 'GYE', departureDate: '2026-12-01', grandTotal: MONEY }] } });
    const customer = tokens.customer();
    const response = await post('/api/bff/web/graphql', '{ bookings { items { pnr } } }', customer).expect(200);
    expect(response.body.data.bookings.items).toEqual([{ pnr: 'ABC234' }]);
    expect(fakes['MS.Reservas'].last()!.headers['authorization']).toBe(customer);
  });

  it('★ un administrador recibe FORBIDDEN aunque tenga el scope (flights:read): sus reservas no son de este BFF', async () => {
    const response = await post('/api/bff/web/graphql', '{ bookings { items { pnr } } }', tokens.admin()).expect(200);
    expect(response.body.errors[0].extensions).toMatchObject({ code: 'FORBIDDEN', status: 403, instance: '/api/bff/web/graphql' });
    expect(response.body.errors[0].message).toContain('/api/bff/admin/graphql');
    expect(fakes['MS.Reservas'].calls).toHaveLength(0);
  });

  it('★ los campos del panel no existen en el BFF Web: el documento se rechaza (400) sin llamar a ningún MS', async () => {
    const response = await post('/api/bff/web/graphql', '{ adminIndicators { totalBookings } }', tokens.customer()).expect(400);
    expect(response.body.errors[0].extensions.code).toBe('VALIDATION_FAILED');
    expect(response.body.errors[0].message).toContain('adminIndicators');
    expect(Object.values(fakes).every((fake) => fake.calls.length === 0)).toBe(true);
  });

  it('los campos públicos siguen sin token (login)', async () => {
    fakes['MS.Clientes'].on('POST', '/api/v2/ecoairlines/auth/login', { body: { access_token: 't', token_type: 'Bearer', expires_in: 900, scope: 'flights:read', user: { sub: CUSTOMER_SUB, fullName: 'Ana Paz', email: 'ana@x.test', role: 'CUSTOMER' } } });
    const response = await post('/api/bff/web/graphql', 'mutation { login(input: { email: "ana@x.test", password: "secreta-123" }) { accessToken user { role scopes } } }').expect(200);
    expect(response.body.data.login).toEqual({ accessToken: 't', user: { role: 'CUSTOMER', scopes: ['FLIGHTS_READ'] } });
  });
});

describe('BFF Admin (/api/bff/admin/graphql): solo el administrador', () => {
  it('★ un administrador consulta el panel; un cliente recibe FORBIDDEN (le falta ecoairlines:admin)', async () => {
    fakes['MS.Admin'].on('GET', '/api/v2/ecoairlines/admin/roles', { body: [{ name: 'ADMIN', description: 'Administrador', scopes: ['ecoairlines:admin'] }] });
    const ok = await post('/api/bff/admin/graphql', '{ roles { name } }', tokens.admin()).expect(200);
    expect(ok.body.data.roles).toEqual([{ name: 'ADMIN' }]);
    const denied = await post('/api/bff/admin/graphql', '{ roles { name } }', tokens.customer()).expect(200);
    expect(denied.body.errors[0].extensions).toMatchObject({ code: 'FORBIDDEN', instance: '/api/bff/admin/graphql' });
  });

  it('★ un cliente no puede usar ni lo común (me) en el BFF Admin: FORBIDDEN por rol', async () => {
    const response = await post('/api/bff/admin/graphql', '{ me { role } }', tokens.customer()).expect(200);
    expect(response.body.errors[0].extensions.code).toBe('FORBIDDEN');
    expect(response.body.errors[0].message).toContain('/api/bff/web/graphql');
  });

  it('★ las compras no existen en el BFF Admin (400)', async () => {
    const response = await post('/api/bff/admin/graphql', 'mutation { releaseHold(holdId: "2f1d1a0e-0f5b-4c8a-9d1e-3b2a1c0d9e8f") { status } }', tokens.admin()).expect(400);
    expect(response.body.errors[0].message).toContain('releaseHold');
  });
});

describe('/api/graphql se reparte entre los dos BFF (D61)', () => {
  it('★ lo común va por el rol: me con token de administrador → bff-admin; con token de cliente → bff-web', async () => {
    const admin = await post('/api/graphql', '{ me { role } }', tokens.admin()).expect(200);
    expect(admin.body.data.me.role).toBe('ADMIN');
    const customer = await post('/api/graphql', '{ me { role } }', tokens.customer()).expect(200);
    expect(customer.body.data.me.role).toBe('CUSTOMER');
  });

  it('★ el instance de los errores es la ruta por la que entró la petición (aunque la atienda un BFF)', async () => {
    const response = await post('/api/graphql', '{ bookings { items { pnr } } }').expect(401);
    expect(response.body.errors[0].extensions.instance).toBe('/api/graphql');
  });

  it('un documento ilegible va al BFF Web, que responde el error del documento (400)', async () => {
    const response = await post('/api/graphql', '{ bookings {').expect(400);
    expect(response.body.errors[0].extensions.code).toBe('VALIDATION_FAILED');
  });
});

describe('WebSocket directo a un BFF', () => {
  it('★ un cliente no puede abrir una suscripción en el BFF Admin: la conexión se cierra con 4403', async () => {
    const port = (app.getHttpServer().address() as AddressInfo).port;
    const socket = new WebSocket(`ws://127.0.0.1:${port}/api/bff/admin/graphql`, 'graphql-transport-ws');
    const code = await new Promise<number>((resolve) => {
      socket.on('open', () => socket.send(JSON.stringify({ type: 'connection_init', payload: { authorization: tokens.customer() } })));
      socket.on('close', (closeCode) => resolve(closeCode));
    });
    expect(code).toBe(4403);
  });

  it('una ruta que no es de GraphQL no acepta WebSocket (404)', async () => {
    const port = (app.getHttpServer().address() as AddressInfo).port;
    const socket = new WebSocket(`ws://127.0.0.1:${port}/api/v2/vuelos/health`, 'graphql-transport-ws');
    const error = await new Promise<Error>((resolve) => socket.on('error', resolve));
    expect(error.message).toContain('404');
  });
});

describe('si un BFF no responde', () => {
  it('★ 503 PROVIDER_UNAVAILABLE con forma de error GraphQL y Retry-After (la ruta de Booking no se ve afectada)', async () => {
    await testApp.bffs.web.app.close();
    const response = await post('/api/bff/web/graphql', '{ airports { code } }').expect(503);
    expect(response.headers['retry-after']).toBeDefined();
    expect(response.body.errors[0].extensions).toMatchObject({ code: 'PROVIDER_UNAVAILABLE', status: 503, instance: '/api/bff/web/graphql' });
    // La fachada REST de Booking sigue funcionando: no depende de los BFF.
    fakes['MS.Vuelos'].on('GET', '/api/v2/vuelos/health', { body: { status: 'UP' } });
    await request(app.getHttpServer()).get('/api/v2/vuelos/health').expect(200);
  });
});
