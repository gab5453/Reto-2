import axios, { isAxiosError } from 'axios';
import * as Crypto from 'expo-crypto';
import { huellaActual, sesionActual } from '../auth/sesion';
import { API_URL, TIMEOUT_LECTURA } from '../config';

/**
 * Cliente HTTP del BFF Móvil (guía RDA3 §5): cabeceras, plazos y errores RFC 7807 en un solo lugar.
 * - `X-Correlation-Id` nuevo por petición (trazabilidad de punta a punta en Grafana).
 * - `Authorization: Bearer` con el token de la sesión, si hay.
 * - `X-Device-Fingerprint`: el UUID de esta instalación (el BFF limita las búsquedas por dispositivo).
 * La `Idempotency-Key` NO se pone aquí: la pasa quien llama, una por intento, para reutilizarla en los reintentos (§5.1).
 */
export const apiClient = axios.create({
  baseURL: API_URL,
  timeout: TIMEOUT_LECTURA,
  headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
});

apiClient.interceptors.request.use((config) => {
  config.headers.set('X-Correlation-Id', Crypto.randomUUID());
  const sesion = sesionActual();
  if (sesion) config.headers.set('Authorization', `Bearer ${sesion.token}`);
  const huella = huellaActual();
  if (huella) config.headers.set('X-Device-Fingerprint', huella);
  return config;
});

/** Al recibir un 401 (token vencido o inválido) la app vuelve al ingreso: lo registra el contexto de sesión. */
let alPerderSesion: (() => void) | null = null;
export const avisarAlPerderSesion = (fn: (() => void) | null) => {
  alPerderSesion = fn;
};

apiClient.interceptors.response.use(undefined, (error: unknown) => {
  if (isAxiosError(error) && error.response?.status === 401 && error.config?.headers?.has('Authorization')) alPerderSesion?.();
  return Promise.reject(error);
});

interface Problema {
  title?: string;
  detail?: string;
  code?: string;
  message?: string;
  invalidParams?: { name?: string; reason?: string }[];
}

/** El ProblemDetails de la respuesta, si lo hay. */
export function problemaDe(e: unknown): Problema | undefined {
  if (!isAxiosError(e)) return undefined;
  const data: unknown = e.response?.data;
  return data && typeof data === 'object' ? (data as Problema) : undefined;
}

/** `code` estable del error (la app decide por él, nunca por el número HTTP). */
export const codigoDeError = (e: unknown): string | undefined => problemaDe(e)?.code;

/**
 * ¿El servidor RECHAZÓ la operación (4xx: no se hizo)? Entonces el próximo intento es una intención nueva y lleva otra
 * `Idempotency-Key`: el ESB guarda también las respuestas 4xx y, con la misma clave, repetiría el mismo error 24 h (o
 * respondería IDEMPOTENCY_KEY_REUSED si el cuerpo cambió). NO es rechazo, y se conserva la clave: sin respuesta (red o plazo),
 * un 5xx, un 429 (límite: no llegó a ejecutarse) o el 409 con `Retry-After` de una petición con esa clave que sigue en curso.
 */
export function operacionRechazada(e: unknown): boolean {
  if (!isAxiosError(e) || !e.response) return false;
  const { status, headers } = e.response;
  if (status < 400 || status >= 500 || status === 429) return false;
  const enCurso = status === 409 && problemaDe(e)?.code === 'IDEMPOTENCY_KEY_REUSED' && headers?.['retry-after'] !== undefined;
  return !enCurso;
}

/**
 * Código de soporte de un error (guía de vuelos: «muestren el X-Correlation-Id como código de soporte»): con él se encuentra
 * la petición en el panel de monitoreo (Telemetría y Grafana). Es el `correlation_id` del ProblemDetails, la cabecera de la
 * respuesta o, si no hubo respuesta (sin red), el que envió la app.
 */
export function codigoSoporte(e: unknown): string | undefined {
  if (!isAxiosError(e)) return undefined;
  const p = problemaDe(e) as (Problema & { correlation_id?: string }) | undefined;
  const deRespuesta = e.response?.headers?.['x-correlation-id'];
  const enviado = e.config?.headers?.get?.('X-Correlation-Id');
  const valor = p?.correlation_id ?? (typeof deRespuesta === 'string' ? deRespuesta : undefined) ?? (typeof enviado === 'string' ? enviado : undefined);
  return valor || undefined;
}

/** Mensaje legible: `detail` del ProblemDetails (o su `title`), plazo vencido o sin conexión, con el código de soporte. */
export function mensajeDeError(e: unknown): string {
  const codigo = codigoSoporte(e);
  const conCodigo = (texto: string) => (codigo ? `${texto}\nCódigo de soporte: ${codigo}` : texto);
  if (isAxiosError(e)) {
    if (e.code === 'ECONNABORTED' || e.code === 'ETIMEDOUT') return conCodigo('El servidor tardó demasiado en responder.');
    const p = problemaDe(e);
    if (p) {
      const campo = p.invalidParams?.[0];
      const base = p.detail ?? p.title ?? p.message ?? `Error del servidor (HTTP ${e.response?.status ?? '?'}).`;
      return conCodigo(campo?.name && campo.reason ? `${base} (${campo.name}: ${campo.reason})` : base);
    }
    if (e.response) return conCodigo(`Error del servidor (HTTP ${e.response.status}).`);
    return conCodigo('No se pudo conectar con el servidor. Revisa tu conexión.');
  }
  return 'No se pudo conectar con el servidor. Revisa tu conexión.';
}
