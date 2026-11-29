import type { TokenVerifier } from '@ecoairlines/shared';
import { ContractFiles, loadOperations, OperationTable, RateLimiter } from '@ecoairlines/shared/respuesta/index.js';
import { BffRouting } from './bff/routing.js';
import { BFF_INFO, type GatewayConfig } from './config.js';
import { buildRestRoutes, type RestRoutes } from './rest/routes.js';
import { Upstreams } from './upstream.js';

export const GATEWAY_RUNTIME = Symbol('GATEWAY_RUNTIME');

/** Lo que el gateway arma una vez al arrancar (y que las pruebas pueden reemplazar: el verificador y las URL de los destinos). */
export class GatewayRuntime {
  readonly files = new ContractFiles();
  readonly routes: RestRoutes;
  readonly limiter: RateLimiter;
  readonly upstreams: Upstreams;
  /** D61: a qué BFF va cada operación de `/api/graphql`. */
  readonly bffRouting: BffRouting;
  /** D62: tabla cerrada de `bff-movil.openapi.yaml` (rutas del BFF Móvil, sin el prefijo `/api/bff/movil`). */
  readonly movilRoutes: OperationTable;

  constructor(
    readonly config: GatewayConfig,
    readonly verifier: TokenVerifier,
  ) {
    this.routes = buildRestRoutes(this.files);
    this.limiter = new RateLimiter(config.security.rateLimit.windowMs);
    this.upstreams = new Upstreams(config);
    this.bffRouting = new BffRouting(this.files.dir, verifier);
    this.movilRoutes = new OperationTable(loadOperations(BFF_INFO['bff-movil'].contract, this.files));
  }
}
