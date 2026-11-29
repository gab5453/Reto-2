import { CircuitBreaker } from '@ecoairlines/shared/clients/circuit-breaker.js';
import { correlationHeaders, ProblemDetailsException } from '@ecoairlines/shared';
import { BFFS, type GatewayConfig, RESPONSE_SERVICES, type Target } from './config.js';

/**
 * Llamadas del gateway a los 5 MS de respuesta (fachada REST de Booking) y a los BFF (GraphQL de la web, D58–D59): la única
 * red que conoce, nunca el ESB ni un MS.G. Cada llamada lleva el mismo `X-Correlation-Id` del proceso y un `X-Request-Id` nuevo
 * para el salto (D31), tiene plazo y pasa por el circuit breaker de ese destino: si no responde (red o plazo),
 * `503 PROVIDER_UNAVAILABLE` con `Retry-After`. Una respuesta del destino, aunque sea un error, se devuelve tal cual: ya respondió.
 */
export interface UpstreamRequest {
  method: string;
  /** Ruta con la query, p. ej. `/api/v2/vuelos/bookings?limit=5` o `/api/bff/web/graphql`. */
  path: string;
  headers: Record<string, string>;
  body?: Buffer | string;
}

export interface UpstreamResponse {
  status: number;
  headers: Headers;
  body: Buffer;
}

const withoutIds = (headers: Record<string, string>) =>
  Object.fromEntries(Object.entries(headers).filter(([name]) => !/^x-(correlation|request)-id$/i.test(name)));

const isBff = (target: Target) => (BFFS as readonly string[]).includes(target);

export class Upstreams {
  private readonly breakers = new Map<Target, CircuitBreaker>();

  constructor(private readonly config: Pick<GatewayConfig, 'upstreams' | 'upstreamTimeoutMs' | 'bffTimeoutMs'>) {
    for (const target of [...RESPONSE_SERVICES, ...BFFS]) this.breakers.set(target, new CircuitBreaker(target));
  }

  breaker(target: Target): CircuitBreaker {
    return this.breakers.get(target)!;
  }

  async send(target: Target, request: UpstreamRequest): Promise<UpstreamResponse> {
    return this.breaker(target).run(async () => {
      let response: Response;
      try {
        response = await fetch(`${this.config.upstreams[target]}${request.path}`, {
          method: request.method,
          // Los dos identificadores los pone siempre el gateway (nunca dos valores de la misma cabecera).
          headers: { ...withoutIds(request.headers), ...correlationHeaders() },
          ...(request.body !== undefined && request.method !== 'GET' && request.method !== 'HEAD' ? { body: typeof request.body === 'string' ? request.body : new Uint8Array(request.body) } : {}),
          redirect: 'manual',
          signal: AbortSignal.timeout(isBff(target) ? this.config.bffTimeoutMs : this.config.upstreamTimeoutMs),
        });
        return { status: response.status, headers: response.headers, body: Buffer.from(await response.arrayBuffer()) };
      } catch {
        throw new ProblemDetailsException({ status: 503, code: 'PROVIDER_UNAVAILABLE', title: `${target} no respondió a tiempo.`, retryAfterSeconds: 5 });
      }
    });
  }
}
