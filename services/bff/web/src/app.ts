import { type BffDefinition, loadBffConfig } from '@ecoairlines/graphql-bff';
import { webResolvers } from './resolvers.js';

/**
 * BFF Web (PLAN/PLAN_RETO3_BFF.md, D58–D59): el backend GraphQL a la medida del CLIENTE en el navegador. Contrato
 * `contract/bff-web.graphql`; ruta `/api/bff/web/graphql` (el gateway le reenvía las peticiones, y también las de `/api/graphql`
 * que son del cliente, D61). Solo acepta el rol CUSTOMER y solo habla con los MS de respuesta.
 */
export const BFF_WEB: BffDefinition = {
  name: 'bff-web',
  version: '1.0.0',
  sdl: 'bff-web.graphql',
  publicPath: '/api/bff/web/graphql',
  role: 'CUSTOMER',
  services: ['MS.Vuelos', 'MS.Reservas', 'MS.Postventa', 'MS.Clientes'],
  resolvers: webResolvers,
};

export const loadConfig = (env: NodeJS.ProcessEnv = process.env) => loadBffConfig(BFF_WEB.name, BFF_WEB.services, env);
