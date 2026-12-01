import { AxiosError, AxiosHeaders, type InternalAxiosRequestConfig } from 'axios';
import { describe, expect, it, vi } from 'vitest';

let n = 0;
vi.mock('expo-crypto', () => ({ randomUUID: () => `uuid-${++n}` }));
vi.mock('expo-secure-store', () => ({ getItemAsync: async () => null, setItemAsync: async () => undefined, deleteItemAsync: async () => undefined }));

const { intentoPara } = await import('./pagos');
const { codigoSoporte, mensajeDeError, operacionRechazada } = await import('./client');

describe('¿rechazada? (decide si el próximo intento lleva otra Idempotency-Key)', () => {
  const conf = { headers: new AxiosHeaders() } as InternalAxiosRequestConfig;
  const error = (status: number, code?: string, headers: Record<string, string> = {}) =>
    new AxiosError('x', 'ERR', conf, {}, { status, statusText: '', headers, config: conf, data: code ? { code, title: 't' } : {} });

  it('un 4xx de negocio es rechazo: la operación no se hizo (p. ej. SEAT_TAKEN, QUOTE_EXPIRED, cédula inválida)', () => {
    expect(operacionRechazada(error(409, 'SEAT_TAKEN'))).toBe(true);
    expect(operacionRechazada(error(410, 'QUOTE_EXPIRED'))).toBe(true);
    expect(operacionRechazada(error(400, 'VALIDATION_FAILED'))).toBe(true);
  });

  it('no es rechazo (se conserva la clave): sin red, 5xx, 429 y la misma clave todavía en curso (409 con Retry-After)', () => {
    expect(operacionRechazada(new AxiosError('Network Error', 'ERR_NETWORK', conf))).toBe(false);
    expect(operacionRechazada(error(503, 'PROVIDER_UNAVAILABLE'))).toBe(false);
    expect(operacionRechazada(error(429, 'RATE_LIMIT_EXCEEDED'))).toBe(false);
    expect(operacionRechazada(error(409, 'IDEMPOTENCY_KEY_REUSED', { 'retry-after': '1' }))).toBe(false);
  });
});

describe('intento de pago (guía de vuelos: una sola clave por compra)', () => {
  const tarjeta = { titular: 'ANA PAZ', numero: '4242424242424242', mes: 12, anio: 2030, cvv: '123' };
  const monto = { moneda: 'USD', total: 79.85 };

  it('la misma tarjeta y el mismo monto reutilizan el intento: un reintento repite la misma autorización', () => {
    const primero = intentoPara(null, tarjeta, monto);
    primero.token = 'tok_1';
    expect(intentoPara(primero, { ...tarjeta }, monto)).toBe(primero);
  });

  it('si cambia la tarjeta o el monto, es otro intento (otra clave y sin token)', () => {
    const primero = intentoPara(null, tarjeta, monto);
    const otraTarjeta = intentoPara(primero, { ...tarjeta, numero: '4000000000000002' }, monto);
    expect(otraTarjeta.clave).not.toBe(primero.clave);
    expect(otraTarjeta.token).toBeNull();
    expect(intentoPara(primero, tarjeta, { ...monto, total: 80 }).clave).not.toBe(primero.clave);
  });
});

describe('código de soporte en los errores (guía de vuelos)', () => {
  const config = (correlation: string) => ({ headers: new AxiosHeaders({ 'X-Correlation-Id': correlation }) }) as InternalAxiosRequestConfig;

  it('con respuesta: el correlation_id del ProblemDetails', () => {
    const e = new AxiosError('x', 'ERR_BAD_REQUEST', config('corr-enviado'), {}, {
      status: 409,
      statusText: 'Conflict',
      headers: {},
      config: config('corr-enviado'),
      data: { title: 'Ya no se puede cancelar.', detail: 'El vuelo ya salió.', code: 'CUTOFF_PASSED', correlation_id: 'corr-servidor' },
    });
    expect(codigoSoporte(e)).toBe('corr-servidor');
    expect(mensajeDeError(e)).toBe('El vuelo ya salió.\nCódigo de soporte: corr-servidor');
  });

  it('sin red: el X-Correlation-Id que envió la app (para buscarlo si llegó a algún servicio)', () => {
    const e = new AxiosError('Network Error', 'ERR_NETWORK', config('corr-enviado'));
    expect(mensajeDeError(e)).toBe('No se pudo conectar con el servidor. Revisa tu conexión.\nCódigo de soporte: corr-enviado');
  });
});
