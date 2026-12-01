import { All, Controller, type DynamicModule, Inject, Logger, Module, Req, Res } from '@nestjs/common';
import type { INestApplication } from '@nestjs/common';
import type { Request, Response } from 'express';
import { bearerToken, configureService, EcoServiceModule, type HealthCheck, JwksTokenVerifier, ProblemDetailsException, type TokenVerifier } from '@ecoairlines/shared';
import { Upstreams } from '@ecoairlines/shared/clients/response-services.js';
import {
  applyHttpSecurity,
  authenticate,
  ContractFiles,
  ContractValidator,
  loadOperations,
  type Operation,
  OperationTable,
  Projector,
  publicProblem,
  RateLimiter,
  sanitize,
} from '@ecoairlines/shared/respuesta/index.js';
import { loadMovilConfig, MOVIL_SERVICES, type MovilConfig } from './config.js';
import { type Handler, HANDLERS, type Reply } from './handlers.js';
import { MsClient } from './ms-client.js';

/**
 * BFF Móvil (PLAN/PLAN_RETO3_BFF.md, BFF-2; D59 y D62): el backend REST a la medida de la app React Native del Reto 3, para
 * **clientes en teléfonos de gama baja**. Contrato `contract/bff-movil.openapi.yaml`; ruta `/api/bff/movil/*` (el gateway la
 * enruta tal cual). A diferencia de los BFF GraphQL **no carga Apollo ni GraphQL**: usa la misma plantilla de contrato que los MS
 * de respuesta (Ajv sobre el OpenAPI y proyección de la salida), así consume menos memoria.
 *
 * Por cada petición, en este orden:
 * 1. busca la operación en su contrato (`404`; otro método → `405` con `Allow`);
 * 2. verifica el token de usuario con la JWKS de Identity (`401`) y que sea de un **CLIENTE** (`403`; D58);
 * 3. límite por usuario (o IP) y de búsquedas por dispositivo (`429` con `Retry-After`);
 * 4. sanea y valida la entrada contra el contrato (`400 VALIDATION_FAILED` con `invalidParams`, sin llamar a ningún MS);
 * 5. el handler llama a los MS de respuesta con el token del usuario y arma la vista compacta;
 * 6. publica SOLO lo que declara el schema de la respuesta, y todo error como ProblemDetails v2 con su `code`.
 * `X-Correlation-Id` va en TODA respuesta (lo pone `configureService`). Nunca habla con el ESB ni con un MS.G.
 */
export const SERVICE = { name: 'bff-movil', version: '1.1.0' };
export const MOVIL_CONTRACT = 'bff-movil.openapi.yaml';
/** Ruta pública (también la interna: el gateway la reenvía sin cambiarla). */
export const MOVIL_PREFIX = '/api/bff/movil';

export const loadConfig = (env: NodeJS.ProcessEnv = process.env) => loadMovilConfig(env);

export const MOVIL_RUNTIME = Symbol('MOVIL_RUNTIME');

/** Lo que el BFF arma una vez al arrancar (las pruebas reemplazan el verificador y las URL de los MS). */
export class MovilRuntime {
  readonly files = new ContractFiles();
  readonly table: OperationTable;
  readonly validator: ContractValidator;
  readonly projector: Projector;
  readonly limiter: RateLimiter;
  readonly upstreams: Upstreams;

  constructor(
    readonly config: MovilConfig,
    readonly verifier: TokenVerifier,
    readonly handlers: Record<string, Handler> = HANDLERS,
  ) {
    this.table = new OperationTable(loadOperations(MOVIL_CONTRACT, this.files));
    const missing = this.table.operations.filter((op) => !handlers[op.operationId]).map((op) => op.operationId);
    const extra = Object.keys(handlers).filter((operationId) => !this.table.operations.some((op) => op.operationId === operationId));
    if (missing.length || extra.length) throw new Error(`bff-movil: handlers distintos del contrato. Faltan: ${missing.join(', ') || '—'}; sobran: ${extra.join(', ') || '—'}`);
    this.validator = new ContractValidator(this.files);
    this.validator.precompile(this.table.operations);
    this.projector = new Projector(this.files);
    this.limiter = new RateLimiter(config.security.rateLimit.windowMs);
    this.upstreams = new Upstreams(config);
  }
}

export function createMovilRuntime(config: MovilConfig, verifier?: TokenVerifier): MovilRuntime {
  return new MovilRuntime(config, verifier ?? new JwksTokenVerifier(config.jwksUrl, { issuer: config.issuer, audience: config.audience }));
}

const tooMany = (wait: number, title: string) => new ProblemDetailsException({ status: 429, code: 'RATE_LIMIT_EXCEEDED', title, detail: `Reintente en ${wait} s.`, retryAfterSeconds: wait });

@Controller()
export class MovilController {
  private readonly logger = new Logger('Movil');

  constructor(@Inject(MOVIL_RUNTIME) private readonly runtime: MovilRuntime) {}

  @All(['api/bff/movil', 'api/bff/movil/*path'])
  async handle(@Req() request: Request, @Res() response: Response): Promise<void> {
    const instance = request.originalUrl.split('?')[0];
    try {
      const reply = await this.dispatch(request);
      this.send(response, reply);
    } catch (error) {
      if (error instanceof ProblemDetailsException) {
        if (error.retryAfterSeconds !== undefined) response.setHeader('Retry-After', String(error.retryAfterSeconds));
        if (error.problem.status === 401) response.setHeader('WWW-Authenticate', 'Bearer');
        response.status(error.problem.status).contentType('application/problem+json').json(publicProblem(error.problem, instance));
        return;
      }
      this.logger.error(`${request.method} ${instance} → ${error instanceof Error ? (error.stack ?? error.message) : String(error)}`);
      response.status(500).contentType('application/problem+json').json(publicProblem({ status: 500, code: 'INTERNAL_ERROR', title: 'Error interno.' }, instance));
    }
  }

  private async dispatch(request: Request): Promise<Reply & { operation: Operation }> {
    const { runtime } = this;
    const matched = runtime.table.match(request.method, request.path.slice(MOVIL_PREFIX.length) || '/');
    if (!matched) throw ProblemDetailsException.notFound('La ruta no existe.');
    if ('methodNotAllowed' in matched) {
      throw new ProblemDetailsException({ status: 405, code: 'VALIDATION_FAILED', title: `Método no permitido. Permitidos: ${matched.methodNotAllowed.join(', ')}.` });
    }
    const { operation } = matched;

    // 2. Token de usuario (el esquema `UserJwt` del contrato no acepta partners) y rol CLIENTE.
    const principal = await authenticate(operation, request, runtime.verifier);
    if (principal.kind === 'user' && principal.role !== 'CUSTOMER') {
      throw new ProblemDetailsException({ status: 403, code: 'FORBIDDEN', title: 'Este BFF es solo para clientes; el panel de administración usa /api/bff/admin/graphql.' });
    }

    // 3. Límites (los mismos valores que el gateway y los MS).
    const limits = runtime.config.security.rateLimit;
    const fingerprint = request.header('x-device-fingerprint');
    const key = principal.kind === 'user' ? `u:${principal.sub}` : `ip:${request.ip}`;
    const wait = runtime.limiter.hit(`all:${key}`, limits.limit);
    if (wait !== undefined) throw tooMany(wait, 'Demasiadas peticiones.');
    if (operation.operationId === 'buscarVuelos' && fingerprint) {
      const searchWait = runtime.limiter.hit(`search:fp:${fingerprint}`, limits.searchLimit);
      if (searchWait !== undefined) throw tooMany(searchWait, 'Demasiadas búsquedas.');
    }

    // 4. Entrada exacta al contrato; al handler solo llega lo declarado.
    const input = runtime.validator.validate(operation, {
      params: sanitize(matched.params, '') as Record<string, string>,
      query: sanitize(request.query, '') as Record<string, unknown>,
      headers: request.headers,
      body: sanitize(request.body, ''),
      contentType: request.header('content-type'),
    });
    if (Array.isArray(input)) throw new ProblemDetailsException({ status: 400, code: 'VALIDATION_FAILED', title: 'La petición no cumple el contrato.', invalidParams: input });
    const body = input.body !== undefined && operation.requestBody ? runtime.projector.project(input.body, Object.values(operation.requestBody.content)[0], 'request') : input.body;

    // 5. El handler, con el token del usuario hacia los MS de respuesta.
    const token = principal.kind === 'user' ? bearerToken(request) : undefined;
    const ms = new MsClient(runtime.upstreams, { ...(token ? { token } : {}), ...(fingerprint ? { fingerprint } : {}), ...(request.ip ? { ip: request.ip } : {}) });
    const reply = await runtime.handlers[operation.operationId]({ params: input.params, query: input.query, headers: input.headers, body, ms, concurrency: runtime.config.aggregationConcurrency });
    return { ...reply, operation };
  }

  /** 6. Solo lo que declara el schema de la respuesta (`additionalProperties: false` en todas las vistas). */
  private send(response: Response, reply: Reply & { operation: Operation }): void {
    for (const [name, value] of Object.entries(reply.headers ?? {})) response.setHeader(name, value);
    response.status(reply.status);
    if (reply.body === undefined || reply.status === 204) {
      response.end();
      return;
    }
    const schema = reply.operation.responses[String(reply.status)];
    response.contentType('application/json').send(JSON.stringify(this.runtime.projector.project(reply.body, schema)));
  }
}

@Module({})
export class MovilModule {
  static register(runtime: MovilRuntime): DynamicModule {
    // `GET /health`: cada MS de respuesta que usa (su propio /health ya incluye el ESB).
    const checks: HealthCheck[] = MOVIL_SERVICES.map((service) => ({
      name: service,
      check: async () => {
        try {
          return (await fetch(`${runtime.config.upstreams[service]}/health`, { signal: AbortSignal.timeout(2_000) })).ok ? 'up' : 'down';
        } catch {
          return 'down';
        }
      },
    }));
    return {
      module: MovilModule,
      imports: [EcoServiceModule.forRoot({ ...SERVICE, healthChecks: checks })],
      controllers: [MovilController],
      providers: [{ provide: MOVIL_RUNTIME, useValue: runtime }],
    };
  }
}

/** Se llama antes de `listen` (la app se crea con `bodyParser: false`): helmet, JSON con límite de tamaño y `trust proxy`. */
export function setupMovil(app: INestApplication, runtime: MovilRuntime): void {
  configureService(app, SERVICE);
  applyHttpSecurity(app, runtime.config.security);
}
