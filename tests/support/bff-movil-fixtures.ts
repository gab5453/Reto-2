/**
 * Respuestas de los MS de respuesta con la forma EXACTA del contrato v2 (`vuelos-openapi-v2.yaml`), para las pruebas del BFF
 * Móvil (BFF-2): las del propio BFF, las del gateway y la comparación de tamaños web vs. móvil. Código de pruebas compartido
 * (como `response-service.ts`): solo lo importan los `test/` de los servicios y `tests/`.
 */
type Any = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any

export const BOOKING_ID = '7c9e6679-7425-40de-944b-e07fc1f90ae7';
export const OTHER_BOOKING_ID = '0b5e2f1a-3c4d-4e5f-8a9b-1c2d3e4f5a6b';
export const HOLD_ID = '3f1c2a9e-8b7d-4c21-9f0a-6e5d4c3b2a10';

const money = (total: string, currency = 'USD') => ({ currency, baseFare: (Number(total) * 0.82).toFixed(2), taxes: (Number(total) * 0.18).toFixed(2), total });

/** Una fecha `days` días en el futuro, con la hora local de Ecuador (`-05:00`), como la devuelve MS.G.Offers. */
export function localAt(days: number, hour: number, minute = 0): string {
  const date = new Date(Date.now() + days * 86_400_000).toISOString().slice(0, 10);
  return `${date}T${String(hour).padStart(2, '0')}:${String(minute).padStart(2, '0')}:00-05:00`;
}

const CABINS = [
  { cabinClass: 'ECONOMY', fareBrand: 'SEMILLA', factor: 1 },
  { cabinClass: 'PREMIUM_ECONOMY', fareBrand: 'BROTE', factor: 1.4 },
  { cabinClass: 'BUSINESS', fareBrand: 'BOSQUE', factor: 2.3 },
  { cabinClass: 'FIRST', fareBrand: 'DOSEL', factor: 3.5 },
];

function segment(flightNumber: string, from: string, to: string, days: number, hour: number): Any {
  return {
    segmentId: `SEG-${flightNumber}-${localAt(days, hour).slice(0, 10).replace(/-/g, '')}`,
    flightNumber,
    departure: { iataCode: from, at: localAt(days, hour), terminal: 'Nacional' },
    arrival: { iataCode: to, at: localAt(days, hour + 1), terminal: 'Nacional' },
    layoverMinutes: null,
    marketingCarrier: 'EA',
    operatingCarrier: 'EA',
    aircraft: 'Airbus A320neo',
    durationMinutes: 55,
    status: 'SCHEDULED',
  };
}

/** `availableSeats` por cabina (la última sin cupos, para comprobar que el BFF la quita). */
function pricing(base: number, seats: number[]): Any[] {
  return CABINS.map((cabin, index) => ({
    cabinClass: cabin.cabinClass,
    fareBrand: cabin.fareBrand,
    availableSeats: seats[index] ?? 0,
    fareRules: { isRefundable: index >= 2, isChangeable: index >= 1 },
    baggageAllowance: { personalItemIncluded: true, carryOnIncluded: 1, checkedBaggageIncluded: index },
    extraCheckedBaggagePrice: money('35.00'),
    pricePerPassengerType: [
      { passengerType: 'ADULT', price: money((base * cabin.factor).toFixed(2)) },
      { passengerType: 'CHILD', price: money((base * cabin.factor * 0.75).toFixed(2)) },
    ],
  }));
}

function itinerary(id: string, segments: Any[], base: number, seats: number[]): Any {
  return { itineraryId: id, totalDurationMinutes: segments.length * 55 + (segments.length - 1) * 60, stopsCount: segments.length - 1, segments, pricingOptions: pricing(base, seats) };
}

/**
 * `SearchResponse` de MS.Vuelos: `outbound` vuelos de ida × `inbound` de regreso (ida y vuelta: todas las combinaciones, como
 * MS.G.Offers), cada itinerario con las 4 cabinas.
 */
export function searchResponse(outbound = 4, inbound = 3): Any {
  const out = Array.from({ length: outbound }, (_, i) => itinerary(`ITI-O${i}`, [segment(`EA${100 + i}`, 'UIO', 'GYE', 10, 6 + i * 3)], 89 + i * 7, [42, 12, 6, 0]));
  const back = Array.from({ length: inbound }, (_, i) => itinerary(`ITI-R${i}`, [segment(`EA${200 + i}`, 'GYE', 'UIO', 14, 7 + i * 3)], 95 + i * 5, [38, 9, 4, 0]));
  const offers = inbound
    ? out.flatMap((o, i) => back.map((r, j) => ({ offerId: `OFF-UIO-GYE-${i}${j}`, airline: { code: 'EA', name: 'EcoAirlines' }, itineraries: [o, r], grandTotal: money((178 + i * 7 + j * 5).toFixed(2)) })))
    : out.map((o, i) => ({ offerId: `OFF-UIO-GYE-${i}`, airline: { code: 'EA', name: 'EcoAirlines' }, itineraries: [o], grandTotal: money((89 + i * 7).toFixed(2)) }));
  return { totalOffers: offers.length, offers };
}

export const TOKEN_RESPONSE = (role: 'CUSTOMER' | 'ADMIN' = 'CUSTOMER') => ({
  access_token: 'eyJ.token.de-prueba',
  token_type: 'Bearer',
  expires_in: 3600,
  scope: 'flights:read flights:hold flights:book flights:cancel ecoairlines:profile',
  user: { sub: '1f0a2b3c-4d5e-4f60-8a7b-9c0d1e2f3a4b', fullName: 'Ana Paz', email: 'ana.paz@ecoairlines.test', role },
});

export const AIRPORTS = [
  { code: 'UIO', city: 'Quito', name: 'Mariscal Sucre', country: 'EC', lat: -0.12, lon: -78.36, utcOffsetMinutes: -300, active: true },
  { code: 'GYE', city: 'Guayaquil', name: 'José Joaquín de Olmedo', country: 'EC', lat: -2.16, lon: -79.88, utcOffsetMinutes: -300, active: true },
  { code: 'MEC', city: 'Manta', name: 'Eloy Alfaro', country: 'EC', lat: -0.95, lon: -80.68, utcOffsetMinutes: -300, active: false },
  { code: 'CUE', city: 'Cuenca', name: 'Mariscal Lamar', country: 'EC', lat: -2.89, lon: -78.98, utcOffsetMinutes: -300, active: true },
];

export const HOLD_RESPONSE = { holdId: HOLD_ID, status: 'HELD', expiresAt: '2026-12-01T10:15:00Z', ttlMinutes: 15, lockedPrice: money('178.00'), _links: { self: { href: `/api/v2/vuelos/offers/hold/${HOLD_ID}`, method: 'GET' } } };

export const PASSENGER = {
  passengerId: 'PAX-1',
  passengerType: 'ADULT',
  firstName: 'Ana',
  lastName: 'Paz',
  documentType: 'NATIONAL_ID',
  documentNumber: '1723456789',
  nationality: 'EC',
  birthDate: '1995-03-14',
  gender: 'F',
  contact: { email: 'ana.paz@ecoairlines.test', phone: '+593987654321' },
};

/** `BookingDetail` de MS.Reservas, con la salida a `days` días. */
export function bookingDetail(bookingId = BOOKING_ID, days = 10, status = 'CONFIRMED'): Any {
  return {
    bookingId,
    pnr: bookingId === BOOKING_ID ? 'XK7P2Q' : 'MN4R8T',
    status,
    grandTotal: money('178.00'),
    createdAt: '2026-11-20T15:00:00Z',
    updatedAt: '2026-11-20T15:01:00Z',
    holdId: HOLD_ID,
    paymentReference: 'PAY-WEB-000981',
    salesChannel: { channelType: 'WEB' },
    itineraries: [itinerary('ITI-O0', [segment(days > 0 ? 'EA100' : 'EA900', 'UIO', 'GYE', days, 6)], 89, [42, 12, 6, 0]), itinerary('ITI-R0', [segment('EA200', 'GYE', 'UIO', days + 4, 7)], 95, [38, 9, 4, 0])],
    passengers: [{ ...PASSENGER, assignedSeats: [{ segmentId: 'SEG-EA100', seatNumber: '14C' }] }],
    tickets: [{ ticketId: 'TKT-A1B2C3D4E5F6', bookingId, passengerId: 'PAX-1', passengerName: 'ANA PAZ', eTicketNumber: '2391234567890', status: 'ISSUED', issuedAt: '2026-11-20T15:01:00Z', segments: [] }],
    changes: [],
    _links: { self: { href: `/api/v2/vuelos/bookings/${bookingId}`, method: 'GET' } },
  };
}

/** `BookingListResponse`: una reserva próxima (10 días) y otra pasada, ambas confirmadas. */
export const bookingList = (): Any => ({
  nextCursor: 'cursor-2',
  items: [
    { bookingId: OTHER_BOOKING_ID, pnr: 'MN4R8T', status: 'CONFIRMED', origin: 'UIO', destination: 'GYE', departureDate: localAt(-20, 6).slice(0, 10), grandTotal: money('150.00'), _links: {} },
    { bookingId: BOOKING_ID, pnr: 'XK7P2Q', status: 'CONFIRMED', origin: 'UIO', destination: 'GYE', departureDate: localAt(10, 6).slice(0, 10), grandTotal: money('178.00'), _links: {} },
  ],
});

export const flightStatus = (flightNumber = 'EA100', delayMinutes = 0, status = 'SCHEDULED'): Any => ({
  flightNumber,
  date: localAt(10, 6).slice(0, 10),
  marketingCarrier: 'EA',
  operatingCarrier: 'EA',
  departure: { iataCode: 'UIO', terminal: 'Nacional', gate: 'A4', scheduledAt: localAt(10, 6), estimatedAt: null, actualAt: null },
  arrival: { iataCode: 'GYE', terminal: 'Nacional', gate: null, scheduledAt: localAt(10, 7), estimatedAt: null, actualAt: null },
  aircraft: 'Airbus A320neo',
  status,
  delayMinutes,
  updatedAt: '2026-11-28T12:00:00Z',
});

export const BOARDING_PASSES = {
  bookingId: BOOKING_ID,
  boardingPasses: [{ passengerId: 'PAX-1', segmentId: 'SEG-EA100', seat: '14C', boardingGroup: 'B', boardingPosition: '23', gate: 'A4', barcode: 'M1PAZ/ANA            EXK7P2Q UIOGYEEA 0100 324Y014C0023 100', barcodeType: 'PDF417' }],
};

export const CHECK_IN_RESPONSE = { bookingId: BOOKING_ID, status: 'COMPLETED', checkedInPassengers: [{ passengerId: 'PAX-1', status: 'CHECKED_IN', segments: [{ segmentId: 'SEG-EA100', seat: '14C', status: 'CHECKED_IN' }] }] };

export const QUOTE = { quoteId: 'QTE-55102', isRefundable: true, refundAmount: '94.5', penaltyAmount: '25.00', currency: 'USD', expiresAt: '2026-12-01T10:30:00Z' };

export const CANCELLED = {
  bookingId: BOOKING_ID,
  pnr: 'XK7P2Q',
  status: 'CANCELLED',
  cancelledAt: '2026-12-01T10:20:00Z',
  reasonCode: 'CUSTOMER_REQUEST',
  refund: { refundId: 'REF-VUE-3302', amount: '94.50', penaltyAmount: '25.00', currency: 'USD', percentage: 79.1, originalPaymentReference: 'PAY-WEB-000981', status: 'CALCULATED' },
  ticketsVoided: ['TKT-A1B2C3D4E5F6'],
  inventoryRestoration: { status: 'RESTORED', seatsReleased: 1, newSeatStatus: 'AVAILABLE' },
  message: 'Reserva cancelada.',
};

/** Un ProblemDetails como el que devuelve un MS de respuesta. */
export const msProblem = (status: number, code: string, title: string, extra: Any = {}) => ({ type: 'about:blank', title, status, code, instance: '/api/v2/x', correlation_id: 'corr-ms', timestamp: '2026-11-29T00:00:00.000Z', ...extra });

/** `SeatMapResponse` de MS.Vuelos (1.1.0): dos cabinas, una fila con un asiento libre de ventana y uno ocupado. */
export const SEAT_MAP = {
  segmentId: 'SEG-EA100',
  cabins: [
    {
      cabinClass: 'ECONOMY',
      rows: [
        {
          rowNumber: 14,
          seats: [
            { seatNumber: '14A', isAvailable: true, status: 'AVAILABLE', characteristics: ['WINDOW'] },
            { seatNumber: '14B', isAvailable: false, status: 'BOOKED', characteristics: [] },
          ],
        },
      ],
    },
    { cabinClass: 'BUSINESS', rows: [{ rowNumber: 2, seats: [{ seatNumber: '2A', isAvailable: true, status: 'AVAILABLE', characteristics: ['WINDOW', 'EXTRA_LEGROOM'] }] }] },
  ],
};

/** `CustomerProfile` de MS.Clientes, con la asistencia predeterminada que el cliente guardó en la web (dato de salud). */
export const PROFILE = {
  firstName: 'Ana',
  lastName: 'Paz',
  documentType: 'PASSPORT',
  documentNumber: 'E2EM1234567',
  nationality: 'EC',
  documentExpiryDate: '2031-05-31',
  birthDate: '1995-03-14',
  gender: 'F',
  contact: { email: 'ana.paz@ecoairlines.test', phone: '+593987654321' },
  defaultAssistance: { type: 'WHEELCHAIR', needsCompanion: true, notes: 'Silla de ruedas hasta la puerta' },
  updatedAt: '2026-11-30T15:00:00Z',
};
