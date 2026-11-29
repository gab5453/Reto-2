import { RESPONSE_SERVICE_URLS, RESPONSE_SERVICES, type ResponseService } from '@ecoairlines/shared/clients/response-services.js';
import { loadSecurityConfig, type SecurityConfig } from '@ecoairlines/shared/respuesta/index.js';

/** Los MS de respuesta que usa el BFF Móvil (nunca MS.Admin: el panel es del BFF Admin). */
export const MOVIL_SERVICES = ['MS.Vuelos', 'MS.Reservas', 'MS.Postventa', 'MS.Clientes'] as const satisfies readonly ResponseService[];

export interface MovilConfig {
  port: number;
  production: boolean;
  /** URL base de cada MS de respuesta, sin `/api/v2` (p. ej. `http://ms-vuelos:8080`). */
  upstreams: Record<ResponseService, string>;
  /** Plazo de una llamada a un MS. Las sagas esperan hasta 4,5 s en el ESB (D36) y el MS consulta su estado después. */
  upstreamTimeoutMs: number;
  /** Cuántas reservas de una página de `/mis-reservas` se completan a la vez (cada una son hasta 2 llamadas). */
  aggregationConcurrency: number;
  jwksUrl: string;
  issuer: string;
  audience: string;
  /** Límite general por usuario, de búsquedas por dispositivo y tamaño del cuerpo (los mismos valores que el gateway). */
  security: SecurityConfig;
}

const positive = (env: NodeJS.ProcessEnv, name: string, fallback: number): number => {
  const value = env[name]?.trim();
  if (value === undefined || value === '') return fallback;
  const parsed = Number(value);
  if (!Number.isInteger(parsed) || parsed <= 0) throw new Error(`${name} debe ser un entero positivo.`);
  return parsed;
};

/**
 * Configuración del BFF Móvil. En producción son obligatorias las URL de sus 4 MS de respuesta y la JWKS de Identity; en local
 * valen los puertos de desarrollo (5001–5004 y 4001).
 */
export function loadMovilConfig(env: NodeJS.ProcessEnv = process.env): MovilConfig {
  const production = env['NODE_ENV'] === 'production';
  const required = [...MOVIL_SERVICES.map((service) => RESPONSE_SERVICE_URLS[service].urlVariable), 'IDENTITY_JWKS_URL'];
  const missing = required.filter((variable) => production && !env[variable]?.trim());
  if (missing.length) throw new Error(`Configuración inválida de bff-movil:\n - falta ${missing.join('\n - falta ')}`);
  const url = (variable: string, fallback: string) => (env[variable]?.trim() || fallback).replace(/\/+$/, '');
  const upstreams = Object.fromEntries(
    RESPONSE_SERVICES.map((service) => [service, url(RESPONSE_SERVICE_URLS[service].urlVariable, `http://localhost:${RESPONSE_SERVICE_URLS[service].localPort}`)]),
  ) as Record<ResponseService, string>;
  for (const service of MOVIL_SERVICES) {
    if (!/^https?:\/\/[^/]+$/.test(upstreams[service])) throw new Error(`La URL de ${service} debe ser http(s)://host[:puerto], sin ruta: ${upstreams[service]}`);
  }
  return {
    port: positive(env, 'PORT', 8080),
    production,
    upstreams,
    upstreamTimeoutMs: positive(env, 'UPSTREAM_TIMEOUT_MS', 15_000),
    aggregationConcurrency: positive(env, 'AGGREGATION_CONCURRENCY', 5),
    jwksUrl: env['IDENTITY_JWKS_URL']?.trim() || 'http://localhost:4001/.well-known/jwks.json',
    issuer: env['IDENTITY_ISSUER'] ?? 'ecoairlines-identity',
    audience: env['IDENTITY_AUDIENCE'] ?? 'ecoairlines',
    security: loadSecurityConfig(env),
  };
}
