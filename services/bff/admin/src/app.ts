import { type BffDefinition, loadBffConfig } from '@ecoairlines/graphql-bff';
import { adminResolvers } from './resolvers.js';

/**
 * BFF Admin (PLAN/PLAN_RETO3_BFF.md, D58–D59): el backend GraphQL a la medida del ADMINISTRADOR (panel, operaciones, reportes y observabilidad). Contrato
 * `contract/bff-admin.graphql`; ruta `/api/bff/admin/graphql` (el gateway le reenvía las peticiones, y también las de `/api/graphql`
 * que son del panel, D61). Solo acepta el rol ADMIN y solo habla con los MS de respuesta.
 */
export const BFF_ADMIN: BffDefinition = {
  name: 'bff-admin',
  version: '1.0.0',
  sdl: 'bff-admin.graphql',
  publicPath: '/api/bff/admin/graphql',
  role: 'ADMIN',
  services: ['MS.Vuelos', 'MS.Clientes', 'MS.Admin'],
  resolvers: adminResolvers,
};

export const loadConfig = (env: NodeJS.ProcessEnv = process.env) => loadBffConfig(BFF_ADMIN.name, BFF_ADMIN.services, env);
