import { All, Controller, Inject, Logger, Req, Res } from '@nestjs/common';
import type { Request, Response } from 'express';
import { bearerToken, ProblemDetailsException } from '@ecoairlines/shared';
import { isPublic, publicProblem } from '@ecoairlines/shared/respuesta/index.js';
import { BFF_INFO } from '../config.js';
import { GATEWAY_RUNTIME, type GatewayRuntime } from '../runtime.js';

/** Cabeceras de la app que viajan al BFF Móvil (las de su contrato). El resto (cookies, `Host`, etc.) no sale del gateway. */
const FORWARDED_REQUEST_HEADERS = ['accept', 'accept-language', 'authorization', 'content-type', 'idempotency-key', 'x-device-fingerprint', 'user-agent'];
/** Cabeceras de la respuesta del BFF que ve la app. Las de seguridad (helmet, CORS) y los identificadores las pone el gateway. */
const FORWARDED_RESPONSE_HEADERS = ['content-type', 'retry-after', 'idempotent-replayed', 'www-authenticate', 'cache-control'];

const PREFIX = BFF_INFO['bff-movil'].path;

/**
 * BFF Móvil detrás del gateway (BFF-2, D62): `/api/bff/movil/*` → bff-movil. Como en la fachada de Booking, el gateway hace lo
 * de la puerta y nada más (Semana 8, §8.1):
 * 1. busca la operación en la tabla cerrada de `bff-movil.openapi.yaml` (`404`; otro método → `405` con `Allow`), sin
 *    molestar al BFF con rutas que no existen;
 * 2. en una operación protegida verifica el token con la JWKS de Identity (`401` sin token, con uno inválido o vencido, o con
 *    uno de servicio). El rol CLIENTE, los límites y el contrato los valida el BFF, que vuelve a verificar el token;
 * 3. reenvía la petición tal cual (misma ruta, cuerpo y query) con la IP del cliente (`X-Forwarded-For`) y el mismo
 *    `X-Correlation-Id`. Si el BFF no responde, `503 PROVIDER_UNAVAILABLE` con `Retry-After`; la ruta de Booking no se entera.
 */
@Controller()
export class MovilProxyController {
  private readonly logger = new Logger('BFF Móvil');

  constructor(@Inject(GATEWAY_RUNTIME) private readonly runtime: GatewayRuntime) {}

  @All(['api/bff/movil', 'api/bff/movil/*path'])
  async movil(@Req() request: Request, @Res() response: Response): Promise<void> {
    const instance = request.originalUrl.split('?')[0];
    try {
      await this.forward(request, response);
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

  private async forward(request: Request, response: Response): Promise<void> {
    const { movilRoutes, verifier, upstreams } = this.runtime;
    const matched = movilRoutes.match(request.method, request.path.slice(PREFIX.length) || '/');
    if (!matched) throw ProblemDetailsException.notFound('La ruta no existe.');
    if ('methodNotAllowed' in matched) {
      response.setHeader('Allow', matched.methodNotAllowed.join(', '));
      throw new ProblemDetailsException({ status: 405, code: 'VALIDATION_FAILED', title: `Método no permitido. Permitidos: ${matched.methodNotAllowed.join(', ')}.` });
    }

    if (!isPublic(matched.operation)) {
      const token = bearerToken(request);
      if (!token) throw new ProblemDetailsException({ status: 401, code: 'UNAUTHORIZED', title: 'Se requiere un token de usuario (Authorization: Bearer).' });
      const claims = await verifier.verify(token).catch(() => {
        throw new ProblemDetailsException({ status: 401, code: 'UNAUTHORIZED', title: 'El token no es válido o venció.' });
      });
      if (claims.token_use === 'service') throw new ProblemDetailsException({ status: 401, code: 'UNAUTHORIZED', title: 'Un token de servicio no se acepta aquí: use un token de usuario.' });
    }

    const headers: Record<string, string> = {};
    for (const name of FORWARDED_REQUEST_HEADERS) {
      const value = request.header(name);
      if (value !== undefined) headers[name] = value;
    }
    // Quién llamó (el BFF confía en un salto: el gateway; lo usa para el límite por IP de los MS).
    headers['x-forwarded-for'] = request.ip ?? '';
    headers['x-forwarded-proto'] = request.protocol;
    const query = request.originalUrl.includes('?') ? request.originalUrl.slice(request.originalUrl.indexOf('?')) : '';
    const body = Buffer.isBuffer(request.body) && request.body.length ? request.body : undefined;
    const result = await upstreams.send('bff-movil', { method: request.method, path: `${request.path}${query}`, headers, ...(body ? { body } : {}) });

    for (const name of FORWARDED_RESPONSE_HEADERS) {
      const value = result.headers.get(name);
      if (value !== null) response.setHeader(name, value);
    }
    response.status(result.status);
    if (result.body.length && result.status !== 204 && result.status !== 304) response.end(result.body);
    else response.end();
  }
}
