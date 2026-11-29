import { GraphQLError } from 'graphql';
import {
  type Any,
  type BffToolkit,
  commonMutations,
  commonQueries,
  type GqlContext,
  id,
  journeyTopic,
  map,
  PassengerAssistance,
  PassengerCheckIn,
  type Resolver,
  type Resolvers,
  systemMapTopic,
} from '@ecoairlines/graphql-bff';

/**
 * Resolvers del BFF Admin (`contract/bff-admin.graphql`): el panel del ADMINISTRADOR (indicadores, usuarios y partners,
 * precios, rutas y flota, operaciones y retrasos, reservas de todos los canales, mostrador y reportes) y la OBSERVABILIDAD
 * (historial de eventos, telemetría, recorrido y mapa en vivo). Cada campo llama a UNA operación REST de un MS de respuesta con
 * el token del administrador. Nada aquí llama al ESB ni a un MS.G (MS.Admin habla con el ESB).
 */
const isNotFound = (error: unknown) => error instanceof GraphQLError && error.extensions['code'] === 'NOT_FOUND';

export function adminResolvers(toolkit: BffToolkit): Resolvers {
  const { scopes, config, live } = toolkit;
  const Query: Record<string, Resolver> = {
    ...commonQueries(scopes),
    // ----------------------------------------------------------------------------------------------- panel e identidad
    adminIndicators: async (_, __, { ms }) => map.indicators((await ms.call('MS.Admin', 'GET', '/ecoairlines/admin/indicators')).body),
    users: async (_, { filter, limit, cursor }, { ms }) => {
      const page = (await ms.call<Any>('MS.Admin', 'GET', '/ecoairlines/admin/users', { query: { ...filter, limit, cursor } })).body;
      return { items: page['items'] ?? [], nextCursor: page['nextCursor'] ?? null };
    },
    user: async (_, { sub }, { ms }) => (await ms.call('MS.Admin', 'GET', `/ecoairlines/admin/users/${id(sub)}`)).body,
    roles: async (_, __, { ms }) => (await ms.call('MS.Admin', 'GET', '/ecoairlines/admin/roles')).body,
    /** La pantalla muestra todos los partners: se recorren las páginas (son pocos). */
    partners: async (_, __, { ms }) => {
      const all: Any[] = [];
      let cursor: string | undefined;
      for (let page = 0; page < 20; page++) {
        const body = (await ms.call<Any>('MS.Admin', 'GET', '/ecoairlines/admin/partners', { query: { limit: 100, cursor } })).body;
        all.push(...((body['items'] as Any[] | undefined) ?? []));
        cursor = body['nextCursor'] ?? undefined;
        if (!cursor) break;
      }
      return all.map(map.partner);
    },
    partner: async (_, { clientId }, { ms }) => map.partner((await ms.call('MS.Admin', 'GET', `/ecoairlines/admin/partners/${id(clientId)}`)).body),
    webhookSubscriptions: async (_, __, { ms }) => ((await ms.call<Any[]>('MS.Clientes', 'GET', '/ecoairlines/webhooks')).body ?? []).map((s) => map.webhook(s)),

    // ---------------------------------------------------------------------------------------- precios, rutas y flota
    prices: async (_, __, { ms }) => map.pricesView((await ms.call('MS.Admin', 'GET', '/ecoairlines/admin/prices')).body),
    referencePrices: async (_, __, { ms }) => (await ms.call('MS.Admin', 'GET', '/ecoairlines/admin/prices/reference')).body,
    priceHistory: async (_, { limit, cursor }, { ms }) => {
      const page = (await ms.call<Any>('MS.Admin', 'GET', '/ecoairlines/admin/prices/history', { query: { limit, cursor } })).body;
      return { items: page['items'] ?? [], nextCursor: page['nextCursor'] ?? null };
    },
    routes: async (_, __, { ms }) => (await ms.call('MS.Admin', 'GET', '/ecoairlines/admin/routes')).body,
    route: async (_, { routeId }, { ms }) => (await ms.call('MS.Admin', 'GET', `/ecoairlines/admin/routes/${id(routeId)}`)).body,
    aircraftTypes: async (_, __, { ms }) => (await ms.call('MS.Admin', 'GET', '/ecoairlines/admin/aircraft-types')).body,
    fleet: async (_, __, { ms }) => (await ms.call('MS.Admin', 'GET', '/ecoairlines/admin/aircraft')).body,
    aircraft: async (_, { registration }, { ms }) => (await ms.call('MS.Admin', 'GET', `/ecoairlines/admin/aircraft/${id(registration)}`)).body,
    fleetSchedule: async (_, { date }, { ms }) => (await ms.call('MS.Admin', 'GET', '/ecoairlines/admin/fleet-schedule', { query: { date } })).body,
    promotionAgreement: async (_, { partnerId }, { ms }) => {
      const view = map.pricesView((await ms.call('MS.Admin', 'GET', '/ecoairlines/admin/prices')).body);
      return (view['promotions'] as Any[]).find((agreement) => agreement['partnerId'] === partnerId) ?? null;
    },

    // ------------------------------------------------------------------------------------------- operaciones y vuelos
    flightOperations: async (_, args, { ms }) => {
      const page = (await ms.call<Any>('MS.Vuelos', 'GET', '/vuelos/operaciones/vuelos', { query: args })).body;
      return { date: page['date'] ?? args['date'], totalFlights: page['totalFlights'] ?? 0, nextCursor: page['nextCursor'] ?? null, items: ((page['items'] as Any[] | undefined) ?? []).map(map.flightOperation) };
    },
    flightDelayImpact: async (_, { flightNumber, date, delayMinutes }, { ms }) =>
      (await ms.call('MS.Admin', 'GET', `/ecoairlines/admin/flights/${id(flightNumber)}/delay-impact`, { query: { date, delayMinutes } })).body,
    flightAssistance: async (_, { flightNumber, date }, { ms }) => (await ms.call('MS.Admin', 'GET', `/ecoairlines/admin/flights/${id(flightNumber)}/assistance`, { query: { date } })).body,

    // --------------------------------------------------------------------------------- reservas, reportes y eventos
    eventHistory: async (_, args, { ms }) => {
      const page = (await ms.call<Any>('MS.Admin', 'GET', '/ecoairlines/admin/events', { query: args })).body;
      return { items: ((page['items'] as Any[] | undefined) ?? []).map(map.eventHistoryItem), nextCursor: page['nextCursor'] ?? null };
    },
    /** Reservas de todos los canales para el panel (O-1, solo lectura): el filtro `reference` busca PNR, orden o pago. */
    adminBookings: async (_, { filter, limit, cursor }, { ms }) => {
      const page = (await ms.call<Any>('MS.Admin', 'GET', '/ecoairlines/admin/bookings', { query: { ...filter, limit, cursor } })).body;
      return { items: ((page['items'] as Any[] | undefined) ?? []).map(map.adminBookingSummary), nextCursor: page['nextCursor'] ?? null };
    },
    adminBooking: async (_, { bookingId }, { ms }) => map.adminBooking((await ms.call('MS.Admin', 'GET', `/ecoairlines/admin/bookings/${id(bookingId)}`)).body),
    adminBoardingPasses: async (_, { bookingId }, { ms }) => (await ms.call<Any>('MS.Admin', 'GET', `/ecoairlines/admin/bookings/${id(bookingId)}/boarding-passes`)).body['boardingPasses'] ?? [],
    adminSalesReport: async (_, { from, to }, { ms }) => (await ms.call('MS.Admin', 'GET', '/ecoairlines/admin/reports/sales', { query: { from, to } })).body,
    /** Cada campo de `Telemetry` llama a su propia operación. */
    telemetry: () => ({}),
  };

  const Mutation: Record<string, Resolver> = {
    ...commonMutations(scopes),
    // ----------------------------------------------------------------------------------------------------------- webhooks
    registerWebhook: async (_, { input }, { ms }) =>
      // La respuesta v2 no trae la pista: sale del secreto que se acaba de registrar.
      map.webhook((await ms.call('MS.Clientes', 'POST', '/vuelos/webhooks', { body: { url: input['url'], events: (input['events'] as string[]).map(map.enumToEvent), secret: input['secret'] } })).body, String(input['secret']).slice(-4)),
    deleteWebhook: async (_, { id: subscriptionId }, { ms }) => {
      await ms.call('MS.Clientes', 'DELETE', `/vuelos/webhooks/${id(subscriptionId)}`);
      return { id: subscriptionId, deleted: true };
    },

    // ------------------------------------------------------------------------------------------- usuarios y partners
    createUser: async (_, { input }, { ms }) => (await ms.call('MS.Admin', 'POST', '/ecoairlines/admin/users', { body: input })).body,
    changeUserRole: async (_, { sub, role }, { ms }) => (await ms.call('MS.Admin', 'PUT', `/ecoairlines/admin/users/${id(sub)}/role`, { body: { role } })).body,
    changeUserStatus: async (_, { sub, input }, { ms }) => (await ms.call('MS.Admin', 'PUT', `/ecoairlines/admin/users/${id(sub)}/status`, { body: input })).body,
    createPartner: async (_, { input }, { ms }) => {
      const body = { clientId: input['clientId'], name: input['name'], scopes: (input['scopes'] as string[] | null | undefined)?.map(map.enumToScope) };
      const created = (await ms.call<Any>('MS.Admin', 'POST', '/ecoairlines/admin/partners', { body })).body;
      return { partner: map.partner(created), clientSecret: created['clientSecret'] };
    },
    changePartnerStatus: async (_, { clientId, input }, { ms }) => map.partner((await ms.call('MS.Admin', 'PUT', `/ecoairlines/admin/partners/${id(clientId)}/status`, { body: input })).body),
    rotatePartnerSecret: async (_, { clientId }, { ms }) => {
      const rotated = (await ms.call<Any>('MS.Admin', 'POST', `/ecoairlines/admin/partners/${id(clientId)}/secret`)).body;
      return { partner: map.partner(rotated), clientSecret: rotated['clientSecret'] };
    },

    // ---------------------------------------------------------------------------------------- precios, rutas y flota
    savePrices: async (_, { input }, { ms }) => {
      const prices = input['prices'] as Any[] | null | undefined;
      const promotion = input['promotion'] as Any | null | undefined;
      const pricing = input['pricing'] as Any | null | undefined;
      const body = {
        ...(prices?.length ? { prices: { items: prices } } : {}),
        ...(pricing ? { pricing: Object.fromEntries(Object.entries(pricing).filter(([, value]) => value !== null && value !== undefined)) } : {}),
        ...(promotion ? { promotion: { partnerId: promotion['partnerId'], agreement: map.agreementRequest(promotion) } } : {}),
      };
      return map.pricesView((await ms.call('MS.Admin', 'PUT', '/ecoairlines/admin/prices', { body })).body);
    },
    createRoute: async (_, { input }, { ms }) => (await ms.call('MS.Admin', 'POST', '/ecoairlines/admin/routes', { body: input })).body,
    updateRoute: async (_, { routeId, input }, { ms }) => (await ms.call('MS.Admin', 'PUT', `/ecoairlines/admin/routes/${id(routeId)}`, { body: input })).body,
    deleteRoute: async (_, { routeId }, { ms }) => {
      await ms.call('MS.Admin', 'DELETE', `/ecoairlines/admin/routes/${id(routeId)}`);
      return true;
    },
    createAirport: async (_, { input }, { ms }) => (await ms.call('MS.Admin', 'POST', '/ecoairlines/admin/airports', { body: input })).body,
    updateAirport: async (_, { code, input }, { ms }) => (await ms.call('MS.Admin', 'PUT', `/ecoairlines/admin/airports/${id(code)}`, { body: input })).body,
    deleteAirport: async (_, { code }, { ms }) => {
      await ms.call('MS.Admin', 'DELETE', `/ecoairlines/admin/airports/${id(code)}`);
      return true;
    },
    createAircraftType: async (_, { input }, { ms }) => (await ms.call('MS.Admin', 'POST', '/ecoairlines/admin/aircraft-types', { body: input })).body,
    updateAircraftType: async (_, { aircraftType, input }, { ms }) => (await ms.call('MS.Admin', 'PUT', `/ecoairlines/admin/aircraft-types/${id(aircraftType)}`, { body: input })).body,
    deleteAircraftType: async (_, { aircraftType }, { ms }) => {
      await ms.call('MS.Admin', 'DELETE', `/ecoairlines/admin/aircraft-types/${id(aircraftType)}`);
      return true;
    },
    createAircraft: async (_, { input }, { ms }) => (await ms.call('MS.Admin', 'POST', '/ecoairlines/admin/aircraft', { body: input })).body,
    updateAircraftBase: async (_, { registration, base }, { ms }) => (await ms.call('MS.Admin', 'PUT', `/ecoairlines/admin/aircraft/${id(registration)}`, { body: { base } })).body,
    deleteAircraft: async (_, { registration }, { ms }) => {
      await ms.call('MS.Admin', 'DELETE', `/ecoairlines/admin/aircraft/${id(registration)}`);
      return true;
    },

    // -------------------------------------------------------------------------------- vuelos, reservas y mostrador
    updateFlightStatus: async (_, { flightNumber, input }, { ms }) => {
      const body = (await ms.call<Any>('MS.Vuelos', 'PATCH', `/vuelos/flights/${id(flightNumber)}/status`, { body: input })).body;
      return { ...body, affectedBookings: body['affectedBookings'] ?? 0 };
    },
    adminCancelBooking: async (_, { bookingId, reason }, { ms }) => {
      await ms.call('MS.Admin', 'POST', `/ecoairlines/admin/bookings/${id(bookingId)}/cancel`, { body: { reason } });
      return true;
    },
    adminCheckIn: async (_, { bookingId }, { ms }) => (await ms.call('MS.Admin', 'POST', `/ecoairlines/admin/bookings/${id(bookingId)}/check-in`)).body,
    markAssistanceReady: async (_, { bookingId, input }, { ms }) => {
      await ms.call('MS.Admin', 'PUT', `/ecoairlines/admin/bookings/${id(bookingId)}/assistance-ready`, { body: input });
      return true;
    },
  };

  /** Observabilidad del panel: cada campo de `Telemetry` llama a su propia operación de MS.Admin. */
  const Telemetry: Record<string, Resolver> = {
    services: async (_, __, { ms }) =>
      ((await ms.call<Any[]>('MS.Admin', 'GET', '/ecoairlines/admin/telemetry/services')).body ?? []).map((s) => ({ service: s['service'], status: s['status'], latencyMs: s['latency_ms'] ?? null, version: s['version'] ?? null, checkedAt: s['checkedAt'] })),
    latency: async (_, { from, to }, { ms }) =>
      ((await ms.call<Any[]>('MS.Admin', 'GET', '/ecoairlines/admin/telemetry/latency', { query: { from, to } })).body ?? []).map((l) => ({ service: l['service'], p50Ms: l['p50_ms'], p95Ms: l['p95_ms'], p99Ms: l['p99_ms'], requests: l['requests'], errorRate: l['errorRate'] })),
    journey: async (_, { correlationId, from, to }, { ms }) => {
      try {
        return (await ms.call('MS.Admin', 'GET', `/ecoairlines/admin/telemetry/journeys/${id(correlationId)}`, { query: { from, to } })).body;
      } catch (error) {
        if (isNotFound(error)) return null;
        throw error;
      }
    },
    systemMap: async (_, __, { ms }) => (await ms.call('MS.Admin', 'GET', '/ecoairlines/admin/telemetry/system-map')).body,
    trace: async (_, { correlationId, from, to }, { ms }) => {
      try {
        return map.trace((await ms.call('MS.Admin', 'GET', `/ecoairlines/admin/telemetry/traces/${id(correlationId)}`, { query: { from, to } })).body);
      } catch (error) {
        if (isNotFound(error)) return null;
        throw error;
      }
    },
    queues: async (_, __, { ms }) => (await ms.call('MS.Admin', 'GET', '/ecoairlines/admin/telemetry/queues')).body,
    alerts: async (_, __, { ms }) => (await ms.call('MS.Admin', 'GET', '/ecoairlines/admin/telemetry/alerts')).body,
    bookingIntegration: async (_, __, { ms }) => {
      const body = (await ms.call<Any>('MS.Admin', 'GET', '/ecoairlines/admin/telemetry/booking-integration')).body;
      return { partnerId: body['partnerId'], lastTokenAt: body['lastTokenAt'] ?? null, webhooks: body['webhooks'], lastStockPushAt: body['stock']?.['lastPushAt'] ?? null, pendingStockPushes: body['stock']?.['pendingPushes'] ?? 0, lastInboundEventAt: body['lastInboundEventAt'] ?? null };
    },
  };

  return {
    Query,
    Mutation,
    Subscription: {
      // T-5: un sondeo compartido por tema, solo mientras hay suscriptores.
      traceProgress: {
        subscribe: ((_: unknown, args: { correlationId: string }, context: GqlContext) => live.subscribe(context, 'traceProgress', journeyTopic(args.correlationId, config.liveTracePollMs))) as never,
        resolve: (payload: Any) => payload['traceProgress'],
      },
      liveSystemMap: {
        subscribe: ((_: unknown, __: unknown, context: GqlContext) => live.subscribe(context, 'liveSystemMap', systemMapTopic(config.liveMapPollMs))) as never,
        resolve: (payload: Any) => payload['liveSystemMap'],
      },
    },
    Telemetry,
    AdminBooking: {
      timeline: (async (booking, _, { ms }) => map.bookingTimeline((await ms.call('MS.Admin', 'GET', `/ecoairlines/admin/bookings/${id(booking['bookingId'])}/timeline`)).body)) as Resolver,
    },
    PassengerCheckIn,
    PassengerAssistance,
    FleetAircraftDay: { flights: ((day) => day['flights'] ?? []) as Resolver },
  };
}
