import { describe, expect, it } from 'vitest';
import { normalizarMapaAsientos, normalizarOfertas, normalizarPerfil, normalizarVoucher, type Perfil } from '../types';
import { faltantesPerfil, pasajeroDesdePerfil, pasajerosVacios } from './reglas';

/** M3 (BFF Móvil 1.1.0, APP-D6): asientos, boletos y perfil opcional. */
describe('mapa de asientos', () => {
  it('aplana las cabinas en filas y descarta asientos sin número y filas vacías', () => {
    const mapa = normalizarMapaAsientos({
      segmentId: 'SEG-1',
      cabinas: [
        {
          cabina: 'ECONOMY',
          filas: [
            { fila: 14, asientos: [{ numero: '14A', disponible: true, caracteristicas: ['WINDOW', 7] }, { numero: '14B', disponible: false }, { disponible: true }] },
            { fila: 15, asientos: [] },
          ],
        },
      ],
    });
    expect(mapa).toEqual({
      segmentId: 'SEG-1',
      filas: [{ fila: 14, asientos: [{ numero: '14A', disponible: true, caracteristicas: ['WINDOW'] }, { numero: '14B', disponible: false, caracteristicas: [] }] }],
    });
  });

  it('nunca lanza: una respuesta rara da un mapa vacío (la app avisa que se asigna en el check-in)', () => {
    expect(normalizarMapaAsientos(null)).toEqual({ segmentId: '', filas: [] });
    // `disponible` solo es true si el servidor lo dice: no se ofrece un asiento dudoso.
    expect(normalizarMapaAsientos({ cabinas: [{ filas: [{ fila: 1, asientos: [{ numero: '1A', disponible: 'true' }] }] }] }).filas[0]!.asientos[0]!.disponible).toBe(false);
  });
});

describe('tramos y boletos (1.1.0)', () => {
  it('la oferta trae cada vuelo con su segmentId; con un BFF anterior, tramos vacío', () => {
    const base = { offerId: 'O', itinerarios: [{ vuelos: ['EA101'], tarifas: [{ cabina: 'ECONOMY', precio: { moneda: 'USD', total: 80 }, cupos: 3 }] }] };
    expect(normalizarOfertas({ ofertas: [{ ...base, itinerarios: [{ ...base.itinerarios[0], tramos: [{ segmentId: 'S1', vuelo: 'EA101' }, { vuelo: 'sin id' }] }] }] })[0]!.itinerarios[0]!.tramos).toEqual([{ segmentId: 'S1', vuelo: 'EA101' }]);
    expect(normalizarOfertas({ ofertas: [base] })[0]!.itinerarios[0]!.tramos).toEqual([]);
  });

  it('el voucher trae el boleto de cada pasajero; numero null mientras se emite', () => {
    const v = normalizarVoucher({ boletos: [{ passengerId: 'PAX-1', numero: '0123456789012', estado: 'ISSUED' }, { passengerId: 'PAX-2', numero: null, estado: 'ISSUING' }] });
    expect(v.boletos).toEqual([
      { passengerId: 'PAX-1', numero: '0123456789012', estado: 'ISSUED' },
      { passengerId: 'PAX-2', numero: null, estado: 'ISSUING' },
    ]);
    expect(normalizarVoucher({}).boletos).toEqual([]);
  });
});

const PERFIL: Perfil = {
  firstName: 'Ana',
  lastName: 'Paz',
  documentType: 'NATIONAL_ID',
  documentNumber: '1710034065',
  nationality: 'EC',
  birthDate: '1990-05-20',
  gender: 'F',
  contact: { email: 'ana@example.com', phone: '+593987654321' },
};

describe('perfil opcional', () => {
  it('normaliza el perfil del BFF y nunca trae la asistencia médica (aunque viniera)', () => {
    const p = normalizarPerfil({ ...PERFIL, defaultAssistance: { wheelchair: true }, actualizado: '2026-12-01T10:00:00Z' });
    expect(p).toEqual(PERFIL);
    expect(p).not.toHaveProperty('defaultAssistance');
    expect(normalizarPerfil(null)).toBeNull();
  });

  it('un perfil completo no tiene faltantes', () => {
    expect(faltantesPerfil(PERFIL, '2026-12-01')).toEqual([]);
  });

  it('señala lo que el BFF rechazaría: cédula inválida, nacimiento futuro y teléfono sin código de país', () => {
    const faltan = faltantesPerfil({ ...PERFIL, documentNumber: '1712345678', birthDate: '2026-12-02', contact: { email: 'ana@example.com', phone: '0987654321' } }, '2026-12-01');
    expect(faltan).toEqual(['cédula (no es una cédula ecuatoriana válida)', 'fecha de nacimiento', 'teléfono (con código de país, p. ej. +593987654321)']);
  });

  it('«Viajo yo» copia el perfil al pasajero, pero no pisa un contacto ya escrito', () => {
    const [vacio] = pasajerosVacios({ adultos: 1, jovenes: 0, ninos: 0, infantes: 0 });
    const conContacto = { ...vacio!, contact: { email: 'compras@empresa.com', phone: '' } };
    const p = pasajeroDesdePerfil(conContacto, PERFIL);
    expect(p).toMatchObject({ firstName: 'Ana', lastName: 'Paz', documentNumber: '1710034065', birthDate: '1990-05-20', passengerId: vacio!.passengerId, passengerType: vacio!.passengerType });
    expect(p.contact).toEqual({ email: 'compras@empresa.com', phone: '+593987654321' });
  });
});
