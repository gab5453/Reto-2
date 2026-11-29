/** URLs configurables con variables de Vite (ver `.env.example`). */
/**
 * Origen del gateway (sin ruta). La web accede al sistema SOLO por GraphQL (D23), a través de sus dos BFF (BFF-3, D58): el del
 * cliente y el del panel. `VITE_GRAPHQL_URL` (la URL de antes de BFF-3, `…/api/graphql`) se sigue aceptando: se usa su origen.
 */
const LEGACY_GRAPHQL_URL = import.meta.env.VITE_GRAPHQL_URL as string | undefined;
export const GATEWAY_URL = ((import.meta.env.VITE_GATEWAY_URL as string | undefined) ?? LEGACY_GRAPHQL_URL?.replace(/\/api\/graphql\/?$/, '') ?? 'http://localhost:8088').replace(/\/+$/, '');

/** BFF de cada parte de la web: `web` = páginas del cliente (`contract/bff-web.graphql`), `admin` = panel (`contract/bff-admin.graphql`). */
export const BFF_URLS = {
  web: `${GATEWAY_URL}/api/bff/web/graphql`,
  admin: `${GATEWAY_URL}/api/bff/admin/graphql`,
} as const;
/** Payment API simulada (D7, D49): la tarjeta va del navegador a la pasarela; a EcoAirlines solo llega la referencia del pago. */
export const PAYMENT_API_URL = (import.meta.env.VITE_PAYMENT_API_URL as string | undefined) ?? 'http://localhost:4010';
/** Clave PÚBLICA de la pasarela (`pk_test_…`): está pensada para el navegador. La secreta (`sk_test_…`) nunca llega aquí. */
export const PAYMENT_PUBLIC_KEY = (import.meta.env.VITE_PAYMENT_PUBLIC_KEY as string | undefined) ?? 'pk_test_dev_solo_local_ecoairlines_0001';

export const BRAND = {
  name: 'EcoAirlines',
  tagline: 'Vuela a donde sueñas, cuidando el planeta',
} as const;
