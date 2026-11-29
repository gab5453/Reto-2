import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { buildSchema, type GraphQLObjectType, type GraphQLSchema, Kind, type OperationDefinitionNode, parse } from 'graphql';
import type { TokenVerifier } from '@ecoairlines/shared';
import { BFF_INFO, GRAPHQL_BFFS, type GraphqlBff } from '../config.js';

/** Ruta GraphQL que se mantiene para la web publicada (D61): el gateway la reparte entre los dos BFF. */
export const LEGACY_GRAPHQL_PATH = '/api/graphql';

/** Rutas GraphQL que atiende el gateway (HTTP y WebSocket) y a qué BFF van; `null` = la que se reparte. */
export const GRAPHQL_ROUTES: Record<string, GraphqlBff | null> = {
  [LEGACY_GRAPHQL_PATH]: null,
  ...Object.fromEntries(GRAPHQL_BFFS.map((bff) => [BFF_INFO[bff].path, bff])),
};

const ROOTS = { query: 'Query', mutation: 'Mutation', subscription: 'Subscription' } as const;

const rootFields = (schema: GraphQLSchema) =>
  new Set(Object.values(ROOTS).flatMap((root) => Object.keys((schema.getType(root) as GraphQLObjectType | undefined)?.getFields() ?? {}).map((field) => `${root}.${field}`)));

/**
 * Reparto de `/api/graphql` (D61) entre el BFF Web y el BFF Admin, con los campos raíz de sus contratos:
 * 1. si la operación pide un campo que solo tiene el BFF Admin → bff-admin;
 * 2. si pide uno que solo tiene el BFF Web → bff-web;
 * 3. si solo pide campos comunes (`login`, `me`, `airports`, `flightStatus`) → según el rol del token (ADMIN → bff-admin);
 *    sin token o con uno inválido → bff-web, que responde como siempre (los campos públicos no piden token).
 * Un documento que no se puede leer va al BFF Web, que responde el error del documento con su formato. La web nunca mezcla
 * campos de los dos (lo comprueba `tests/arquitectura-v2/bff-graphql.spec.ts`); si un cliente lo hace, va al Admin, que
 * rechaza los campos que no tiene.
 */
export class BffRouting {
  private readonly fields: Record<GraphqlBff, Set<string>>;

  constructor(
    contractDir: string,
    private readonly verifier: TokenVerifier,
  ) {
    this.fields = Object.fromEntries(GRAPHQL_BFFS.map((bff) => [bff, rootFields(buildSchema(readFileSync(join(contractDir, BFF_INFO[bff].contract), 'utf8')))])) as Record<GraphqlBff, Set<string>>;
  }

  /** Campos raíz (`Query.bookings`…) de la operación de un documento, o `undefined` si no se puede leer. */
  static operationFields(query: unknown, operationName?: unknown): string[] | undefined {
    if (typeof query !== 'string' || !query.trim()) return undefined;
    let operations: OperationDefinitionNode[];
    try {
      operations = parse(query).definitions.filter((definition): definition is OperationDefinitionNode => definition.kind === Kind.OPERATION_DEFINITION);
    } catch {
      return undefined;
    }
    const operation = typeof operationName === 'string' && operationName ? operations.find((op) => op.name?.value === operationName) : operations.length === 1 ? operations[0] : undefined;
    if (!operation) return undefined;
    return operation.selectionSet.selections.flatMap((selection) =>
      selection.kind === Kind.FIELD && !selection.name.value.startsWith('__') ? [`${ROOTS[operation.operation]}.${selection.name.value}`] : [],
    );
  }

  /** ¿El token (si hay) es de un administrador? Un token ausente o inválido no lo es. */
  async isAdmin(authorization: string | undefined): Promise<boolean> {
    if (!authorization?.startsWith('Bearer ')) return false;
    try {
      const claims = await this.verifier.verify(authorization.slice(7).trim());
      return claims.token_use === 'user' && claims.role === 'ADMIN';
    } catch {
      return false;
    }
  }

  /** BFF de una operación de `/api/graphql`. */
  async route(fields: string[] | undefined, authorization: string | undefined): Promise<GraphqlBff> {
    if (fields?.some((field) => this.fields['bff-admin'].has(field) && !this.fields['bff-web'].has(field))) return 'bff-admin';
    if (fields?.some((field) => this.fields['bff-web'].has(field) && !this.fields['bff-admin'].has(field))) return 'bff-web';
    if (fields === undefined) return 'bff-web';
    return (await this.isAdmin(authorization)) ? 'bff-admin' : 'bff-web';
  }
}
