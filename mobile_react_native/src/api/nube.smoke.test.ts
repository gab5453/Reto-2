import { describe, expect, it, vi } from 'vitest';

// El `crypto` global de Node (la app no lleva los tipos de Node: se declara solo lo que se usa).
const randomUUID = () => (globalThis as unknown as { crypto: { randomUUID(): string } }).crypto.randomUUID();

/**
 * Prueba de humo de la capa de API de la app CONTRA LA NUBE (solo lectura): `NUBE=1 npx vitest run src/api/nube.smoke.test.ts`.
 * Usa el mismo código que el teléfono (cliente, normalizadores); solo se reemplazan los módulos nativos de Expo. No corre por
 * defecto. Usuario de prueba: `NUBE_EMAIL` y `NUBE_PASSWORD` (por defecto el demo sembrado en la nube).
 */
vi.mock('expo-crypto', () => ({ randomUUID }));
const almacen = new Map<string, string>();
vi.mock('expo-secure-store', () => ({
  getItemAsync: async (k: string) => almacen.get(k) ?? null,
  setItemAsync: async (k: string, v: string) => void almacen.set(k, v),
  deleteItemAsync: async (k: string) => void almacen.delete(k),
}));

describe.skipIf(!process.env['NUBE'])('app contra la nube (solo lectura)', () => {
  it('ingresa, lista aeropuertos, busca, ve sus reservas y un voucher', async () => {
    const { cargarSesion, guardarSesion } = await import('../auth/sesion');
    const api = await import('./movil');
    await cargarSesion(); // genera la huella del dispositivo
    await guardarSesion(await api.iniciarSesion(process.env['NUBE_EMAIL'] ?? 'demo@ecoairlines.test', process.env['NUBE_PASSWORD'] ?? 'EcoDemo2026'));

    const aeropuertos = await api.listarAeropuertos();
    expect(aeropuertos.length).toBeGreaterThan(0);

    const fecha = new Date(Date.now() + 41 * 86_400_000).toISOString().slice(0, 10);
    const ofertas = await api.buscarVuelos({ origen: 'UIO', destino: 'GYE', fechaIda: fecha, pasajeros: { adultos: 2, jovenes: 0, ninos: 1, infantes: 0 } });
    console.log(`ofertas UIO→GYE ${fecha}: ${ofertas.length}`, JSON.stringify(ofertas[0]?.itinerarios[0]?.tarifas[0]));
    for (const o of ofertas) for (const it of o.itinerarios) for (const t of it.tarifas) expect(t.cupos).toBeGreaterThan(0);

    const mis = await api.listarMisReservas();
    console.log(`mis reservas: ${mis.reservas.length}, cursor: ${mis.siguienteCursor ? 'sí' : 'no'}`);
    if (mis.reservas[0]) {
      const voucher = await api.obtenerVoucher(mis.reservas[0].bookingId);
      expect(voucher.pnr).toBe(mis.reservas[0].pnr);
      console.log(`voucher ${voucher.pnr}: ${voucher.tramos.length} tramo(s), ${voucher.pases.length} pase(s)`);
    }
  }, 60_000);
});
