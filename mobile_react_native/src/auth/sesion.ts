import * as Crypto from 'expo-crypto';
import * as SecureStore from 'expo-secure-store';
import type { Sesion, Usuario } from '../types';

/**
 * Sesión del cliente (APP-D1): el token se guarda CIFRADO en el teléfono (`expo-secure-store`, Keystore de Android) hasta que
 * vence o el usuario sale, como `sessionStorage` en la web. Nunca va a los logs. La huella del dispositivo
 * (`X-Device-Fingerprint`, obligatoria para buscar) es un UUID por instalación, también aquí.
 */
const CLAVE_SESION = 'ecoairlines.sesion';
const CLAVE_HUELLA = 'ecoairlines.huella';

export interface SesionGuardada {
  token: string;
  /** Epoch en ms: pasado este momento la sesión ya no sirve. */
  venceEn: number;
  usuario: Usuario;
}

/** La sesión vigente en memoria: la lee el cliente HTTP en cada petición. */
let actual: SesionGuardada | null = null;
let huella: string | null = null;

export const sesionActual = () => (actual && actual.venceEn > Date.now() ? actual : null);
export const huellaActual = () => huella;

/** Margen para no usar un token que vence en medio de una compra. */
const MARGEN_MS = 60_000;

export async function cargarSesion(): Promise<SesionGuardada | null> {
  try {
    huella = await SecureStore.getItemAsync(CLAVE_HUELLA);
    if (!huella) {
      huella = Crypto.randomUUID();
      await SecureStore.setItemAsync(CLAVE_HUELLA, huella);
    }
    const texto = await SecureStore.getItemAsync(CLAVE_SESION);
    const guardada = texto ? (JSON.parse(texto) as SesionGuardada) : null;
    if (!guardada?.token || !(guardada.venceEn > Date.now() + MARGEN_MS)) {
      await borrarSesion();
      return null;
    }
    actual = guardada;
    return guardada;
  } catch {
    // Un almacén ilegible (datos viejos, otra versión): se empieza sin sesión en lugar de fallar.
    actual = null;
    huella = huella ?? Crypto.randomUUID();
    return null;
  }
}

export async function guardarSesion(sesion: Sesion): Promise<SesionGuardada> {
  const guardada: SesionGuardada = { token: sesion.token, venceEn: Date.now() + sesion.expiraEn * 1000, usuario: sesion.usuario };
  actual = guardada;
  await SecureStore.setItemAsync(CLAVE_SESION, JSON.stringify(guardada));
  return guardada;
}

export async function borrarSesion(): Promise<void> {
  actual = null;
  await SecureStore.deleteItemAsync(CLAVE_SESION).catch(() => undefined);
}
