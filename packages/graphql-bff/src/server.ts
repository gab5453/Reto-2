import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { ApolloServerPlugin } from '@apollo/server';
import { makeExecutableSchema } from '@graphql-tools/schema';
import type { IResolvers } from '@graphql-tools/utils';
import type { ApolloDriverConfig } from '@nestjs/apollo';
import { ApolloDriver } from '@nestjs/apollo';
import { type DynamicModule, Logger, Module } from '@nestjs/common';
import { GraphQLModule } from '@nestjs/graphql';
import type { NestExpressApplication } from '@nestjs/platform-express';
import express, { type NextFunction, type Request, type Response } from 'express';
import helmet from 'helmet';
import { buildSchema, GraphQLEnumType, type GraphQLSchema, isObjectType } from 'graphql';
import { configureService, EcoServiceModule, type HealthCheck, isValidId, JwksTokenVerifier, newCorrelationId, type TokenVerifier } from '@ecoairlines/shared';
import { ContractFiles, earlyErrorHandler, RateLimiter } from '@ecoairlines/shared/respuesta/index.js';
import type { BffConfig } from './config.js';
import { authenticateUser, type BffRole, type GqlContext, MsClient } from './context.js';
import { applyDirectives } from './directives.js';
import { formatError, problemError, runWithPublicPath, setDefaultPublicPath, setProblemCodes } from './errors.js';
import { complexityPlugin, depthLimit } from './limits.js';
import { LiveTopics } from './live-topics.js';
import { scalarResolvers } from './scalars.js';
import type { ResponseService } from './upstream.js';
import { Upstreams } from './upstream.js';

/**
 * Servidor de un BFF GraphQL (PLAN/PLAN_RETO3_BFF.md, BFF-1, D58–D59). Cada BFF (bff-web, bff-admin) declara:
 * - su **contrato** (`bff-web.graphql` o `bff-admin.graphql`, subconjuntos generados de `gateway.graphql`);
 * - su **ruta pública** (`/api/bff/web/graphql`…): el gateway le reenvía las peticiones con la misma ruta;
 * - su **rol** (CUSTOMER o ADMIN): un token de usuario del otro rol recibe FORBIDDEN en cualquier campo protegido;
 * - sus **resolvers** (cada campo llama a UNA operación de un MS de respuesta, con el token del usuario).
 * El resto es común: verificación del token con la JWKS, directivas, errores ProblemDetails, límites, escalares y suscripciones.
 */
export type Resolvers = IResolvers<Record<string, unknown>, GqlContext>;

/** Lo que cada BFF recibe para armar sus resolvers. */
export interface BffToolkit {
  config: BffConfig;
  /** Valores de los enums `Scope` y `WebhookEventType` de su contrato. */
  scopes: Set<string>;
  events: Set<string>;
  /** Límite de búsquedas por `X-Device-Fingerprint` (lanza `RATE_LIMIT_EXCEEDED`). */
  checkSearchLimit: (fingerprint: string | undefined) => void;
  /** T-5: los temas en vivo (recorrido y mapa) con su sondeo compartido. */
  live: LiveTopics;
}

export interface BffDefinition {
  name: string;
  version: string;
  /** Contrato GraphQL en `contract/`. */
  sdl: string;
  /** Ruta pública del BFF (también la interna: el gateway reenvía con la misma ruta). */
  publicPath: string;
  role: BffRole;
  /** MS de respuesta que usa (sus URL son obligatorias en producción y entran en `/health`). */
  services: readonly ResponseService[];
  resolvers: (toolkit: BffToolkit) => Resolvers;
}

/** Ruta que se mantiene para la web publicada (D61): el gateway la reenvía al BFF que corresponde con `X-Forwarded-Path`. */
export const LEGACY_GRAPHQL_PATH = '/api/graphql';

/** Lo que el BFF arma una vez al arrancar (las pruebas reemplazan el verificador y las URL de los MS). */
export class BffRuntime {
  readonly files = new ContractFiles();
  readonly limiter: RateLimiter;
  readonly upstreams: Upstreams;
  readonly live = new LiveTopics();

  constructor(
    readonly definition: BffDefinition,
    readonly config: BffConfig,
    readonly verifier: TokenVerifier,
  ) {
    this.limiter = new RateLimiter(config.security.rateLimit.windowMs);
    this.upstreams = new Upstreams(config);
  }
}

export function createBffRuntime(definition: BffDefinition, config: BffConfig, verifier?: TokenVerifier): BffRuntime {
  return new BffRuntime(definition, config, verifier ?? new JwksTokenVerifier(config.jwksUrl, { issuer: config.issuer, audience: config.audience }));
}

const enumValues = (schema: GraphQLSchema, name: string, sdl: string) => {
  const type = schema.getType(name);
  if (!(type instanceof GraphQLEnumType)) throw new Error(`${sdl} no define el enum ${name}`);
  return new Set(type.getValues().map((value) => value.name));
};

/**
 * Esquema ejecutable del BFF a partir de su contrato (esquema primero): el SDL, los escalares, los resolvers del BFF y las
 * directivas. Al arrancar se comprueba que cada campo de Query, Mutation y Subscription tenga su resolver y su `@public`/`@auth`
 * (y graphql-tools rechaza un resolver de un tipo o campo que el contrato no tiene).
 */
export function buildBffSchema(runtime: BffRuntime): GraphQLSchema {
  const { definition, config } = runtime;
  const sdl = readFileSync(join(runtime.files.dir, definition.sdl), 'utf8');
  const plain = buildSchema(sdl);
  setProblemCodes(enumValues(plain, 'ProblemCode', definition.sdl));
  setDefaultPublicPath(definition.publicPath);
  const { searchLimit } = config.security.rateLimit;
  const resolvers = definition.resolvers({
    config,
    scopes: enumValues(plain, 'Scope', definition.sdl),
    events: plain.getType('WebhookEventType') ? enumValues(plain, 'WebhookEventType', definition.sdl) : new Set(),
    live: runtime.live,
    // Mismo límite que la fachada REST (PLAN.md §4.4): por X-Device-Fingerprint.
    checkSearchLimit: (fingerprint) => {
      const wait = fingerprint ? runtime.limiter.hit(`search:fp:${fingerprint}`, searchLimit) : undefined;
      if (wait !== undefined) throw problemError({ status: 429, code: 'RATE_LIMIT_EXCEEDED', title: 'Demasiadas búsquedas.', detail: `Reintente en ${wait} s.`, retryAfter: wait });
    },
  });
  const scalars = Object.fromEntries(Object.entries(scalarResolvers).filter(([name]) => plain.getType(name)));
  const executable = makeExecutableSchema({ typeDefs: sdl, resolvers: { ...scalars, ...resolvers } });
  const unresolved: string[] = [];
  for (const root of [executable.getQueryType(), executable.getMutationType(), executable.getSubscriptionType()]) {
    if (!root || !isObjectType(root)) continue;
    for (const field of Object.values(root.getFields())) if (!field.resolve && !field.subscribe) unresolved.push(`${root.name}.${field.name}`);
  }
  if (unresolved.length) throw new Error(`${definition.sdl}: campos sin resolver: ${unresolved.join(', ')}`);
  return applyDirectives(executable);
}

/** HTTP `401` (con `WWW-Authenticate`) si falta o no sirve el token en una operación protegida (contrato, TRANSPORTE). */
const unauthenticatedStatus: ApolloServerPlugin<GqlContext> = {
  async requestDidStart() {
    return {
      async willSendResponse({ response }) {
        const body = response.body;
        if (body.kind === 'single' && body.singleResult.errors?.some((error) => error.extensions?.['code'] === 'UNAUTHENTICATED')) {
          response.http.status = 401;
          response.http.headers.set('www-authenticate', 'Bearer');
        }
      },
    };
  },
};

type WsContext = { connectionParams?: Record<string, unknown>; extra?: { request?: { socket?: { remoteAddress?: string }; headers?: Record<string, string | string[] | undefined> } } };

/** Contexto de una operación: HTTP (`{ req }`) o una suscripción por graphql-ws (`connectionParams`). */
export function contextFactory(runtime: BffRuntime) {
  const { role } = runtime.definition;
  return async (arg: { req?: Request } & WsContext): Promise<GqlContext> => {
    if (arg && 'connectionParams' in arg) {
      const params = arg.connectionParams ?? {};
      const text = (name: string) => (typeof params[name] === 'string' ? params[name] : undefined);
      const authorization = text('authorization') ?? text('Authorization');
      const fingerprint = text('x-device-fingerprint');
      const incoming = text('x-correlation-id');
      // Detrás del gateway, la IP del cliente llega en X-Forwarded-For de la conexión (la del socket es la del gateway).
      const forwarded = arg.extra?.request?.headers?.['x-forwarded-for'];
      const ip = (typeof forwarded === 'string' ? forwarded.split(',')[0]?.trim() : undefined) || arg.extra?.request?.socket?.remoteAddress;
      const auth = await authenticateUser(authorization, runtime.verifier, role);
      return { ...auth, ...(fingerprint ? { fingerprint } : {}), ...(ip ? { ip } : {}), correlationId: isValidId(incoming) ? incoming : newCorrelationId(), ms: new MsClient(runtime.upstreams, { ...(auth.token ? { token: auth.token } : {}), ...(fingerprint ? { fingerprint } : {}), ...(ip ? { ip } : {}) }) };
    }
    const request = arg.req!;
    const fingerprint = request.header('x-device-fingerprint');
    const ip = request.ip;
    const auth = await authenticateUser(request.header('authorization'), runtime.verifier, role);
    return { ...auth, ...(fingerprint ? { fingerprint } : {}), ...(ip ? { ip } : {}), ms: new MsClient(runtime.upstreams, { ...(auth.token ? { token: auth.token } : {}), ...(fingerprint ? { fingerprint } : {}), ...(ip ? { ip } : {}) }) };
  };
}

export function graphqlOptions(runtime: BffRuntime, schema: GraphQLSchema): ApolloDriverConfig {
  const logger = new Logger('GraphQL');
  const { publicPath, role } = runtime.definition;
  return {
    driver: ApolloDriver,
    path: publicPath,
    schema,
    // Sin la página de pruebas (carga scripts de un CDN); la introspección solo en desarrollo.
    graphiql: false,
    introspection: runtime.config.introspection,
    csrfPrevention: true,
    includeStacktraceInErrorResponses: false,
    // Los errores ya son ProblemDetails (errors.ts) y el status lo decide `unauthenticatedStatus`.
    autoTransformHttpErrors: false,
    preserveHttpStatusForExecutionErrors: false,
    validationRules: [depthLimit()],
    formatError: (formatted) => formatError(formatted, (message) => logger.error(message)),
    plugins: [complexityPlugin(() => schema), unauthenticatedStatus],
    context: contextFactory(runtime),
    subscriptions: {
      'graphql-ws': {
        path: publicPath,
        // Sin un token de usuario válido DE SU ROL no se abre la conexión (4403); los scopes los exige `@auth` en `subscribe`.
        onConnect: async (ctx: { connectionParams?: Record<string, unknown> }) => {
          const authorization = ctx.connectionParams?.['authorization'] ?? ctx.connectionParams?.['Authorization'];
          const auth = await authenticateUser(typeof authorization === 'string' ? authorization : undefined, runtime.verifier, role);
          return !!auth.claims && !auth.roleProblem;
        },
      },
    },
  };
}

@Module({})
export class BffGraphqlModule {
  static register(runtime: BffRuntime): DynamicModule {
    const schema = buildBffSchema(runtime);
    // `GET /health`: cada MS de respuesta que usa este BFF (su propio /health ya incluye el ESB).
    const checks: HealthCheck[] = runtime.definition.services.map((service) => ({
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
      module: BffGraphqlModule,
      imports: [EcoServiceModule.forRoot({ name: runtime.definition.name, version: runtime.definition.version, healthChecks: checks }), GraphQLModule.forRoot(graphqlOptions(runtime, schema))],
    };
  }
}

/**
 * Endurecimiento HTTP del BFF. No es público (solo lo alcanza el gateway por la red interna): CORS lo resuelve el gateway, que es
 * la puerta del navegador. Aquí: helmet para respuestas JSON, `trust proxy` (un salto: el gateway) para la IP real del cliente,
 * límite del cuerpo y la ruta pública de cada petición para el `instance` de los errores (`X-Forwarded-Path`, solo las dos
 * rutas posibles). Debe aplicarse antes de `app.init()`.
 */
export function setupBff(app: NestExpressApplication, runtime: BffRuntime): void {
  const { definition, config } = runtime;
  configureService(app, { name: definition.name, version: definition.version });
  app.set('trust proxy', config.security.trustProxy === false ? 1 : config.security.trustProxy);
  app.disable('x-powered-by');
  app.use(helmet({ contentSecurityPolicy: { useDefaults: false, directives: { defaultSrc: ["'none'"], frameAncestors: ["'none'"] } }, strictTransportSecurity: false }));
  const allowed = new Set([definition.publicPath, LEGACY_GRAPHQL_PATH]);
  app.use(definition.publicPath, (req: Request, _res: Response, next: NextFunction) => {
    const forwarded = req.header('x-forwarded-path');
    runWithPublicPath(forwarded && allowed.has(forwarded) ? forwarded : definition.publicPath, next);
  });
  app.use(definition.publicPath, express.json({ limit: config.security.bodyLimit }));
  app.use(earlyErrorHandler);
}
