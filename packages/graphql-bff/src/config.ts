import { loadSecurityConfig, type SecurityConfig } from '@ecoairlines/shared/respuesta/index.js';
import { RESPONSE_SERVICE_URLS, RESPONSE_SERVICES, type ResponseService } from './upstream.js';

export interface BffConfig {
  port: number;
  production: boolean;
  /** URL base de cada MS de respuesta, sin `/api/v2` (p. ej. `http://ms-vuelos:8080`). */
  upstreams: Record<ResponseService, string>;
  /** Plazo de una llamada a un MS. Las sagas esperan hasta 4,5 s en el ESB (D36) y el MS consulta su estado después. */
  upstreamTimeoutMs: number;
  jwksUrl: string;
  issuer: string;
  audience: string;
  /** Límites de búsqueda por huella y tamaño del cuerpo (los mismos valores que el gateway, `loadSecurityConfig`). */
  security: SecurityConfig;
  /** Introspección de GraphQL: solo en desarrollo, salvo que se pida (`GRAPHQL_INTROSPECTION`). */
  introspection: boolean;
  /** Cada cuánto consulta la suscripción `bookingEvents` el feed de eventos de MS.Vuelos (D47). */
  subscriptionPollMs: number;
  /** T-5: cada cuánto se consultan el recorrido y el mapa en vivo mientras hay suscriptores. */
  liveTracePollMs: number;
  liveMapPollMs: number;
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
 * Configuración de un BFF GraphQL. En producción son obligatorias las URL de los MS de respuesta que usa y la JWKS de
 * Identity; en local valen los puertos de desarrollo (5001–5005 y 4001).
 */
export function loadBffConfig(name: string, services: readonly ResponseService[], env: NodeJS.ProcessEnv = process.env): BffConfig {
  const production = env['NODE_ENV'] === 'production';
  const required = [...services.map((service) => RESPONSE_SERVICE_URLS[service].urlVariable), 'IDENTITY_JWKS_URL'];
  const missing = required.filter((variable) => production && !env[variable]?.trim());
  if (missing.length) throw new Error(`Configuración inválida de ${name}:\n - falta ${missing.join('\n - falta ')}`);
  const url = (variable: string, fallback: string) => (env[variable]?.trim() || fallback).replace(/\/+$/, '');
  const upstreams = Object.fromEntries(
    RESPONSE_SERVICES.map((service) => [service, url(RESPONSE_SERVICE_URLS[service].urlVariable, `http://localhost:${RESPONSE_SERVICE_URLS[service].localPort}`)]),
  ) as Record<ResponseService, string>;
  for (const service of services) {
    if (!/^https?:\/\/[^/]+$/.test(upstreams[service])) throw new Error(`La URL de ${service} debe ser http(s)://host[:puerto], sin ruta: ${upstreams[service]}`);
  }
  return {
    port: positive(env, 'PORT', 8080),
    production,
    upstreams,
    upstreamTimeoutMs: positive(env, 'UPSTREAM_TIMEOUT_MS', 15_000),
    jwksUrl: env['IDENTITY_JWKS_URL']?.trim() || 'http://localhost:4001/.well-known/jwks.json',
    issuer: env['IDENTITY_ISSUER'] ?? 'ecoairlines-identity',
    audience: env['IDENTITY_AUDIENCE'] ?? 'ecoairlines',
    security: loadSecurityConfig(env),
    introspection: flag(env, 'GRAPHQL_INTROSPECTION', !production),
    subscriptionPollMs: positive(env, 'SUBSCRIPTION_POLL_MS', 3_000),
    // 10/11: cada consulta pide trazas a Tempo; cada 2 s ahogaba la VM de 4 GB.
    liveTracePollMs: positive(env, 'LIVE_TRACE_POLL_MS', 5_000),
    liveMapPollMs: positive(env, 'LIVE_MAP_POLL_MS', 10_000),
  };
}
