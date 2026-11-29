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

/** Mensaje legible: `detail` del ProblemDetails (o su `title`), plazo vencido o sin conexión. */
export function mensajeDeError(e: unknown): string {
  if (isAxiosError(e)) {
    if (e.code === 'ECONNABORTED' || e.code === 'ETIMEDOUT') return 'El servidor tardó demasiado en responder.';
    const p = problemaDe(e);
    if (p) {
      const campo = p.invalidParams?.[0];
      const base = p.detail ?? p.title ?? p.message ?? `Error del servidor (HTTP ${e.response?.status ?? '?'}).`;
      return campo?.name && campo.reason ? `${base} (${campo.name}: ${campo.reason})` : base;
    }
    if (e.response) return `Error del servidor (HTTP ${e.response.status}).`;
  }
  return 'No se pudo conectar con el servidor. Revisa tu conexión.';
}
