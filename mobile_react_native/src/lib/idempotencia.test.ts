import { describe, expect, it } from 'vitest';
import { intencionPara } from './idempotencia';

describe('Idempotency-Key por intención', () => {
  let n = 0;
  const nueva = () => `clave-${++n}`;
  const cuerpo = { holdId: 'h1', pasajeros: [{ passengerId: 'PAX-1', documentNumber: 'E2EM1' }], paymentReference: 'PAY-1' };

  it('★ el mismo cuerpo reutiliza la clave (doble toque o corte de red: una sola reserva)', () => {
    const primera = intencionPara(null, cuerpo, nueva);
    expect(intencionPara(primera, structuredClone(cuerpo), nueva)).toBe(primera);
  });

  it('★ si el cliente corrige un dato (otro asiento, otra cédula), la clave es NUEVA: si no, el ESB respondería IDEMPOTENCY_KEY_REUSED', () => {
    const primera = intencionPara(null, cuerpo, nueva);
    const corregida = intencionPara(primera, { ...cuerpo, pasajeros: [{ passengerId: 'PAX-1', documentNumber: 'E2EM2' }] }, nueva);
    expect(corregida.clave).not.toBe(primera.clave);
  });
});
