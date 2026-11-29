import type { NestExpressApplication } from '@nestjs/platform-express';
import express, { type NextFunction, type Request, type Response } from 'express';
import helmet from 'helmet';
import { CORS_ALLOWED_HEADERS, CORS_EXPOSED_HEADERS, earlyErrorHandler, type SecurityConfig } from '@ecoairlines/shared/respuesta/index.js';

export const DOCS_PATH = '/api/docs';
/** Rutas GraphQL: la que se mantiene (D61) y las de los dos BFF (D58). El gateway solo las enruta. */
export const GRAPHQL_PATHS = ['/api/graphql', '/api/bff/web/graphql', '/api/bff/admin/graphql'];
/** El REST del BFF Móvil (D62): también solo se enruta. */
export const MOVIL_PATH = '/api/bff/movil';

/**
 * Endurecimiento HTTP del gateway (la única puerta pública): lo mismo que los MS de respuesta (`http-security.ts` de shared),
 * con tres diferencias:
 * - Swagger UI (`/api/docs`) carga sus scripts y estilos del mismo origen: su CSP es la de helmet por defecto; el resto solo
 *   devuelve JSON (`default-src 'none'`).
 * - La fachada REST y los BFF reciben el cuerpo **tal cual**: el MS y el BFF Móvil lo validan contra su contrato y el BFF GraphQL lee su JSON.
 * - CORS admite además la cabecera `Apollo-Require-Preflight` (protección CSRF de Apollo, en los BFF, para las queries por GET).
 * Debe aplicarse antes de `app.init()`.
 */
export function applyGatewaySecurity(app: NestExpressApplication, config: SecurityConfig): void {
  app.set('trust proxy', config.trustProxy);
  app.disable('x-powered-by');
  const hsts = config.production ? { maxAge: 31_536_000, includeSubDomains: true } : false;
  const apiHelmet = helmet({ contentSecurityPolicy: { useDefaults: false, directives: { defaultSrc: ["'none'"], frameAncestors: ["'none'"] } }, strictTransportSecurity: hsts });
  const docsHelmet = helmet({ contentSecurityPolicy: { directives: { upgradeInsecureRequests: config.production ? [] : null } }, strictTransportSecurity: hsts });
  app.use((req: Request, res: Response, next: NextFunction) => (req.path === DOCS_PATH || req.path.startsWith(`${DOCS_PATH}/`) ? docsHelmet : apiHelmet)(req, res, next));
  app.enableCors({
    origin: (origin, callback) => callback(null, !origin || config.corsOrigins.includes(origin)),
    methods: ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS'],
    allowedHeaders: [...CORS_ALLOWED_HEADERS, 'Apollo-Require-Preflight'],
    exposedHeaders: CORS_EXPOSED_HEADERS,
    credentials: false,
    maxAge: 600,
  });
  // Cualquier tipo de contenido: el MS de respuesta o el BFF decide qué acepta (415/400 según su contrato).
  app.use(['/api/v2', '/oauth2', ...GRAPHQL_PATHS, MOVIL_PATH], express.raw({ type: () => true, limit: config.bodyLimit }));
  app.use(earlyErrorHandler);
}
