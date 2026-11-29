import { describe, expect, it } from 'vitest';
import {
  badgeVuelo,
  cedulaValida,
  edadEn,
  errorNacimiento,
  errorPasajeros,
  rangoNacimiento,
  restarAnios,
  faltantesPasajero,
  formatoDinero,
  formatoDuracion,
  formatoFecha,
  formatoHora,
  pasajerosVacios,
  puedeCancelar,
  puedeHacerCheckIn,
  valorQr,
} from './reglas';

const AHORA = Date.parse('2026-12-01T12:00:00Z');
const enHoras = (h: number) => new Date(AHORA + h * 3_600_000).toISOString();

describe('cancelar (§6.A: nuestra política no es de 24 h)', () => {
  it('se ofrece hasta la salida si la reserva sigue activa, aunque falten menos de 24 h', () => {
    expect(puedeCancelar('CONFIRMED', enHoras(3), AHORA)).toBe(true);
    expect(puedeCancelar('CONFIRMED', enHoras(-1), AHORA)).toBe(false);
  });
  it('no se ofrece en una reserva cancelada, fallida o en cancelación, ni sin fecha de salida', () => {
    for (const estado of ['CANCELLED', 'CANCELLATION_PENDING', 'FAILED']) expect(puedeCancelar(estado, enHoras(30), AHORA)).toBe(false);
    expect(puedeCancelar('CONFIRMED', null, AHORA)).toBe(false);
  });
});

describe('check-in', () => {
  it('abre 48 h antes y cierra a la salida; solo con la reserva confirmada', () => {
    expect(puedeHacerCheckIn('CONFIRMED', enHoras(47), AHORA)).toBe(true);
    expect(puedeHacerCheckIn('CONFIRMED', enHoras(49), AHORA)).toBe(false);
    expect(puedeHacerCheckIn('CONFIRMED', enHoras(-0.1), AHORA)).toBe(false);
    expect(puedeHacerCheckIn('TICKET_ISSUING', enHoras(10), AHORA)).toBe(false);
  });
});

describe('badge del vuelo (§7)', () => {
  it('cada estado con su texto y color; uno desconocido se muestra tal cual', () => {
    expect(badgeVuelo('SCHEDULED')).toEqual({ texto: 'A tiempo', color: '#2e7d32' });
    expect(badgeVuelo('DELAYED', 25).texto).toBe('Demorado 25 min');
    expect(badgeVuelo('DEPARTED').texto).toBe('En vuelo');
    expect(badgeVuelo('CANCELLED').color).toBe('#c62828');
    expect(badgeVuelo('ALGO_NUEVO').texto).toBe('ALGO_NUEVO');
  });
});

describe('QR del voucher (§6.B)', () => {
  it('el código del pase si ya hizo check-in; si no, el PNR real', () => {
    expect(valorQr({ pnr: 'XK7P2Q', pases: [] })).toBe('BOOKING-RESERVA:XK7P2Q');
    expect(valorQr({ pnr: 'XK7P2Q', pases: [{ passengerId: 'PAX-1', segmentId: 'S', asiento: '14C', puerta: null, grupo: null, codigo: 'M1PAZ/ANA', tipoCodigo: 'PDF417' }] })).toBe('M1PAZ/ANA');
  });
});

describe('pasajeros (§7 Vuelos)', () => {
  it('al menos 1 adulto, infantes ≤ adultos y máximo 9 con asiento', () => {
    expect(errorPasajeros({ adultos: 0, jovenes: 1, ninos: 0, infantes: 0 })).toMatch(/adulto/);
    expect(errorPasajeros({ adultos: 1, jovenes: 0, ninos: 0, infantes: 2 })).toMatch(/infantes/);
    expect(errorPasajeros({ adultos: 5, jovenes: 3, ninos: 2, infantes: 0 })).toMatch(/9/);
    expect(errorPasajeros({ adultos: 2, jovenes: 0, ninos: 1, infantes: 2 })).toBeNull();
  });
  it('cada infante queda asociado a un adulto distinto', () => {
    const lista = pasajerosVacios({ adultos: 2, jovenes: 0, ninos: 1, infantes: 2 });
    expect(lista.map((p) => [p.passengerId, p.passengerType, p.associatedAdultId])).toEqual([
      ['PAX-1', 'ADULT', undefined],
      ['PAX-2', 'ADULT', undefined],
      ['PAX-3', 'CHILD', undefined],
      ['PAX-4', 'INFANT', 'PAX-1'],
      ['PAX-5', 'INFANT', 'PAX-2'],
    ]);
  });
  it('marca los campos que faltan antes de enviar', () => {
    const [vacio] = pasajerosVacios({ adultos: 1, jovenes: 0, ninos: 0, infantes: 0 });
    expect(faltantesPasajero(vacio!, VIAJE, HOY)).toEqual(['nombre', 'apellido', 'documento', 'fecha de nacimiento (Elige la fecha de nacimiento.)', 'email', 'teléfono']);
    const listo = { ...vacio!, firstName: 'Ana', lastName: 'Paz', documentType: 'PASSPORT' as const, documentNumber: 'E2EM1234567', birthDate: '1995-03-14', contact: { email: 'a@b.ec', phone: '+593 99 123 4567' } };
    expect(faltantesPasajero(listo, VIAJE, HOY)).toEqual([]);
    expect(faltantesPasajero({ ...listo, documentType: 'NATIONAL_ID', documentNumber: '1712345678' }, VIAJE, HOY)).toEqual(['cédula (no es una cédula ecuatoriana válida)']);
    expect(faltantesPasajero({ ...listo, documentExpiryDate: '2027-01-10' }, VIAJE, HOY)).toEqual(['pasaporte (vence antes del último vuelo)']);
  });
});

const HOY = '2026-11-29';
/** Ida el 15/01/2027 y vuelta el 20/01/2027. */
const VIAJE = { primero: '2027-01-15', ultimo: '2027-01-20' };

describe('fecha de nacimiento (mismas reglas que el backend: edad el día del primer vuelo)', () => {
  it('la edad se cuenta como el backend', () => {
    expect(edadEn('2012-01-15', '2027-01-15')).toBe(15);
    expect(edadEn('2012-01-16', '2027-01-15')).toBe(14);
  });
  it('el calendario solo deja elegir fechas válidas para cada tipo', () => {
    expect(rangoNacimiento('ADULT', VIAJE, HOY)).toEqual({ min: '1907-01-15', max: '2012-01-15' });
    expect(rangoNacimiento('YOUTH', VIAJE, HOY)).toEqual({ min: '2012-01-16', max: '2015-01-15' });
    expect(rangoNacimiento('CHILD', VIAJE, HOY)).toEqual({ min: '2015-01-16', max: '2025-01-15' });
    // El infante debe tener menos de 2 años también el día del ÚLTIMO vuelo, y no puede haber nacido después de hoy.
    expect(rangoNacimiento('INFANT', VIAJE, HOY)).toEqual({ min: '2025-01-21', max: HOY });
  });
  it('los ejemplos del responsable se rechazan: nacer mañana, un adulto nacido el año pasado, un joven de 1997', () => {
    expect(errorNacimiento('INFANT', '2026-11-30', VIAJE, HOY)).toMatch(/futura/);
    expect(errorNacimiento('ADULT', '2025-06-01', VIAJE, HOY)).toMatch(/adulto/);
    expect(errorNacimiento('YOUTH', '1997-05-10', VIAJE, HOY)).toMatch(/joven.*29 años/);
    expect(errorNacimiento('YOUTH', '2013-05-10', VIAJE, HOY)).toBeNull();
  });
  it('el 29 de febrero no rompe la cuenta de años', () => {
    expect(restarAnios('2028-02-29', 15)).toBe('2013-02-28');
    expect(edadEn('2013-03-01', '2028-02-29')).toBe(14);
  });
});

describe('cédula ecuatoriana (misma validación del backend)', () => {
  it('acepta una cédula con su verificador correcto y rechaza la que no', () => {
    expect(cedulaValida('1710034065')).toBe(true);
    expect(cedulaValida('1712345678')).toBe(false);
    expect(cedulaValida('9912345678')).toBe(false);
  });
});

describe('formatos', () => {
  it('dinero, hora local del aeropuerto, fecha y duración; nada inventado si falta', () => {
    expect(formatoDinero({ moneda: 'USD', total: 94.5 })).toBe('US$ 94.50');
    expect(formatoDinero(null)).toBe('Precio no disponible');
    expect(formatoHora('2026-12-09T06:05:00-05:00')).toBe('06:05');
    expect(formatoHora(null)).toBe('--:--');
    expect(formatoFecha('2026-12-09T06:05:00-05:00')).toBe('9 dic');
    expect(formatoDuracion(125)).toBe('2 h 05 min');
  });
});
