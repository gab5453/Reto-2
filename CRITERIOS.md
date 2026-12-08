# CRITERIOS — Estado de los Retos 2 y 3 frente a sus requisitos

Revisión del **07/12/2026** sobre la rama `feature/v2-microservicios` (producción: `d6f8e71`; app móvil: `0c91dc0`). Cada requisito
tiene su evidencia verificable en el repositorio o en la nube.

- ✅ **Cumple**: implementado y verificado.
- 🟡 **Parcial**: implementado, pero falta algo que no depende solo de nosotros, o una verificación.
- ❌ **No cumple**.

Los requisitos salen de cinco fuentes: el **enunciado del Reto 3** (semanas 12 a 16), la **guía oficial RDA3** de la app móvil, el
**ingeniero** (tecnologías y los 4 BFF), el **contrato de Vuelos v2** del grupo de Booking y las **mejoras propias** aprobadas
(`PLAN/PLAN.md` §0). La rúbrica del Reto 1 está en `historico/reto1/CRITERIOS.md`.

---

## 0. Reto 3 (semanas 12 a 16)

| # | Requisito del enunciado | Estado | Evidencia |
|---|-------------------------|:------:|-----------|
| R3-1 | Mantener la arquitectura de **microservicios** | ✅ | Las capas del Reto 2 intactas (9 MS.G, ESB, 5 MS de respuesta) más **4 BFF** (D58–D62). `tests/arquitectura-v2/` sigue en verde |
| R3-2 | Conservar la **integración con Booking** | 🟡 | Contrato v2 sin cambios, conformidad 54/54 y stock a Booking en cada cambio. Siguen pendientes de Booking los webhooks en real (C-5, C-7) |
| R3-3 | Migrar el frontend del marketplace a **React Native** (según sorteo) | ✅ | `mobile_react_native/` (Expo SDK 58): buscar, reservar con pago, mis reservas, voucher con QR, check-in, cancelar, perfil opcional y asientos (`PLAN/PLAN_RETO3_APP.md`). APK con EAS probado en un celular real |
| R3-4 | Mantener **operativo el módulo administrativo** | ✅ | Panel web por el BFF Admin (`/api/bff/admin/graphql`); humo del 01/12 en la nube. Desde el 07/12 la lista de reservas y los indicadores se actualizan solos |
| R3-5 | Reforzar **interoperabilidad, resiliencia y confiabilidad** | ✅ | Interoperabilidad: §0.1. Resiliencia: §0.2 |
| R3-6 | **Desplegar públicamente** la solución | ✅ | `https://ecoairlines-reto2.northcentralus.cloudapp.azure.com` (API, Swagger, Grafana), web en Azure Static Web Apps, APK por enlace de EAS |
| R3-7 | Seguridad, monitoreo y pruebas | ✅ | §5; la app guarda la sesión cifrada y nunca maneja datos de salud ni la tarjeta completa |

### 0.1 Interoperabilidad (semana 12)

Detalle y ejemplos: `Informacion_General/Cuaderno.md`, «Semana 12».

| Nivel | Estado | Evidencia |
|-------|:------:|-----------|
| Técnica | ✅ | REST, gRPC, SOAP, GraphQL (HTTP y WebSocket), AMQP; TLS en la única puerta pública (Caddy) |
| Sintáctica | ✅ | OpenAPI 3.0.3, proto3, WSDL 1.1 + XSD, AsyncAPI 3.0 + CloudEvents 1.0, ProblemDetails (RFC 7807); RFC 3339, ISO 4217 (dinero como texto decimal), IATA, ISO 3166-1, E.164 |
| Semántica | ✅ | Enumeraciones del contrato v2, dueño desde el token, `X-Correlation-Id` en todos los protocolos, `code` de error estables (gRPC y SOAP traducidos sin perderlo), eventos de Booking traducidos a acciones del dominio, traducción por cliente en los BFF |
| Normalización y evolución | ✅ | Normalizadores en la app, copias de lectura, *outbox*; BFF Móvil 1.0.0 → 1.1.0 solo aditivo |

### 0.2 Resiliencia y confiabilidad

| Mecanismo | Estado | Dónde |
|-----------|:------:|-------|
| *Circuit breaker* por servicio | ✅ | `packages/shared/src/clients/circuit-breaker.ts` (ESB, MS de respuesta y BFF Móvil) |
| Plazos y respuesta `202` si la saga no alcanza (timeout de 5 s de Booking) | ✅ | Sagas del ESB (3,5 s); la app: 45 s en escrituras |
| Reintentos con espera creciente y cola de fallidos | ✅ | `packages/shared/src/bus/amqp.ts` (5 intentos: 1 s, 5 s, 30 s, 2 min) |
| *Outbox* (el evento se guarda en la misma transacción que el cambio) | ✅ | `EVENTOS.md` §2 |
| Sin duplicados: `Idempotency-Key`, eventos por `id`, sagas idempotentes, asiento atómico | ✅ | En la app, la clave va por intención y se renueva tras un rechazo (M3) |
| Compensación de sagas y estado persistente (`saga_log`) | ✅ | `services/esb/src/sagas/` |
| Salud y reinicio automático | ✅ | `/health` en cada servicio; `restart: unless-stopped`; alertas en Alertmanager |
| Respaldo de las bases | 🟡 | Procedimiento manual (`DESPLIEGUE_AZURE.md` §7.5); no está programado |
| Redundancia | 🟡 | Una sola VM de 4 GiB por presupuesto (D48): un fallo de la VM detiene el servicio |

### 0.3 Guía oficial RDA3 (app móvil)

| Punto | Estado | Nota |
|-------|:------:|------|
| Solo cliente: sin carrito ni administración; sin datos inventados (estado vacío con Reintentar) | ✅ | |
| Una reserva atómica con `Idempotency-Key` y plazo de 45 s; doble toque = una sola reserva | ✅ | |
| Pull-to-refresh, sondeo de 12 s, refresco tras cancelar (`epoch`), QR con el identificador real | ✅ | |
| Vuelos (§7): origen ≠ destino, pasajeros, solo clases con cupo, badge de estado | ✅ | |
| `tsc` sin errores y APK en un celular real | ✅ | |
| §1.1: sin barra inferior | 🟡 **Desvío aprobado (APP-D5)** | Inicio · Reservas · Cuenta: secciones reales, sin «Facturas» |
| §1 y §10: no tocar el backend | 🟡 **Desvío aprobado (APP-D6)** | Cambió solo el **BFF Móvil** (1.1.0) y se redesplegó; el contrato v2, los MS, el ESB y las bases no cambiaron |

## 1. Requisitos del ingeniero

| # | Requisito | Estado | Evidencia |
|---|-----------|:------:|-----------|
| I-1 | Al menos un servicio en **gRPC** | ✅ | MS.G.Offers: `contract/ms-g-offers.proto` (4 servicios + health estándar); cliente en el ESB. Pruebas: `services/gestion/ms-g-offers/test/offers.spec.ts` con un cliente gRPC real |
| I-2 | Al menos un servicio en **SOA** | ✅ | MS.G.PostSale: SOAP 1.1 con `contract/ms-g-post-sale.wsdl` + `.xsd`, `CorrelationId` en `<soap:Header>`, `soap:Fault` traducido a `ProblemDetails` |
| I-3 | El resto en **REST** | ✅ | 7 MS.G REST, 5 MS de respuesta, ESB, BFF Móvil y Payment API, cada uno con su OpenAPI en `contract/` |
| I-4 | Todo en **TypeScript** | ✅ | `npm run typecheck` (estricto) en el backend y la web; `npx tsc --noEmit` en la app |
| I-5 | Arquitectura por capas: respuesta → ESB → gestión | ✅ | `tests/arquitectura-v2/arquitectura.spec.ts`: un MS.G nunca llama a otro; solo el ESB los coordina |
| I-6 | Base de datos por servicio | ✅ | Una base y un usuario de PostgreSQL por MS.G (`infra/postgres/`) |
| I-7 | Todo en la **nube** | ✅ | Azure: VM con los 29 contenedores + Static Web App con la web (`DESPLIEGUE_AZURE.md`) |
| I-8 | **4 BFF**, uno por tipo de cliente (antes del Reto 3) | ✅ | Booking (fachada REST), Web y Admin (GraphQL), Móvil (REST compacto). El gateway solo enruta (`PLAN/PLAN_RETO3_BFF.md`, D58–D62) |

## 2. Contrato de Vuelos v2 (integración con Booking)

| # | Exigencia | Estado | Evidencia |
|---|-----------|:------:|-----------|
| C-1 | `/api/v2/vuelos/...`, una URL base, **30 operaciones** | ✅ | Gateway + 4 MS de respuesta. `npm run test:conformidad-v2`: 54/54 (también en la CI, contra el sistema completo) |
| C-2 | **Booking cobra**: la aerolínea solo valida `paymentReference` y calcula reembolsos | ✅ | Validador de referencias en el ESB (formato, uso único, monto); reembolsos `CALCULATED` |
| C-3 | Token OAuth2 `client_credentials` + `X-User-Id` | ✅ | MS.G.Identity; `POST /api/v2/oauth2/token`. Verificado en la nube con el partner `BOOKING_PROTOTIPO` |
| C-4 | `X-Correlation-Id` que nunca cambia, en todos los protocolos | ✅ | Una compra de Booking en la nube = **una traza** gateway → MS.Reservas → ESB → Offers (gRPC) → Bookings (CAMBIOS.md, V2.20) |
| C-5 | Eventos CloudEvents firmados por webhook + feed | 🟡 | Implementado y probado con el simulador; **Booking aún no activa sus webhooks** (BKG-15, desde el 03/11) |
| C-6 | **Stock** hacia Booking en cada cambio | ✅ | Por REST desde el 03/11 (D53, `NODE_VUE_EQ5`). El gRPC original queda como alternativa |
| C-7 | Consumir `payment.confirmed`, `payment.failed` y `package.cancelled` | 🟡 | Entrada firmada y sin duplicados (D34), probada con el simulador. Falta que Booking defina su canal (BKG-01) y reciba el secreto |
| C-8 | Boletos aparte, varios asientos, estado de vuelo, operaciones, health, promociones, estados por asiento, `ProblemDetails` ampliado | ✅ | Sagas del ESB; `GET /vuelos/health` desde caché (< 1 s); máquina de estados de asiento en Offers |
| C-9 | Timeout de 5 s de Booking | ✅ | Plazo de saga 3,5 s; si no alcanza, `202` y se termina en segundo plano |
| C-10 | Credenciales entregadas a Booking | 🟡 | Generadas (`infra/cloud/.env`); falta acordar el canal privado (V2.14) |

## 3. Tecnologías y patrones (`PLAN/PLAN.md` §1)

| Tecnología / patrón | Estado | Dónde |
|---------------------|:------:|-------|
| GraphQL (con suscripciones) | ✅ | BFF Web y BFF Admin (`/api/bff/web/graphql`, `/api/bff/admin/graphql`, por el gateway); la web solo usa GraphQL, cada parte contra SU BFF (`tests/arquitectura-v2/web-graphql.spec.ts`) |
| BFF por tipo de cliente | ✅ | 4 BFF (D58–D62); reglas de arquitectura 9–11 (`PLAN/PLAN_RETO3_BFF.md`) |
| App móvil React Native | ✅ | Expo SDK 58; solo usa el BFF Móvil y la Payment API (`PLAN/PLAN_RETO3_APP.md`) |
| AMQP (RabbitMQ) + AsyncAPI + CloudEvents | ✅ | `EVENTOS.md`, `contract/events.asyncapi.yaml` |
| ESB: enrutamiento, orquestación (11 sagas), composición, entrada de eventos | ✅ | `services/esb`, `services/esb/test/sagas.spec.ts` |
| Saga distribuida entre organizaciones (compensación de combos) | ✅ | `package.cancelled` → Cancelar con `SAGA_COMPENSATION` |
| Idempotencia y control de concurrencia | ✅ | `Idempotency-Key`, `inbound_events`, asiento atómico, referencia de pago única |
| OAuth2, JWT RS256, JWKS, roles | ✅ | MS.G.Identity; 3 tipos de token |
| Tokenización de tarjetas | ✅ | Payment API simulada (autorizar → capturar → anular / reembolsar); la app y la web le envían la tarjeta directamente |
| Observabilidad (OpenTelemetry, métricas, trazas, logs, alertas) | ✅ | En local y en la nube; alerta real verificada en la nube (74 s). La app muestra el `correlation_id` como «código de soporte» |
| PWA (manifest + service worker, sin conexión) | 🟡 | Lighthouse PWA 100; recorrido en la URL pública con modo avión. **Falta confirmar la instalación en un teléfono real** |
| Contenedores y nube | ✅ | `infra/docker-compose.yml` en local y en la VM |
| CI/CD con GitHub Actions | ✅ | `.github/workflows/ci.yml` (tipos, lint, auditoría de dependencias, pruebas, PostgreSQL y RabbitMQ reales, Pact, E2E y conformidad) e `imagenes-v2.yml` (imágenes en GHCR); `scripts/cloud/desplegar-imagenes.sh` las descarga en la VM. La app no está en la CI: se verifica en local y en EAS |

## 4. Mejoras propias

| Mejora | Estado | Pantalla |
|--------|:------:|----------|
| Usuarios con rol, creados por el administrador | ✅ | Administración → Usuarios |
| Partners (alta de Booking, credenciales, bloqueo) | ✅ | Administración → Partners |
| Precios por clase con «Rellenar» y descuento máximo de promociones (≤ 50 %) | ✅ | Administración → Precios |
| Asistencia médica (dato de salud, no sale del sistema ni llega a la app) | ✅ | Checkout, reserva, perfil, Administración → Asistencia |
| Operaciones: ocupación y cambio de estado de vuelo | ✅ | Administración → Operaciones |
| Telemetría con búsqueda por correlation ID | ✅ | Administración → Telemetría |
| Pago con tarjeta (canal web y app) | ✅ | Checkout y postventa; app: Confirmación |
| App: perfil de viajero opcional, «Viajo yo», asientos y boleto | ✅ | App → Cuenta, Confirmación y Voucher (M3) |
| Panel: reservas e indicadores al día sin recargar | ✅ | Administración → Reservas (cada 15 s) y tablero (cada 30 s) |

## 5. Calidad

| Criterio | Estado | Evidencia |
|----------|:------:|-----------|
| Pruebas automatizadas | ✅ | Backend: 1 650 en la suite v2 (más las que piden PostgreSQL y RabbitMQ reales, que corren en la CI). Web: 63. App: 40 (incluida la del lock para EAS) |
| Pruebas en navegador y en el teléfono | ✅ | Playwright en la CI (flujos críticos); la app probada en Expo Go y con el APK contra la nube |
| Contratos primero (API-first) | ✅ | Todos los contratos antes del código; los del grupo, sin cambios. El BFF Móvil 1.1.0 se escribió primero en su contrato |
| Seguridad | ✅ | `ARQUITECTURA.md` §7 e `Informacion_General/Seguridad.md`; nada de tokens, tarjetas ni salud en logs; auditoría de dependencias en la CI |
| Trazabilidad de decisiones | ✅ | D1–D62 en `PLAN/PLAN.md` §7, APP-D1–D6 en `PLAN/PLAN_RETO3_APP.md`; cada fase en `CAMBIOS.md` |
| **Auditoría externa (Gemini)** | 🟡 | **Pendiente**: es la verificación que el plan pide para cerrar cada fase |

---

## 6. Lo que falta (resumen)

| Pendiente | Depende de |
|-----------|------------|
| Webhooks y eventos de Booking en real (C-5, C-7, BKG-01, BKG-15) | Booking (pendiente desde el 03/11: preguntar antes de la defensa) |
| Entregar las credenciales por un canal privado (C-10) | Acordarlo con Booking |
| APK con los últimos cambios de la app (selector de asientos) y prueba con letra grande | El responsable (EAS) |
| Respaldo programado de las bases (§0.2) | Decisión del responsable (sin costo: en la misma VM) |
| Alertas de Dependabot en la rama principal (3 críticas) | Revisar en una fase de mantenimiento |
| Confirmar la instalación de la PWA en un teléfono real | El responsable |
| Auditorías de Gemini | El responsable |
