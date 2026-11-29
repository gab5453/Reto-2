import type { AddressInfo } from 'node:net';
import type { NestExpressApplication } from '@nestjs/platform-express';
import { Test } from '@nestjs/testing';
import { type BffDefinition, BffGraphqlModule, type BffRuntime, createBffRuntime, loadBffConfig, RESPONSE_SERVICE_URLS, setupBff } from '@ecoairlines/graphql-bff';
import { FakeEsb, testVerifier } from '../../../tests/support/response-service.js';
import { BFF_ADMIN } from '../../bff/admin/src/app.js';
import { createMovilRuntime, loadConfig as loadMovilConfig, MovilModule, type MovilRuntime, setupMovil } from '../../bff/movil/src/app.js';
import { BFF_WEB } from '../../bff/web/src/app.js';
import { createRuntime, GatewayModule, setupGateway } from '../src/app.module.js';
import { BFF_INFO, loadGatewayConfig, RESPONSE_SERVICES, type ResponseService, SERVICE_INFO } from '../src/config.js';
import type { GatewayRuntime } from '../src/runtime.js';

/**
 * Soporte de las pruebas del gateway (V2.13; BFF-1): un MS de respuesta falso por servicio (el `FakeEsb` de V2.12 sirve:
 * registra cada llamada y responde lo programado), los TRES BFF reales (bff-web, bff-admin y bff-movil, en puertos libres) contra
 * esos MS falsos, y la app real del gateway enrutando hacia ellos. Así las pruebas del GraphQL de la web recorren el camino completo
 * navegador → gateway → BFF → MS de respuesta, con las claves de prueba.
 */
export type FakeServices = Record<ResponseService, FakeEsb>;

export async function startFakeServices(): Promise<FakeServices> {
  const fakes = Object.fromEntries(RESPONSE_SERVICES.map((service) => [service, new FakeEsb()])) as FakeServices;
  await Promise.all(Object.values(fakes).map((fake) => fake.start()));
  return fakes;
}

export async function stopFakeServices(fakes: FakeServices): Promise<void> {
  await Promise.all(Object.values(fakes).map((fake) => fake.stop()));
}

export function resetFakeServices(fakes: FakeServices): void {
  for (const fake of Object.values(fakes)) fake.reset();
}

export interface BffTestApp {
  app: NestExpressApplication;
  runtime: BffRuntime;
  base: string;
}

/** Un BFF real (bff-web o bff-admin) escuchando en un puerto libre, contra los MS de respuesta falsos. */
export async function startBff(definition: BffDefinition, fakes: FakeServices, env: NodeJS.ProcessEnv = {}): Promise<BffTestApp> {
  const urls = Object.fromEntries(RESPONSE_SERVICES.map((service) => [RESPONSE_SERVICE_URLS[service].urlVariable, fakes[service].base]));
  const config = loadBffConfig(definition.name, definition.services, { NODE_ENV: 'test', UPSTREAM_TIMEOUT_MS: '2000', ...urls, ...env });
  const runtime = createBffRuntime(definition, config, testVerifier);
  const moduleRef = await Test.createTestingModule({ imports: [BffGraphqlModule.register(runtime)] }).compile();
  const app = moduleRef.createNestApplication<NestExpressApplication>({ logger: false, bodyParser: false });
  setupBff(app, runtime);
  await app.listen(0, '127.0.0.1');
  return { app, runtime, base: `http://127.0.0.1:${(app.getHttpServer().address() as AddressInfo).port}` };
}

export interface MovilTestApp {
  app: NestExpressApplication;
  runtime: MovilRuntime;
  base: string;
}

/** El BFF Móvil real (REST, BFF-2) escuchando en un puerto libre, contra los MS de respuesta falsos. */
export async function startMovil(fakes: FakeServices, env: NodeJS.ProcessEnv = {}): Promise<MovilTestApp> {
  const urls = Object.fromEntries(RESPONSE_SERVICES.map((service) => [RESPONSE_SERVICE_URLS[service].urlVariable, fakes[service].base]));
  const runtime = createMovilRuntime(loadMovilConfig({ NODE_ENV: 'test', UPSTREAM_TIMEOUT_MS: '2000', ...urls, ...env }), testVerifier);
  const moduleRef = await Test.createTestingModule({ imports: [MovilModule.register(runtime)] }).compile();
  const app = moduleRef.createNestApplication<NestExpressApplication>({ logger: false, bodyParser: false });
  setupMovil(app, runtime);
  await app.listen(0, '127.0.0.1');
  return { app, runtime, base: `http://127.0.0.1:${(app.getHttpServer().address() as AddressInfo).port}` };
}

export interface GatewayTestApp {
  app: NestExpressApplication;
  runtime: GatewayRuntime;
  /** Los tres BFF detrás del gateway (se cierran con `app.close()`). */
  bffs: { web: BffTestApp; admin: BffTestApp; movil: MovilTestApp };
}

export async function createGatewayApp(fakes: FakeServices, env: NodeJS.ProcessEnv = {}, listen = false): Promise<GatewayTestApp> {
  const bffs = { web: await startBff(BFF_WEB, fakes, env), admin: await startBff(BFF_ADMIN, fakes, env), movil: await startMovil(fakes, env) };
  const urls = Object.fromEntries(RESPONSE_SERVICES.map((service) => [SERVICE_INFO[service].urlVariable, fakes[service].base]));
  const config = loadGatewayConfig({
    NODE_ENV: 'test',
    UPSTREAM_TIMEOUT_MS: '2000',
    ...urls,
    [BFF_INFO['bff-web'].urlVariable]: bffs.web.base,
    [BFF_INFO['bff-admin'].urlVariable]: bffs.admin.base,
    [BFF_INFO['bff-movil'].urlVariable]: bffs.movil.base,
    ...env,
  });
  const runtime = createRuntime(config, { verifier: testVerifier });
  const moduleRef = await Test.createTestingModule({ imports: [GatewayModule.register(runtime)] }).compile();
  const app = moduleRef.createNestApplication<NestExpressApplication>({ logger: false, bodyParser: false });
  setupGateway(app, runtime);
  if (listen) await app.listen(0, '127.0.0.1');
  else await app.init();
  // Cerrar el gateway cierra también sus BFF (las pruebas solo llaman a `app.close()`).
  const close = app.close.bind(app);
  app.close = async () => {
    await close();
    await Promise.all([bffs.web.app.close(), bffs.admin.app.close(), bffs.movil.app.close()]);
  };
  return { app, runtime, bffs };
}

/** Un ProblemDetails como el que devuelve un MS de respuesta. */
export const problem = (status: number, code: string, title: string, extra: Record<string, unknown> = {}) => ({
  type: 'about:blank',
  title,
  status,
  code,
  instance: '/api/v2/x',
  correlation_id: 'corr-ms',
  timestamp: '2026-10-26T00:00:00.000Z',
  ...extra,
});
