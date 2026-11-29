import { bySalida, cents, dinero, groupCents, ofertas } from './views.js';

/** Vistas del BFF Móvil: los casos borde de las funciones puras (los de punta a punta están en `test/movil.spec.ts`). */
describe('vistas del BFF Móvil', () => {
  it('importes: en centavos sin errores de punto flotante y siempre con 2 decimales', () => {
    expect(cents('0.1') + cents('0.2')).toBe(30);
    expect(dinero('USD', cents('94.5'))).toEqual({ moneda: 'USD', total: '94.50' });
    expect(dinero(undefined, 0)).toEqual({ moneda: 'USD', total: '0.00' });
  });

  it('precio del grupo: cada tipo de pasajero por su cantidad; un tipo sin pasajeros no suma', () => {
    const pricing = {
      pricePerPassengerType: [
        { passengerType: 'ADULT', price: { total: '100.10' } },
        { passengerType: 'INFANT', price: { total: '10.00' } },
        { passengerType: 'YOUTH', price: { total: '80.00' } },
      ],
    };
    expect(groupCents(pricing, { adultos: 2, infantes: 1 })).toBe(21_020);
  });

  it('una oferta con un itinerario sin ninguna cabina con cupos no llega al teléfono (no se podría comprar)', () => {
    const option = (seats: number) => ({ itineraryId: 'I', segments: [{ flightNumber: 'EA1', departure: {}, arrival: {} }], pricingOptions: [{ cabinClass: 'ECONOMY', fareBrand: 'SEMILLA', availableSeats: seats, pricePerPassengerType: [] }] });
    const search = { offers: [{ offerId: 'A', itineraries: [option(3), option(0)] }, { offerId: 'B', itineraries: [option(3), option(1)] }] };
    expect(ofertas(search, { adultos: 1 }).ofertas.map((o: { offerId: string }) => o.offerId)).toEqual(['B']);
  });

  it('orden de mis reservas: por salida, y las que no tienen salida al final', () => {
    const list = [{ salida: null }, { salida: '2026-12-10T06:00:00-05:00' }, { salida: '2026-12-01T06:00:00-05:00' }];
    expect(list.sort(bySalida).map((r) => r.salida)).toEqual(['2026-12-01T06:00:00-05:00', '2026-12-10T06:00:00-05:00', null]);
  });
});
