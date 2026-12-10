/**
 * URLs de la app (guía RDA3 §5): se fijan con variables `EXPO_PUBLIC_*` en `.env` (ver `.env.example`), sin tocar el código.
 * Todo lo que va aquí queda dentro del APK: solo datos públicos (la clave de la pasarela es la PÚBLICA, `pk_test_…`).
 */
const NUBE = 'https://ecoairlines-reto2.northcentralus.cloudapp.azure.com';

/** BFF Móvil de EcoAirlines (`contract/bff-movil.openapi.yaml`): la única API del sistema que usa la app. */
export const API_URL = (process.env.EXPO_PUBLIC_API_URL ?? `${NUBE}/api/bff/movil`).replace(/\/+$/, '');

/** Payment API simulada (sistema externo, como Stripe): la tarjeta va del teléfono a la pasarela, nunca al BFF. */
export const PAYMENT_API_URL = (process.env.EXPO_PUBLIC_PAYMENT_API_URL ?? `${NUBE}/payment-api`).replace(/\/+$/, '');
export const PAYMENT_PUBLIC_KEY = process.env.EXPO_PUBLIC_PAYMENT_PUBLIC_KEY ?? '';

/** Plazos (guía §5): lecturas 20 s; reservas, check-in y cancelaciones 45 s. */
export const TIMEOUT_LECTURA = 20_000;
export const TIMEOUT_ESCRITURA = 45_000;

/** Sondeo silencioso de las listas (guía §6.D). */
export const SONDEO_MS = 12_000;

/**
 * Asientos: elegir no los aparta, así que la app vuelve a mirar el mapa para quitar los que otro cliente acaba de reservar.
 * Con el selector abierto, cada 5 s; con el selector cerrado (pantalla Confirmación), cada 10 s. Por usuario son a lo sumo
 * 12 consultas por minuto en cada caso, lejos del límite del mapa de asientos (60/min) y del general (300/min).
 */
export const SONDEO_ASIENTOS_MS = 5_000;
export const SONDEO_ASIENTOS_CONFIRMACION_MS = 10_000;
