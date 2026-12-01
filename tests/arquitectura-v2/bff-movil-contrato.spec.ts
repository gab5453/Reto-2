import { readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { load } from 'js-yaml';

/**
 * Contrato del BFF Móvil (PLAN/PLAN_RETO3_BFF.md, fase BFF-0; BFF-D2 = REST). Verifica las reglas de diseño que el contrato
 * promete: escrituras con `Idempotency-Key` obligatoria, todo protegido salvo sesión/registro/aeropuertos, errores en
 * ProblemDetails del contrato v2, nada de administración y todas las referencias a otros contratos válidas.
 */
type Json = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any
const CONTRACT = join(resolve(dirname(fileURLToPath(import.meta.url)), '../..'), 'contract');
const read = (file: string) => load(readFileSync(join(CONTRACT, file), 'utf8')) as Json;
const movil = read('bff-movil.openapi.yaml');
const METHODS = ['get', 'post', 'put', 'patch', 'delete'] as const;

const operations = Object.entries(movil['paths'] as Json).flatMap(([path, item]) =>
  METHODS.filter((method) => item[method]).map((method) => ({ path, method, op: item[method] as Json })),
);

/** Resuelve un `$ref` local (`#/…`) del contrato móvil. */
const local = (ref: string): Json => ref.slice(2).split('/').reduce((node: Json, key) => node?.[key], movil);
const paramNames = (op: Json) => (op['parameters'] as Json[]).map((p) => (p['$ref'] ? local(p['$ref'] as string) : p)['name'] as string);

describe('contrato del BFF Móvil (bff-movil.openapi.yaml)', () => {
  it('★ tiene las 14 operaciones previstas en el plan (11 de BFF-0 + asientos y perfil de la 1.1.0)', () => {
    expect(operations.map(({ op }) => op['operationId']).sort()).toEqual(
      ['buscarVuelos', 'cancelarReserva', 'cotizarCancelacion', 'crearReserva', 'guardarPerfil', 'hacerCheckIn', 'iniciarSesion', 'listarAeropuertos', 'listarMisReservas', 'obtenerAsientos', 'obtenerPerfil', 'obtenerVoucher', 'registrarse', 'retenerOferta'],
    );
  });

  it('★ toda escritura que crea, cobra o cambia una reserva exige Idempotency-Key', () => {
    const writes = operations.filter(({ method, path }) => method === 'post' && !['/sesion', '/registro', '/vuelos/buscar'].includes(path));
    expect(writes.map(({ path }) => path).sort()).toEqual(['/holds', '/reservas', '/reservas/{bookingId}/cancelar', '/reservas/{bookingId}/check-in']);
    for (const { path, op } of writes) expect(paramNames(op), path).toContain('Idempotency-Key');
    expect((movil['components'] as Json)['parameters']['IdempotencyKey']['required']).toBe(true);
  });

  it('★ solo sesión, registro y aeropuertos son públicos; el resto exige el token de usuario', () => {
    expect(movil['security']).toEqual([{ UserJwt: [] }]);
    const publicPaths = operations.filter(({ op }) => Array.isArray(op['security']) && (op['security'] as unknown[]).length === 0).map(({ path }) => path);
    expect(publicPaths.sort()).toEqual(['/aeropuertos', '/registro', '/sesion']);
  });

  it('★ cada operación declara errores y todos son el ProblemDetails del contrato v2', () => {
    const problem = local('#/components/responses/Problem');
    expect(problem['content']['application/problem+json']['schema']['$ref']).toBe('./vuelos-openapi-v2.yaml#/components/schemas/ProblemDetails');
    for (const { path, op } of operations) {
      const errors = Object.entries(op['responses'] as Json).filter(([status]) => Number(status) >= 400);
      expect(errors.length, path).toBeGreaterThan(0);
      for (const [status, response] of errors) expect((response as Json)['$ref'], `${path} ${status}`).toBe('#/components/responses/Problem');
    }
  });

  it('★ no expone administración ni datos de tarjeta', () => {
    const text = readFileSync(join(CONTRACT, 'bff-movil.openapi.yaml'), 'utf8');
    expect(operations.filter(({ path }) => /admin/i.test(path))).toEqual([]);
    // El pago llega solo como referencia de la Payment API: ningún campo de tarjeta en los schemas.
    const props = JSON.stringify((movil['components'] as Json)['schemas']);
    expect(props).not.toMatch(/"(cardNumber|number|cvv|cvc|expMonth|expYear|pan)"/i);
    expect(text).toContain('paymentReference');
  });

  it('★ todas las referencias a otros contratos apuntan a un schema que existe', () => {
    const refs = [...readFileSync(join(CONTRACT, 'bff-movil.openapi.yaml'), 'utf8').matchAll(/\$ref: '(\.\/[^#']+)#([^']+)'/g)];
    expect(refs.length).toBeGreaterThan(0);
    for (const [, file, pointer] of refs) {
      const target = pointer.slice(1).split('/').reduce((node: Json, key) => node?.[key], read(file));
      expect(target, `${file}#${pointer}`).toBeDefined();
    }
  });
});
