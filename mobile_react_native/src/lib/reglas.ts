import type { Dinero, MapaAsientos, PasajeroReserva, Pasajeros, Perfil, Voucher } from '../types';

/**
 * Reglas que la app REFLEJA para no ofrecer un botón que va a fallar (guía RDA3 §6). La última palabra la tiene siempre el
 * backend: si rechaza, la pantalla muestra su mensaje. Funciones puras (se prueban sin teléfono).
 */

const CERRADAS = new Set(['CANCELLED', 'CANCELLATION_PENDING', 'FAILED']);
const HORA_MS = 3_600_000;

/**
 * §6.A — Nuestra política NO es de 24 h (lo confirma el backend: Post-sale cotiza hasta la salida y el reembolso depende de la
 * tarifa). Se ofrece cancelar si la reserva sigue activa y el vuelo todavía no sale; la app muestra la cotización antes.
 */
export function puedeCancelar(estado: string, salida: string | null, ahora = Date.now()): boolean {
  if (CERRADAS.has(estado) || !salida) return false;
  const t = Date.parse(salida);
  return Number.isFinite(t) && t > ahora;
}

/** El check-in abre 48 h antes de la salida y cierra a la salida; requiere la reserva confirmada (boletos emitidos). */
export function puedeHacerCheckIn(estado: string, salida: string | null, ahora = Date.now()): boolean {
  if (estado !== 'CONFIRMED' || !salida) return false;
  const t = Date.parse(salida);
  return Number.isFinite(t) && t > ahora && t - ahora <= 48 * HORA_MS;
}

export interface Badge {
  texto: string;
  color: string;
}

/** §7 Vuelos — badge del estado del vuelo. Un estado desconocido se muestra tal cual. */
export function badgeVuelo(estado: string, demoraMinutos = 0): Badge {
  switch (estado) {
    case 'SCHEDULED':
    case 'ON_TIME':
      return { texto: 'A tiempo', color: '#2e7d32' };
    case 'DELAYED':
      return { texto: demoraMinutos > 0 ? `Demorado ${demoraMinutos} min` : 'Demorado', color: '#b26a00' };
    case 'BOARDING':
      return { texto: 'Abordando', color: '#1565c0' };
    case 'DEPARTED':
    case 'IN_FLIGHT':
      return { texto: 'En vuelo', color: '#1565c0' };
    case 'ARRIVED':
      return { texto: 'Llegó', color: '#546e7a' };
    case 'CANCELLED':
      return { texto: 'Cancelado', color: '#c62828' };
    case 'DIVERTED':
      return { texto: 'Desviado', color: '#c62828' };
    default:
      return { texto: estado || 'Sin estado', color: '#546e7a' };
  }
}

const ESTADOS_RESERVA: Record<string, string> = {
  PENDING: 'Pendiente',
  PENDING_PAYMENT: 'Esperando el pago',
  TICKET_ISSUING: 'Emitiendo boletos',
  CONFIRMED: 'Confirmada',
  FAILED: 'Fallida',
  CHANGE_PENDING: 'Cambio en curso',
  CANCELLATION_PENDING: 'Cancelación en curso',
  CANCELLED: 'Cancelada',
};
export const textoEstadoReserva = (estado: string) => ESTADOS_RESERVA[estado] ?? estado;

/** §6.B — el QR lleva el identificador REAL: el código BCBP del pase si ya hizo check-in; si no, el PNR de la reserva. */
export const valorQr = (voucher: Pick<Voucher, 'pnr' | 'pases'>, indicePase = 0): string => voucher.pases[indicePase]?.codigo || `BOOKING-RESERVA:${voucher.pnr}`;

// --------------------------------------------------------------------------------------------------------------- pasajeros

export const MAX_CON_ASIENTO = 9;
export const conAsiento = (p: Pasajeros) => p.adultos + p.jovenes + p.ninos;

/** §7 Vuelos — al menos 1 adulto, infantes ≤ adultos y como máximo 9 con asiento. `null` si está bien. */
export function errorPasajeros(p: Pasajeros): string | null {
  if (p.adultos < 1) return 'Debe viajar al menos un adulto.';
  if (p.infantes > p.adultos) return 'Cada infante viaja en el regazo de un adulto: no puede haber más infantes que adultos.';
  if (conAsiento(p) > MAX_CON_ASIENTO) return `Como máximo ${MAX_CON_ASIENTO} pasajeros con asiento.`;
  return null;
}

/** Los pasajeros a completar, en el orden del contrato: PAX-1… Cada infante queda asociado a un adulto distinto. */
export function pasajerosVacios(p: Pasajeros): PasajeroReserva[] {
  const tipos: PasajeroReserva['passengerType'][] = [
    ...Array<PasajeroReserva['passengerType']>(p.adultos).fill('ADULT'),
    ...Array<PasajeroReserva['passengerType']>(p.jovenes).fill('YOUTH'),
    ...Array<PasajeroReserva['passengerType']>(p.ninos).fill('CHILD'),
    ...Array<PasajeroReserva['passengerType']>(p.infantes).fill('INFANT'),
  ];
  let infante = 0;
  return tipos.map((passengerType, i) => ({
    passengerId: `PAX-${i + 1}`,
    passengerType,
    ...(passengerType === 'INFANT' ? { associatedAdultId: `PAX-${++infante}` } : {}),
    firstName: '',
    lastName: '',
    documentType: 'NATIONAL_ID',
    documentNumber: '',
    nationality: 'EC',
    birthDate: '',
    gender: 'F',
    contact: { email: '', phone: '' },
  }));
}

// ------------------------------------------------------------------------------------------- edades y documentos (backend)

/**
 * Rangos de edad de EcoAirlines, LOS MISMOS del backend (`ms-g-bookings/src/domain/rules.ts`, AGE_RANGES): adulto ≥ 15, joven
 * 12–14, niño 2–11 e infante < 2 durante todo el viaje. La edad se mide el día del primer vuelo; la del infante, también el día
 * del último. Nadie puede haber nacido después de hoy.
 */
export const RANGOS_EDAD: Record<PasajeroReserva['passengerType'], { min: number; max?: number; nombre: string }> = {
  ADULT: { min: 15, nombre: 'un adulto (15 años o más)' },
  YOUTH: { min: 12, max: 14, nombre: 'un joven (12 a 14 años)' },
  CHILD: { min: 2, max: 11, nombre: 'un niño (2 a 11 años)' },
  INFANT: { min: 0, max: 1, nombre: 'un infante (menor de 2 años)' },
};

/** Fechas del viaje (`AAAA-MM-DD`): la del primer vuelo y la del último. */
export interface FechasViaje {
  primero: string;
  ultimo: string;
}

/** Edad cumplida en `fecha` (misma cuenta que el backend). */
export function edadEn(nacimiento: string, fecha: string): number {
  const [ny, nm, nd] = nacimiento.split('-').map(Number) as [number, number, number];
  const [y, m, d] = fecha.split('-').map(Number) as [number, number, number];
  return y - ny - (m < nm || (m === nm && d < nd) ? 1 : 0);
}

/** `AAAA-MM-DD` menos `n` años (el 29 de febrero pasa al 28 en un año no bisiesto). */
export function restarAnios(iso: string, n: number): string {
  const [y, m, d] = iso.split('-').map(Number) as [number, number, number];
  const anio = y - n;
  const bisiesto = (anio % 4 === 0 && anio % 100 !== 0) || anio % 400 === 0;
  const dia = m === 2 && d === 29 && !bisiesto ? 28 : d;
  return `${anio}-${String(m).padStart(2, '0')}-${String(dia).padStart(2, '0')}`;
}

export function sumarDias(iso: string, n: number): string {
  const t = new Date(`${iso}T12:00:00Z`).getTime() + n * 86_400_000;
  return new Date(t).toISOString().slice(0, 10);
}

/** Fechas de nacimiento válidas para el tipo de pasajero en este viaje: es el rango que deja elegir el calendario. */
export function rangoNacimiento(tipo: PasajeroReserva['passengerType'], viaje: FechasViaje, hoy: string): { min: string; max: string } {
  const r = RANGOS_EDAD[tipo];
  const referenciaMin = tipo === 'INFANT' ? viaje.ultimo : viaje.primero;
  // Mayor edad permitida (max + 1 años sin cumplir) → nacido DESPUÉS de esa fecha; sin máximo (adulto), 120 años.
  const min = r.max === undefined ? restarAnios(viaje.primero, 120) : sumarDias(restarAnios(referenciaMin, r.max + 1), 1);
  const max = r.min === 0 ? viaje.primero : restarAnios(viaje.primero, r.min);
  return { min, max: max < hoy ? max : hoy };
}

export function errorNacimiento(tipo: PasajeroReserva['passengerType'], nacimiento: string, viaje: FechasViaje, hoy: string): string | null {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(nacimiento)) return 'Elige la fecha de nacimiento.';
  if (nacimiento > hoy) return 'La fecha de nacimiento no puede ser futura.';
  const { min, max } = rangoNacimiento(tipo, viaje, hoy);
  if (nacimiento < min || nacimiento > max) return `La edad no corresponde a ${RANGOS_EDAD[tipo].nombre} el día del vuelo (${edadEn(nacimiento, viaje.primero)} años).`;
  return null;
}

/** Cédula ecuatoriana (la misma validación del backend): 10 dígitos, provincia 01–24 o 30, tercer dígito < 6 y verificador módulo 10. */
export function cedulaValida(valor: string): boolean {
  if (!/^\d{10}$/.test(valor)) return false;
  const provincia = Number(valor.slice(0, 2));
  if (!((provincia >= 1 && provincia <= 24) || provincia === 30) || Number(valor[2]) >= 6) return false;
  const suma = valor
    .slice(0, 9)
    .split('')
    .map(Number)
    .reduce((s, n, i) => {
      const v = i % 2 === 0 ? n * 2 : n;
      return s + (v > 9 ? v - 9 : v);
    }, 0);
  return (10 - (suma % 10)) % 10 === Number(valor[9]);
}

export const normalizarDocumento = (doc: string) => doc.replace(/[\s.-]/g, '').toUpperCase();

/**
 * Lo que falta o está mal en un pasajero, ANTES de enviar (así no se gasta un viaje de red en un error que la app puede ver).
 * El backend vuelve a validar todo.
 */
export function faltantesPasajero(p: PasajeroReserva, viaje: FechasViaje, hoy: string): string[] {
  const faltan: string[] = [];
  if (!p.firstName.trim()) faltan.push('nombre');
  if (!p.lastName.trim()) faltan.push('apellido');
  const documento = normalizarDocumento(p.documentNumber);
  if (!documento) faltan.push('documento');
  else if (!/^[A-Z0-9]{5,20}$/.test(documento)) faltan.push('documento (5 a 20 letras o dígitos)');
  else if (p.documentType === 'NATIONAL_ID' && p.nationality === 'EC' && !cedulaValida(documento)) faltan.push('cédula (no es una cédula ecuatoriana válida)');
  if (p.documentType === 'PASSPORT' && p.documentExpiryDate && p.documentExpiryDate < viaje.ultimo) faltan.push('pasaporte (vence antes del último vuelo)');
  if (!/^[A-Z]{2}$/.test(p.nationality)) faltan.push('nacionalidad (2 letras, p. ej. EC)');
  const nacimiento = errorNacimiento(p.passengerType, p.birthDate, viaje, hoy);
  if (nacimiento) faltan.push(`fecha de nacimiento (${nacimiento})`);
  if (!/^\S+@\S+\.\S+$/.test(p.contact.email)) faltan.push('email');
  if (!/^\+?\d{7,15}$/.test(p.contact.phone.replace(/[\s-]/g, ''))) faltan.push('teléfono');
  return faltan;
}

/**
 * Perfil de viajero (opcional): lo que falta o está mal antes de guardar (las mismas reglas que valida MS.G.Customers; el
 * teléfono en formato internacional `+593…`, como exige su contrato).
 */
export function faltantesPerfil(p: Perfil, hoy: string): string[] {
  const faltan: string[] = [];
  if (!p.firstName.trim()) faltan.push('nombres');
  if (!p.lastName.trim()) faltan.push('apellidos');
  const documento = normalizarDocumento(p.documentNumber);
  if (!/^[A-Z0-9]{5,20}$/.test(documento)) faltan.push('documento (5 a 20 letras o dígitos)');
  else if (p.documentType === 'NATIONAL_ID' && p.nationality === 'EC' && !cedulaValida(documento)) faltan.push('cédula (no es una cédula ecuatoriana válida)');
  if (!/^[A-Z]{2}$/.test(p.nationality)) faltan.push('nacionalidad (2 letras, p. ej. EC)');
  if (!/^\d{4}-\d{2}-\d{2}$/.test(p.birthDate) || p.birthDate > hoy) faltan.push('fecha de nacimiento');
  if (!/^\S+@\S+\.\S+$/.test(p.contact.email)) faltan.push('email');
  if (!/^\+[1-9]\d{7,14}$/.test(p.contact.phone.replace(/[\s-]/g, ''))) faltan.push('teléfono (con código de país, p. ej. +593987654321)');
  return faltan;
}

/**
 * «Viajo yo» (opcional): copia el perfil al primer pasajero. Quien compra no siempre viaja: por eso la app no lo hace sola.
 * El contacto solo se completa si estaba vacío (es el contacto de la RESERVA, puede ser otro).
 */
export function pasajeroDesdePerfil(pasajero: PasajeroReserva, perfil: Perfil): PasajeroReserva {
  return {
    ...pasajero,
    firstName: perfil.firstName,
    lastName: perfil.lastName,
    documentType: perfil.documentType,
    documentNumber: perfil.documentNumber,
    nationality: perfil.nationality,
    ...(perfil.documentExpiryDate ? { documentExpiryDate: perfil.documentExpiryDate } : {}),
    birthDate: perfil.birthDate,
    gender: perfil.gender,
    contact: { email: pasajero.contact.email || perfil.contact.email, phone: pasajero.contact.phone || perfil.contact.phone },
  };
}

// ------------------------------------------------------------------------------------------------- asientos ya reservados

export interface AsientoPerdido {
  passengerId: string;
  asiento: string;
}

/**
 * Asientos elegidos (passengerId → asiento) que el mapa nuevo ya da por ocupados: otro cliente los reservó mientras este elegía.
 * Elegir no aparta el asiento (solo se valida al reservar, `SEAT_TAKEN`), por eso la app vuelve a mirar el mapa y los quita.
 * Un asiento que ya no aparece en el mapa también se pierde. Un mapa vacío (sin cabina o respuesta rara) no quita nada.
 */
export function asientosPerdidos(elegidos: Record<string, string>, mapa: MapaAsientos): AsientoPerdido[] {
  const disponibles = new Map<string, boolean>();
  for (const fila of mapa.filas) for (const a of fila.asientos) disponibles.set(a.numero, a.disponible);
  if (!disponibles.size) return [];
  return Object.entries(elegidos)
    .filter(([, asiento]) => disponibles.get(asiento) !== true)
    .map(([passengerId, asiento]) => ({ passengerId, asiento }));
}

/** Quita de la elección los asientos perdidos. */
export function sinPerdidos(elegidos: Record<string, string>, perdidos: AsientoPerdido[]): Record<string, string> {
  const fuera = new Set(perdidos.map((p) => p.passengerId));
  return Object.fromEntries(Object.entries(elegidos).filter(([passengerId]) => !fuera.has(passengerId)));
}

/** «El asiento 14C de María Torres ya fue reservado por otro cliente. Elige otro.» (en plural si son varios). */
export function mensajeAsientosPerdidos(perdidos: AsientoPerdido[], etiquetaDe: (passengerId: string) => string, vuelo?: string): string {
  const en = vuelo ? ` del vuelo ${vuelo}` : '';
  if (perdidos.length === 1) {
    const p = perdidos[0]!;
    return `El asiento ${p.asiento}${en} de ${etiquetaDe(p.passengerId)} ya fue reservado por otro cliente. Elige otro.`;
  }
  const lista = perdidos.map((p) => `${p.asiento} (${etiquetaDe(p.passengerId)})`);
  return `Los asientos ${lista.slice(0, -1).join(', ')} y ${lista.at(-1)}${en} ya fueron reservados por otros clientes. Elige otros.`;
}

// --------------------------------------------------------------------------------------------------------------- formatos

export const formatoDinero = (d: Dinero | null): string =>
  d ? `${d.moneda === 'USD' ? 'US$' : d.moneda} ${d.total.toFixed(2)}` : 'Precio no disponible';

/** Hora LOCAL del aeropuerto tal como viene en el RFC 3339 (`…T06:00:00-05:00` → `06:00`), sin convertir a la zona del teléfono. */
export const formatoHora = (iso: string | null): string => (iso && /T\d{2}:\d{2}/.test(iso) ? iso.slice(11, 16) : '--:--');

const MESES = ['ene', 'feb', 'mar', 'abr', 'may', 'jun', 'jul', 'ago', 'sep', 'oct', 'nov', 'dic'];
/** `2026-12-09…` → `9 dic`. */
export function formatoFecha(iso: string | null): string {
  const m = iso ? /^(\d{4})-(\d{2})-(\d{2})/.exec(iso) : null;
  return m ? `${Number(m[3])} ${MESES[Number(m[2]) - 1] ?? ''}` : 'Fecha no disponible';
}

/** `2027-01-09` → `9 ene 2027`. */
export function formatoFechaLarga(iso: string): string {
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(iso);
  return m ? `${Number(m[3])} ${MESES[Number(m[2]) - 1] ?? ''} ${m[1]}` : iso;
}

export const formatoDuracion = (minutos: number | null): string =>
  minutos === null ? '' : `${Math.floor(minutos / 60)} h ${String(minutos % 60).padStart(2, '0')} min`;

/** Fecha de un `Date` como `AAAA-MM-DD` en la hora del teléfono (para las búsquedas). */
export const aFechaIso = (d: Date) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;

/** Segundos que faltan para `iso` (cuenta regresiva del hold). */
export const segundosHasta = (iso: string | null, ahora = Date.now()) => (iso ? Math.max(0, Math.round((Date.parse(iso) - ahora) / 1000)) : 0);
