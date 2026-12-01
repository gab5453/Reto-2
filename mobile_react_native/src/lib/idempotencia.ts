/**
 * `Idempotency-Key` por INTENCIÓN (guía RDA3 §5.1 y guía de vuelos): la misma clave en todos los reintentos de la MISMA
 * petición (un corte de red no crea dos reservas), y una clave nueva cuando el cliente cambia lo que envía. El ESB guarda la
 * respuesta de cada clave 24 h, también la de un 4xx (solo libera los 5xx): si el cliente corrige un dato (otro asiento tras
 * `SEAT_TAKEN`, una cédula mal escrita) y se reintentara con la misma clave y otro cuerpo, respondería
 * `409 IDEMPOTENCY_KEY_REUSED`.
 */
export interface Intencion {
  huella: string;
  clave: string;
}

/** La intención vigente si el cuerpo no cambió; si cambió (o no había), una nueva con su propia clave. */
export function intencionPara(anterior: Intencion | null, cuerpo: unknown, nuevaClave: () => string): Intencion {
  const huella = JSON.stringify(cuerpo);
  return anterior && anterior.huella === huella ? anterior : { huella, clave: nuevaClave() };
}
