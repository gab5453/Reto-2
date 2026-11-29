# PLAN — Los 4 BFF (Booking, Web, Admin y Móvil), antes de la app móvil del Reto 3

| | |
|---|---|
| Fecha | 28/11/2026 |
| Estado | **Aprobado (28/11)**: BFF-D1 = **contenedores separados**, BFF-D2 = **REST**, BFF-D3 = **se mantiene `/api/graphql`** (§6); registradas como **D58–D61** en `PLAN/PLAN.md`. **BFF-0 ✅ y BFF-1 ✅ hechas (28/11)**, **BFF-2 ✅ y BFF-3 ✅ (29/11)** (§7 a §10; D62 aprobada el 29/11 tras revisar la guía del Reto 3). **BFF-4 ✅ (29/11):** desplegado en Azure (`7940582`), memoria medida (§11). Siguiente: el Reto 3 (`mobile_react_native/`, solo `/api/bff/movil`) |
| Origen | Pedido del responsable: el ingeniero quiere ver **4 BFF**, con consultas divididas y dedicadas para cada área. El administrador consulta observabilidad, monitoreo y el panel; el cliente, solo ofertas, pagos y sus reservas; el cliente móvil, lo mismo que el web pero optimizado (menos datos y menos consultas) para teléfonos de gama baja. Debe quedar hecho **antes** del Reto 3 (RDA3, app React Native), porque su guía (`GUIA_MIGRACION_REACT_NATIVE_SOCIOS_RDA3.md`) prohíbe modificar el backend durante ese reto |
| Qué cambia | Tres servicios nuevos (`bff-web`, `bff-admin`, `bff-movil`), cada uno con su contenedor, su ruta, su contrato, su seguridad y sus pruebas. El gateway **adelgaza**: los *resolvers* de GraphQL salen de él hacia sus BFF y el gateway queda en autenticar, limitar, correlacionar y **enrutar**. Se agregan 3 contratos (`bff-web.graphql`, `bff-admin.graphql`, `bff-movil.openapi.yaml`). La web pasa a usar el BFF Web y el BFF Admin. Se registra como **D58** en adelante |
| Qué NO cambia | El contrato del grupo (`vuelos-openapi-v2.yaml`) ni la ruta de Booking (`/api/v2/vuelos/*`). Los 5 MS de respuesta, el ESB, los MS de gestión, las sagas y las bases de datos. Las reglas de seguridad (RS256, JWKS, dueño desde el token, `Idempotency-Key`, `X-Correlation-Id`) |
| Costo | **US$0 en principio**: los BFF son 3 contenedores Docker más **en la misma VM** (`vm-ecoairlines-reto2`); no se crea ningún recurso de Azure. Suman ≈300–450 MB de memoria (estimado, se mide en BFF-0). Si la VM no alcanza, la alternativa es una VM más grande, **con costo: se pregunta antes con el precio exacto** |

---

## 1. Diagnóstico: qué hay hoy (28/11)

```
Booking ──► REST /api/v2/vuelos/* ──► MS.Vuelos · MS.Reservas · MS.Postventa · MS.Clientes
Web (cliente y admin) ──► GraphQL /api/graphql ──┬─► los mismos 4 MS de respuesta (35 campos)
                                                  └─► MS.Admin (54 campos)
```

| BFF | ¿Existe? | Qué hay en realidad |
|---|---|---|
| **Booking** | ✅ Sí | Fachada REST con exactamente las 30 operaciones del contrato v2 (`services/gateway/src/rest/routes.ts`: el gateway no arranca si sobra o falta una). Token de partner y formato exacto del contrato |
| **Admin** | ⚠️ A medias | Tiene backend propio (**MS.Admin**), pero **no tiene entrada propia**: comparte `/api/graphql` y un solo esquema con el cliente; se separa solo con `@auth(scopes)` |
| **Cliente web** | ⚠️ A medias | Los *resolvers* de GraphQL adaptan las respuestas para la web, pero llaman a **los mismos 4 MS que Booking** con el token del usuario (a propósito: "la web pasa por la misma validación, seguridad y sagas que Booking") |
| **Cliente móvil** | ❌ No | No existe |

Datos que respaldan la división:
- La web **ya está dividida en la práctica**: `ecoairlines-web/src/api/operations.ts` tiene **25** operaciones del cliente y
  `ecoairlines-web/src/api/admin.ts` tiene **50** del panel, pero las dos van a `/api/graphql`.
- El **login de usuarios solo existe en GraphQL** (`login`/`register`, `contract/gateway.graphql`). El REST de Booking solo tiene
  `/oauth2/token` con `client_credentials` (partners). Una app móvil que usara el REST de Booking no podría iniciar sesión.
- El canal de la web cobra con la **Payment API** (la tarjeta va del cliente a la Payment API, que devuelve el `paymentReference`
  que exige `createBooking`). El móvil necesita el mismo camino.
- La VM (`Standard_B2pls_v2`, 4 GiB) usa ≈2,2 GiB de RAM + ≈0,9 GiB de swap (`DESPLIEGUE_AZURE.md`).

Corrección de documentación pendiente: `Informacion_General/Patron_Diseño_Arquitectura.md` §4.2 dice que «los 5 MS de respuesta»
son BFF. Cuatro de ellos implementan el contrato de Booking y los usa también la web, así que no son de un solo canal; el único de
un solo canal es MS.Admin. Se corrige en BFF-4.

---

## 2. Arquitectura propuesta

```
Caddy ─► gateway  (auth JWT, rate limit, CORS, correlación, ENRUTAR)
           ├─ /api/v2/vuelos/*        → MS de respuesta          (BFF Booking: tabla de enrutamiento, como hoy; contrato v2 NO se toca)
           ├─ /api/bff/web/graphql    → contenedor bff-web       (GraphQL: ofertas, holds, pago, mis reservas, perfil)
           ├─ /api/bff/admin/graphql  → contenedor bff-admin     (GraphQL: panel, observabilidad, telemetría, flota)
           └─ /api/bff/movil/*        → contenedor bff-movil     (REST compacto y agregado, para gama baja)
                                            │
                                            ▼
                                     5 MS de respuesta → ESB → MS de gestión   (sin cambios)
```

Todos son contenedores Docker en la **misma VM**, en la red interna de Docker Compose: los BFF no se exponen a Internet (como
los MS de respuesta). Caddy no cambia su regla principal (`/api/*` → gateway).

**Por qué contenedores separados y no módulos dentro del gateway (BFF-D1):**
- **Semana 8, §8.1:** el gateway autentica, limita, enruta y correlaciona; **no** hace reglas de negocio, acceso a datos ni
  orquestación, o «se convierte en un nuevo monolito». Los BFF Web, Admin y sobre todo el Móvil **agregan y recortan** respuestas:
  eso no es trabajo de gateway. Hoy los *resolvers* de GraphQL ya agregan dentro del gateway (punto débil del diseño actual).
- **Fallas aisladas:** en un solo proceso, un error o un consumo de memoria del BFF Móvil tumbaría también la entrada de Booking
  (ver el incidente del 10/11).
- **Despliegue independiente** (lo que pide el patrón según Sam Newman): cambiar el BFF Móvil no obliga a redesplegar la puerta de Booking.

**Nueva regla de arquitectura** (reemplaza la regla 7 de `tests/arquitectura-v2/arquitectura.spec.ts`): el gateway habla solo con
los 5 MS de respuesta y los 3 BFF; cada BFF habla **solo** con los MS de respuesta; ningún BFF habla con el ESB ni con un MS.G.

| BFF | Quién lo usa | Qué expone | Qué lo hace dedicado |
|---|---|---|---|
| **Booking** | Booking Central | Las 30 operaciones del contrato v2, **igual que hoy** | Token de partner, formato exacto del contrato |
| **Web** | Clientes en el navegador | Búsqueda, ofertas, hold, reserva y pago, mis reservas, check-in, perfil y aviso en vivo (WebSocket) | Solo acepta el rol **CLIENTE**; su esquema no contiene ni un campo de admin |
| **Admin** | Administradores | Panel, reportes, flota, precios, retrasos, mostrador y **observabilidad** (recorrido, mapa en vivo, telemetría) | Solo acepta **ADMIN**; su esquema no contiene compras |
| **Móvil** | App React Native (Reto 3) | Lo mínimo del cliente, en REST (§3) | Respuestas recortadas y agregadas, sin WebSocket |

Reglas que se mantienen: cada BFF llama **solo** a los MS de respuesta (nunca al ESB ni a un MS.G), con el token del usuario (D46);
la lógica de negocio sigue en los MS de gestión y en las sagas, no en los BFF.

---

## 3. Qué diferencia de verdad al BFF Móvil del BFF Web

GraphQL **ya permite pedir solo los campos que se quieren**, así que «pedir menos campos», por sí solo, no justifica otro BFF.
Lo que sí lo justifica:

1. **Menos viajes de red.** Ejemplo: `GET /api/bff/movil/mis-reservas` devuelve en una sola respuesta la reserva, el estado del
   vuelo y si se puede cancelar (lo que la web arma con varias consultas). En redes móviles lentas cada viaje cuesta más que los bytes.
2. **Respuestas recortadas en el servidor.** Una oferta móvil trae precio total, horario, escalas, clase y cupos; no trae la matriz de
   precios por tipo de pasajero, las reglas de equipaje ni todos los segmentos internos.
3. **Sin WebSocket.** Sondeo cada 12 s, como pide la guía del Reto 3: una conexión abierta gasta batería y memoria.
4. **REST simple y cacheable**, sin biblioteca GraphQL en la app; encaja con la guía del Reto 3 (axios, rutas fijas, tabla §2.1).

Operaciones previstas del BFF Móvil (se cierran en el contrato, BFF-0):

| Función | Ruta propuesta | Llama a |
|---|---|---|
| Iniciar sesión / registrarse | `POST /api/bff/movil/sesion`, `POST /api/bff/movil/registro` | MS.Clientes (lo mismo que `login`/`register` de GraphQL) |
| Buscar vuelos (catálogo) | `POST /api/bff/movil/vuelos/buscar` | MS.Vuelos `searchFlights` |
| Retener la oferta | `POST /api/bff/movil/holds` | MS.Reservas `createHold` |
| Crear reserva | `POST /api/bff/movil/reservas` (con `Idempotency-Key`) | MS.Reservas `createBooking` |
| Mis reservas (agregado) | `GET /api/bff/movil/mis-reservas` | MS.Reservas `listBookings` + MS.Vuelos `getFlightStatus` |
| Cancelar | `GET …/reservas/{id}/cotizacion-cancelacion`, `POST …/reservas/{id}/cancelar` | MS.Postventa |
| Voucher | `GET /api/bff/movil/reservas/{id}/voucher` (PNR y pases) | MS.Reservas |

El pago con tarjeta sigue yendo de la app a la **Payment API** (como la web); el BFF solo recibe el `paymentReference`.

---

## 4. Fases (todo antes del Reto 3)

| Fase | Qué | Cómo se verifica |
|---|---|---|
| **BFF-0** | **Medir la memoria** de la VM (`docker stats`, lo ejecuta el responsable por SSH) para confirmar que caben 3 contenedores más. Decisiones D58 en adelante en `PLAN/PLAN.md`. **Contratos primero:** partir `gateway.graphql` en `bff-web.graphql` + `bff-admin.graphql` y escribir `bff-movil.openapi.yaml` | Memoria libre suficiente (si no, se pregunta antes de cualquier costo). Una prueba comprueba que los dos esquemas juntos cubren exactamente `gateway.graphql`, sin cambios que rompan (`findBreakingChanges`) |
| **BFF-1** | Crear `services/bff/web` y `services/bff/admin` con la plantilla de `packages/shared` (`EcoServiceModule.forRoot`), moviendo los *resolvers* desde el gateway; el gateway pasa a **enrutar** `/api/bff/*` hacia ellos (con su circuit breaker y plazo). La ruta de Booking **no cambia**. El BFF Web solo acepta CLIENTE y el Admin solo ADMIN. Docker Compose (local y nube), límite de memoria por BFF (`--max-old-space-size`), healthchecks y la nueva regla de arquitectura | Conformidad v2 (54) y Pact **sin cambios** y en verde; pruebas de integración por BFF; regla de arquitectura nueva |
| **BFF-2** | Crear `services/bff/movil`: respuestas compactas y agregadas, sesión, `Idempotency-Key`, `X-Correlation-Id` y ProblemDetails | Unitarias e integración; comparación del tamaño de las respuestas web vs. móvil |
| **BFF-3** | La web pasa a usar los dos BFF (páginas del cliente → BFF Web; panel → BFF Admin) | `web-graphql.spec.ts` valida cada documento contra **su** esquema; E2E Playwright |
| **BFF-4** | Caddy (los 503 de las rutas nuevas), CI completa (21 imágenes ARM64 en GHCR en vez de 18), despliegue con `desplegar-imagenes.sh` (lo ejecuta el responsable), diagramas v8, corrección de `Patron_Diseño_Arquitectura.md` §4.2 y `CAMBIOS.md` | CI en verde, prueba de humo en la nube, memoria de la VM estable y una compra de Booking sin cambios |

Después de BFF-4 empieza el Reto 3: `mobile_react_native/` consume **solo** `/api/bff/movil`. Así se cumple la regla de oro de la
guía (no se toca el backend durante el RDA3).

---

## 5. Riesgos y cómo se controlan

| Riesgo | Control |
|---|---|
| Romper la integración con Booking al mover la fachada REST | No se cambia ni una regla de la ruta de Booking; la conformidad v2 (54) y el Pact deben quedar idénticos y en verde antes de desplegar |
| Romper la web publicada al dividir el GraphQL | `/api/graphql` se mantiene hasta que la web nueva esté publicada (BFF-D3) |
| Que el BFF Móvil termine duplicando lógica de negocio | El BFF solo recorta, agrega y traduce; las reglas siguen en los MS de gestión y las sagas |
| Memoria de la VM (3 procesos Node más, ≈300–450 MB estimados, con la VM ya usando swap) | Medir antes (BFF-0); límite de memoria por BFF; al salir los *resolvers* del gateway, también baja su consumo. Si no alcanza: VM más grande, **con costo, se pregunta antes** |
| Un salto de red más (gateway → BFF → MS de respuesta) | Es red interna de Docker (milisegundos); cada salto con plazo y circuit breaker, y el `X-Correlation-Id` sin cambios |

---

## 6. Decisiones pendientes

| # | Pregunta | Recomendación | Motivo |
|---|---|---|---|
| **BFF-D1** | ¿Los BFF como módulos dentro del gateway o como contenedores separados? | ✅ **Decidida (28/11): contenedores separados** (Docker, en la misma VM) | Planteado por el responsable con la Semana 8 (§8.1): un gateway que agrega y recorta respuestas se vuelve un nuevo monolito. Además: fallas aisladas (el BFF Móvil no puede tumbar la entrada de Booking) y despliegue independiente. Costo aceptado: ≈300–450 MB más en la VM, que se miden en BFF-0. La primera recomendación (módulos dentro del gateway) se descartó por esas razones |
| **BFF-D2** | ¿El BFF Móvil en REST o en GraphQL? | ✅ **Decidida (28/11): REST** | Por los cuatro puntos de §3 y porque la guía del Reto 3 lo da por hecho |
| **BFF-D3** | ¿Qué pasa con `/api/graphql`? | ✅ **Decidida (28/11): se mantiene** hasta que la web publicada use los dos BFF nuevos; después retirarlo como decisión registrada (cambia D23) | Quitarlo de golpe rompe la web de producción |

---

## 7. Resultado de BFF-0 (28/11)

**Memoria de la VM** (`az vm run-command`, solo lectura; sin SSH): 3 893 MB en total, 2 755 MB usados, **≈1 138 MB disponibles**
y 1 000 MB de swap en uso. Cada servicio Node usa **47–82 MB** (gateway 82 MB, ESB 106 MB); lo más pesado es la observabilidad
(Tempo 321 MB, Grafana 183 MB, Prometheus 179 MB). Los 3 BFF sumarían **≈180–240 MB**, menos de lo estimado (300–450 MB):
**caben sin agrandar la VM** (costo US$0). Se vigila la memoria al desplegar (BFF-4).

**Contratos (API-first):**

| Archivo | Qué es | Contenido |
|---|---|---|
| `contract/bff-web.graphql` | BFF Web (CLIENTE) | 25 campos raíz (10 consultas, 14 mutaciones, 1 suscripción), 115 tipos |
| `contract/bff-admin.graphql` | BFF Admin (ADMIN) | 56 campos raíz (28 consultas, 26 mutaciones, 2 suscripciones: recorrido y mapa en vivo), 164 tipos |
| `contract/tools/generar_bff_graphql.mjs` | Generador | Deriva los dos anteriores de `gateway.graphql` (subconjuntos exactos: mismas descripciones, argumentos y directivas) |
| `contract/bff-movil.openapi.yaml` | BFF Móvil (REST) | 11 operaciones: sesión, registro, aeropuertos, buscar, retener, reservar, mis reservas, voucher, check-in, cotizar y cancelar. Las entradas reenviadas **referencian** los contratos existentes (`LoginRequest`, `PassengerItem`, `ProblemDetails`…) |

La división salió de lo que la web usa de verdad (cada función de `api/operations.ts` y `api/admin.ts` ejecutada con `fetch`
interceptado): 21 campos del cliente y 42 del panel. Se agregaron a su BFF los que la web aún no usa (`issueTickets`, `me`,
`bookingEvents` al Web; webhooks, `user`, `roles`, `adminCancelBooking`, `traceProgress` y `liveSystemMap` al Admin). En los
dos: `login`, `me` y `airports` (el administrador también inicia sesión). `register` solo en el Web (solo un ADMIN crea
administradores).

**Pruebas nuevas (15):**
- `tests/arquitectura-v2/bff-graphql.spec.ts` (9): los dos esquemas al día con el generador; entre los dos cubren **todos** los
  campos del gateway; `findBreakingChanges` contra `gateway.graphql` no encuentra otro cambio que quitar campos raíz y tipos sin
  uso; solo `login`, `me` y `airports` se comparten; el Web no tiene ningún scope de ADMIN y el Admin ninguno de CLIENTE; cada
  documento de `api/operations.ts` es válido contra `bff-web.graphql` y cada uno de `api/admin.ts` contra `bff-admin.graphql`.
- `tests/arquitectura-v2/bff-movil-contrato.spec.ts` (6): las 11 operaciones; `Idempotency-Key` obligatoria en las 4
  escrituras; solo sesión, registro y aeropuertos son públicos; todos los errores son el ProblemDetails del contrato v2; nada de
  administración ni de tarjetas; todas las referencias externas existen.
- **Mutaciones a mano (detectadas):** cambiar un tipo en `bff-web.graphql` (3 pruebas fallan), dejar `adminCheckIn` sin BFF
  (2 fallan) y quitar la `Idempotency-Key` de `POST /reservas` (1 falla). Restauradas: 15/15 en verde.

**Verificación:** `tsc -b` y `tsc -p tsconfig.spec.json` sin errores; ESLint sin errores; Redocly (`@redocly/openapi-core`) sobre
`bff-movil.openapi.yaml`: 0 errores (2 avisos aceptados: la URL `localhost` del servidor local y la licencia sin URL, igual que
los demás contratos). **No se tocó** el código de ningún servicio, `gateway.graphql` ni el contrato v2.

---

## 8. Resultado de BFF-1 (28/11)

**Qué se hizo**

| Pieza | Antes | Ahora |
|---|---|---|
| Gateway (`services/gateway`) | REST de Booking + **Apollo con todos los resolvers** de la web | REST de Booking (sin cambios) + **solo enruta** el GraphQL: `bff/proxy.controller.ts` (HTTP), `bff/ws-proxy.ts` (WebSocket) y `bff/routing.ts` (reparto de `/api/graphql`). Sin Apollo ni `@graphql-tools` (imagen sin `@apollo`) |
| `packages/graphql-bff` (nuevo) | — | Motor común movido con `git mv` desde el gateway: contexto y cliente a los MS, directivas, errores ProblemDetails, límites, escalares, mappers, suscripciones, temas en vivo y el servidor Apollo (`server.ts`); resolvers comunes (`login`, `me`, `airports`, `flightStatus`) |
| `services/bff/web` (nuevo) | — | BFF Web: contrato `bff-web.graphql`, rol **CUSTOMER**, sus resolvers (búsqueda, hold, reserva y pago, postventa, check-in, perfil, `bookingEvents`). Local `5010` |
| `services/bff/admin` (nuevo) | — | BFF Admin: contrato `bff-admin.graphql`, rol **ADMIN**, sus resolvers (panel, usuarios y partners, precios, rutas y flota, operaciones, mostrador, reportes y observabilidad: `telemetry`, `traceProgress`, `liveSystemMap`). Local `5011` |

**Reglas de cada BFF:** un token de usuario del **otro rol** recibe `FORBIDDEN` en cualquier campo protegido (primero se revisan los
scopes, así el mensaje de un cliente sin `ecoairlines:admin` no cambia); por WebSocket la conexión se cierra con `4403`. Los campos
del otro BFF **no existen** en su esquema (el documento se rechaza con 400 antes de llamar a nada). `instance` de los errores = la
ruta pública por la que entró la petición (`X-Forwarded-Path` del gateway).

**`/api/graphql` (D61):** campo solo del Admin → bff-admin; solo del Web → bff-web; solo comunes → por el rol del token; por
WebSocket, por el token del `connection_init`. Cambio visible: un cliente que pide el mapa en vivo por `/api/graphql` ya no recibe
`FORBIDDEN` sino «el campo no existe» (su BFF no lo tiene): una separación más fuerte.

**Infraestructura:** Dockerfile con `EXTRA_WORKSPACES` (vacío por defecto: las otras imágenes no cambian); `bff-web` y `bff-admin` en
`infra/docker-compose.yml` (el gateway depende de ellos), en la nube con reinicio, arranque lento, sin introspección y
`NODE_OPTIONS=--max-old-space-size=192`; imágenes en `docker-compose.imagenes.yml`, en la matriz de `imagenes-v2.yml` (20) y en
`desplegar-imagenes.sh`; la prueba de humo prueba también las dos rutas nuevas. El E2E de la CI los levanta solo (lista de Compose).

**Verificación**
- **Suite completa: 1 590 pruebas en verde, 0 fallas** (43 omitidas: las de PostgreSQL y RabbitMQ reales, que corren en la CI).
- Las ~40 pruebas del GraphQL de la web (`graphql.spec.ts`), las de suscripciones y las de telemetría en vivo pasan **sin cambiar
  sus afirmaciones**, ahora recorriendo navegador → gateway → BFF → MS (solo cambió la del cliente que pide el mapa en vivo, ver arriba).
  La fachada REST de Booking (21) igual.
- 13 pruebas nuevas (`services/gateway/test/bff.spec.ts`): rol de cada BFF, campos ausentes, reparto de `/api/graphql`, `instance`,
  WebSocket con el rol equivocado (4403), ruta no GraphQL sin WebSocket (404) y un BFF caído (503 con `Retry-After` sin afectar a Booking).
- Arquitectura: reglas nuevas **9** (el gateway no usa Apollo, `@nestjs/graphql` ni `@graphql-tools`) y **10** (un BFF solo habla
  con los MS de respuesta), con casos sintéticos.
- **Mutaciones a mano detectadas:** quitar el control de rol (2 pruebas fallan), repartir todo al BFF Web (1), meter Apollo en el
  gateway y una llamada al ESB en un BFF (reglas 9 y 10).
- Tipos (`tsc -b` y pruebas), ESLint y oxlint sin errores. Imágenes `bff-web` y `gateway` construidas en local con el Dockerfile
  nuevo: el BFF arranca y carga su contrato; la del gateway ya no trae `@apollo` ni la librería de los BFF.

**Memoria:** en local (amd64, recién arrancados) gateway ≈100 MB y bff-web ≈120 MB (cada BFF carga Apollo). Por eso el tope de
*heap* quedó en 192 MB y no en 128. La medición real se hace en la VM al desplegar (BFF-4).

**Corregido de BFF-0:** `flightStatus` faltaba en el BFF Admin (el mostrador y el panel de operaciones lo usan). La prueba de los
contratos ahora revisa también las funciones del cliente que importan las páginas del panel.

**Fuera de la fase, encontrado al correr la suite:** `ms-g-offers/test/stock-rest.spec.ts` usaba un vuelo fijo del 20/11/2026; desde
que esa fecha pasó, el servicio (bien) no envía su stock y 4 pruebas fallaban. La prueba usa ahora un vuelo 30 días en el futuro.
Solo cambió la prueba.

---

## 9. Resultado de BFF-2 (29/11)

**Qué se hizo**

| Pieza | Qué es |
|---|---|
| `services/bff/movil` (nuevo) | BFF Móvil, local `5012`, rol **CUSTOMER**. Un handler por cada una de las 11 operaciones de `bff-movil.openapi.yaml` (no arranca si sobra o falta uno). **No carga GraphQL**: usa la plantilla de contrato de los MS de respuesta (`shared/respuesta`): tabla de rutas, validación Ajv de la entrada (`400` con `invalidParams` sin llamar a ningún MS) y proyección de la salida (solo lo que declara el schema) |
| `views.ts` | Las vistas compactas, funciones puras: búsqueda (precio del **grupo** por cabina, solo cabinas con cupos, sin aerolínea, reglas, equipaje ni precio por tipo de pasajero), hold, reserva, mis reservas, voucher (solo el nombre de cada pasajero), cotización y cancelación (importes siempre con 2 decimales) |
| Agregación | `/mis-reservas` = lista + detalle de cada reserva (hora de salida) + estado del primer vuelo si sale en el futuro y sigue activa; lo opcional que falla llega `null` y la lista no falla; a lo sumo 5 reservas a la vez. Voucher = reserva + pases (antes del check-in, `pases: []`). El check-in devuelve el voucher ya con los pases |
| Gateway | `/api/bff/movil/*` → bff-movil (`bff/movil.controller.ts`): **tabla cerrada** del contrato (404/405) y **token** verificado (401) en la puerta, como la fachada de Booking. El rol, los límites y el contrato los valida el BFF |
| `packages/shared` | El cliente de los MS de respuesta (con circuit breaker) pasó de `graphql-bff` a `clients/response-services.ts`, para que el móvil no dependa de la librería GraphQL (`graphql-bff/upstream.ts` lo reexporta) |
| Infraestructura | Compose local (el gateway depende de bff-movil) y nube (reinicio, arranque lento, `--max-old-space-size=128`); imagen en `docker-compose.imagenes.yml`, matriz de `imagenes-v2.yml` (**21**) y `desplegar-imagenes.sh`; la prueba de humo prueba `/api/bff/movil/aeropuertos` |

**Reglas que cumple:** `Idempotency-Key` obligatoria en las 4 escrituras y reenviada al MS (y de ahí al ESB), con
`Idempotent-Replayed` de vuelta; `X-Correlation-Id` igual de punta a punta; errores como el ProblemDetails v2 del MS (mismo
`code`, `detail` y `Retry-After`) con el `instance` de la ruta móvil; la tarjeta nunca pasa (un cuerpo con datos de tarjeta
responde `400`); la cancelación siempre con `reasonCode = CUSTOMER_REQUEST` (la app no puede elegir otro); un ADMIN que inicia
sesión en la app recibe `403` sin token.

**Correcciones al contrato móvil de BFF-0 (mío):** `pasajeros` de la reserva decía máximo 18 (el contrato v2 admite 9); un token
de servicio responde `401`, no `403`; `GET /aeropuertos` también es público; el orden de `/mis-reservas` es dentro de la página;
y la meta "< 10 KB" se reemplazó por lo medido (abajo).

**Tamaño, con los mismos datos de los MS** (`tests/arquitectura-v2/bff-movil-tamano.spec.ts`, documentos reales de la web, los dos
por el gateway):

| Pantalla | Web (`/api/bff/web/graphql`) | Móvil (`/api/bff/movil`) |
|---|---|---|
| Buscar ida y vuelta (12 ofertas, 3 pasajeros) | 66 KB · 2,5 KB con gzip · 1 petición | **13 KB · 0,7 KB con gzip** · 1 petición |
| Ver la reserva con sus pases | 6,6 KB · 1,6 KB · 2 peticiones | **0,7 KB · 0,4 KB · 1 petición** |
| Mis reservas con hora de salida y estado del vuelo | 13,6 KB · 3,3 KB · 4 peticiones | **0,5 KB · 0,3 KB · 1 petición** |

La búsqueda grande pasa de 10 KB sin comprimir porque cada combinación de ida y vuelta repite sus itinerarios; con gzip (Caddy
comprime) son 0,7 KB. Si hiciera falta, se podría enviar cada itinerario una sola vez y que las ofertas lo referencien (cambia el
contrato; no se hizo).

**Verificación**
- **Suite completa: 1 640 pruebas en verde, 0 fallas** (50 nuevas): 36 del BFF (cada respuesta validada contra su contrato con
  `additionalProperties: false`), 9 del gateway (camino completo, la puerta y el BFF caído con 503 sin afectar a Booking ni a la
  web), 3 de tamaño y la regla de arquitectura **11** (el BFF Móvil no carga `graphql`, Apollo ni `graphql-bff`).
- **Mutaciones a mano detectadas:** quitar el control de rol, dejar las cabinas sin cupos, no reenviar la `Idempotency-Key`, no
  verificar el token en la puerta y publicar campos de más. La del token **no** se detectaba al principio: el BFF también responde
  401, así que la prueba pasaba igual. Ahora comprueba que la petición no llega al BFF.
- Tipos, ESLint, oxlint y Redocly sin errores (los 2 avisos de siempre).
- Imagen construida en local con el Dockerfile de siempre (sin `EXTRA_WORKSPACES`): arranca en producción y responde 404/401 con
  ProblemDetails; no trae `graphql`, Apollo ni `graphql-bff`. **Memoria ≈89 MB** recién arrancado (bff-web ≈120 MB). La medición
  en la VM queda para BFF-4.

---

## 10. Resultado de BFF-3 (29/11)

**Qué se hizo**
- `ecoairlines-web/src/config.ts`: `VITE_GATEWAY_URL` (origen del gateway) y `BFF_URLS` (`/api/bff/web/graphql` y
  `/api/bff/admin/graphql`). Un build con la variable de antes (`VITE_GRAPHQL_URL`) sigue funcionando: se usa su origen (así no
  queda apuntando a localhost por error). El workflow de Static Web Apps y `.env.example` usan la nueva.
- `api/client.ts`: `graphql(…, { bff })` y `openSubscription(…, bff)`; por defecto el BFF Web.
- `api/admin.ts` (todo el panel) y las suscripciones del panel (recorrido y mapa en vivo) → **BFF Admin**. `api/operations.ts` (el
  cliente) → **BFF Web**; lo que el panel toma de ahí (`getFlightStatus`) es público en los dos BFF.
- `/api/graphql` **se mantiene** (D61): la web publicada sigue funcionando hasta el despliegue de BFF-4. `tests/e2e/apoyo.ts` prepara
  los datos por esa ruta a propósito, para que el E2E también pruebe su reparto.

**Agregado al BFF Móvil (encontrado al probarlo contra el sistema real):** los `invalidParams` de un error del MS llegaban con los
nombres del contrato v2 (`passengers[0].documentNumber`); ahora llegan con los que envió la app (`pasajeros[0].documentNumber`,
`fechaRegreso`…), para que la app marque el campo que falló.

**Verificación**
- `web-graphql.spec.ts`: cada documento de `operations.ts` va a `/api/bff/web/graphql` y es válido contra `bff-web.graphql`; cada
  uno de `admin.ts`, a `/api/bff/admin/graphql` y válido contra `bff-admin.graphql`. Mutación a mano (el panel de vuelta al BFF
  Web): detectada.
- Pruebas de la web: 61 en verde (5 nuevas: ruta de cada BFF, suscripción del panel y la variable de antes). Build de producción sin errores.
- **Sistema completo en Docker local** (las 21 imágenes): **conformidad v2 54/54** y **E2E Playwright 10/10** (compra, asiento
  disputado, check-in, pase sin conexión, cancelación, mostrador, precio, recorrido, retraso y Booking B2B), con la web compilada
  como en producción hablando con los BFF reales.
- **BFF Móvil contra el sistema real** (como lo hará la app): login (un ADMIN recibe 403), aeropuertos, búsqueda, hold (el reintento
  con la misma clave devuelve el mismo hold con `Idempotent-Replayed`), pago en la Payment API, reserva `CONFIRMED` (el doble toque
  devuelve la misma), `/mis-reservas` con `vuelo: { EA100, SCHEDULED }`, voucher, cotización y cancelación (limpieza).
- Suite completa de la raíz: **1 641 en verde, 0 fallas**. Tipos, ESLint y oxlint sin errores.

---

## 11. Resultado de BFF-4 (29/11)

**Hecho**
- **Caddy** (`infra/cloud/Caddyfile`): el 503 en formato GraphQL (con CORS y `Retry-After`) también para `/api/bff/web/graphql` y
  `/api/bff/admin/graphql`; `/api/bff/movil/*` recibe el ProblemDetails, como Booking. Verificado con Caddy 2.11.6 en Docker sin
  gateway detrás: las 4 rutas responden 503 en su formato.
- **Diagramas v8** (`PLAN/scripts/*_v8.py`, copia en `Informacion_General/`): arquitectura con la columna «5. BFF» (Booking, Web,
  Admin y Móvil) entre el gateway y los MS de respuesta, y la app del Reto 3 como siguiente fase. El modelo de datos no tiene tablas
  nuevas (los BFF no guardan datos); corrige que el recorrido y el mapa en vivo los empuja el BFF Admin.
- **Documentación:** `Patron_Diseño_Arquitectura.md` §4.2 corregido (los MS de respuesta no son BFF), §3.1–3.3 y §4.1;
  `Seguridad.md` (BFF por rol); `ARQUITECTURA.md`, `README.md`, `DESPLIEGUE_AZURE.md`, `CRITERIOS.md` y `CLAUDE.md`.
- **Auditoría de la CI (pendiente del 18/11):** el aviso alto GHSA-c4qx-w738-7hr3 (`@graphql-tools/utils` ≤ 12.0.1) **bloqueaba la
  CI** porque su excepción venció el 18/11. Corregido en `packages/graphql-bff` (desde BFF-1 Apollo vive ahí, no en el gateway):
  `@nestjs/graphql` y `@nestjs/apollo` 14.2.0 (04/11) y `@graphql-tools/utils` 12.1.0, `merge` 9.2.8 y `schema` 10.1.5 (15/10), todas
  con más de 2 semanas. Excepción quitada de `scripts/ci/auditoria.mjs`: 0 avisos que bloqueen (raíz y web).
- Verificación: suite de la raíz 1 641 en verde, web 61, tipos, ESLint, oxlint y contratos al día; imagen de `bff-web` construida y
  arrancada en producción con las versiones nuevas.

**Despliegue (29/11)**
1. Commit `7940582` subido a `reto2`: **CI en verde** (calidad con la auditoría, unitarias e integración, PostgreSQL y RabbitMQ
   reales, Pact, E2E del sistema completo y web) y **21/21 imágenes** ARM64 en GHCR (las 3 de los BFF, públicas como las demás).
2. Desplegado por el responsable con `desplegar-imagenes.sh` (la VM corre `bff-movil:7940582…-arm64`). En la nube responden `200`
   `/api/bff/web/graphql`, `/api/bff/admin/graphql`, `/api/graphql` (D61) y `/api/bff/movil/aeropuertos`.
3. **Memoria de la VM** (`az vm run-command`, solo lectura, 4 min después del despliegue): 29 contenedores (22 con healthcheck,
   todos *healthy*); **≈1 190 MB disponibles** (antes de los BFF: ≈1 138 MB). bff-web 74 MB, bff-admin 77 MB, **bff-movil 60 MB**,
   gateway **66 MB** (antes 82: ya no carga Apollo). Los 3 BFF suman **≈210 MB**, dentro de lo estimado en BFF-0 (180–240 MB), y
   la memoria disponible no bajó porque el gateway adelgazó. Costo: US$0, la misma VM.
4. Web: build con `VITE_GATEWAY_URL` listo (29/11); la publica el responsable con `swa deploy`.
