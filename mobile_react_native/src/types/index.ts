/**
 * Tipos del BFF Móvil (`contract/bff-movil.openapi.yaml`) y normalizadores tolerantes (guía RDA3 §4.1). TypeScript no valida lo
 * que llega del servidor: todo pasa por estos helpers en la frontera de la API. Nunca lanzan y nunca inventan valores: lo que
 * falta queda `null` y la pantalla dice «no disponible».
 */
export type Json = Record<string, unknown>;

export type Cabina = 'ECONOMY' | 'PREMIUM_ECONOMY' | 'BUSINESS' | 'FIRST';
export type EstadoReserva = 'PENDING' | 'PENDING_PAYMENT' | 'TICKET_ISSUING' | 'CONFIRMED' | 'FAILED' | 'CHANGE_PENDING' | 'CANCELLATION_PENDING' | 'CANCELLED';
export type EstadoVuelo = 'SCHEDULED' | 'BOARDING' | 'DEPARTED' | 'DELAYED' | 'ARRIVED' | 'CANCELLED' | 'DIVERTED';

export interface Dinero {
  moneda: string;
  /** Importe como número (para mostrar); el BFF lo manda como texto decimal. */
  total: number;
}

export interface Usuario {
  nombre: string;
  email: string;
}

export interface Sesion {
  token: string;
  /** Segundos de validez desde ahora. */
  expiraEn: number;
  usuario: Usuario;
}

export interface Aeropuerto {
  codigo: string;
  ciudad: string;
  pais: string;
}

export interface Pasajeros {
  adultos: number;
  jovenes: number;
  ninos: number;
  infantes: number;
}

export interface Extremo {
  aeropuerto: string;
  /** RFC 3339 con el desfase del aeropuerto, o `null` si no llegó. */
  hora: string | null;
}

export interface Tarifa {
  cabina: Cabina | string;
  marca: string;
  total: Dinero | null;
  cupos: number;
}

export interface Itinerario {
  itineraryId: string;
  salida: Extremo;
  llegada: Extremo;
  escalas: number;
  duracionMinutos: number | null;
  vuelos: string[];
  /** 1.1.0: cada vuelo con su `segmentId` (mapa de asientos y `assignedSeats`). Vacío con un BFF anterior. */
  tramos: { segmentId: string; vuelo: string }[];
  /** Solo cabinas con cupos (el BFF ya las filtra; aquí se vuelve a filtrar). */
  tarifas: Tarifa[];
}

export interface Oferta {
  offerId: string;
  total: Dinero | null;
  itinerarios: Itinerario[];
}

export interface Hold {
  holdId: string;
  expiraEn: string | null;
  total: Dinero | null;
}

export interface ReservaCreada {
  bookingId: string;
  pnr: string;
  estado: EstadoReserva | string;
  total: Dinero | null;
}

export interface EstadoDelVuelo {
  numero: string;
  estado: EstadoVuelo | string;
  demoraMinutos: number;
}

export interface ReservaResumen {
  bookingId: string;
  pnr: string;
  estado: EstadoReserva | string;
  origen: string;
  destino: string;
  salida: string | null;
  total: Dinero | null;
  vuelo: EstadoDelVuelo | null;
}

export interface MisReservas {
  reservas: ReservaResumen[];
  siguienteCursor: string | null;
}

export interface Tramo {
  segmentId: string;
  vuelo: string;
  salida: Extremo;
  llegada: Extremo;
}

export interface Pase {
  passengerId: string;
  segmentId: string;
  asiento: string;
  puerta: string | null;
  grupo: string | null;
  /** Código BCBP: el contenido real del QR. */
  codigo: string;
  tipoCodigo: string;
}

export interface Voucher {
  bookingId: string;
  pnr: string;
  estado: EstadoReserva | string;
  tramos: Tramo[];
  pasajeros: { passengerId: string; nombre: string }[];
  /** 1.1.0: el boleto electrónico de cada pasajero (`numero` null mientras se emite). */
  boletos: { passengerId: string; numero: string | null; estado: string }[];
  pases: Pase[];
}

export interface Cotizacion {
  quoteId: string;
  reembolsable: boolean;
  reembolso: Dinero | null;
  penalidad: Dinero | null;
  expiraEn: string | null;
}

export interface Cancelacion {
  bookingId: string;
  pnr: string;
  estado: string;
  reembolso: Dinero | null;
}

/** Pasajero tal como lo exige el contrato v2 (`PassengerItem`): se envía, no se normaliza. */
export interface PasajeroReserva {
  passengerId: string;
  passengerType: 'ADULT' | 'YOUTH' | 'CHILD' | 'INFANT';
  associatedAdultId?: string;
  firstName: string;
  lastName: string;
  documentType: 'NATIONAL_ID' | 'PASSPORT';
  documentNumber: string;
  nationality: string;
  documentExpiryDate?: string;
  birthDate: string;
  gender: 'M' | 'F' | 'X';
  contact: { email: string; phone: string };
}

// ------------------------------------------------------------------------------------------------------------- helpers

export const esObjeto = (v: unknown): v is Json => typeof v === 'object' && v !== null && !Array.isArray(v);

/** Primer valor no vacío entre `keys`, como texto. Ignora objetos y arrays. */
export function primerTexto(raw: Json, keys: string[]): string | null {
  for (const k of keys) {
    const v = raw[k];
    if (v === null || v === undefined || typeof v === 'object') continue;
    const s = String(v).trim();
    if (s) return s;
  }
  return null;
}

/** Número desde 45, "45.00", "$1,250.50" o {total|amount|value}. `null` si no se puede. */
export function aNumero(v: unknown): number | null {
  if (typeof v === 'number') return Number.isFinite(v) ? v : null;
  if (typeof v === 'string') {
    const n = parseFloat(v.replace(/[^0-9.-]/g, ''));
    return Number.isFinite(n) ? n : null;
  }
  if (esObjeto(v)) {
    for (const k of ['total', 'amount', 'value', 'precio', 'price']) {
      const n = aNumero(v[k]);
      if (n !== null) return n;
    }
  }
  return null;
}

/** Array de objetos desde `[...]`, `{data: [...]}`, `{items: [...]}`, `{results: [...]}` u otra clave dada. */
export function extraerLista(data: unknown, clave?: string): Json[] {
  const lista = esObjeto(data) ? ((clave ? data[clave] : undefined) ?? data['data'] ?? data['items'] ?? data['results'] ?? data['content']) : data;
  return Array.isArray(lista) ? lista.filter(esObjeto) : [];
}

const textoO = (raw: Json, keys: string[], defecto = '') => primerTexto(raw, keys) ?? defecto;
const enteroO = (v: unknown, defecto = 0) => {
  const n = aNumero(v);
  return n === null ? defecto : Math.round(n);
};

// -------------------------------------------------------------------------------------------------------- normalizadores

/** `{ moneda, total }` del BFF (o `{ currency, total }`): `null` si no hay importe. */
export function normalizarDinero(v: unknown): Dinero | null {
  if (!esObjeto(v)) {
    const n = aNumero(v);
    return n === null ? null : { moneda: 'USD', total: n };
  }
  const total = aNumero(v['total'] ?? v['amount']);
  if (total === null) return null;
  return { moneda: primerTexto(v, ['moneda', 'currency']) ?? 'USD', total };
}

function normalizarExtremo(v: unknown): Extremo {
  const raw = esObjeto(v) ? v : {};
  return { aeropuerto: textoO(raw, ['aeropuerto', 'iataCode', 'codigo'], '—'), hora: primerTexto(raw, ['hora', 'at', 'fecha']) };
}

function normalizarTarifa(raw: Json): Tarifa {
  return {
    cabina: textoO(raw, ['cabina', 'cabinClass'], 'ECONOMY'),
    marca: textoO(raw, ['marca', 'fareBrand']),
    total: normalizarDinero(raw['total'] ?? raw['precio']),
    cupos: enteroO(raw['cupos'] ?? raw['availableSeats']),
  };
}

function normalizarItinerario(raw: Json): Itinerario {
  const vuelos = Array.isArray(raw['vuelos']) ? raw['vuelos'].filter((v): v is string => typeof v === 'string') : [];
  return {
    itineraryId: textoO(raw, ['itineraryId', 'id']),
    salida: normalizarExtremo(raw['salida']),
    llegada: normalizarExtremo(raw['llegada']),
    escalas: enteroO(raw['escalas'] ?? raw['stopsCount']),
    duracionMinutos: aNumero(raw['duracionMinutos'] ?? raw['totalDurationMinutes']),
    vuelos,
    tramos: extraerLista(raw['tramos']).map((t) => ({ segmentId: textoO(t, ['segmentId']), vuelo: textoO(t, ['vuelo', 'flightNumber']) })).filter((t) => t.segmentId),
    tarifas: extraerLista(raw['tarifas']).map(normalizarTarifa).filter((t) => t.cupos > 0),
  };
}

export function normalizarOferta(raw: Json): Oferta {
  return {
    offerId: textoO(raw, ['offerId', 'offer_id', 'id']),
    total: normalizarDinero(raw['total']),
    itinerarios: extraerLista(raw['itinerarios']).map(normalizarItinerario),
  };
}

/** Ofertas de `POST /vuelos/buscar`: se descartan las que no tienen id o tienen un tramo sin cabinas con cupos. */
export const normalizarOfertas = (data: unknown): Oferta[] =>
  extraerLista(data, 'ofertas')
    .map(normalizarOferta)
    .filter((o) => o.offerId && o.itinerarios.length > 0 && o.itinerarios.every((i) => i.tarifas.length > 0));

export const normalizarAeropuertos = (data: unknown): Aeropuerto[] =>
  extraerLista(data)
    .map((raw) => ({ codigo: textoO(raw, ['codigo', 'code']), ciudad: textoO(raw, ['ciudad', 'city']), pais: textoO(raw, ['pais', 'country']) }))
    .filter((a) => /^[A-Z]{3}$/.test(a.codigo));

export function normalizarSesion(data: unknown): Sesion | null {
  if (!esObjeto(data)) return null;
  const token = primerTexto(data, ['token', 'access_token']);
  if (!token) return null;
  const usuario = esObjeto(data['usuario']) ? data['usuario'] : {};
  return { token, expiraEn: enteroO(data['expiraEn'] ?? data['expires_in'], 3600), usuario: { nombre: textoO(usuario, ['nombre', 'fullName']), email: textoO(usuario, ['email']) } };
}

export function normalizarHold(data: unknown): Hold {
  const raw = esObjeto(data) ? data : {};
  return { holdId: textoO(raw, ['holdId', 'id']), expiraEn: primerTexto(raw, ['expiraEn', 'expiresAt']), total: normalizarDinero(raw['total']) };
}

export function normalizarReservaCreada(data: unknown): ReservaCreada {
  const raw = esObjeto(data) ? data : {};
  return { bookingId: textoO(raw, ['bookingId', 'id']), pnr: textoO(raw, ['pnr']), estado: textoO(raw, ['estado', 'status']), total: normalizarDinero(raw['total']) };
}

function normalizarResumen(raw: Json): ReservaResumen {
  const vuelo = esObjeto(raw['vuelo']) ? raw['vuelo'] : null;
  return {
    bookingId: textoO(raw, ['bookingId', 'id']),
    pnr: textoO(raw, ['pnr']),
    estado: textoO(raw, ['estado', 'status']),
    origen: textoO(raw, ['origen', 'origin'], '—'),
    destino: textoO(raw, ['destino', 'destination'], '—'),
    salida: primerTexto(raw, ['salida', 'departureAt']),
    total: normalizarDinero(raw['total']),
    vuelo: vuelo ? { numero: textoO(vuelo, ['numero', 'flightNumber']), estado: textoO(vuelo, ['estado', 'status']), demoraMinutos: enteroO(vuelo['demoraMinutos']) } : null,
  };
}

export function normalizarMisReservas(data: unknown): MisReservas {
  const raw = esObjeto(data) ? data : {};
  return { reservas: extraerLista(data, 'reservas').map(normalizarResumen).filter((r) => r.bookingId), siguienteCursor: primerTexto(raw, ['siguienteCursor', 'nextCursor']) };
}

export function normalizarVoucher(data: unknown): Voucher {
  const raw = esObjeto(data) ? data : {};
  return {
    bookingId: textoO(raw, ['bookingId']),
    pnr: textoO(raw, ['pnr']),
    estado: textoO(raw, ['estado', 'status']),
    tramos: extraerLista(raw['tramos']).map((t) => ({ segmentId: textoO(t, ['segmentId']), vuelo: textoO(t, ['vuelo', 'flightNumber']), salida: normalizarExtremo(t['salida']), llegada: normalizarExtremo(t['llegada']) })),
    pasajeros: extraerLista(raw['pasajeros']).map((p) => ({ passengerId: textoO(p, ['passengerId']), nombre: textoO(p, ['nombre'], 'Pasajero') })),
    boletos: extraerLista(raw['boletos']).map((b) => ({ passengerId: textoO(b, ['passengerId']), numero: primerTexto(b, ['numero', 'eTicketNumber']), estado: textoO(b, ['estado', 'status']) })),
    pases: extraerLista(raw['pases'])
      .map((p) => ({
        passengerId: textoO(p, ['passengerId']),
        segmentId: textoO(p, ['segmentId']),
        asiento: textoO(p, ['asiento', 'seat'], '—'),
        puerta: primerTexto(p, ['puerta', 'gate']),
        grupo: primerTexto(p, ['grupo', 'boardingGroup']),
        codigo: textoO(p, ['codigo', 'barcode']),
        tipoCodigo: textoO(p, ['tipoCodigo', 'barcodeType'], 'QR'),
      }))
      .filter((p) => p.codigo),
  };
}

export function normalizarCotizacion(data: unknown): Cotizacion {
  const raw = esObjeto(data) ? data : {};
  return {
    quoteId: textoO(raw, ['quoteId']),
    reembolsable: raw['reembolsable'] === true,
    reembolso: normalizarDinero(raw['reembolso']),
    penalidad: normalizarDinero(raw['penalidad']),
    expiraEn: primerTexto(raw, ['expiraEn', 'expiresAt']),
  };
}

export function normalizarCancelacion(data: unknown): Cancelacion {
  const raw = esObjeto(data) ? data : {};
  return { bookingId: textoO(raw, ['bookingId']), pnr: textoO(raw, ['pnr']), estado: textoO(raw, ['estado', 'status']), reembolso: normalizarDinero(raw['reembolso']) };
}

// -------------------------------------------------------------------------------------------- asientos y perfil (1.1.0)

export interface Asiento {
  numero: string;
  disponible: boolean;
  caracteristicas: string[];
}

export interface MapaAsientos {
  segmentId: string;
  filas: { fila: number; asientos: Asiento[] }[];
}

/** Mapa de asientos de UNA cabina (la app lo pide con `cabina`): las filas de todas las cabinas que lleguen, en orden. */
export function normalizarMapaAsientos(data: unknown): MapaAsientos {
  const raw = esObjeto(data) ? data : {};
  const filas = extraerLista(raw['cabinas']).flatMap((c) =>
    extraerLista(c['filas']).map((f) => ({
      fila: enteroO(f['fila']),
      asientos: extraerLista(f['asientos'])
        .map((a) => ({
          numero: textoO(a, ['numero', 'seatNumber']),
          disponible: a['disponible'] === true,
          caracteristicas: Array.isArray(a['caracteristicas']) ? a['caracteristicas'].filter((x): x is string => typeof x === 'string') : [],
        }))
        .filter((a) => a.numero),
    })),
  );
  return { segmentId: textoO(raw, ['segmentId']), filas: filas.filter((f) => f.asientos.length > 0) };
}

/** Perfil de viajero (opcional): los campos de pasajero, sin la asistencia médica. */
export interface Perfil {
  firstName: string;
  lastName: string;
  documentType: 'NATIONAL_ID' | 'PASSPORT';
  documentNumber: string;
  nationality: string;
  documentExpiryDate?: string;
  birthDate: string;
  gender: 'M' | 'F' | 'X';
  contact: { email: string; phone: string };
}

export function normalizarPerfil(data: unknown): Perfil | null {
  if (!esObjeto(data)) return null;
  const contacto = esObjeto(data['contact']) ? data['contact'] : {};
  const vence = primerTexto(data, ['documentExpiryDate']);
  const tipo = primerTexto(data, ['documentType']);
  const genero = primerTexto(data, ['gender']);
  return {
    firstName: textoO(data, ['firstName']),
    lastName: textoO(data, ['lastName']),
    documentType: tipo === 'PASSPORT' ? 'PASSPORT' : 'NATIONAL_ID',
    documentNumber: textoO(data, ['documentNumber']),
    nationality: textoO(data, ['nationality'], 'EC'),
    ...(vence ? { documentExpiryDate: vence } : {}),
    birthDate: textoO(data, ['birthDate']),
    gender: genero === 'M' || genero === 'X' ? genero : 'F',
    contact: { email: textoO(contacto, ['email']), phone: textoO(contacto, ['phone']) },
  };
}
