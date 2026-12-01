import { TIMEOUT_ESCRITURA } from '../config';
import {
  type Aeropuerto,
  type Cancelacion,
  type Cotizacion,
  type Hold,
  type MapaAsientos,
  type MisReservas,
  normalizarAeropuertos,
  normalizarCancelacion,
  normalizarCotizacion,
  normalizarHold,
  normalizarMapaAsientos,
  normalizarMisReservas,
  normalizarOfertas,
  normalizarPerfil,
  normalizarReservaCreada,
  normalizarSesion,
  normalizarVoucher,
  type Oferta,
  type PasajeroReserva,
  type Pasajeros,
  type Perfil,
  type ReservaCreada,
  type Sesion,
  type Voucher,
} from '../types';
import { apiClient, codigoDeError } from './client';

/**
 * Las 11 operaciones del BFF Móvil (tabla §2.1 de `PLAN/PLAN_RETO3_APP.md`): una función por ruta REAL. Todas lanzan el error
 * y la PANTALLA decide qué mostrar (nunca un dato inventado).
 */
const escritura = (idempotencyKey: string) => ({ timeout: TIMEOUT_ESCRITURA, headers: { 'Idempotency-Key': idempotencyKey } });

function sesionDe(data: unknown): Sesion {
  const sesion = normalizarSesion(data);
  if (!sesion) throw new Error('El servidor no devolvió una sesión.');
  return sesion;
}

// ------------------------------------------------------------------------------------------------------------- sesión
export const iniciarSesion = async (email: string, password: string) => sesionDe((await apiClient.post('/sesion', { email, password })).data);
export const registrarse = async (fullName: string, email: string, password: string) => sesionDe((await apiClient.post('/registro', { fullName, email, password })).data);

// ------------------------------------------------------------------------------------------------------------ catálogo
export const listarAeropuertos = async (): Promise<Aeropuerto[]> => normalizarAeropuertos((await apiClient.get('/aeropuertos')).data);

export interface Busqueda {
  origen: string;
  destino: string;
  fechaIda: string;
  fechaRegreso?: string;
  pasajeros: Pasajeros;
}
export const buscarVuelos = async (busqueda: Busqueda): Promise<Oferta[]> => normalizarOfertas((await apiClient.post('/vuelos/buscar', busqueda)).data);

// ------------------------------------------------------------------------------------------------------------- reserva
export interface Seleccion {
  itineraryId: string;
  cabina: string;
  marca: string;
}
export const retenerOferta = async (offerId: string, selecciones: Seleccion[], pasajeros: Pasajeros, idempotencyKey: string): Promise<Hold> =>
  normalizarHold((await apiClient.post('/holds', { offerId, selecciones, pasajeros }, escritura(idempotencyKey))).data);

/** UNA reserva atómica (sin carrito): `201` confirmada o `202` en curso. */
export async function crearReserva(holdId: string, pasajeros: PasajeroReserva[], paymentReference: string, idempotencyKey: string): Promise<ReservaCreada & { enCurso: boolean }> {
  const response = await apiClient.post('/reservas', { holdId, pasajeros, paymentReference }, escritura(idempotencyKey));
  return { ...normalizarReservaCreada(response.data), enCurso: response.status === 202 };
}

// ------------------------------------------------------------------------------------------------------- mis reservas
export const listarMisReservas = async (cursor?: string): Promise<MisReservas> =>
  normalizarMisReservas((await apiClient.get('/mis-reservas', { params: { limite: 10, ...(cursor ? { cursor } : {}) } })).data);

export const obtenerVoucher = async (bookingId: string): Promise<Voucher> => normalizarVoucher((await apiClient.get(`/reservas/${encodeURIComponent(bookingId)}/voucher`)).data);

export const hacerCheckIn = async (bookingId: string, idempotencyKey: string): Promise<Voucher> =>
  normalizarVoucher((await apiClient.post(`/reservas/${encodeURIComponent(bookingId)}/check-in`, undefined, escritura(idempotencyKey))).data);

export const cotizarCancelacion = async (bookingId: string): Promise<Cotizacion> =>
  normalizarCotizacion((await apiClient.get(`/reservas/${encodeURIComponent(bookingId)}/cotizacion-cancelacion`)).data);

export const cancelarReserva = async (bookingId: string, quoteId: string, motivo: string | undefined, idempotencyKey: string): Promise<Cancelacion> =>
  normalizarCancelacion((await apiClient.post(`/reservas/${encodeURIComponent(bookingId)}/cancelar`, { quoteId, ...(motivo ? { motivo } : {}) }, escritura(idempotencyKey))).data);

// --------------------------------------------------------------------------------------- asientos y perfil (BFF 1.1.0)

/** Mapa de asientos de un tramo, solo de la cabina de la tarifa elegida (el backend no acepta un asiento de otra cabina). */
export const obtenerAsientos = async (offerId: string, segmentId: string, cabina: string): Promise<MapaAsientos> =>
  normalizarMapaAsientos((await apiClient.get(`/ofertas/${encodeURIComponent(offerId)}/asientos`, { params: { segmentId, cabina } })).data);

/** Perfil de viajero, o `null` si el cliente todavía no lo guardó (404: no es un error). */
export async function obtenerPerfil(): Promise<Perfil | null> {
  try {
    return normalizarPerfil((await apiClient.get('/perfil')).data);
  } catch (e) {
    if (codigoDeError(e) === 'NOT_FOUND') return null;
    throw e;
  }
}

/** Guarda el perfil (crear o reemplazar). El BFF conserva la asistencia médica que el cliente haya guardado en la web. */
export const guardarPerfil = async (perfil: Perfil): Promise<Perfil | null> => normalizarPerfil((await apiClient.put('/perfil', perfil)).data);
