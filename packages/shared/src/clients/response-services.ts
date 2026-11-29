import { CircuitBreaker } from './circuit-breaker.js';
import { correlationHeaders } from '../correlation/correlation.js';
import { ProblemDetailsException } from '../problem-details/problem-details.js';

/**
 * Cliente de los 5 MS de respuesta para los BFF (D59): los GraphQL (`@ecoairlines/graphql-bff`) y el REST móvil (D62). Está en
 * shared para que el BFF Móvil no tenga que cargar la librería GraphQL. Los 5 MS de respuesta: el `x-microservice` del
 * contrato v2 y la flecha `→ MS.<servicio>` de los contratos de los BFF.
 */
export const RESPONSE_SERVICES = ['MS.Vuelos', 'MS.Reservas', 'MS.Postventa', 'MS.Clientes', 'MS.Admin'] as const;
export type ResponseService = (typeof RESPONSE_SERVICES)[number];

/** Variable de la URL de cada MS de respuesta y su puerto local (CLAUDE.md). */
export const RESPONSE_SERVICE_URLS: Record<ResponseService, { urlVariable: string; localPort: number }> = {
  'MS.Vuelos': { urlVariable: 'MS_VUELOS_URL', localPort: 5001 },
  'MS.Reservas': { urlVariable: 'MS_RESERVAS_URL', localPort: 5002 },
  'MS.Postventa': { urlVariable: 'MS_POSTVENTA_URL', localPort: 5003 },
  'MS.Clientes': { urlVariable: 'MS_CLIENTES_URL', localPort: 5004 },
  'MS.Admin': { urlVariable: 'MS_ADMIN_URL', localPort: 5005 },
};

export interface UpstreamRequest {
  method: string;
  /** Ruta con `/api/v2` y la query, p. ej. `/api/v2/vuelos/bookings?limit=5`. */
  path: string;
  headers: Record<string, string>;
  body?: string;
}

export interface UpstreamResponse {
  status: number;
  headers: Headers;
  body: Buffer;
}

/**
 * Llamadas de un BFF a los MS de respuesta (la única red que conoce: nunca el ESB ni un MS.G). Cada llamada lleva el mismo
 * `X-Correlation-Id` del proceso y un `X-Request-Id` nuevo para el salto (D31), tiene plazo y pasa por el circuit breaker de
 * ese MS: si no responde (red o plazo), `503 PROVIDER_UNAVAILABLE` con `Retry-After`. Una respuesta del MS, aunque sea un
 * error, se devuelve tal cual: el MS ya respondió.
 */
export class Upstreams {
  private readonly breakers = new Map<ResponseService, CircuitBreaker>();

  constructor(private readonly config: { upstreams: Record<ResponseService, string>; upstreamTimeoutMs: number }) {
    for (const service of RESPONSE_SERVICES) this.breakers.set(service, new CircuitBreaker(service));
  }

  breaker(service: ResponseService): CircuitBreaker {
    return this.breakers.get(service)!;
  }

  async send(service: ResponseService, request: UpstreamRequest): Promise<UpstreamResponse> {
    return this.breaker(service).run(async () => {
      let response: Response;
      try {
        response = await fetch(`${this.config.upstreams[service]}${request.path}`, {
          method: request.method,
          // Los dos identificadores los pone siempre el BFF (nunca dos valores de la misma cabecera).
          headers: { ...request.headers, ...correlationHeaders() },
          ...(request.body !== undefined && request.method !== 'GET' && request.method !== 'HEAD' ? { body: request.body } : {}),
          redirect: 'manual',
          signal: AbortSignal.timeout(this.config.upstreamTimeoutMs),
        });
        return { status: response.status, headers: response.headers, body: Buffer.from(await response.arrayBuffer()) };
      } catch {
        throw new ProblemDetailsException({ status: 503, code: 'PROVIDER_UNAVAILABLE', title: `${service} no respondió a tiempo.`, retryAfterSeconds: 5 });
      }
    });
  }
}
