import { describe, expect, it } from 'vitest';
import { aNumero, extraerLista, normalizarAeropuertos, normalizarMisReservas, normalizarOfertas, normalizarSesion, normalizarVoucher } from './index';

/** Normalizadores (guía RDA3 §4.1): toleran formas distintas, nunca lanzan y nunca inventan valores. */
describe('helpers de la guía', () => {
  it('aNumero acepta número, texto y objeto; null si no puede', () => {
    expect(aNumero(45)).toBe(45);
    expect(aNumero('119.50')).toBe(119.5);
    expect(aNumero('$1,250.50')).toBe(1250.5);
    expect(aNumero({ total: '94.5' })).toBe(94.5);
    expect(aNumero('sin precio')).toBeNull();
    expect(aNumero(undefined)).toBeNull();
  });
  it('extraerLista acepta [...], {data}, {items} o la clave indicada; cualquier otra cosa es []', () => {
    expect(extraerLista([{ a: 1 }, 'x', null])).toEqual([{ a: 1 }]);
    expect(extraerLista({ items: [{ a: 1 }] })).toEqual([{ a: 1 }]);
    expect(extraerLista({ ofertas: [{ a: 1 }] }, 'ofertas')).toEqual([{ a: 1 }]);
    expect(extraerLista('basura')).toEqual([]);
  });
});

describe('ofertas', () => {
  const itinerario = (cupos: number) => ({ itineraryId: 'I', salida: { aeropuerto: 'UIO', hora: '2026-12-09T06:00:00-05:00' }, llegada: { aeropuerto: 'GYE', hora: null }, escalas: 0, duracionMinutos: 55, vuelos: ['EA100'], tarifas: [{ cabina: 'ECONOMY', marca: 'SEMILLA', total: { moneda: 'USD', total: '89.00' }, cupos }] });

  it('la forma del BFF se conserva; el total queda como número', () => {
    const [oferta] = normalizarOfertas({ ofertas: [{ offerId: 'O1', total: { moneda: 'USD', total: '178.00' }, itinerarios: [itinerario(42)] }] });
    expect(oferta).toMatchObject({ offerId: 'O1', total: { moneda: 'USD', total: 178 }, itinerarios: [{ vuelos: ['EA100'], tarifas: [{ cupos: 42, total: { total: 89 } }] }] });
  });
  it('se descartan las ofertas sin id o con un tramo sin cabinas con cupos; un precio ausente queda null (no se inventa)', () => {
    const ofertas = normalizarOfertas({ ofertas: [{ offerId: '', itinerarios: [itinerario(1)] }, { offerId: 'O2', itinerarios: [itinerario(0)] }, { offerId: 'O3', itinerarios: [itinerario(3)] }] });
    expect(ofertas.map((o) => o.offerId)).toEqual(['O3']);
    expect(ofertas[0]!.total).toBeNull();
  });
  it('una respuesta rara no rompe la app: lista vacía', () => {
    expect(normalizarOfertas(null)).toEqual([]);
    expect(normalizarOfertas({ ofertas: 'x' })).toEqual([]);
  });
});

describe('resto de vistas', () => {
  it('aeropuertos: solo códigos IATA válidos', () => {
    expect(normalizarAeropuertos([{ codigo: 'UIO', ciudad: 'Quito', pais: 'EC' }, { codigo: 'mal' }])).toEqual([{ codigo: 'UIO', ciudad: 'Quito', pais: 'EC' }]);
  });
  it('sesión: null sin token; acepta también el formato OAuth2', () => {
    expect(normalizarSesion({ usuario: {} })).toBeNull();
    expect(normalizarSesion({ access_token: 't', expires_in: 60, usuario: { nombre: 'Ana', email: 'a@b.ec' } })).toEqual({ token: 't', expiraEn: 60, usuario: { nombre: 'Ana', email: 'a@b.ec' } });
  });
  it('mis reservas: vuelo null se respeta y el cursor llega', () => {
    const page = normalizarMisReservas({ reservas: [{ bookingId: 'b1', pnr: 'XK7P2Q', estado: 'CONFIRMED', origen: 'UIO', destino: 'GYE', salida: null, total: { moneda: 'USD', total: '79.85' }, vuelo: null }], siguienteCursor: 'c2' });
    expect(page).toEqual({ reservas: [{ bookingId: 'b1', pnr: 'XK7P2Q', estado: 'CONFIRMED', origen: 'UIO', destino: 'GYE', salida: null, total: { moneda: 'USD', total: 79.85 }, vuelo: null }], siguienteCursor: 'c2' });
  });
  it('voucher: los pases sin código se descartan (no hay QR sin contenido real)', () => {
    const voucher = normalizarVoucher({ bookingId: 'b', pnr: 'P', estado: 'CONFIRMED', tramos: [], pasajeros: [{ passengerId: 'PAX-1', nombre: 'Ana Paz' }], pases: [{ passengerId: 'PAX-1', codigo: '' }, { passengerId: 'PAX-1', segmentId: 'S', asiento: '14C', codigo: 'M1', tipoCodigo: 'PDF417' }] });
    expect(voucher.pases).toHaveLength(1);
    expect(voucher.pases[0]).toMatchObject({ codigo: 'M1', puerta: null });
  });
});
