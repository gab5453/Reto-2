import { All, Controller, Inject, Logger, Req, Res } from '@nestjs/common';
import type { Request, Response } from 'express';
import { currentCorrelation, ProblemDetailsException } from '@ecoairlines/shared';
import { BFF_INFO, type GraphqlBff } from '../config.js';
import { GATEWAY_RUNTIME, type GatewayRuntime } from '../runtime.js';
import { BffRouting, GRAPHQL_ROUTES } from './routing.js';

/** Cabeceras del navegador que viajan al BFF. El resto (cookies, `Host`, etc.) no sale del gateway. */
const FORWARDED_REQUEST_HEADERS = ['accept', 'accept-language', 'authorization', 'content-type', 'x-device-fingerprint', 'apollo-require-preflight', 'x-apollo-operation-name', 'user-agent'];
/** Cabeceras de la respuesta del BFF que ve el navegador. Las de seguridad (helmet, CORS) y los identificadores las pone el gateway. */
const FORWARDED_RESPONSE_HEADERS = ['content-type', 'retry-after', 'www-authenticate', 'cache-control'];

/**
 * Los BFF GraphQL detrás del gateway (D58–D59): el gateway NO resuelve campos (Semana 8, §8.1), solo los ENRUTA.
 * - `/api/bff/web/graphql` → bff-web y `/api/bff/admin/graphql` → bff-admin, tal cual.
 * - `/api/graphql` (se mantiene para la web publicada, D61) → el BFF que corresponda (`BffRouting`).
 * El BFF recibe el mismo cuerpo, el token (lo vuelve a verificar: `@auth`), la huella, la IP del cliente (`X-Forwarded-For`), la
 * ruta pública original (`X-Forwarded-Path`, para el `instance` de los errores) y el mismo `X-Correlation-Id`. Si el BFF no
 * responde, `503 PROVIDER_UNAVAILABLE` con forma de error GraphQL y `Retry-After`. Los WebSocket (suscripciones) los atiende
 * `ws-proxy.ts`.
 */
@Controller()
export class BffProxyController {
  private readonly logger = new Logger('BFF');

  constructor(@Inject(GATEWAY_RUNTIME) private readonly runtime: GatewayRuntime) {}

  @All(['api/graphql', 'api/bff/web/graphql', 'api/bff/admin/graphql'])
  async graphql(@Req() request: Request, @Res() response: Response): Promise<void> {
    const path = request.path;
    try {
      const bff = GRAPHQL_ROUTES[path] ?? (await this.runtime.bffRouting.route(this.fields(request), request.header('authorization')));
      await this.forward(bff, path, request, response);
    } catch (error) {
      if (error instanceof ProblemDetailsException) {
        if (error.retryAfterSeconds !== undefined) response.setHeader('Retry-After', String(error.retryAfterSeconds));
        const problem = error.problem;
        response.status(problem.status).json({
          errors: [
            {
              message: problem.title,
              extensions: {
                code: problem.code,
                status: problem.status,
                type: 'about:blank',
                title: problem.title,
                instance: path,
                correlation_id: currentCorrelation()?.correlationId,
                timestamp: new Date().toISOString(),
                ...(error.retryAfterSeconds !== undefined ? { retryAfter: error.retryAfterSeconds } : {}),
              },
            },
          ],
        });
        return;
      }
      this.logger.error(`${request.method} ${path} → ${error instanceof Error ? (error.stack ?? error.message) : String(error)}`);
      response.status(500).json({ errors: [{ message: 'Error interno.', extensions: { code: 'INTERNAL_ERROR', status: 500, type: 'about:blank', title: 'Error interno.', instance: path, correlation_id: currentCorrelation()?.correlationId, timestamp: new Date().toISOString() } }] });
    }
  }

  /** Campos raíz de la operación: del cuerpo JSON (POST) o de la query (GET de Apollo). */
  private fields(request: Request): string[] | undefined {
    if (request.method === 'GET') return BffRouting.operationFields(request.query['query'], request.query['operationName']);
    if (!Buffer.isBuffer(request.body) || !request.body.length) return undefined;
    try {
      const body = JSON.parse(request.body.toString('utf8')) as { query?: unknown; operationName?: unknown };
      return BffRouting.operationFields(body?.query, body?.operationName);
    } catch {
      return undefined;
    }
  }

  private async forward(bff: GraphqlBff, path: string, request: Request, response: Response): Promise<void> {
    const headers: Record<string, string> = {};
    for (const name of FORWARDED_REQUEST_HEADERS) {
      const value = request.header(name);
      if (value !== undefined) headers[name] = value;
    }
    // Quién llamó (el BFF confía en un salto: el gateway) y por qué ruta pública entró.
    headers['x-forwarded-for'] = request.ip ?? '';
    headers['x-forwarded-proto'] = request.protocol;
    headers['x-forwarded-path'] = path;
    const query = request.originalUrl.includes('?') ? request.originalUrl.slice(request.originalUrl.indexOf('?')) : '';
    const body = Buffer.isBuffer(request.body) && request.body.length ? request.body : undefined;
    const result = await this.runtime.upstreams.send(bff, { method: request.method, path: `${BFF_INFO[bff].path}${query}`, headers, ...(body ? { body } : {}) });

    for (const name of FORWARDED_RESPONSE_HEADERS) {
      const value = result.headers.get(name);
      if (value !== null) response.setHeader(name, value);
    }
    response.status(result.status);
    if (result.body.length && result.status !== 204 && result.status !== 304) response.end(result.body);
    else response.end();
  }
}
