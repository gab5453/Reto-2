import { GraphQLError } from 'graphql';
import {
  type Any,
  authPayload,
  type BffToolkit,
  bookingEventsSubscriber,
  commonMutations,
  commonQueries,
  id,
  map,
  PassengerAssistance,
  PassengerCheckIn,
  type Resolver,
  type Resolvers,
} from '@ecoairlines/graphql-bff';

/**
 * Resolvers del BFF Web (`contract/bff-web.graphql`): lo que el CLIENTE hace en el navegador. Cada campo llama a UNA operación
 * REST de un MS de respuesta (la flecha "→ MS.<servicio> <operationId>" del contrato), con el token del usuario: la web pasa por
 * la misma validación, seguridad y sagas que Booking. Nada aquí llama al ESB ni a un MS.G.
 */
const isNotFound = (error: unknown) => error instanceof GraphQLError && error.extensions['code'] === 'NOT_FOUND';

/** `COMPLETED` (200/201) o `ACCEPTED` (202 o un estado "en curso" de la reserva). */
const outcome = (status: number, bookingStatus?: string) =>
  status === 202 || bookingStatus === 'TICKET_ISSUING' || bookingStatus === 'CHANGE_PENDING' ? 'ACCEPTED' : 'COMPLETED';

export function webResolvers(toolkit: BffToolkit): Resolvers {
  const { scopes } = toolkit;
  const Query: Record<string, Resolver> = {
    ...commonQueries(scopes),
    // --------------------------------------------------------------------------------------------- búsqueda y catálogo
    /** Requiere `X-Device-Fingerprint` (la valida MS.Vuelos); el BFF aplica su límite por huella antes de llamar. */
    searchFlights: async (_, { input }, { ms, fingerprint }) => {
      toolkit.checkSearchLimit(fingerprint);
      return (await ms.call('MS.Vuelos', 'POST', '/vuelos/search', { body: input })).body;
    },
    seatMap: async (_, { offerId, segmentId }, { ms }) => (await ms.call('MS.Vuelos', 'GET', `/vuelos/offers/${id(offerId)}/seatmap`, { query: { segmentId } })).body,

    // ---------------------------------------------------------------------------------------------------- hold y reservas
    hold: async (_, { holdId }, { ms }) => ({ ttlMinutes: null, ...(await ms.call('MS.Reservas', 'GET', `/vuelos/offers/hold/${id(holdId)}`)).body }),
    bookings: async (_, { filter, limit, cursor }, { ms }) => {
      const page = (await ms.call<Any>('MS.Reservas', 'GET', '/vuelos/bookings', { query: { ...filter, limit, cursor } })).body;
      return { items: page['items'] ?? [], nextCursor: page['nextCursor'] ?? null };
    },
    booking: async (_, { bookingId }, { ms }) => map.booking((await ms.call('MS.Reservas', 'GET', `/vuelos/bookings/${id(bookingId)}`)).body),
    dateChangeOptions: async (_, { bookingId, input }, { ms }) => (await ms.call('MS.Postventa', 'POST', `/vuelos/bookings/${id(bookingId)}/date-change/search`, { body: input })).body,

    // ------------------------------------------------------------------------------------------------------------ perfil
    myProfile: async (_, __, { ms }) => {
      try {
        return (await ms.call('MS.Clientes', 'GET', '/ecoairlines/customers/me')).body;
      } catch (error) {
        if (isNotFound(error)) return null; // aún no guardó su perfil
        throw error;
      }
    },
  };

  const Mutation: Record<string, Resolver> = {
    ...commonMutations(scopes),
    // ------------------------------------------------------------------------------------------------ registro y perfil
    register: async (_, { input }, { ms }) => authPayload((await ms.call('MS.Clientes', 'POST', '/ecoairlines/auth/register', { body: input })).body, scopes),
    saveMyProfile: async (_, { input }, { ms }) => (await ms.call('MS.Clientes', 'PUT', '/ecoairlines/customers/me', { body: input })).body,

    // ------------------------------------------------------------------------------------------------------------- hold
    holdInventory: async (_, { idempotencyKey, input }, { ms }) => {
      const hold = (await ms.call<Any>('MS.Reservas', 'POST', '/vuelos/offers/hold', { body: input, idempotencyKey })).body;
      return { ...hold, remainingSeconds: Math.max(0, Math.round((Date.parse(hold['expiresAt']) - Date.now()) / 1000)) };
    },
    releaseHold: async (_, { holdId }, { ms }) => {
      await ms.call('MS.Reservas', 'DELETE', `/vuelos/offers/hold/${id(holdId)}`);
      return { holdId, status: 'RELEASED' };
    },

    // ---------------------------------------------------------------------------------------------- reservas y emisión
    createBooking: async (_, { idempotencyKey, input }, { ms }) => {
      const body = { booking: { holdId: input['holdId'], passengers: input['passengers'], payment: map.webPayment(input['payment']) }, assistance: input['assistance'] };
      const response = await ms.call<Any>('MS.Reservas', 'POST', '/ecoairlines/bookings', { body, idempotencyKey });
      return { outcome: outcome(response.status, response.body['status']), booking: map.booking(response.body) };
    },
    issueTickets: async (_, { bookingId }, { ms }) => (await ms.call('MS.Reservas', 'POST', `/vuelos/bookings/${id(bookingId)}/tickets`)).body,
    changeSeats: async (_, { idempotencyKey, bookingId, input }, { ms }) =>
      (await ms.call('MS.Reservas', 'PUT', `/vuelos/bookings/${id(bookingId)}/seats`, { body: { seats: input['seats'], payment: map.webPayment(input['payment']) }, idempotencyKey })).body,
    savePassengerAssistance: async (_, { bookingId, passengerId, input }, { ms }) =>
      (await ms.call('MS.Reservas', 'PUT', `/ecoairlines/bookings/${id(bookingId)}/passengers/${id(passengerId)}/assistance`, { body: input })).body,
    deletePassengerAssistance: async (_, { bookingId, passengerId }, { ms }) => {
      await ms.call('MS.Reservas', 'DELETE', `/ecoairlines/bookings/${id(bookingId)}/passengers/${id(passengerId)}/assistance`);
      return true;
    },

    // ---------------------------------------------------------------------------------------------------------- postventa
    addBaggage: async (_, { idempotencyKey, bookingId, input }, { ms }) => {
      const body = { passengerId: input['passengerId'], itineraryId: input['itineraryId'], quantity: input['quantity'], payment: map.webPayment(input['payment']) };
      const response = await ms.call('MS.Postventa', 'POST', `/vuelos/bookings/${id(bookingId)}/baggage`, { body, idempotencyKey });
      return response.status === 202 ? { outcome: 'ACCEPTED', baggage: null } : { outcome: 'COMPLETED', baggage: response.body };
    },
    confirmDateChange: async (_, { idempotencyKey, bookingId, input }, { ms }) => {
      const body = { changeOfferId: input['changeOfferId'], payment: map.webPayment(input['payment']), assignedSeats: input['assignedSeats'] };
      const response = await ms.call<Any>('MS.Postventa', 'POST', `/vuelos/bookings/${id(bookingId)}/date-change`, { body, idempotencyKey });
      return { outcome: outcome(response.status, response.body['status']), booking: map.booking(response.body) };
    },
    /** La web solo cancela por pedido del cliente (`CUSTOMER_REQUEST`); los otros motivos son del canal Booking y de las sagas. */
    cancelBooking: async (_, { idempotencyKey, bookingId, input }, { ms }) => {
      const response = await ms.call<Any>('MS.Postventa', 'POST', `/vuelos/bookings/${id(bookingId)}/cancel`, { body: { quoteId: input['quoteId'], reason: input['reason'], reasonCode: 'CUSTOMER_REQUEST' }, idempotencyKey });
      return map.cancellation(response.status, response.body);
    },
    checkIn: async (_, { bookingId }, { ms }) => (await ms.call('MS.Reservas', 'POST', `/vuelos/bookings/${id(bookingId)}/check-in`)).body,
  };

  /** Campos de la reserva resueltos por sus sub-recursos REST (con la misma validación de propiedad en el MS). */
  const Booking: Record<string, Resolver> = {
    tickets: async (booking, _, { ms }) => booking['tickets'] ?? ((await ms.call<Any>('MS.Reservas', 'GET', `/vuelos/bookings/${id(booking['bookingId'])}/tickets`)).body['tickets'] ?? []),
    ticket: async (booking, { ticketId }, { ms }) => (await ms.call('MS.Reservas', 'GET', `/vuelos/bookings/${id(booking['bookingId'])}/tickets/${id(ticketId)}`)).body,
    baggageOptions: async (booking, _, { ms }) => (await ms.call('MS.Postventa', 'GET', `/vuelos/bookings/${id(booking['bookingId'])}/baggage-options`)).body,
    cancellationQuote: async (booking, _, { ms }) => (await ms.call('MS.Postventa', 'GET', `/vuelos/bookings/${id(booking['bookingId'])}/cancellation-quote`)).body,
    boardingPasses: async (booking, _, { ms }) => (await ms.call<Any>('MS.Reservas', 'GET', `/vuelos/bookings/${id(booking['bookingId'])}/boarding-passes`)).body['boardingPasses'] ?? [],
    assistance: async (booking, _, { ms }) => (await ms.call('MS.Reservas', 'GET', `/ecoairlines/bookings/${id(booking['bookingId'])}/assistance`)).body,
    refunds: async (booking, _, { ms }) => (await ms.call('MS.Reservas', 'GET', `/ecoairlines/bookings/${id(booking['bookingId'])}/refunds`)).body,
  };

  return {
    Query,
    Mutation,
    Subscription: {
      bookingEvents: { subscribe: bookingEventsSubscriber(toolkit.events, toolkit.config.subscriptionPollMs) as never, resolve: (payload: Any) => payload['bookingEvents'] },
    },
    Booking,
    BookingSummary: { booking: (async (summary, _, { ms }) => map.booking((await ms.call('MS.Reservas', 'GET', `/vuelos/bookings/${id(summary['bookingId'])}`)).body)) as Resolver },
    Seat: { characteristics: ((seat) => seat['characteristics'] ?? []) as Resolver, isAvailable: ((seat) => seat['isAvailable'] ?? seat['status'] === 'AVAILABLE') as Resolver },
    PassengerCheckIn,
    DefaultAssistance: { needsCompanion: ((assistance) => assistance['needsCompanion'] ?? false) as Resolver },
    PassengerAssistance,
  };
}
