/**
 * Vistas del BFF Móvil (`contract/bff-movil.openapi.yaml`): traducen la petición compacta de la app al contrato del MS de
 * respuesta y **recortan** la respuesta del MS a lo que la app muestra. Son funciones puras (sin red): no deciden precios,
 * cupos ni reglas; solo cambian la forma (eso sigue en los MS de gestión y en las sagas, D62).
 */
export type Any = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any

// ---------------------------------------------------------------------------------------------------------------- dinero

/** Importe del contrato v2 (`'94.5'`, `'119.50'`) en centavos, para sumar sin errores de punto flotante. */
export const cents = (value: unknown): number => Math.round(Number(value ?? 0) * 100);
/** `Dinero` del contrato móvil: siempre con 2 decimales (`'119.50'`). */
export const dinero = (currency: unknown, totalCents: number) => ({ moneda: typeof currency === 'string' && currency ? currency : 'USD', total: (totalCents / 100).toFixed(2) });
export const fromMoney = (money: Any | undefined) => dinero(money?.['currency'], cents(money?.['total']));

// ------------------------------------------------------------------------------------------------------------ pasajeros

export interface Pasajeros {
  adultos: number;
  jovenes?: number;
  ninos?: number;
  infantes?: number;
}

/** `Pasajeros` → `PassengerBreakdown` del contrato v2. */
export const breakdown = (p: Pasajeros) => ({ adults: p.adultos, youths: p.jovenes ?? 0, children: p.ninos ?? 0, infants: p.infantes ?? 0 });

const COUNT_BY_TYPE: Record<string, keyof Pasajeros> = { ADULT: 'adultos', YOUTH: 'jovenes', CHILD: 'ninos', INFANT: 'infantes' };

/** Precio de una tarifa para TODO el grupo: precio de cada tipo de pasajero × cuántos hay (igual que la web). */
export function groupCents(pricing: Any, pasajeros: Pasajeros): number {
  return ((pricing['pricePerPassengerType'] as Any[] | undefined) ?? []).reduce((sum, entry) => sum + cents(entry['price']?.['total']) * (pasajeros[COUNT_BY_TYPE[entry['passengerType']] ?? 'adultos'] ?? 0), 0);
}

// ------------------------------------------------------------------------------------------------------------- búsqueda

export interface BusquedaRequest {
  origen: string;
  destino: string;
  fechaIda: string;
  fechaRegreso?: string;
  pasajeros: Pasajeros;
}

/** `BusquedaRequest` → `SearchRequest` del contrato v2 (1 itinerario, o 2 si hay regreso). */
export const searchRequest = (input: BusquedaRequest) => ({
  itineraries: [
    { origin: input.origen, destination: input.destino, departureDate: input.fechaIda },
    ...(input.fechaRegreso ? [{ origin: input.destino, destination: input.origen, departureDate: input.fechaRegreso }] : []),
  ],
  passengers: breakdown(input.pasajeros),
});

const extremo = (endpoint: Any | undefined) => ({ aeropuerto: endpoint?.['iataCode'], hora: endpoint?.['at'] });

/** Itinerario recortado: extremos, escalas, duración, números de vuelo y SOLO las cabinas con cupos. */
function itinerario(option: Any, pasajeros: Pasajeros): Any {
  const segments = (option['segments'] as Any[] | undefined) ?? [];
  return {
    itineraryId: option['itineraryId'],
    salida: extremo(segments[0]?.['departure']),
    llegada: extremo(segments.at(-1)?.['arrival']),
    escalas: option['stopsCount'] ?? Math.max(0, segments.length - 1),
    duracionMinutos: option['totalDurationMinutes'],
    vuelos: segments.map((segment) => segment['flightNumber']),
    // 1.1.0: el segmentId de cada vuelo, para pedir el mapa de asientos y enviar `assignedSeats` al reservar.
    tramos: segments.map((segment) => ({ segmentId: segment['segmentId'], vuelo: segment['flightNumber'] })),
    tarifas: ((option['pricingOptions'] as Any[] | undefined) ?? [])
      .filter((pricing) => Number(pricing['availableSeats']) > 0)
      .map((pricing) => ({
        cabina: pricing['cabinClass'],
        marca: pricing['fareBrand'],
        total: dinero((pricing['pricePerPassengerType'] as Any[] | undefined)?.[0]?.['price']?.['currency'], groupCents(pricing, pasajeros)),
        cupos: pricing['availableSeats'],
      })),
  };
}

/**
 * Ofertas recortadas. Una oferta con un itinerario sin ninguna cabina con cupos no se puede comprar: no se envía al teléfono.
 * Se quitan la aerolínea, los segmentos internos, las reglas de la tarifa, el equipaje y el precio por tipo de pasajero.
 */
export function ofertas(search: Any, pasajeros: Pasajeros): Any {
  const offers = ((search['offers'] as Any[] | undefined) ?? []).map((offer) => ({
    offerId: offer['offerId'],
    total: fromMoney(offer['grandTotal']),
    itinerarios: ((offer['itineraries'] as Any[] | undefined) ?? []).map((option) => itinerario(option, pasajeros)),
  }));
  return { ofertas: offers.filter((offer) => offer.itinerarios.length && offer.itinerarios.every((option: Any) => option['tarifas'].length)) };
}

// ------------------------------------------------------------------------------------------------------- hold y reserva

export interface HoldRequest {
  offerId: string;
  selecciones: { itineraryId: string; cabina: string; marca: string }[];
  pasajeros: Pasajeros;
}

export const holdRequest = (input: HoldRequest) => ({
  offerId: input.offerId,
  itinerarySelections: input.selecciones.map((s) => ({ itineraryId: s.itineraryId, cabinClass: s.cabina, fareBrand: s.marca })),
  passengersBreakdown: breakdown(input.pasajeros),
});

export const hold = (body: Any) => ({ holdId: body['holdId'], expiraEn: body['expiresAt'], total: fromMoney(body['lockedPrice']) });

/** La tarjeta nunca pasa por el BFF: la app la envía a la Payment API y aquí solo llega su referencia (D7, D28). */
export const webBookingRequest = (input: { holdId: string; pasajeros: unknown[]; paymentReference: string }) => ({
  booking: { holdId: input.holdId, passengers: input.pasajeros, payment: { paymentReference: input.paymentReference, provider: 'AIRLINE_DIRECT' } },
});

export const reservaCreada = (detail: Any) => ({ bookingId: detail['bookingId'], pnr: detail['pnr'], estado: detail['status'], total: fromMoney(detail['grandTotal']) });

/** Una reserva "en curso" (el ESB sigue emitiendo boletos o aplicando un cambio): la app la verá al día en `/mis-reservas`. */
export const enCurso = (status: number, bookingStatus: unknown) => status === 202 || bookingStatus === 'TICKET_ISSUING' || bookingStatus === 'CHANGE_PENDING';

// -------------------------------------------------------------------------------------------------------- mis reservas

/** Primer tramo de la reserva (`BookingDetail`): de él salen la hora de salida y el vuelo cuyo estado se consulta. */
export const firstSegment = (detail: Any | undefined): Any | undefined => (detail?.['itineraries'] as Any[] | undefined)?.[0]?.['segments']?.[0];

/** Reservas cuyo vuelo ya no importa consultar. */
export const CLOSED = new Set(['CANCELLED', 'CANCELLATION_PENDING', 'FAILED']);

export function reservaResumen(item: Any, detail: Any | undefined, status: Any | undefined): Any {
  const salida = firstSegment(detail)?.['departure']?.['at'] ?? null;
  const delay = Number(status?.['delayMinutes'] ?? 0);
  return {
    bookingId: item['bookingId'],
    pnr: item['pnr'],
    estado: item['status'],
    origen: item['origin'],
    destino: item['destination'],
    salida,
    total: fromMoney(item['grandTotal']),
    vuelo: status ? { numero: status['flightNumber'], estado: status['status'], ...(delay > 0 ? { demoraMinutos: delay } : {}) } : null,
  };
}

/** Dentro de la página: de la salida más próxima a la más lejana; sin salida conocida, al final. */
export const bySalida = (a: Any, b: Any) => (a['salida'] ? Date.parse(a['salida']) : Infinity) - (b['salida'] ? Date.parse(b['salida']) : Infinity);

// --------------------------------------------------------------------------------------------------------------- voucher

/** Voucher: PNR, tramos, pasajeros (solo nombre) y pases. Nunca datos de salud, documentos ni contacto. */
export function voucher(detail: Any, passes: Any[]): Any {
  const segments = ((detail['itineraries'] as Any[] | undefined) ?? []).flatMap((option) => (option['segments'] as Any[] | undefined) ?? []);
  return {
    bookingId: detail['bookingId'],
    pnr: detail['pnr'],
    estado: detail['status'],
    tramos: segments.map((segment) => ({ segmentId: segment['segmentId'], vuelo: segment['flightNumber'], salida: extremo(segment['departure']), llegada: extremo(segment['arrival']) })),
    pasajeros: ((detail['passengers'] as Any[] | undefined) ?? []).map((p) => ({ passengerId: p['passengerId'], nombre: `${p['firstName'] ?? ''} ${p['lastName'] ?? ''}`.trim() })),
    // 1.1.0: el boleto electrónico de cada pasajero (`null` mientras se emite).
    boletos: ((detail['tickets'] as Any[] | undefined) ?? []).map((t) => ({ passengerId: t['passengerId'], numero: t['eTicketNumber'] ?? null, estado: t['status'] })),
    pases: passes.map((pass) => ({
      passengerId: pass['passengerId'],
      segmentId: pass['segmentId'],
      asiento: pass['seat'],
      ...(pass['gate'] ? { puerta: pass['gate'] } : {}),
      ...(pass['boardingGroup'] ? { grupo: pass['boardingGroup'] } : {}),
      codigo: pass['barcode'],
      tipoCodigo: pass['barcodeType'],
    })),
  };
}

// ------------------------------------------------------------------------------------------------- asientos (1.1.0)

/**
 * Mapa de asientos compacto: solo la cabina pedida (la de la tarifa: el backend no acepta un asiento de otra cabina), y de
 * cada asiento su número, si está libre y sus características (solo si tiene).
 */
export function mapaAsientos(seatMap: Any, cabina?: string): Any {
  const cabinas = ((seatMap['cabins'] as Any[] | undefined) ?? []).filter((c) => !cabina || c['cabinClass'] === cabina);
  return {
    segmentId: seatMap['segmentId'],
    cabinas: cabinas.map((c) => ({
      cabina: c['cabinClass'],
      filas: ((c['rows'] as Any[] | undefined) ?? []).map((r) => ({
        fila: r['rowNumber'],
        asientos: ((r['seats'] as Any[] | undefined) ?? []).map((s) => {
          const caracteristicas = (s['characteristics'] as string[] | undefined) ?? [];
          return { numero: s['seatNumber'], disponible: s['isAvailable'] ?? s['status'] === 'AVAILABLE', ...(caracteristicas.length ? { caracteristicas } : {}) };
        }),
      })),
    })),
  };
}

// ---------------------------------------------------------------------------------------------------- perfil (1.1.0)

/** Perfil para la app: los campos de pasajero, SIN la asistencia médica (dato de salud que la app no maneja). */
export function perfil(profile: Any): Any {
  const { defaultAssistance: _salud, updatedAt, ...datos } = profile;
  return { ...datos, actualizado: updatedAt };
}

/**
 * MS.G.Customers REEMPLAZA el perfil completo: se conserva la asistencia predeterminada que el cliente guardó en la web (la
 * app no la envía). Unir datos de dos llamadas, no una regla de negocio.
 */
export const perfilParaGuardar = (enviado: Any, actual: Any | undefined): Any => ({
  ...enviado,
  ...(actual?.['defaultAssistance'] ? { defaultAssistance: actual['defaultAssistance'] } : {}),
});

// ----------------------------------------------------------------------------------------------------------- postventa

export const cotizacion = (quote: Any) => ({
  quoteId: quote['quoteId'],
  reembolsable: quote['isRefundable'] === true,
  reembolso: dinero(quote['currency'], cents(quote['refundAmount'])),
  penalidad: dinero(quote['currency'], cents(quote['penaltyAmount'])),
  expiraEn: quote['expiresAt'],
});

export const cancelacion = (body: Any) => ({
  bookingId: body['bookingId'],
  pnr: body['pnr'],
  estado: body['status'],
  ...(body['refund'] ? { reembolso: dinero(body['refund']['currency'], cents(body['refund']['amount'])) } : {}),
});

// --------------------------------------------------------------------------------------------------------- sesión y más

export const sesion = (token: Any) => ({ token: token['access_token'], expiraEn: token['expires_in'], usuario: { nombre: token['user']?.['fullName'] ?? '', email: token['user']?.['email'] ?? '' } });

/** Solo los aeropuertos activos, con código, ciudad y país, ordenados por ciudad (para los selectores). */
export const aeropuertos = (airports: Any[]) =>
  airports
    .filter((airport) => airport['active'] !== false)
    .map((airport) => ({ codigo: airport['code'], ciudad: airport['city'], pais: airport['country'] }))
    .sort((a, b) => String(a.ciudad).localeCompare(String(b.ciudad), 'es'));
