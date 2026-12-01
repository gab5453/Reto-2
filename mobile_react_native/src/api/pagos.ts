import axios from 'axios';
import * as Crypto from 'expo-crypto';
import { PAYMENT_API_URL, PAYMENT_PUBLIC_KEY, TIMEOUT_ESCRITURA, TIMEOUT_LECTURA } from '../config';
import { aNumero, esObjeto, extraerLista, primerTexto } from '../types';

/**
 * Payment API simulada (`contract/payment-api.openapi.yaml`): un sistema EXTERNO, como Stripe. La app tokeniza la tarjeta y
 * autoriza el monto con la clave PÚBLICA (`pk_test_…`); al BFF Móvil solo llega `paymentReference` y el ESB captura el monto
 * exacto en la saga. El número y el CVV viajan una sola vez, a la pasarela: no se guardan ni se registran en la app.
 */
const pasarela = axios.create({
  baseURL: PAYMENT_API_URL,
  timeout: TIMEOUT_LECTURA,
  headers: { 'Content-Type': 'application/json', Accept: 'application/json', 'X-Api-Key': PAYMENT_PUBLIC_KEY },
});
pasarela.interceptors.request.use((config) => {
  config.headers.set('X-Correlation-Id', Crypto.randomUUID());
  return config;
});

export interface Tarjeta {
  titular: string;
  /** Solo dígitos. */
  numero: string;
  mes: number;
  anio: number;
  cvv: string;
}

export interface TarjetaDePrueba {
  etiqueta: string;
  numero: string;
  resultado: string;
  cvv: string;
  mes: number;
  anio: number;
}

/** Tarjetas del entorno de prueba de la pasarela (botón «Usar tarjeta de prueba»): vienen de la API, no se inventan. */
export async function tarjetasDePrueba(): Promise<TarjetaDePrueba[]> {
  return extraerLista((await pasarela.get('/test-cards')).data).map((raw) => ({
    etiqueta: primerTexto(raw, ['label']) ?? 'Tarjeta de prueba',
    numero: primerTexto(raw, ['number']) ?? '',
    resultado: primerTexto(raw, ['expectedResult']) ?? '',
    cvv: primerTexto(raw, ['cvv']) ?? '123',
    mes: aNumero(raw['expMonth']) ?? 12,
    anio: aNumero(raw['expYear']) ?? new Date().getFullYear() + 2,
  }));
}

export interface Autorizacion {
  paymentReference: string | null;
  estado: string;
  /** `card_declined` / `insufficient_funds` cuando la pasarela rechaza (no es un error: hay que pedir otra tarjeta). */
  rechazo: string | null;
}

/**
 * Un intento de pago: la MISMA tarjeta y el mismo monto. Guarda el token de la tarjeta y la `Idempotency-Key` para que un
 * reintento (p. ej. se cortó la red justo al autorizar) repita la misma autorización en la pasarela en vez de crear otra
 * (guía de vuelos: «una sola Idempotency-Key por compra»). Si el cliente cambia la tarjeta o el monto, empieza otro intento:
 * con la misma clave y otro token la pasarela respondería 409.
 */
export interface IntentoPago {
  huella: string;
  clave: string;
  token: string | null;
}

const huellaDe = (t: Tarjeta, monto: { moneda: string; total: number }) => [t.titular.trim(), t.numero, t.mes, t.anio, t.cvv, monto.moneda, monto.total.toFixed(2)].join('|');

/** El intento vigente si la tarjeta y el monto no cambiaron; si no, uno nuevo. Nunca guarda la tarjeta: solo su huella en memoria. */
export function intentoPara(anterior: IntentoPago | null, tarjeta: Tarjeta, monto: { moneda: string; total: number }): IntentoPago {
  const huella = huellaDe(tarjeta, monto);
  return anterior && anterior.huella === huella ? anterior : { huella, clave: Crypto.randomUUID(), token: null };
}

/** Tokeniza la tarjeta (una vez por intento) y autoriza el monto exacto del hold con la clave del intento. */
export async function autorizarPago(tarjeta: Tarjeta, monto: { moneda: string; total: number }, descripcion: string, intento: IntentoPago): Promise<Autorizacion> {
  if (!intento.token) {
    const metodo: unknown = (
      await pasarela.post('/payment-methods', { holderName: tarjeta.titular, number: tarjeta.numero, expMonth: tarjeta.mes, expYear: tarjeta.anio, cvv: tarjeta.cvv })
    ).data;
    intento.token = esObjeto(metodo) ? primerTexto(metodo, ['token']) : null;
    if (!intento.token) throw new Error('La pasarela no devolvió el token de la tarjeta.');
  }
  const pago: unknown = (
    await pasarela.post(
      '/payments',
      { paymentMethodToken: intento.token, amount: { currency: monto.moneda, total: monto.total.toFixed(2) }, description: descripcion.slice(0, 120) },
      { timeout: TIMEOUT_ESCRITURA, headers: { 'Idempotency-Key': intento.clave } },
    )
  ).data;
  const raw = esObjeto(pago) ? pago : {};
  return { paymentReference: primerTexto(raw, ['paymentReference']), estado: primerTexto(raw, ['status']) ?? 'DESCONOCIDO', rechazo: primerTexto(raw, ['declineCode']) };
}
