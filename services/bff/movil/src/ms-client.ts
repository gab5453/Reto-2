import { genericCode, type InvalidParam, ProblemDetailsException } from '@ecoairlines/shared';
import type { ResponseService, Upstreams } from '@ecoairlines/shared/clients/response-services.js';
import type { Any } from './views.js';

export interface MsCall {
  query?: Record<string, unknown>;
  body?: unknown;
  idempotencyKey?: string;
}

export interface MsResult<T> {
  status: number;
  headers: Headers;
  body: T;
}

/**
 * Llama a la operación REST de un MS de respuesta **en nombre del usuario** (su token, su huella y su IP; D46): el MS vuelve a
 * verificar el token y toma el dueño de su `sub`. Un error del MS (`ProblemDetails`) se relanza con el mismo `code`, `type`,
 * `detail`, `invalidParams` y `Retry-After`; la app lo recibe con el `instance` de la ruta móvil. Si el MS no responde,
 * `503 PROVIDER_UNAVAILABLE` (lo lanza `Upstreams`, con su circuit breaker).
 */
export class MsClient {
  constructor(
    private readonly upstreams: Upstreams,
    private readonly caller: { token?: string; fingerprint?: string; ip?: string },
  ) {}

  async call<T = Any>(service: ResponseService, method: 'GET' | 'POST' | 'PUT' | 'DELETE', path: string, options: MsCall = {}): Promise<MsResult<T>> {
    const query = new URLSearchParams();
    for (const [name, value] of Object.entries(options.query ?? {})) if (value !== undefined && value !== null) query.set(name, String(value));
    const headers: Record<string, string> = { accept: 'application/json' };
    if (this.caller.token) headers['authorization'] = `Bearer ${this.caller.token}`;
    if (this.caller.fingerprint) headers['x-device-fingerprint'] = this.caller.fingerprint;
    if (this.caller.ip) headers['x-forwarded-for'] = this.caller.ip;
    if (options.idempotencyKey) headers['idempotency-key'] = options.idempotencyKey;
    let body: string | undefined;
    if (options.body !== undefined) {
      headers['content-type'] = 'application/json';
      body = JSON.stringify(options.body);
    }
    const response = await this.upstreams.send(service, { method, path: `/api/v2${path}${query.size ? `?${query}` : ''}`, headers, ...(body !== undefined ? { body } : {}) });
    const text = response.body.toString('utf8');
    let parsed: unknown;
    try {
      parsed = text ? JSON.parse(text) : undefined;
    } catch {
      parsed = undefined;
    }
    if (response.status >= 400) throw upstreamProblem(service, response.status, parsed, response.headers.get('retry-after'));
    return { status: response.status, headers: response.headers, body: parsed as T };
  }

  /** Igual que `call`, pero un error del MS devuelve `undefined` (para las partes opcionales de una vista agregada). */
  async optional<T = Any>(service: ResponseService, method: 'GET', path: string, options: MsCall = {}): Promise<T | undefined> {
    try {
      return (await this.call<T>(service, method, path, options)).body;
    } catch (error) {
      if (error instanceof ProblemDetailsException) return undefined;
      throw error;
    }
  }
}

function upstreamProblem(service: ResponseService, status: number, body: unknown, retryAfter: string | null): ProblemDetailsException {
  const problem = (body && typeof body === 'object' ? body : {}) as { code?: unknown; title?: unknown; type?: unknown; detail?: unknown; invalidParams?: InvalidParam[] };
  const seconds = Number(retryAfter);
  return new ProblemDetailsException({
    status,
    code: typeof problem.code === 'string' && problem.code ? problem.code : genericCode(status),
    title: typeof problem.title === 'string' && problem.title ? problem.title : `${service} respondió ${status}.`,
    ...(typeof problem.type === 'string' ? { type: problem.type } : {}),
    ...(typeof problem.detail === 'string' ? { detail: problem.detail } : {}),
    ...(Array.isArray(problem.invalidParams) ? { invalidParams: problem.invalidParams } : {}),
    ...(Number.isFinite(seconds) && seconds > 0 ? { retryAfterSeconds: seconds } : {}),
  });
}
