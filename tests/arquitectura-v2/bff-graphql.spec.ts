import { execFileSync } from 'node:child_process';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { dirname, join, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  BreakingChangeType,
  buildSchema,
  findBreakingChanges,
  type GraphQLField,
  type GraphQLObjectType,
  type GraphQLSchema,
  Kind,
  parse,
  validate,
} from 'graphql';

/**
 * Los contratos de los BFF de la web (PLAN/PLAN_RETO3_BFF.md, fase BFF-0): `bff-web.graphql` (CLIENTE) y `bff-admin.graphql`
 * (ADMIN) son subconjuntos de `gateway.graphql`, generados por `contract/tools/generar_bff_graphql.mjs`. Esta prueba impide que
 * se desvíen del esquema base, que dejen campos sin dueño o que un BFF exponga funciones del otro, y comprueba que cada parte de
 * la web (cliente y panel) es válida contra SU BFF.
 */
const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
const CONTRACT = join(ROOT, 'contract');
const WEB = join(ROOT, 'ecoairlines-web', 'src');
const sdl = (name: string) => readFileSync(join(CONTRACT, name), 'utf8');

const gateway = buildSchema(sdl('gateway.graphql'));
const bffs = { web: buildSchema(sdl('bff-web.graphql')), admin: buildSchema(sdl('bff-admin.graphql')) };
const ROOTS = ['Query', 'Mutation', 'Subscription'] as const;

const rootFields = (schema: GraphQLSchema) =>
  ROOTS.flatMap((root) => Object.keys((schema.getType(root) as GraphQLObjectType | undefined)?.getFields() ?? {}).map((field) => `${root}.${field}`));

/** Scopes de la directiva `@auth` de cada campo raíz (`[]` en los `@public` y en `me`). */
function scopesOf(schema: GraphQLSchema): Map<string, string[]> {
  const out = new Map<string, string[]>();
  for (const root of ROOTS) {
    const type = schema.getType(root) as GraphQLObjectType | undefined;
    for (const field of Object.values(type?.getFields() ?? {}) as GraphQLField<unknown, unknown>[]) {
      const auth = field.astNode?.directives?.find((directive) => directive.name.value === 'auth');
      const value = auth?.arguments?.[0]?.value;
      out.set(`${root}.${field.name}`, value?.kind === Kind.LIST ? value.values.map((v) => (v.kind === Kind.ENUM ? v.value : '')) : []);
    }
  }
  return out;
}

describe('contratos de los BFF de la web (BFF-0)', () => {
  it('★ bff-web.graphql y bff-admin.graphql están al día con gateway.graphql (generador en modo --check)', () => {
    expect(() => execFileSync('node', [join(CONTRACT, 'tools', 'generar_bff_graphql.mjs'), '--check'], { stdio: 'pipe' })).not.toThrow();
  });

  it('★ entre los dos BFF cubren TODOS los campos raíz del gateway (ninguno queda sin dueño)', () => {
    const covered = new Set([...rootFields(bffs.web), ...rootFields(bffs.admin)]);
    expect(rootFields(gateway).filter((field) => !covered.has(field))).toEqual([]);
  });

  it.each(Object.entries(bffs))('★ el BFF %s no cambia nada del gateway: solo quita campos raíz y los tipos que ya no usa', (_, bff) => {
    const allowed = new Set<string>([BreakingChangeType.TYPE_REMOVED]);
    const changes = findBreakingChanges(gateway, bff).filter(
      (change) => !allowed.has(change.type) && !(change.type === BreakingChangeType.FIELD_REMOVED && ROOTS.some((root) => change.description.startsWith(`${root}.`))),
    );
    expect(changes.map((change) => change.description)).toEqual([]);
  });

  it('★ solo login, me, airports y flightStatus están en los dos BFF', () => {
    const admin = new Set(rootFields(bffs.admin));
    expect(rootFields(bffs.web).filter((field) => admin.has(field)).sort()).toEqual(['Mutation.login', 'Query.airports', 'Query.flightStatus', 'Query.me']);
  });

  it('★ el BFF Web no expone funciones de administración (ningún scope de ADMIN)', () => {
    const adminOnly = new Set(['ECOAIRLINES_ADMIN', 'FLIGHTS_OPS', 'FLIGHTS_WEBHOOKS']);
    const leaks = [...scopesOf(bffs.web)].filter(([, scopes]) => scopes.some((scope) => adminOnly.has(scope))).map(([field]) => field);
    expect(leaks).toEqual([]);
  });

  it('★ el BFF Admin no expone compras ni el perfil del cliente (ningún scope de CLIENTE)', () => {
    const clientOnly = new Set(['FLIGHTS_HOLD', 'FLIGHTS_BOOK', 'FLIGHTS_CANCEL', 'ECOAIRLINES_PROFILE']);
    const leaks = [...scopesOf(bffs.admin)].filter(([, scopes]) => scopes.some((scope) => clientOnly.has(scope))).map(([field]) => field);
    expect(leaks).toEqual([]);
    expect(rootFields(bffs.admin)).not.toContain('Mutation.register'); // solo un ADMIN crea administradores
  });
});

describe('cada parte de la web es válida contra SU BFF', () => {
  const sent: string[] = [];
  beforeAll(() => {
    vi.stubGlobal('fetch', async (_url: string | URL, init: RequestInit = {}) => {
      sent.push(String(init.body ?? '{}'));
      return new Response(JSON.stringify({ errors: [{ message: 'prueba', extensions: { status: 500, code: 'INTERNAL_ERROR' } }] }), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      });
    });
  });
  afterAll(() => vi.unstubAllGlobals());

  it.each([
    ['api/operations.ts', 'web'],
    ['api/admin.ts', 'admin'],
  ] as const)('★ cada documento de %s es válido contra bff-%s.graphql', async (path, bff) => {
    const module = (await import(/* @vite-ignore */ join(WEB, path))) as Record<string, unknown>;
    const functions = Object.values(module).filter((value) => typeof value === 'function') as ((...args: unknown[]) => Promise<unknown>)[];
    const before = sent.length;
    for (const fn of functions) await fn('token', 'x', 'x', {}).catch(() => undefined);
    const documents = sent.slice(before).map((body) => (JSON.parse(body) as { query: string }).query);
    expect(documents.length).toBe(functions.length);
    for (const query of documents) expect(validate(bffs[bff], parse(query)).map((error) => error.message), query).toEqual([]);
  });

  it('★ las funciones de api/operations.ts que usa el PANEL (pages/admin y sus componentes) también son válidas contra bff-admin.graphql', async () => {
    const module = (await import(/* @vite-ignore */ join(WEB, 'api/operations.ts'))) as Record<string, unknown>;
    // Los nombres importados que no son funciones son tipos (`import { Booking }` sin la palabra `type`).
    const used = operationsUsedByAdminPages().filter((name) => typeof module[name] === 'function');
    expect(used).toContain('getFlightStatus'); // mostrador y operaciones
    for (const name of used) {
      const before = sent.length;
      await (module[name] as (...args: unknown[]) => Promise<unknown>)('token', 'x', 'x', {}).catch(() => undefined);
      for (const body of sent.slice(before)) {
        const query = (JSON.parse(body) as { query: string }).query;
        expect(validate(bffs.admin, parse(query)).map((error) => error.message), `${name}:\n${query}`).toEqual([]);
      }
    }
  });
});

/**
 * Funciones de `api/operations.ts` importadas por las páginas del panel (`pages/admin`) o por los componentes que ellas usan
 * (cierre de los imports relativos). No se recorre `auth/`: el inicio de sesión es común a los dos BFF (`login` está en ambos).
 */
function operationsUsedByAdminPages(): string[] {
  const resolveImport = (from: string, spec: string): string | undefined => {
    const base = join(dirname(from), spec);
    return ['.ts', '.tsx', '/index.ts', '/index.tsx'].map((ext) => base + ext).find((file) => existsSync(file));
  };
  const pending = readdirSync(join(WEB, 'pages', 'admin'), { recursive: true })
    .map((name) => join(WEB, 'pages', 'admin', String(name)))
    .filter((file) => /\.tsx?$/.test(file) && !/\.test\.tsx?$/.test(file));
  const seen = new Set<string>();
  const used = new Set<string>();
  while (pending.length) {
    const file = pending.pop()!;
    if (seen.has(file) || file.includes(`${sep}auth${sep}`)) continue;
    seen.add(file);
    const source = readFileSync(file, 'utf8');
    for (const [, names, spec] of source.matchAll(/import\s+\{([^}]+)\}\s+from\s+'(\.[^']+)'/g)) {
      const target = resolveImport(file, spec);
      if (!target) continue;
      if (target.endsWith(join('api', 'operations.ts'))) {
        for (const name of names.split(',').map((n) => n.trim()).filter((n) => n && !n.startsWith('type '))) used.add(name.split(' as ')[0]);
      } else pending.push(target);
    }
  }
  return [...used].sort();
}
