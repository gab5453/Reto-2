import { type DynamicModule, Module } from '@nestjs/common';
import type { NestExpressApplication } from '@nestjs/platform-express';
import { configureService, EcoServiceModule, type HealthCheck, JwksTokenVerifier, type TokenVerifier } from '@ecoairlines/shared';
import { MovilProxyController } from './bff/movil.controller.js';
import { BffProxyController } from './bff/proxy.controller.js';
import { attachWebSocketProxy } from './bff/ws-proxy.js';
import { BFFS, type GatewayConfig, RESPONSE_SERVICES, type Target } from './config.js';
import { setupDocs } from './docs.js';
import { applyGatewaySecurity } from './http.js';
import { RestController } from './rest/rest.controller.js';
import { GATEWAY_RUNTIME, GatewayRuntime } from './runtime.js';

/**
 * Gateway (V2.13; BFF-1, D58–D59): la única puerta pública. Autentica, limita, correlaciona y ENRUTA (Semana 8, §8.1):
 * - fachada REST del contrato v2 (`/api/v2/vuelos/*`, Booking) → los 5 MS de respuesta;
 * - GraphQL de la web → los BFF (`/api/bff/web/graphql` → bff-web, `/api/bff/admin/graphql` → bff-admin, y `/api/graphql`
 *   repartido entre los dos, D61), HTTP y WebSocket;
 * - REST de la app móvil → el BFF Móvil (`/api/bff/movil/*` → bff-movil, D62), con su tabla cerrada y el token verificado;
 * - Swagger (`/api/docs`).
 * Nunca habla con el ESB ni con un MS.G, y no resuelve campos GraphQL (eso es de los BFF).
 */
export const SERVICE = { name: 'gateway', version: '1.1.0' };

export interface GatewayModuleOptions {
  verifier?: TokenVerifier;
}

export function createRuntime(config: GatewayConfig, options: GatewayModuleOptions = {}): GatewayRuntime {
  const verifier = options.verifier ?? new JwksTokenVerifier(config.jwksUrl, { issuer: config.issuer, audience: config.audience });
  return new GatewayRuntime(config, verifier);
}

@Module({})
export class GatewayModule {
  static register(runtime: GatewayRuntime): DynamicModule {
    // `GET /health`: cada MS de respuesta (su propio /health ya incluye el ESB) y cada BFF (los dos GraphQL y el móvil).
    const checks: HealthCheck[] = ([...RESPONSE_SERVICES, ...BFFS] as Target[]).map((target) => ({
      name: target,
      check: async () => {
        try {
          return (await fetch(`${runtime.config.upstreams[target]}/health`, { signal: AbortSignal.timeout(2_000) })).ok ? 'up' : 'down';
        } catch {
          return 'down';
        }
      },
    }));
    return {
      module: GatewayModule,
      imports: [EcoServiceModule.forRoot({ ...SERVICE, healthChecks: checks })],
      controllers: [RestController, BffProxyController, MovilProxyController],
      providers: [{ provide: GATEWAY_RUNTIME, useValue: runtime }],
    };
  }
}

/** Se llama antes de `listen` (la app se crea con `bodyParser: false`). */
export function setupGateway(app: NestExpressApplication, runtime: GatewayRuntime): void {
  configureService(app, SERVICE);
  applyGatewaySecurity(app, runtime.config.security);
  if (runtime.config.docsEnabled) setupDocs(app, runtime.files);
  attachWebSocketProxy(app.getHttpServer(), runtime);
}
