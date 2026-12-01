import { ProblemDetailsException } from '@ecoairlines/shared';
import type { MsClient } from './ms-client.js';
import {
  aeropuertos,
  type Any,
  bySalida,
  cancelacion,
  CLOSED,
  cotizacion,
  enCurso,
  firstSegment,
  hold,
  holdRequest,
  ofertas,
  reservaCreada,
  reservaResumen,
  searchRequest,
  sesion,
  voucher,
  webBookingRequest,
  mapaAsientos,
  perfil,
  perfilParaGuardar,
} from './views.js';

/** Lo que recibe cada handler: la entrada ya validada contra `bff-movil.openapi.yaml` y el cliente a los MS del usuario. */
export interface MovilContext {
  params: Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any
  query: Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any
  /** Cabeceras declaradas en el contrato, en minúsculas (p. ej. `idempotency-key`). */
  headers: Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any
  body: any; // eslint-disable-line @typescript-eslint/no-explicit-any
  ms: MsClient;
  /** Cuántas llamadas de una vista agregada van a la vez (`/mis-reservas`). */
  concurrency: number;
}

export interface Reply {
  status: number;
  body?: unknown;
  headers?: Record<string, string>;
}

export type Handler = (context: MovilContext) => Promise<Reply>;

const id = (value: unknown) => encodeURIComponent(String(value));

/** `Idempotent-Replayed` del MS (una escritura repetida con la misma `Idempotency-Key`), para que la app lo vea. */
const replayed = (headers: Headers): Record<string, string> => (headers.get('idempotent-replayed') === 'true' ? { 'Idempotent-Replayed': 'true' } : {});

/** Login y registro: la app móvil es solo para clientes (el panel de administración está en la web, BFF Admin). */
function onlyCustomer(token: Any): void {
  if (token['user']?.['role'] !== 'CUSTOMER') {
    throw new ProblemDetailsException({ status: 403, code: 'FORBIDDEN', title: 'La app móvil es solo para clientes; el panel de administración está en la web.' });
  }
}

/** Nombre de un campo en el contrato v2 → el mismo campo en el contrato móvil (se prueba en orden: el más específico primero). */
type Renames = readonly (readonly [v2: string, movil: string])[];

const PASSENGERS: Renames = [
  ['adults', 'adultos'],
  ['youths', 'jovenes'],
  ['children', 'ninos'],
  ['infants', 'infantes'],
];
const SEARCH_NAMES: Renames = [
  ['itineraries[0].origin', 'origen'],
  ['itineraries[0].destination', 'destino'],
  ['itineraries[0].departureDate', 'fechaIda'],
  ['itineraries[1].origin', 'destino'],
  ['itineraries[1].destination', 'origen'],
  ['itineraries[1].departureDate', 'fechaRegreso'],
  ...PASSENGERS.map(([v2, movil]) => [`passengers.${v2}`, `pasajeros.${movil}`] as const),
  ['passengers', 'pasajeros'],
];
const HOLD_NAMES: Renames = [...PASSENGERS.map(([v2, movil]) => [`passengersBreakdown.${v2}`, `pasajeros.${movil}`] as const), ['passengersBreakdown', 'pasajeros'], ['itinerarySelections', 'selecciones']];
const BOOKING_NAMES: Renames = [
  ['booking.passengers', 'pasajeros'],
  ['passengers', 'pasajeros'],
  ['booking.holdId', 'holdId'],
  ['booking.payment.paymentReference', 'paymentReference'],
  ['booking.payment', 'paymentReference'],
  ['payment', 'paymentReference'],
];

/**
 * Los `invalidParams` de un error del MS hablan del contrato v2 (`passengers[0].documentNumber`); la app envió otro cuerpo
 * (`pasajeros[0].documentNumber`). Se traducen para que la app pueda marcar el campo que falló. El resto del error no cambia.
 */
async function inMobileNames<T>(renames: Renames, task: Promise<T>): Promise<T> {
  try {
    return await task;
  } catch (error) {
    if (!(error instanceof ProblemDetailsException) || !error.problem.invalidParams?.length) throw error;
    const rename = (name: string) => {
      const match = renames.find(([v2]) => name === v2 || name.startsWith(`${v2}.`) || name.startsWith(`${v2}[`));
      return match ? `${match[1]}${name.slice(match[0].length)}` : name;
    };
    throw new ProblemDetailsException({
      ...error.problem,
      invalidParams: error.problem.invalidParams.map((param) => ({ ...param, name: rename(param.name) })),
      ...(error.retryAfterSeconds !== undefined ? { retryAfterSeconds: error.retryAfterSeconds } : {}),
    });
  }
}

/** Ejecuta `task` sobre cada elemento, con a lo sumo `limit` a la vez (no se dispara una ráfaga de llamadas a los MS). */
async function mapLimited<T, R>(items: T[], limit: number, task: (item: T) => Promise<R>): Promise<R[]> {
  const results: R[] = Array.from({ length: items.length });
  let next = 0;
  const worker = async () => {
    while (next < items.length) {
      const index = next++;
      results[index] = await task(items[index]);
    }
  };
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, worker));
  return results;
}

/** Voucher = la reserva + sus pases. Antes del check-in el MS no tiene pases (`404`/`409`): `pases` llega vacío. */
async function voucherOf(ms: MsClient, bookingId: string): Promise<Any> {
  const detail = (await ms.call('MS.Reservas', 'GET', `/vuelos/bookings/${id(bookingId)}`)).body;
  const passes = await ms.optional<{ boardingPasses?: Any[] }>('MS.Reservas', 'GET', `/vuelos/bookings/${id(bookingId)}/boarding-passes`);
  return voucher(detail, passes?.boardingPasses ?? []);
}

/**
 * Un handler por operación de `contract/bff-movil.openapi.yaml` (el BFF no arranca si sobra o falta uno). Cada uno llama a las
 * operaciones REST de los MS de respuesta que dice el contrato ("→ MS.<servicio> <operación>") y recorta la respuesta.
 */
export const HANDLERS: Record<string, Handler> = {
  // ------------------------------------------------------------------------------------------------------------ sesión
  iniciarSesion: async ({ body, ms }) => {
    const token = (await ms.call('MS.Clientes', 'POST', '/ecoairlines/auth/login', { body })).body;
    onlyCustomer(token);
    return { status: 200, body: sesion(token) };
  },
  registrarse: async ({ body, ms }) => {
    const token = (await ms.call('MS.Clientes', 'POST', '/ecoairlines/auth/register', { body })).body;
    onlyCustomer(token); // siempre CUSTOMER (lo decide Identity); se comprueba igual
    return { status: 201, body: sesion(token) };
  },

  // ---------------------------------------------------------------------------------------------------------- catálogo
  listarAeropuertos: async ({ ms }) => ({ status: 200, body: aeropuertos((await ms.call<Any[]>('MS.Vuelos', 'GET', '/ecoairlines/airports')).body ?? []) }),

  buscarVuelos: async ({ body, ms }) => {
    const search = (await inMobileNames(SEARCH_NAMES, ms.call('MS.Vuelos', 'POST', '/vuelos/search', { body: searchRequest(body) }))).body;
    return { status: 200, body: ofertas(search, body.pasajeros) };
  },

  // ----------------------------------------------------------------------------------------------------------- reserva
  retenerOferta: async ({ body, headers, ms }) => {
    const response = await inMobileNames(HOLD_NAMES, ms.call('MS.Reservas', 'POST', '/vuelos/offers/hold', { body: holdRequest(body), idempotencyKey: headers['idempotency-key'] }));
    return { status: 201, body: hold(response.body), headers: replayed(response.headers) };
  },

  crearReserva: async ({ body, headers, ms }) => {
    const response = await inMobileNames(BOOKING_NAMES, ms.call('MS.Reservas', 'POST', '/ecoairlines/bookings', { body: webBookingRequest(body), idempotencyKey: headers['idempotency-key'] }));
    return { status: enCurso(response.status, response.body['status']) ? 202 : 201, body: reservaCreada(response.body), headers: replayed(response.headers) };
  },

  // ------------------------------------------------------------------------------------------------------ mis reservas
  /**
   * Agregación en el servidor (lo que la web arma con varias consultas): la página de reservas, la hora de salida de cada una
   * (su detalle) y, si la salida es futura y la reserva sigue activa, el estado de su primer vuelo. Lo opcional que falla
   * llega `null`: la lista nunca falla por un detalle.
   */
  listarMisReservas: async ({ query, ms, concurrency }) => {
    const page = (await ms.call<{ items?: Any[]; nextCursor?: string | null }>('MS.Reservas', 'GET', '/vuelos/bookings', { query: { limit: query['limite'], cursor: query['cursor'] } })).body;
    const now = Date.now();
    const reservas = await mapLimited(page.items ?? [], concurrency, async (item) => {
      const detail = await ms.optional('MS.Reservas', 'GET', `/vuelos/bookings/${id(item['bookingId'])}`);
      const segment = firstSegment(detail);
      const departure: string | undefined = segment?.['departure']?.['at'];
      const pending = departure && Date.parse(departure) > now && !CLOSED.has(item['status']) && segment?.['flightNumber'];
      // La fecha del vuelo es la LOCAL de la salida (el `at` trae el desfase del aeropuerto).
      const status = pending ? await ms.optional('MS.Vuelos', 'GET', `/vuelos/flights/${id(segment['flightNumber'])}/status`, { query: { date: departure.slice(0, 10) } }) : undefined;
      return reservaResumen(item, detail, status);
    });
    return { status: 200, body: { reservas: reservas.sort(bySalida), siguienteCursor: page.nextCursor ?? null } };
  },

  obtenerVoucher: async ({ params, ms }) => ({ status: 200, body: await voucherOf(ms, params['bookingId']) }),

  hacerCheckIn: async ({ params, headers, ms }) => {
    const response = await ms.call('MS.Reservas', 'POST', `/vuelos/bookings/${id(params['bookingId'])}/check-in`, { idempotencyKey: headers['idempotency-key'] });
    return { status: 200, body: await voucherOf(ms, params['bookingId']), headers: replayed(response.headers) };
  },

  // --------------------------------------------------------------------------------------------------------- postventa
  // ---------------------------------------------------------------------------------------------- asientos (1.1.0)
  /** Elegir asiento es opcional: el asiento va en `assignedSeats` de `POST /reservas` y la saga lo valida antes de cobrar. */
  obtenerAsientos: async ({ params, query, ms }) => {
    const seatMap = (await ms.call('MS.Vuelos', 'GET', `/vuelos/offers/${id(params['offerId'])}/seatmap`, { query: { segmentId: query['segmentId'] } })).body;
    return { status: 200, body: mapaAsientos(seatMap, query['cabina']) };
  },

  // ------------------------------------------------------------------------------------------------ perfil (1.1.0)
  obtenerPerfil: async ({ ms }) => ({ status: 200, body: perfil((await ms.call('MS.Clientes', 'GET', '/ecoairlines/customers/me')).body) }),

  guardarPerfil: async ({ body, ms }) => {
    // Solo un 404 significa «todavía no tiene perfil». Cualquier otro error detiene el guardado: si siguiera, el PUT borraría
    // la asistencia predeterminada que el cliente guardó en la web.
    let actual: Any | undefined;
    try {
      actual = (await ms.call('MS.Clientes', 'GET', '/ecoairlines/customers/me')).body;
    } catch (error) {
      if (!(error instanceof ProblemDetailsException && error.problem.status === 404)) throw error;
    }
    const guardado = (await ms.call('MS.Clientes', 'PUT', '/ecoairlines/customers/me', { body: perfilParaGuardar(body, actual) })).body;
    return { status: 200, body: perfil(guardado) };
  },

  cotizarCancelacion: async ({ params, ms }) => ({ status: 200, body: cotizacion((await ms.call('MS.Postventa', 'GET', `/vuelos/bookings/${id(params['bookingId'])}/cancellation-quote`)).body) }),

  /** La app solo cancela por pedido del cliente: el BFF fija `reasonCode = CUSTOMER_REQUEST` (los otros son de Booking y las sagas). */
  cancelarReserva: async ({ params, body, headers, ms }) => {
    const request = { quoteId: body.quoteId, reasonCode: 'CUSTOMER_REQUEST', ...(body.motivo ? { reason: body.motivo } : {}) };
    const response = await ms.call('MS.Postventa', 'POST', `/vuelos/bookings/${id(params['bookingId'])}/cancel`, { body: request, idempotencyKey: headers['idempotency-key'] });
    return { status: response.status === 202 ? 202 : 200, body: cancelacion(response.body), headers: replayed(response.headers) };
  },
};
