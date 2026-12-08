import { describe, expect, it } from 'vitest';
import { mergeFirstPage } from './admin-bookings';

describe('actualización automática de Reservas del panel', () => {
  const b = (bookingId: string, status = 'CONFIRMED') => ({ bookingId, status });

  it('una venta nueva aparece arriba y lo cargado con «Ver más» se conserva, sin duplicados', () => {
    const loaded = [b('3'), b('2'), b('1')];
    expect(mergeFirstPage(loaded, [b('4'), b('3')]).map((x) => x.bookingId)).toEqual(['4', '3', '2', '1']);
  });

  it('el estado de una reserva ya listada se actualiza (la versión nueva reemplaza a la vieja)', () => {
    const merged = mergeFirstPage([b('2', 'TICKET_ISSUING'), b('1')], [b('2', 'CANCELLED')]);
    expect(merged).toEqual([b('2', 'CANCELLED'), b('1')]);
  });
});
