import { loadSecurityConfig, type SecurityConfig } from '@ecoairlines/shared/respuesta/index.js';

/** Los 5 MS de respuesta (el `x-microservice` del contrato v2): la fachada REST de Booking los llama directo. */
export const RESPONSE_SERVICES = ['MS.Vuelos', 'MS.Reservas', 'MS.Postventa', 'MS.Clientes', 'MS.Admin'] as const;
export type ResponseService = (typeof RESPONSE_SERVICES)[number];

/** Contrato de cada MS de respuesta, variable de su URL y puerto local (CLAUDE.md). */
export const SERVICE_INFO: Record<ResponseService, { contract: string; urlVariable: string; localPort: number }> = {
  'MS.Vuelos': { contract: 'ms-vuelos.openapi.yaml', urlVariable: 'MS_VUELOS_URL', localPort: 5001 },
  'MS.Reservas': { contract: 'ms-reservas.openapi.yaml', urlVariable: 'MS_RESERVAS_URL', localPort: 5002 },
  'MS.Postventa': { contract: 'ms-postventa.openapi.yaml', urlVariable: 'MS_POSTVENTA_URL', localPort: 5003 },
  'MS.Clientes': { contract: 'ms-clientes.openapi.yaml', urlVariable: 'MS_CLIENTES_URL', localPort: 5004 },
  'MS.Admin': { contract: 'ms-admin.openapi.yaml', urlVariable: 'MS_ADMIN_URL', localPort: 5005 },
};

/** Los BFF GraphQL de la web (D58–D59): contenedores propios a los que el gateway solo ENRUTA (no resuelve campos). */
export const GRAPHQL_BFFS = ['bff-web', 'bff-admin'] as const;
export type GraphqlBff = (typeof GRAPHQL_BFFS)[number];
/** Todos los BFF: los dos GraphQL y el REST de la app móvil (D62). */
export const BFFS = [...GRAPHQL_BFFS, 'bff-movil'] as const;
export type Bff = (typeof BFFS)[number];

/** Ruta pública de cada BFF (también la interna; en el móvil, el prefijo), su contrato, la variable de su URL y su puerto local. */
export const BFF_INFO: Record<Bff, { path: string; contract: string; urlVariable: string; localPort: number }> = {
  'bff-web': { path: '/api/bff/web/graphql', contract: 'bff-web.graphql', urlVariable: 'BFF_WEB_URL', localPort: 5010 },
  'bff-admin': { path: '/api/bff/admin/graphql', contract: 'bff-admin.graphql', urlVariable: 'BFF_ADMIN_URL', localPort: 5011 },
  'bff-movil': { path: '/api/bff/movil', contract: 'bff-movil.openapi.yaml', urlVariable: 'BFF_MOVIL_URL', localPort: 5012 },
};

/** A quién puede llamar el gateway: los MS de respuesta (REST de Booking) y los BFF (GraphQL de la web y REST móvil). */
export type Target = ResponseService | Bff;

export interface GatewayConfig {
  port: number;
  production: boolean;
  /** URL base de cada MS de respuesta y de cada BFF, sin ruta (p. ej. `http://ms-vuelos:8080`, `http://bff-web:8080`). */
  upstreams: Record<Target, string>;
  /** Plazo de una llamada a un MS. Las sagas esperan hasta 4,5 s en el ESB (D36) y el MS consulta su estado después. */
  upstreamTimeoutMs: number;
  /** Plazo de una llamada a un BFF: más que el de un MS, porque el BFF a su vez espera al MS. */
  bffTimeoutMs: number;
  jwksUrl: string;
  issuer: string;
  audience: string;
  security: SecurityConfig;
  /** Swagger UI en `/api/docs` (por defecto sí: es la documentación del contrato v2 para Booking). */
  docsEnabled: boolean;
}

const flag = (env: NodeJS.ProcessEnv, name: string, fallback: boolean): boolean => {
  const value = env[name]?.trim();
  if (value === undefined || value === '') return fallback;
  if (value !== 'true' && value !== 'false') throw new Error(`${name} debe ser "true" o "false".`);
  return value === 'true';
};

const positive = (env: NodeJS.ProcessEnv, name: string, fallback: number): number => {
  const value = env[name]?.trim();
  if (value === undefined || value === '') return fallback;
  const parsed = Number(value);
  if (!Number.isInteger(parsed) || parsed <= 0) throw new Error(`${name} debe ser un entero positivo.`);
  return parsed;
};

/**
 * Configuración del gateway. En producción son obligatorias las URL de los 5 MS de respuesta, de los BFF y la JWKS de
 * Identity; en local valen los puertos de desarrollo (5001–5005, 5010–5012 y 4001).
 */
export function loadGatewayConfig(env: NodeJS.ProcessEnv = process.env): GatewayConfig {
  const production = env['NODE_ENV'] === 'production';
  const variables: Record<Target, { urlVariable: string; localPort: number }> = { ...SERVICE_INFO, ...BFF_INFO };
  const required = [...Object.values(variables).map((info) => info.urlVariable), 'IDENTITY_JWKS_URL'];
  const missing = required.filter((name) => production && !env[name]?.trim());
  if (missing.length) throw new Error(`Configuración inválida del gateway:\n - falta ${missing.join('\n - falta ')}`);
  const url = (name: string, fallback: string) => (env[name]?.trim() || fallback).replace(/\/+$/, '');
  const upstreams = Object.fromEntries(Object.entries(variables).map(([target, info]) => [target, url(info.urlVariable, `http://localhost:${info.localPort}`)])) as Record<Target, string>;
  for (const [target, value] of Object.entries(upstreams)) {
    if (!/^https?:\/\/[^/]+$/.test(value)) throw new Error(`La URL de ${target} debe ser http(s)://host[:puerto], sin ruta: ${value}`);
  }
  const upstreamTimeoutMs = positive(env, 'UPSTREAM_TIMEOUT_MS', 15_000);
  return {
    port: positive(env, 'PORT', 8080),
    production,
    upstreams,
    upstreamTimeoutMs,
    bffTimeoutMs: positive(env, 'BFF_TIMEOUT_MS', upstreamTimeoutMs + 5_000),
    jwksUrl: env['IDENTITY_JWKS_URL']?.trim() || 'http://localhost:4001/.well-known/jwks.json',
    issuer: env['IDENTITY_ISSUER'] ?? 'ecoairlines-identity',
    audience: env['IDENTITY_AUDIENCE'] ?? 'ecoairlines',
    security: loadSecurityConfig(env),
    docsEnabled: flag(env, 'DOCS_ENABLED', true),
  };
}
