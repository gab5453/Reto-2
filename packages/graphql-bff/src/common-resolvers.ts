import type { GraphQLFieldResolver } from 'graphql';
import { type GqlContext, requireUser } from './context.js';
import * as map from './mappers.js';

/**
 * Los campos que están en los DOS BFF GraphQL (D58): `login` y `me` (el administrador también inicia sesión), `airports` (los
 * buscadores y los formularios de rutas) y `flightStatus` (la web y el mostrador del panel). Cada uno llama a UNA operación de
 * un MS de respuesta con el token del usuario, igual que el resto de los resolvers.
 */
export type Any = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any
export type Resolver = GraphQLFieldResolver<Any, GqlContext, Any>;

export const id = (value: unknown) => encodeURIComponent(String(value));

/** Respuesta de inicio de sesión o registro: el token y el usuario con sus scopes como enum. */
export function authPayload(body: Any, scopes: Set<string>): Any {
  return { accessToken: body['access_token'], expiresIn: body['expires_in'], user: { ...body['user'], scopes: map.scopesFrom(body['scope'], scopes) } };
}

export function commonQueries(scopes: Set<string>): Record<string, Resolver> {
  return {
    flightStatus: async (_, { flightNumber, date }, { ms }) => (await ms.call('MS.Vuelos', 'GET', `/vuelos/flights/${id(flightNumber)}/status`, { query: { date } })).body,
    airports: async (_, __, { ms }) => (await ms.call('MS.Vuelos', 'GET', '/ecoairlines/airports')).body,
    me: (_, __, context) => {
      const claims = requireUser(context, []);
      return { sub: claims.sub, fullName: claims.name ?? '', email: claims.email ?? '', role: claims.role, scopes: map.scopesFrom(claims.scope, scopes) };
    },
  };
}

export function commonMutations(scopes: Set<string>): Record<string, Resolver> {
  return {
    login: async (_, { input }, { ms }) => authPayload((await ms.call('MS.Clientes', 'POST', '/ecoairlines/auth/login', { body: input })).body, scopes),
  };
}

/** Resultado de un check-in (el del pasajero en el BFF Web y el de mostrador en el BFF Admin). */
export const PassengerCheckIn: Record<string, Resolver> = { segments: (passenger) => passenger['segments'] ?? [] };
/** Asistencia de un pasajero (la pide el cliente; el panel la ve por vuelo). */
export const PassengerAssistance: Record<string, Resolver> = { needsCompanion: (assistance) => assistance['needsCompanion'] ?? false };
