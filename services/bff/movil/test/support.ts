import type { NestExpressApplication } from '@nestjs/platform-express';
import { Test } from '@nestjs/testing';
import { RESPONSE_SERVICE_URLS, RESPONSE_SERVICES, type ResponseService } from '@ecoairlines/shared/clients/response-services.js';
import { FakeEsb, testVerifier } from '../../../../tests/support/response-service.js';
import { createMovilRuntime, loadConfig, MovilModule, type MovilRuntime, setupMovil } from '../src/app.js';

/** Un MS de respuesta falso por servicio (el `FakeEsb` registra cada llamada y responde lo programado). */
export type FakeServices = Record<ResponseService, FakeEsb>;

export async function startFakeServices(): Promise<FakeServices> {
  const fakes = Object.fromEntries(RESPONSE_SERVICES.map((service) => [service, new FakeEsb()])) as FakeServices;
  await Promise.all(Object.values(fakes).map((fake) => fake.start()));
  return fakes;
}

export const stopFakeServices = (fakes: FakeServices) => Promise.all(Object.values(fakes).map((fake) => fake.stop()));
export const resetFakeServices = (fakes: FakeServices) => Object.values(fakes).forEach((fake) => fake.reset());
export const allCalls = (fakes: FakeServices) => Object.values(fakes).flatMap((fake) => fake.calls);

/** El BFF Móvil real (su plantilla, su contrato y sus handlers) contra los MS falsos, con las claves de prueba. */
export async function createMovilApp(fakes: FakeServices, env: NodeJS.ProcessEnv = {}): Promise<{ app: NestExpressApplication; runtime: MovilRuntime }> {
  const urls = Object.fromEntries(RESPONSE_SERVICES.map((service) => [RESPONSE_SERVICE_URLS[service].urlVariable, fakes[service].base]));
  const runtime = createMovilRuntime(loadConfig({ NODE_ENV: 'test', UPSTREAM_TIMEOUT_MS: '2000', ...urls, ...env }), testVerifier);
  const moduleRef = await Test.createTestingModule({ imports: [MovilModule.register(runtime)] }).compile();
  const app = moduleRef.createNestApplication<NestExpressApplication>({ logger: false, bodyParser: false });
  setupMovil(app, runtime);
  await app.init();
  return { app, runtime };
}
