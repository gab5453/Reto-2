# Cuaderno — Temas de los Retos 2 y 3 aplicados a EcoAirlines

Este cuaderno recorre los temas de las **semanas 7 a 11** (documento *TEMAS RETO 2 INTEGRACIÓN DE SISTEMAS*) y de la **semana 12**
(Reto 3: interoperabilidad y estándares) y, para cada uno, explica **el concepto** y **cómo se aplica en el proyecto**, con el archivo
donde se puede comprobar. Cuando el proyecto **no** usa algo (Kafka, Kong, un service mesh, mTLS…), se dice y se explica **por qué**.

- **Proyecto:** EcoAirlines v2, migración del monolito del Reto 1 a microservicios, integrado con **Booking Prototipo** según el
  contrato de Vuelos v2 del grupo. En el **Reto 3** se agregan los 4 BFF y la **app móvil en React Native** para el cliente.
- **Estado:** 07/12/2026, rama `feature/v2-microservicios`, desplegado en Azure (versión `d6f8e71`; app móvil en `0c91dc0`).
- **Rutas:** todas son relativas a la carpeta `Reto 2/`.
- **Más detalle:** arquitectura en `ARQUITECTURA.md`, decisiones (D1–D62) en `PLAN/PLAN.md` §7, BFF en `PLAN/PLAN_RETO3_BFF.md`,
  app en `PLAN/PLAN_RETO3_APP.md`, pruebas en `Informacion_General/Pruebas.md`, seguridad en `Informacion_General/Seguridad.md` y
  bitácora en `CAMBIOS.md`.

---

## 0. El sistema en una página

```
 Web PWA (React, GraphQL)   App móvil (React Native, REST)   Booking Prototipo (REST v2 + OAuth2)
            │                          │                                 │
            └──────────────► Caddy (HTTPS, Let's Encrypt) ◄──────────────┘
                                       │
     Gateway: solo enruta y revisa el token en la puerta (REST /api/v2/vuelos · /api/bff/*)
                                       │
     4 BFF (Reto 3): Booking (fachada REST v2) · Web (GraphQL) · Admin (GraphQL) · Móvil (REST compacto)
                                       │
     5 MS de respuesta: Vuelos · Reservas · Postventa · Clientes · Admin   (validan contra el contrato)
                                      │
                    ESB: enrutador · 11 sagas · composición · entrada de eventos de Booking
                                      │
  9 MS de gestión (dueños de sus datos): Identity · Customers · Webhooks · Schedule · FlightStatus ·
  Bookings · CheckIn · PostSale (SOAP) · Offers (gRPC)
                                      │
            PostgreSQL (una base y un usuario por servicio) · RabbitMQ (CloudEvents)
  Observabilidad: OpenTelemetry → Collector → Prometheus · Tempo · Loki → Grafana
```

| Tecnología | Dónde | Contrato |
|---|---|---|
| REST + OpenAPI 3 | Contrato v2 (Booking), MS internos, ESB, Payment API | `contract/vuelos-openapi-v2.yaml`, `contract/*.openapi.yaml` |
| gRPC + Protobuf | ESB → MS.G.Offers; Offers → Booking (stock) | `contract/ms-g-offers.proto`, `contract/booking-inventory.proto` |
| SOAP + WSDL + XSD (SOA) | ESB → MS.G.PostSale | `contract/ms-g-post-sale.wsdl` + `.xsd` |
| GraphQL (con suscripciones) | Web → BFF Web y BFF Admin (por el gateway) | `contract/bff-web.graphql`, `contract/bff-admin.graphql` |
| REST compacto (Reto 3) | App móvil → BFF Móvil (por el gateway) | `contract/bff-movil.openapi.yaml` (1.1.0) |
| AMQP + CloudEvents 1.0 | Bus interno, webhooks a Booking, eventos de Booking | `contract/events.asyncapi.yaml` |
| OAuth2 + JWT RS256 / JWKS | Booking, la web y los servicios internos | `contract/ms-g-identity.openapi.yaml` |

Todo está escrito en **TypeScript** (Node 24, NestJS 12, React 19; la app, en Expo SDK 58 con React Native 0.88).

---

# Semana 7 — Esquemas, compatibilidad y gestión de contratos

## 7.1 Contratos REST vs. gRPC

### Qué es un contrato en integración de sistemas
Un contrato es el **acuerdo formal** entre quien ofrece un servicio (proveedor) y quien lo usa (consumidor). Fija qué operaciones
existen, qué datos entran y salen, con qué tipos y restricciones, y qué errores pueden ocurrir. Gracias a él, cada equipo trabaja
por su lado sin romper al otro.

**En el Reto 2:**
- El contrato que comparte todo el grupo es **`contract/vuelos-openapi-v2.yaml`**, con **30 operaciones**. Es la fuente de verdad
  frente a Booking.
- Cada microservicio tiene además **su propio contrato** en `contract/`, con el nombre `<servicio>.<formato>`. En total hay 26
  archivos (OpenAPI, `.proto`, WSDL/XSD, GraphQL y AsyncAPI).
- Los errores siguen un formato común, **`ProblemDetails`** (RFC 7807), con un `code` estable (`SEAT_TAKEN`, `HOLD_EXPIRED`…). Así
  un error gRPC o un `SOAP Fault` llegan a Booking con el mismo `code` (`services/esb/src/clients/`).

### Contrato REST con OpenAPI y contrato gRPC con `.proto`

| | REST + OpenAPI | gRPC + Protobuf |
|---|---|---|
| Formato | JSON (texto) sobre HTTP/1.1 | Binario sobre HTTP/2 |
| Contrato | `openapi.yaml` (JSON Schema) | `.proto` (mensajes y servicios) |
| Tipado | El esquema valida en tiempo de ejecución | Tipado fuerte; el código se genera o se carga desde el `.proto` |
| Errores | Código HTTP + cuerpo | Código de estado gRPC + *trailers* |
| Uso en el Reto 2 | Booking, la web, el ESB y los MS internos | ESB → **Offers** (búsqueda, holds, inventario) y Offers → **Booking** (stock) |

En `contract/ms-g-offers.proto` (paquete `ecoairlines.offers.v1`), la cabecera documenta tres cosas:
- la **metadata** que va en cada llamada: `authorization`, `x-correlation-id`, `x-request-id` y `x-owner-id`;
- la **traducción de errores** de gRPC al contrato. Por ejemplo, `ALREADY_EXISTS` → `SEAT_TAKEN (409)`, y el `ProblemDetails`
  completo viaja en el trailer `x-problem-details-bin`;
- la regla del **inventario sin duplicados**: cada cambio de asiento es una actualización condicional.

**Por qué Offers usa gRPC:** es el servicio que más se llama (búsquedas, mapa de asientos, holds) y el que más datos mueve. Además,
el curso pedía al menos un microservicio gRPC.

### Del contrato implícito al Contract-Driven Development
- **Contrato implícito:** lo que «el código hace hoy». En el **Reto 1**, el monolito tenía su API, pero el acuerdo real con Booking
  vivía en el código y en conversaciones.
- **Contract-Driven Development (API-first):** el contrato se escribe y se acuerda **antes** del código, y el código se valida
  contra él.

**En el Reto 2 se hizo así (fase V2.1):**
1. Primero se escribieron los contratos de los 20 servicios. Después se programó.
2. Las 30 operaciones del contrato v2 se reparten entre los MS de respuesta con la extensión **`x-microservice`** del propio
   contrato.
3. Los MS de respuesta **no copian** los esquemas en DTOs: validan con **Ajv sobre el mismo YAML del contrato**
   (`packages/shared/src/respuesta/validation.ts`). Si el contrato cambia, la validación cambia sola.
4. Existe una regla de trabajo escrita (`CLAUDE.md`): el contrato del grupo **no se modifica sin autorización**. Una inconsistencia
   se registra en `HALLAZGOS.md` (serie BKG) y se conversa con Booking.

### Tipado fuerte vs. tipado débil
- **Fuerte:** el tipo de cada dato está declarado y se verifica (Protobuf, TypeScript estricto, JSON Schema con `type`, `format`,
  `pattern` y `enum`).
- **Débil:** el dato se interpreta como venga (un JSON sin esquema).

**En el Reto 2:**
- TypeScript **estricto** en todo el código, verificado en la CI con `npm run typecheck`.
- Contratos con tipos estrictos: `required`, `enum`, `format`, `pattern` y `additionalProperties: false`. Una propiedad extra
  responde **400**.
- **Los importes viajan como texto decimal** (`"119.50"`), nunca como `number`. Así se evitan los errores de redondeo de punto
  flotante. Las fechas también van como texto RFC 3339, igual en REST y en gRPC.

### Catálogos de contratos en la industria
Las empresas publican sus APIs en un **catálogo**: portales como Backstage, SwaggerHub o Apigee, o registros de esquemas. Ahí se
puede descubrir qué existe, en qué versión y quién es el dueño.

**En el Reto 2, el catálogo es la carpeta `contract/`**, versionada con Git:
- **Swagger UI** pública del contrato v2: `/api/docs`;
- `README-vuelos-v2.md`, la guía del contrato del grupo;
- `events.asyncapi.yaml`, que funciona como catálogo de **eventos**;
- scripts que verifican que el catálogo y el código coinciden (`contract/tools/verificar_*.mjs/.py/.cjs`).

## 7.2 Enfoques schema-first y code-first

| | Schema-first (contract-first) | Code-first |
|---|---|---|
| Qué se escribe primero | El esquema (OpenAPI, `.proto`, SDL de GraphQL) | El código; el esquema se genera de anotaciones |
| Ventajas | Acuerdo previo entre equipos; se puede trabajar en paralelo con *mocks*; el contrato es estable | Más rápido al empezar; el esquema nunca queda desactualizado respecto al código |
| Riesgos | El código se puede desviar del esquema si no se valida | El contrato cambia «sin querer» al cambiar el código; el consumidor se entera tarde |

**El Reto 2 es schema-first en todo:**
- **REST:** se escribe el OpenAPI y los MS de respuesta validan contra él.
- **gRPC:** el servidor de Offers y el cliente del ESB cargan el `.proto`.
- **GraphQL:** el gateway carga `contract/gateway.graphql`. La prueba `tests/arquitectura-v2/web-graphql.spec.ts` valida **cada
  consulta de la web** contra ese esquema.
- **SOAP:** PostSale publica su WSDL en `?wsdl`.

Para mitigar el riesgo propio de schema-first (que el código se desvíe), se valida en ejecución y en las pruebas: Ajv en cada
petición, `expectContract` en las respuestas de las pruebas, y las 54 pruebas de conformidad que corren contra el sistema levantado.

### Caso Stripe: versionamiento por fecha (y GitHub por cabeceras)
- **Stripe** fija para cada cliente la **versión por fecha** (`Stripe-Version: 2024-06-20`). Un cliente sigue recibiendo la forma
  vieja de la API hasta que decide actualizarse; por dentro, Stripe aplica «transformaciones» entre versiones.
- **GitHub** pide la versión en una **cabecera** (`X-GitHub-Api-Version`, antes `Accept: application/vnd.github.v3+json`).

**En el Reto 2** no se versiona por fecha ni por cabecera. Se usa la **versión en la ruta** (`/api/v2/vuelos/*`; la v1 se retiró y
queda como histórico en `contract/vuelos-openapi.yaml`). La razón es que el grupo acordó así el contrato v2: todos los equipos
exponen la misma ruta.

## 7.3 JSON Schema, Avro y Protobuf

### Vocabulario de JSON Schema y composición
- **Palabras clave básicas:** `type`, `properties`, `required`, `enum`, `format` (`date`, `date-time`, `uuid`, `email`), `pattern`,
  `minimum`/`maximum`, `minItems` y `additionalProperties`.
- **Esquemas anidados** con `$ref` a `components/schemas`.
- **Composición:**
  - `allOf`: se deben cumplir **todos** los esquemas (sirve para «herencia» o extensión);
  - `oneOf`: exactamente **uno**;
  - `anyOf`: **al menos** uno;
  - `not`: **no** debe cumplirse.

**En el Reto 2:**
- `vuelos-openapi-v2.yaml` usa `allOf` (18 veces) para **extender** esquemas. Por ejemplo, `ContratoPromocionesResponse` =
  `allOf` [campos de respuesta + `ContratoPromocionesRequest`].
- `events.asyncapi.yaml` usa composición para describir el *envelope* CloudEvents común más el `data` de cada evento.
- El validador traduce los errores de Ajv a `invalidParams` del `ProblemDetails` y **omite** los intermedios de `oneOf`/`anyOf`,
  que solo confunden al cliente (`validation.ts`, `toInvalidParams`).
- Los `default` del contrato se aplican al validar (`useDefaults`): por ejemplo, `passengers.adults = 1` y `ttlMinutes = 15`.

### Apache Avro y Kafka
Avro es un formato binario cuyo esquema (JSON) viaja **aparte** del dato. Suele combinarse con **Kafka** y un **Schema Registry**:
el productor registra el esquema y el mensaje lleva solo su id.

**El Reto 2 no usa Avro ni Kafka:**
- El bus es **RabbitMQ** con mensajes **JSON en formato CloudEvents 1.0**, documentados en **AsyncAPI**.
- **Por qué:** el volumen es bajo (una aerolínea académica), la VM tiene 4 GB (Kafka + ZooKeeper/KRaft no cabrían junto a 26
  contenedores) y lo que se necesitaba (colas de trabajo, reintentos, *dead letter*) RabbitMQ lo da directamente
  (`packages/shared/src/bus/`).

### Protobuf y la evolución de esquemas
Reglas de Protobuf para evolucionar **sin romper**:
- cada campo tiene un **número** que no se cambia ni se reutiliza (si se borra un campo, se marca como `reserved`);
- agregar campos nuevos es compatible: el lector viejo los ignora y el nuevo usa el valor por defecto;
- en proto3, `optional` permite distinguir «no vino» de «vino vacío».

**En el Reto 2:**
- La **versión va en el paquete** (`ecoairlines.offers.v1`). Un cambio incompatible sería un `v2` nuevo, conviviendo con el
  anterior.
- `contract/booking-inventory.proto` es una **copia exacta** del `.proto` de Booking (paquete `inventory`). No se toca: si Booking lo
  cambia, se copia de nuevo.
- Los campos `optional` de proto3 llegan al ESB con marcas internas (`_campo`). La **proyección** de la salida
  (`validation.ts`) las quita, junto con todo lo que el esquema de la respuesta no declare.

## 7.4 Schema Registry y versionamiento

### Qué problema resuelve un Schema Registry
Con muchos productores y consumidores de mensajes, un **Schema Registry** (Confluent, Apicurio) guarda **cada versión** de cada
esquema y **rechaza** registrar una nueva que rompa la compatibilidad configurada. Así nadie publica un mensaje que los
consumidores no puedan leer.

**En el Reto 2 no hay un registry en ejecución.** Hace ese papel el **repositorio**: los esquemas viven en `contract/` y cada cambio
pasa por la CI, que verifica:
- los contratos Pact de los consumidores (`contract/pacts/`);
- que los eventos del código coincidan con AsyncAPI (`contract/tools/verificar_events_asyncapi.mjs`);
- las rutas del ESB contra su contrato (`services/esb/test/routes.spec.ts`);
- las consultas de la web contra el esquema GraphQL.

Con 20 servicios en un solo repositorio, un registry aparte sería una pieza más que mantener sin aportar más control.

### SemVer aplicado a esquemas
- **MAJOR:** un cambio incompatible (quitar o renombrar un campo, volver obligatorio un campo opcional).
- **MINOR:** algo nuevo y compatible (una operación o un campo opcional nuevos).
- **PATCH:** correcciones que no cambian la forma (descripciones, ejemplos).

**En el Reto 2** cada contrato interno lleva su versión en `info.version` y se sube según esta regla. Ejemplos:
- `ms-admin.openapi.yaml` pasó de **1.13.0 → 1.14.0** el 13/11 al agregar `adminCheckIn` y `listAdminBoardingPasses` (D57): dos
  operaciones nuevas, nada roto → MINOR;
- `ms-g-identity` 1.4.0, `ms-g-schedule` 1.5.0, `esb` 1.10.0: todos evolucionaron solo de forma aditiva;
- `ms-postventa` 1.0.1: un PATCH de documentación.

### Versionamiento de APIs REST (/v1, /v2)
- El contrato del grupo es la **v2** (`/api/v2/vuelos/*`). El gateway **no publica `/api/v1`**: la v1 se retiró junto con el
  monolito (V2.21).
- La versión en la ruta se reserva para cambios **MAJOR**. Los cambios compatibles se agregan dentro de la v2.

### Niveles de compatibilidad

| Nivel | Qué garantiza | Ejemplo |
|---|---|---|
| **BACKWARD** | El consumidor **nuevo** lee datos **viejos** | Se agrega un campo opcional con valor por defecto |
| **FORWARD** | El consumidor **viejo** lee datos **nuevos** | El productor agrega un campo que el consumidor viejo ignora |
| **FULL** | Ambas cosas | Solo campos opcionales con valor por defecto |
| **NONE** | Ninguna garantía | — |
| **…_TRANSITIVE** | La garantía se cumple con **todas** las versiones anteriores, no solo con la última | — |

**En el Reto 2** el criterio práctico es **FULL** para los contratos internos (solo se agrega, todo lo nuevo es opcional) y
**BACKWARD** para los eventos ya guardados. Hay un caso real (BKG-16), en la sección 7.5.

## 7.5 Validación automática y backward compatibility

### Compatibilidad backward, forward y full, y cambios que rompen
- **Compatibles:** agregar una operación, agregar un campo **opcional**, agregar un valor a un `enum` **de entrada**, relajar una
  validación.
- **Que rompen (breaking changes):**
  - quitar o renombrar un campo;
  - cambiar un tipo;
  - volver obligatorio un campo;
  - agregar un valor a un `enum` **de salida** (un consumidor estricto lo rechaza);
  - cambiar el formato de un identificador.

**Caso real del proyecto: BKG-16** (`HALLAZGOS.md`):
1. **El problema.** Booking rechazaba con **HTTP 400** las 49 entregas de nuestros webhooks. Nuestros eventos cumplían el contrato
   escrito (`type` largo `ec.edu.epn.booking.vuelos.*` e `id` UUID **v5**), pero el validador de Booking esperaba otro formato.
   Para ellos era un *breaking change*, aunque ningún archivo «cambió».
2. **La decisión** (del responsable, 12/11). Se adoptó el formato de Booking: `type` corto (`booking.checked_in`),
   `source: ecoairlines` e `id` UUID **v4**. Se actualizó el contrato del grupo (§8 y §13).
3. **La compatibilidad hacia atrás.** Los eventos **ya guardados** en el feed tenían el formato viejo. En lugar de migrar la base,
   `toContractFormat` (`packages/shared/src/cloudevents/cloudevents.ts`) los **normaliza al entregarlos**: un consumidor nuevo lee
   datos viejos, es decir, BACKWARD.
4. **El resultado.** Quedó verificado con Booking en la reunión del 13/11.

La lección: un contrato que «pasa» en nuestra prueba no basta. Hay que probarlo **con el consumidor real**, que es lo que propone
el contract testing (Semana 9).

### Validación de requests con Ajv
`packages/shared/src/respuesta/validation.ts` crea un Ajv por esquema del contrato con esta configuración:

```ts
new Ajv({ strict: false, allErrors: true, useDefaults: true, coerceTypes, formats: { password: true } }); // + ajv-formats
```

- `allErrors`: devuelve **todos** los errores juntos, no solo el primero.
- `useDefaults`: aplica los `default` del contrato.
- `coerceTypes`: solo para *query* y *path*, que siempre llegan como texto.
- Los `readOnly` (`id`, `createdAt`) se quitan de `required` en la petición, como indica OpenAPI 3.0.
- **Salida:** también se valida y se **proyecta**. Solo sale lo que el esquema de la respuesta declara; nunca campos internos
  (`ownerId`, `fares`) ni los `writeOnly` (el `secret` de un webhook).

Los MS de gestión validan con DTOs de NestJS y `ValidationPipe` (`whitelist` + `forbidNonWhitelisted`). Además, `sanitize`
(`respuesta/http-security.ts`) rechaza caracteres de control y claves `__proto__`/`constructor`, que podrían contaminar el
prototipo de los objetos.

### Verificación de compatibilidad en el pipeline de CI
En `.github/workflows/ci.yml`, cada push verifica los contratos así:

| Etapa | Qué detecta |
|---|---|
| **4. Contratos (Pact)** | Que los proveedores cumplan lo que esperan sus consumidores. Si un consumidor cambia lo que espera y no sube su `pact.json`, el paso «Los contratos del repositorio están al día» falla (`git diff --exit-code -- contract/pacts`) |
| **2. Pruebas** | `routes.spec.ts` (61 rutas del ESB contra su contrato), `web-graphql.spec.ts` (consultas de la web contra el esquema) y `expectContract` en las respuestas |
| **5. E2E** | **54 pruebas de conformidad** contra el sistema levantado, como lo usaría Booking (caja negra) |

**Mejora posible:** un comparador automático de versiones de OpenAPI (como `oasdiff breaking`) que falle si un PR introduce un
cambio incompatible en un `*.openapi.yaml`. Hoy esa detección la hacen Pact y la conformidad, que solo cubren lo que alguien ya usa.

---

# Semana 8 — API Gateways y Service Mesh

## 8.1 Funciones del API Gateway

### Qué hace y qué NO debe hacer un gateway
**Sí hace:** es la **puerta única**; verifica la identidad (*autenticación*); aplica límites (*rate limiting*); enruta; traduce
protocolos; agrega cabeceras de seguridad; da una vista unificada de la API y genera o propaga el id de correlación.
**No debe hacer:** reglas de negocio, acceso a bases de datos ni orquestar procesos. Si lo hace, se convierte en un nuevo monolito.

**En el Reto 2** (`services/gateway/`):

| Hace | Dónde |
|---|---|
| **Dos puertas:** REST `/api/v2/vuelos/*` (solo Booking) y GraphQL `/api/graphql` (solo la web), más `/api/v2/oauth2/token` y Swagger `/api/docs` | `rest/routes.ts`, `graphql/schema.ts`, `docs.ts` |
| Verifica el **JWT** con la JWKS de Identity | `runtime.ts` (`TokenVerifier`) |
| **Rate limiting** (sección 8.5) | `RateLimiter` (`packages/shared/src/respuesta/http-security.ts`) |
| Crea el **`X-Correlation-Id`** si no llega y lo devuelve | `packages/shared/src/correlation/` |
| **helmet** (CSP, HSTS), **CORS** solo para la web publicada y límite de tamaño del cuerpo | `http.ts` |
| Límites de **profundidad (10)** y **complejidad (1000)** de GraphQL; introspección apagada en la nube | `graphql/limits.ts` |
| Traduce errores a `ProblemDetails` (REST) o a errores GraphQL con `extensions.code` | `graphql/errors.ts` |

**No hace:** reglas de negocio ni acceso a datos. La regla de arquitectura 7 (`tests/arquitectura-v2/arquitectura.spec.ts`) verifica
en cada push que **el gateway solo habla con los 5 MS de respuesta**. Las reglas viven en los MS de gestión y la coordinación en el
ESB.

### De Zuul a Kong
- **Zuul 1** (Netflix, 2013): gateway en Java con hilos bloqueantes.
- **Zuul 2 y Spring Cloud Gateway:** pasaron a un modelo asíncrono.
- **Kong** (sobre Nginx + OpenResty/Lua): gateway genérico configurable con **plugins**, sin escribir código.

El Reto 2 tiene un gateway **propio en NestJS**. La razón es que necesita lógica de **traducción** que un gateway genérico no tiene
sin plugins propios:
- la fachada REST del contrato v2 y GraphQL con suscripciones en el mismo proceso;
- el dueño `partner:<clientId>:<X-User-Id>` para Booking;
- la directiva `@auth(scopes: …)` del esquema GraphQL.

### Caching en el gateway
Un gateway puede guardar respuestas de lectura (con `Cache-Control`, `ETag`) para no llamar al backend en cada petición.

**En el Reto 2 el gateway no guarda respuestas en caché:**
- Reenvía las cabeceras de caché del backend (`cache-control`, `etag`, `last-modified`; `rest.controller.ts`).
- **No cachea**, porque casi todo lo que se consulta (asientos, holds, estado de la reserva) **cambia en segundos**. Una respuesta
  vieja podría vender un asiento ya tomado.
- La única caché deliberada es la del **health** del nodo en el ESB (responde en < 1 s desde un valor guardado,
  `services/esb/src/composition/health.service.ts`).
- Tampoco se cachea en la PWA: el service worker **nunca** guarda respuestas de la API (decisión D52).

## 8.2 Patrones BFF, Aggregator y Proxy

| Patrón | Qué es | En el Reto 2 |
|---|---|---|
| **Proxy / reverse proxy** | Recibe la petición y la reenvía a un servidor interno, que queda oculto | **Caddy** (`infra/cloud/Caddyfile`): HTTPS con Let's Encrypt, `reverse_proxy` al gateway, al ESB (solo `/integraciones/booking/eventos`), a la Payment API y a Grafana; todo lo demás → 404. Si el gateway no responde, Caddy devuelve un **503 con `Retry-After`** en el formato de cada cliente |
| **Backend-for-Frontend (BFF)** | Un backend a la medida de cada tipo de cliente | El gateway expone **dos fachadas**: **GraphQL** para la web (pide exactamente lo que cada pantalla necesita y recibe datos en vivo por WebSocket) y **REST v2** para Booking (el contrato del grupo, estable) |
| **Aggregator** | Una petición del cliente → varias llamadas internas → una respuesta combinada | La **composición del ESB** (`services/esb/src/composition/`): health del nodo, indicadores del panel, asistencia por vuelo, telemetría y el «Recorrido» de una compra combinan varios MS de gestión en paralelo. Los *resolvers* de GraphQL también agregan (una reserva con sus pases y su historial) |

### Cómo combinan estos patrones las empresas reales
Lo habitual es apilar los tres:

```
CDN / proxy de borde  →  gateway con BFF por cliente  →  agregadores  →  microservicios
```

EcoAirlines sigue esa misma forma a pequeña escala:

```
Caddy  →  gateway (BFF web + REST Booking)  →  MS de respuesta  →  ESB (agregador + orquestador)  →  MS de gestión
```

## 8.3 Kong, Apigee o Nginx

### Gateways open source vs. comerciales
- **Open source o autoalojados:** Kong OSS, Nginx, Envoy, KrakenD, Tyk OSS. El costo está en operarlos.
- **Comerciales o SaaS:** Apigee (Google), Azure API Management, AWS API Gateway, Kong Enterprise. Incluyen portal de
  desarrolladores, analítica y monetización, pero cobran por llamada o por instancia.

**En el Reto 2** no se usa ninguno de los comerciales. **Azure API Management** costaba más que el crédito de estudiante
(US$90); la decisión D48 dejó todo en **una VM** con Docker Compose.

### Arquitectura interna de Kong: DB-less vs. con base de datos
- Kong es **Nginx + OpenResty (Lua)**: cada petición pasa por las fases de Nginx, y en cada fase se ejecutan los **plugins**
  configurados (autenticación, *rate limiting*, transformaciones, logs).
- **Con base de datos (PostgreSQL):** la configuración se cambia en caliente por la Admin API y se comparte entre nodos.
- **DB-less:** la configuración es un archivo declarativo (`kong.yml`) en memoria. Es más simple y fácil de versionar, pero cada
  cambio exige recargar.

### Nginx puro vs. Kong
- **Nginx puro** es un excelente *reverse proxy* y balanceador, pero la autenticación con JWT, el *rate limiting* por consumidor o
  las métricas requieren módulos o scripts.
- **Kong** agrega esa capa como **plugins** configurables.

En el Reto 2 cada pieza tiene un papel:
- **Caddy** cumple el papel de Nginx puro (proxy, TLS automático, compresión).
- El **gateway NestJS** cumple el papel de Kong (JWT, límites, CORS), escrito como código y probado como código.

### Plugins de Kong
Por ejemplo: `jwt`, `oauth2`, `key-auth`, `rate-limiting`, `cors`, `request-transformer`, `proxy-cache`, `prometheus` y
`opentelemetry`. En el Reto 2, sus equivalentes son, en orden: la verificación JWT/JWKS, el `RateLimiter`, `helmet` + CORS, la
traducción REST ↔ MS de respuesta, la instrumentación OpenTelemetry y las métricas `ecoairlines_*`.

## 8.4 Istio y Linkerd

### Tráfico norte-sur vs. este-oeste
- **Norte-sur:** entra o sale del sistema (clientes ↔ sistema). **Lo controla el gateway.**
- **Este-oeste:** entre servicios internos. **Lo puede controlar un service mesh.**

En el Reto 2:
- **Norte-sur:** Booking y la web → Caddy → gateway.
- **Este-oeste:** gateway → MS de respuesta → ESB → MS de gestión, RabbitMQ y PostgreSQL.

### Service mesh, patrón sidecar y Envoy
Un **service mesh** pone junto a cada servicio un **proxy sidecar**, casi siempre **Envoy**, que intercepta todo su tráfico. Desde
un plano de control central se configuran mTLS automático entre servicios, reintentos, *timeouts*, *circuit breaking*, división de
tráfico (canary) y telemetría, **sin tocar el código**.

### Istio vs. Linkerd

| | Istio | Linkerd |
|---|---|---|
| Proxy | Envoy (C++) | `linkerd2-proxy` (Rust), más liviano |
| Funciones | Muy completas (políticas, *routing* avanzado, extensiones) | Lo esencial (mTLS, reintentos, métricas) |
| Complejidad y consumo | Alta | Baja |

### Cuándo conviene (y cuándo no) un service mesh
- **Conviene:** muchos servicios y equipos, Kubernetes, exigencias de mTLS en todo el tráfico interno y políticas centralizadas.
- **No conviene:** pocos servicios, sin Kubernetes, recursos limitados. Un sidecar por servicio duplica el número de procesos y
  suma memoria y latencia.

**En el Reto 2 no hay service mesh**, porque el sistema son 26 contenedores en una VM de **4 GB** sin Kubernetes (D48): 18 sidecars
Envoy no cabrían. Lo que un mesh daría, el proyecto lo resuelve **en el código**, con la librería común `packages/shared`:

| Función de un mesh | Cómo se resuelve en el Reto 2 |
|---|---|
| Identidad y cifrado entre servicios (mTLS) | **Token de servicio** firmado (RS256) en cada llamada interna, verificado por `ServiceTokenGuard` (Semana 11) |
| *Timeouts*, reintentos, *circuit breaker* | `CircuitBreaker` (CERRADO → ABIERTO → MEDIO ABIERTO) en los clientes del ESB y de los MS de respuesta (`packages/shared/src/clients/circuit-breaker.ts`); reintentos con espera creciente en el bus, los webhooks y el stock a Booking |
| Telemetría del tráfico interno | OpenTelemetry en cada servicio (Semana 10) y el **grafo de servicios** que Tempo genera de las trazas |

## 8.5 Políticas de seguridad y despliegue

### JWT vs. API Key en el borde

| | API Key | JWT (OAuth2) |
|---|---|---|
| Qué es | Un secreto fijo que identifica al cliente | Un token firmado, con caducidad, identidad y permisos (*scopes*) |
| Verificación | Buscar la clave en una base | Verificar la firma con la clave pública: no hace falta consultar a nadie |
| Revocación | Inmediata (se borra) | Al vencer (por eso duran poco) |

**El Reto 2 usa los dos, cada uno donde corresponde:**
- **JWT RS256 (OAuth2 `client_credentials`)** para Booking (`POST /api/v2/oauth2/token`), para la web (login) y entre servicios.
- **API Key** en la **Payment API simulada**, como hacen las pasarelas reales: `X-Api-Key` con una clave **pública** `pk_test_…`
  que usa el navegador para tokenizar la tarjeta, y una **secreta** `sk_test_…` que solo usa el ESB para capturar o reembolsar.

### OWASP API Security Top 10
Está en la sección 11.6, aplicado al proyecto.

### Zero Trust aplicado a APIs
«Nunca confiar, siempre verificar»: estar dentro de la red **no** da permisos. En el Reto 2, cada salto interno exige su token
(sección 11.3).

### Despliegue canary por rutas
Un despliegue **canary** manda una fracción del tráfico (por ruta, por cabecera o por porcentaje) a la versión nueva, y la sube si
las métricas siguen bien.

**En el Reto 2 no hay canary:** con una sola VM y una réplica por servicio no hay dónde correr dos versiones a la vez. Se usa:
- **Despliegue por versión exacta** (CD-1): cada commit con la CI en verde genera 18 imágenes en GHCR, y
  `scripts/cloud/desplegar-imagenes.sh <host> <commit>` las instala.
- Una **prueba de humo** de solo lectura justo después (`scripts/cloud/humo.mjs`).
- **Volver atrás = desplegar el commit anterior.**
- Despliegues **en horarios acordados con Booking**, por lo aprendido en el incidente del 09–10/11 (sección 10.5).

### Gobernanza de APIs y rate limiting
**Gobernanza** son las reglas comunes que siguen todas las APIs: formato de errores, nombres, versionamiento, seguridad y
documentación. **En el Reto 2:**
- **`ProblemDetails`** en todas partes, con `code`, `instance`, `correlation_id` y `timestamp`;
- convención de nombres de contratos (`<servicio>.<formato>`) y SemVer;
- la cabecera **`X-Correlation-Id`** obligatoria en todo el recorrido;
- **reglas de arquitectura verificadas en cada push** (`arquitectura.spec.ts`).

**Rate limiting en el Reto 2** (`RateLimiter`, ventana fija en memoria):

| Límite | Valor por defecto | Clave |
|---|---|---|
| General | 300 peticiones/min | Por cliente (token o IP) |
| Búsquedas | 30/min | Por `X-Device-Fingerprint` |
| Mapa de asientos | 60/min | Por cliente |
| Login y token | Límite de intentos | Por IP o `client_id` (Identity) |

Al pasarse, el cliente recibe **429 `RATE_LIMIT_EXCEEDED`** con `Retry-After`.

Hay una limitación conocida: la ventana vive en memoria. Con varias réplicas, el límite sería por réplica; un almacenamiento
compartido (Redis) lo resolvería, pero hoy hay una sola réplica.

---

# Semana 9 — Pruebas de integración y contract testing

Detalle completo en `Informacion_General/Pruebas.md`. Conteo al 15/11/2026 (`vitest list`).

```
                    ┌──────┐
       E2E          │  10  │  Playwright · flujos críticos E-1…E-9
                    └──────┘
              ┌────────────────┐
  Integración │      581       │  540 MS completo (Supertest) + 41 con PostgreSQL/RabbitMQ reales
              └────────────────┘
      ┌────────────────────────────────┐
 Unit.│              975               │  918 backend + 57 web
      └────────────────────────────────┘
  Al costado (control antes de desplegar, no es un nivel):
  Contrato: Pact 11 interacciones (5 contratos) · conformidad v2: 54 · estáticas: 96

  ▲ más lento, más caro, más confianza   ·   ▼ más rápido, más barato, más aislado
```

| Nivel | Cantidad | Qué prueba | Herramienta | Dobles [S9 §9.4] |
|---|---:|---|---|---|
| Unitaria | **975** | Una función o clase sola: reglas de dominio, servicios | Vitest · Testing Library + jsdom (web) | *Stubs* y *spies* (`vi.fn`) para todo lo de afuera |
| Integración | **581** | Un microservicio entero: controlador + validación + *guards* + servicio + repositorio | `@nestjs/testing` + Supertest · PostgreSQL 17 y RabbitMQ 4 en la CI | *Fakes* para los **otros** servicios |
| Contrato | **11 + 54 + 96** | Que consumidor y proveedor sigan siendo compatibles | `@pact-foundation/pact` · Vitest contra el sistema levantado | *Mock provider* de Pact |
| E2E | **10** (9 flujos) | El sistema entero (20 contenedores) como lo usa un pasajero o el admin | Playwright | Ninguno (solo Booking simulado, por ser externo) |

**De dónde sale el «1 554» del backend:** 918 unitarias (`src/**/*.spec.ts`) + 540 de integración (`test/*.spec.ts`) + 96
estáticas (`routes.spec` 61, `arquitectura.spec` 31, `web-graphql.spec` 4). Las 41 con infraestructura real no entran en ese
número porque en un PC sin base de pruebas se omiten; en la CI corren (etapa 3).

**Proporción:** unitarias : integración : E2E ≈ **975 : 581 : 10**. Es una pirámide; el 11/11 era un rombo (ver abajo).

## 9.1 Pruebas unitarias, de integración y E2E

### Pirámide de pruebas
Debe haber **muchas unitarias** (rápidas y precisas), **algunas de integración** y **pocas E2E** (lentas y frágiles, pero las más
realistas).

**Historia en el Reto 2:**
1. El 11/11 la suite era un **rombo**: 82 unitarias, 581 de integración y unas 25 E2E en scripts sueltos.
2. Se aprobó la pirámide (decisión P-1) y se escribieron **~900 unitarias** en cuatro fases (PU-1 a PU-4).
3. Las E2E se redujeron a los **flujos críticos** (E2E-1), y luego se sumó E-9 (check-in en mostrador).

**Cómo se clasifica cada prueba** (porque en microservicios el criterio del curso se adapta):

| Nivel | Qué levanta | Ejemplo |
|---|---|---|
| Unitaria | Una función o clase, con *stubs* para lo de afuera | `refundOf()` de PostSale; `BookingsService` con el repositorio *stub* |
| Integración | **Un** microservicio completo (Nest + Supertest), o un repositorio contra PostgreSQL real | `POST /bookings` en MS.G.Bookings; una saga del ESB contra MS de gestión falsos |
| E2E | **El sistema entero** (docker compose) como lo usa un cliente | Un pasajero compra en la web (E-1) |

### Jest en NestJS, integración con módulos reales y E2E con Supertest
- Se usa **Vitest**, equivalente a Jest (misma sintaxis: `describe`, `it`, `expect`, `vi.fn()` ≈ `jest.fn()`). Se eligió porque
  entiende **TypeScript y ESM** sin configuración, y todo el monorepo es ESM.
- **Integración con módulos reales:** `Test.createTestingModule` arma el módulo Nest real del servicio (controladores, *guards*,
  *pipes*, filtros) y **Supertest** le hace peticiones HTTP en memoria.
- **Con infraestructura real:** 41 pruebas usan **PostgreSQL 17 y RabbitMQ 4** reales (`*/test/postgres.spec.ts`, `bus.spec.ts`).
  En la CI corren con contenedores de servicio de GitHub Actions (etapa 3), y un script falla si alguna quedó omitida
  (`scripts/ci/sin-omitidas.mjs`).
- **E2E:** Playwright contra la web compilada y el sistema completo (`tests/e2e/`).

### Snapshot testing
Compara la salida con una «foto» guardada.

**No se usa en el Reto 2.** Las fotos se aprueban sin leerlas y esconden cambios. Para estructuras grandes se prefiere comparar
contra el **contrato**: la tabla de rutas del ESB se compara con su OpenAPI (`routes.spec.ts`).

### TDD (rojo-verde-refactor)
Primero una prueba que falla (**rojo**), luego el mínimo código que la pasa (**verde**) y después mejorar el código sin romperla
(**refactor**).

**En el Reto 2 no se siguió TDD de forma sistemática.** Las reglas se escribieron con el contrato en mano y las pruebas después. Sí
se usó el ciclo rojo-verde en **correcciones de errores**: primero una prueba que reproduce el fallo y después el arreglo. Por
ejemplo, el motivo `[object Object]` en el stock rechazado por Booking (CI-2) y el nombre largo que invadía el QR del pase impreso
(D57).

Para comprobar que las pruebas detectan errores se hicieron **mutaciones a mano**: cambiar una regla a propósito y verificar que
alguna prueba falla (sección 9.5).

### Jest, xUnit, JUnit, pytest

| Lenguaje | Framework | En el Reto 2 |
|---|---|---|
| JavaScript/TypeScript | Jest, **Vitest** | **Vitest 4** (todo el proyecto) |
| Java | JUnit | — |
| .NET | xUnit | — |
| Python | pytest | — (los scripts de diagramas no tienen pruebas) |

### Cobertura de código
- **Cobertura como alerta, no como meta:** un 100 % no significa «sin errores»; solo dice qué líneas se ejecutaron.
- En el Reto 2 se mide con `@vitest/coverage-v8` (`npm run test:coverage`). Línea base del 11/11: **86,5 % de líneas y 74,7 % de
  ramas**.
- Los **mínimos** solo están donde una falla cuesta dinero (`vitest.config.v2.ts`):
  - dominios (`src/domain/**`): ≥ 95 % de líneas y ≥ 85 % de ramas;
  - motor de sagas (`engine.ts`): ≥ 90 % y ≥ 80 %.
- La CI publica el resumen y el reporte HTML como artefacto «cobertura».

## 9.2 Contract testing con Pact y Postman

### Lo que las pruebas E2E no resuelven
Las E2E necesitan **todo** levantado, son lentas y, cuando fallan, no dicen **qué contrato** se rompió. Además, no pueden probar
contra un equipo externo que despliega por su cuenta. El contract testing verifica **cada relación por separado**, sin levantar el
sistema.

### Pact y los consumer-driven contracts
1. El **consumidor** escribe una prueba contra un *mock provider* de Pact, declarando **lo que usa de verdad**.
2. Pact genera un **`pact.json`** con esas interacciones.
3. El **proveedor** reproduce cada interacción contra su servicio real y verifica que responde lo esperado.

**En el Reto 2** (`tests/contratos-pact/`, contratos en `contract/pacts/`), hay 11 interacciones en 5 contratos:

| Consumidor → proveedor | Qué se verifica |
|---|---|
| Todos → Identity `/oauth2/token` | Emisión de tokens (3) |
| ESB → MS.G.Bookings | Crear y consultar reservas (4) |
| MS de respuesta → ESB `/sagas/{id}` | Ejecutar y consultar sagas (3) |
| Offers → Webhooks (**Pact de mensajes**) | El evento `hold.created` por RabbitMQ (1) |

Al crearlos se comprobó que detectan rupturas: renombrar `pnr` y `seatsHeld` hizo fallar la verificación.

### Postman/Newman como alternativa
Una **colección de Postman** con aserciones, ejecutada en la CI con **Newman**. Es una prueba de la API contra un servidor real
(parecida a la conformidad), no consumer-driven: la escribe quien conoce el proveedor.

**En el Reto 2**, ese papel lo cumple la **suite de conformidad v2** (`tests/conformidad-v2/`, 54 pruebas). Prueba las 30 operaciones
del contrato contra cualquier URL (`CONFORMANCE_BASE_URL`) y corre en la CI contra el sistema levantado.

### Contract testing bidireccional; provider-driven vs. consumer-driven
- **Provider-driven:** el proveedor publica su contrato (OpenAPI) y se valida que sus respuestas lo cumplan. Es lo que el Reto 2
  hacía antes: Ajv y `expectContract` contra el OpenAPI. Su límite es que no sabe **qué campos usa** cada consumidor.
- **Consumer-driven (Pact):** el consumidor declara lo que usa y el proveedor lo verifica.
- **Bidireccional** (PactFlow): se comparan el OpenAPI del proveedor y el `pact.json` del consumidor **sin ejecutar** al proveedor.

**El Reto 2 combina provider-driven** (OpenAPI + conformidad) **con consumer-driven** (Pact) en las relaciones internas más
críticas.

## 9.3 Provider–consumer testing

### Roles y flujo completo
```
Consumidor: prueba con mock provider ──► pact.json ──► repositorio (contract/pacts)
                                                             │
Proveedor: lee el pact.json ──► levanta su servicio real ──► reproduce cada interacción ──► ✅ / ❌
```
En la CI (etapa «4. Contratos (Pact)»):
1. Se ejecutan los **consumidores**, que regeneran los `pact.json`.
2. Se comprueba que **coinciden con los del repositorio**; si no, alguien cambió lo que espera sin subirlo.
3. Se ejecutan los **proveedores**, que verifican los contratos.

### Detección de breaking changes antes del despliegue
Las imágenes Docker solo se construyen si la CI completa termina en verde (`imagenes-v2.yml` con `workflow_run`), y solo una imagen
construida se puede desplegar. Un contrato roto, por lo tanto, **nunca llega a la nube**.

### Pact Broker y can-i-deploy
El **Pact Broker** guarda los contratos y los resultados de verificación por versión. **`can-i-deploy`** pregunta «¿esta versión
del proveedor es compatible con todas las versiones de consumidores que están en producción?».

**En el Reto 2 no hay broker** (decisión P-2): necesitaría otro contenedor con su PostgreSQL. Los `pact.json` viven en el
repositorio y se verifican con `pactUrls`. Sin broker no hay `can-i-deploy`; su lugar lo ocupa el **gate de la CI**. Funciona
porque consumidores y proveedores se despliegan **juntos**, desde el mismo commit.

**Booking**, el único consumidor de otro equipo, quedó invitado a escribir su propio `pact.json` (decisión P-3). Mientras tanto, la
conformidad v2 cubre esa relación.

### Matchers en un contrato Pact
Los **matchers** hacen que el contrato compare **la forma**, no el valor exacto:
- `like(valor)`: mismo tipo;
- `eachLike(item)`: una lista con elementos de esa forma;
- `regex(patrón, ejemplo)`: texto que cumple un patrón.

En el Reto 2 se usan `like` (26 veces), `regex` (9) y `eachLike` (8). Por ejemplo, el PNR se compara con `regex(/^[A-Z2-9]{6}$/, 'ABC234')`
(6 caracteres, letras y dígitos del 2 al 9) y no con un PNR fijo, que cambia en cada reserva.

## 9.4 Mocking de servicios

### Tipos de test doubles (Meszaros)

| Doble | Qué es | En el Reto 2 |
|---|---|---|
| **Dummy** | Ocupa un parámetro que no se usa | Un `actor` vacío cuando la regla no lo mira |
| **Stub** | Devuelve siempre lo mismo | `vi.fn().mockResolvedValue(...)` para un repositorio; un verificador de tokens con clave fija |
| **Spy** | Stub que registra cómo lo llamaron | Comprobar que `save` **no** se llamó, o que el *outbox* recibió **un** evento |
| **Mock estricto** | Falla si no ocurre una llamada esperada | El *mock provider* de Pact |
| **Fake** | Implementación simple que funciona | Repositorios **en memoria**, **MS de gestión falsos** por HTTP para el ESB, servidor gRPC falso de Offers, **Booking simulado** (`services/externos/booking-simulado`) |

### Mocks internos con Jest/Vitest y mocks de llamadas HTTP externas
- **Internos:** `vi.fn()`, `vi.spyOn()` y `vi.useFakeTimers()` (reloj falso para TTL de holds, reintentos y vencimiento de tokens).
- **HTTP externo:** se reemplaza `fetch` por una función falsa. Por ejemplo, el stock que Offers envía a Booking y la entrega de
  webhooks con firma HMAC (PU-2). Para pruebas más completas se levanta un **servidor falso real** en un puerto (MS de gestión
  falsos, Booking simulado).

### Errores comunes y exceso de mocks
Reglas del proyecto para no caer en ellos:
- **Nunca simular lo que se está probando:** no se hace un *stub* de `BookingsService` para probar `BookingsService`.
- **Limpiar los dobles entre pruebas:** `restoreMocks: true` en `vitest.config.v2.ts`.
- **Que los *fakes* no se desactualicen:** las respuestas de los MS falsos se validan contra el contrato del MS real
  (`expectContract`), y Pact lo verifica desde el otro lado.
- **Un *mock* que pasa no garantiza nada:** por eso existen además 41 pruebas con PostgreSQL y RabbitMQ reales y las E2E con el
  sistema completo.

## 9.5 Pruebas automáticas en CI/CD

### Estructura de un workflow de CI y gates de calidad
`.github/workflows/ci.yml` corre en **cada push y pull request**, en orden ***fail fast***: primero lo barato.

```
1. Calidad: tipos + oxlint + ESLint con tipos + auditoría de dependencias
2. Pruebas unitarias e integración (con cobertura y sus mínimos)
3. Integración con PostgreSQL y RabbitMQ reales  ──┐ en paralelo
4. Contratos (Pact)                               ──┤
   Web: lint, auditoría, pruebas y compilación    ──┘
5. E2E: docker compose + conformidad v2 (54) + Playwright (necesita 3, 4 y Web)
──── gate: «Imágenes v2» solo corre si la CI terminó en verde ────
6. CD: 18 imágenes ARM64 en GHCR → el responsable despliega una versión exacta
```

Cada etapa es un *job* con `needs:`: si una falla, las siguientes no corren.

**Gates de calidad del proyecto:**
- tipos y lint sin errores;
- cobertura mínima en dominios y sagas;
- **0 avisos altos** de seguridad en dependencias de producción (`scripts/ci/auditoria.mjs`);
- contratos Pact al día;
- **ninguna** prueba de infraestructura omitida;
- E2E en verde.

Una regla de lint importante es **`no-floating-promises`** (ESLint con tipos): detecta una promesa sin `await`, el error que
dejaría una saga a medias.

### Pipeline con publicación y verificación de Pact
La forma clásica es: el consumidor publica en el broker, el proveedor verifica y `can-i-deploy` decide. Aquí, al no haber broker:
el consumidor regenera los contratos, la CI comprueba que el repositorio los tenga al día, el proveedor verifica, y el gate
`workflow_run` impide construir imágenes si algo falló.

### Mutation testing
Una herramienta (por ejemplo **Stryker**) introduce cambios pequeños en el código (**mutantes**): un `>` por `>=`, un `+` por `-`.
Si ninguna prueba falla, el mutante «sobrevive»: la prueba no era lo bastante precisa.

**En el Reto 2, Stryker no se instaló** (decisión P-7: es costoso en tiempo). Se hicieron **mutaciones a mano** en cada fase de
pruebas, y todas fueron detectadas:
- PU-1: edad, impuestos y exoneración;
- PU-3: encontró un borde sin probar (un 500 exacto en idempotencia), y se agregó su prueba;
- PU-4: encontró que la web podía perder el token sin que nada fallara, y se agregó la prueba;
- CT-1: renombrar campos;
- E2E-1: no quitar el asiento tomado.

---

# Semana 10 — Observabilidad y trazas distribuidas

## 10.1 Logs, métricas y trazas

### Los tres pilares

| Pilar | Qué responde | En el Reto 2 |
|---|---|---|
| **Logs** | ¿Qué pasó exactamente? | JSON estructurado con `correlation_id`, `request_id` y `trace_id` (`packages/shared/src/logging/`), enviado por OTLP → **Loki** |
| **Métricas** | ¿Cuánto y con qué frecuencia? | Latencia y errores HTTP (automáticos) + métricas de negocio `ecoairlines_*` (`packages/shared/src/telemetry/metrics.ts`): sagas por estado, entregas de webhooks, dependencias arriba/abajo, estado del nodo, stock pendiente → **Prometheus** |
| **Trazas** | ¿Por dónde pasó la petición y dónde tardó? | Spans de HTTP, `fetch` y gRPC → **Tempo** |

```
18 servicios (OpenTelemetry SDK) ──OTLP──► OTel Collector ──► Prometheus ──► Alertmanager
                                                     ├──────► Tempo (trazas + grafo de servicios)
                                                     └──────► Loki (logs)
                                Prometheus · Tempo · Loki ──► Grafana  y  panel «Telemetría» de la web
```

### Monitoreo vs. observabilidad
- **Monitoreo:** vigilar **lo que ya se sabe** que puede fallar (CPU, servicio caído). Responde «¿está bien?».
- **Observabilidad:** poder responder **preguntas nuevas** sobre un fallo que no se anticipó, a partir de los datos. Responde «¿por
  qué está mal?».

En el Reto 2, el monitoreo son **las alertas** de Prometheus (sección 10.4), y la observabilidad es poder **seguir una compra
concreta** por su `X-Correlation-Id` a través de logs, trazas y sagas (vista «Recorrido», sección 10.5).

### Costo de no tener observabilidad
Sin ella, un error intermitente se diagnostica a ciegas. **Caso real:** el 09–10/11 Booking reportó 503 intermitentes (sección
10.5). **Con** métricas y logs se pudo demostrar con datos que coincidían con las ventanas de despliegue, y que su reserva 9M2XWF no
quedó activa por un fallo, sino por una regla (409 en < 0,1 s). Sin esos datos habría sido una discusión de opiniones.

### Sampling (head-based vs. tail-based)
- **Head-based:** se decide **al empezar** la traza si se guarda (por ejemplo, el 10 %). Es barato, pero puede descartar justo la
  traza del error.
- **Tail-based:** se decide **al terminar**, viendo la traza completa (por ejemplo, «guardar todas las que tienen error o duran más
  de 2 s»). Es más útil, pero el Collector debe retener las trazas en memoria.

**En el Reto 2 se guarda el 100 %** (el muestreo por defecto de OpenTelemetry, *parent-based always on*).
- **Por qué:** el volumen es bajo y el panel **necesita** la traza de **cualquier** compra para reconstruir su recorrido.
- **Cómo se protege la VM:**
  - `memory_limiter` en el Collector (200 MiB);
  - no se traza el sondeo `/health`;
  - Loki y Tempo guardan 7 días.
- **Si el volumen creciera,** lo indicado sería *tail sampling* en el Collector: todos los errores y las lentas, y una fracción del
  resto.

## 10.2 OpenTelemetry

### Componentes y anatomía de un trace
- **SDK** en cada servicio, que crea spans, métricas y logs.
- **Exportador OTLP**.
- **Collector**, que recibe, procesa (lotes, filtros) y reenvía (`infra/otel/collector.yaml`).
- **Backends:** Tempo, Prometheus y Loki.

Un **trace** es el árbol de **spans** de una petición. Cada span lleva:
- `trace_id` (el mismo en todo el árbol) y `span_id`;
- el `parent_span_id`;
- nombre, inicio y fin;
- **atributos** (`http.request.method`, `http.response.status_code`, `correlation_id`…);
- **estado** (OK o ERROR).

### Propagación de contexto
El contexto de la traza viaja entre servicios en la cabecera **`traceparent`** (W3C Trace Context).

**En el Reto 2:**
- HTTP entrante y saliente, `fetch` (undici) y **gRPC** propagan `traceparent` automáticamente.
- **Un detalle que costó encontrar (V2.16):** los servicios se llaman con `fetch`, que `HttpInstrumentation` **no** ve. Sin
  `UndiciInstrumentation`, cada salto empezaba una traza nueva. Con gRPC pasaba algo parecido: como los servicios son ESM, la
  instrumentación no se enganchaba. Se resolvió cargando `@grpc/grpc-js` con `require` después de arrancar el SDK
  (`telemetry.ts`, `loadGrpcThroughRequire`).
- Además del `traceparent`, viaja nuestro **`X-Correlation-Id`** por HTTP, gRPC (metadata), SOAP (`<soap:Header>`), RabbitMQ
  (`correlation_id` y `correlationid` del CloudEvent) y los webhooks a Booking. Así el proceso se sigue incluso **por la mensajería**,
  donde la traza se corta.

### Tipos de span (SpanKind) y convenciones semánticas

| SpanKind | Cuándo | En el Reto 2 |
|---|---|---|
| `SERVER` | Se recibe una petición | Cada petición HTTP o gRPC entrante (automático) |
| `CLIENT` | Se hace una llamada | Cada `fetch` o llamada gRPC saliente (automático) |
| `PRODUCER` / `CONSUMER` | Se publica o consume un mensaje | RabbitMQ: no instrumentado. El enlace lo da el `correlation_id` del mensaje |
| `INTERNAL` | Trabajo interno | No se crean spans internos manuales |

Las **convenciones semánticas** son nombres estándar para los atributos (`http.request.method`, `http.route`, `service.name`,
`deployment.environment.name`). Gracias a ellas, Prometheus y Tempo agrupan por servicio sin configuración extra.

### Instrumentación en NestJS (`tracing.ts`) e instrumentación manual
- **Automática:** `packages/shared/src/telemetry/telemetry.ts` (el `tracing.ts` del curso) arranca el `NodeSDK` con
  `HttpInstrumentation`, `GrpcInstrumentation` y `UndiciInstrumentation`. Exporta trazas, métricas cada 15 s y logs por
  OTLP/HTTP. Se importa en la **primera línea** de cada `main.ts`, antes de NestJS, para que el parche de `http` se aplique.
- **Manual:**
  - el middleware de correlación pone el atributo `correlation_id` en el span activo
    (`packages/shared/src/correlation/correlation.ts`), para poder buscar una compra en Tempo por su id de negocio;
  - las métricas de negocio se registran a mano (`countSagaFinished`, `countWebhookDelivery`, `recordNodeStatus`).
- **Sin datos sensibles:** el Collector borra por si acaso las cabeceras `authorization`, `x-webhook-signature`, `x-api-key` y
  `cookie` (`attributes/sin-datos-sensibles`).

## 10.3 Jaeger + ELK + Grafana

### Las herramientas
- **Jaeger:** visor y almacén de trazas.
- **ELK** (Elasticsearch + Logstash + Kibana): logs indexados con búsqueda de texto completo.
- **Prometheus:** métricas por *scraping*, con alertas.
- **Grafana:** tableros que combinan todas las fuentes.

### Lo que usa el Reto 2 y por qué (decisión D-T1)

| Necesidad | Clásico | Reto 2 | Por qué |
|---|---|---|---|
| Trazas | Jaeger | **Grafana Tempo** | Guarda en disco sin base de datos (Jaeger en producción necesita Elasticsearch o Cassandra) y genera el **grafo de servicios** y métricas por span (`metrics_generator`) |
| Logs | ELK | **Grafana Loki** | Indexa solo las etiquetas, no el texto: usa mucha menos memoria que Elasticsearch, que sola pide 1–2 GB y la VM tiene 4 |
| Métricas | Prometheus | **Prometheus** + Alertmanager | El estándar |
| Visualización | Kibana + Jaeger UI + Grafana | **Grafana** (una sola interfaz, con contraseña, en `/grafana/`) | Desde una traza se salta a sus logs y viceversa |

### Cómo se combinan
- El `trace_id` de cada log permite ir de un log a su traza.
- Las métricas de Tempo (`traces_spanmetrics_*`, `traces_service_graph_*`) llegan a Prometheus.
- El panel «Telemetría» de la web (vía el ESB) muestra en un solo lugar las alertas activas, el grafo y el recorrido de una compra.

### Autoalojado vs. SaaS
- **SaaS** (Datadog, New Relic, Grafana Cloud): sin operación, pero cobran por GB o por host.
- **Autoalojado:** gratis en licencias, pero consume recursos y hay que mantenerlo.

**El Reto 2 es autoalojado**, dentro de la misma VM, por el presupuesto de US$90. A cambio, la observabilidad **compite por memoria
con el sistema**. Por eso tiene límites (`memory_limiter`, retención de 7 días) y en las E2E de la CI se levanta sin Prometheus,
Grafana ni Alertmanager.

## 10.4 KPIs de integración: latencia, throughput, SLOs, SLIs

### Latencia y throughput
- **Latencia:** cuánto tarda una petición. Se mide en **percentiles** (p50, **p95**, p99), no en promedio, porque el promedio
  esconde a los usuarios más lentos.
- **Throughput:** cuántas peticiones por segundo se atienden.

**En el Reto 2** las dos salen del histograma automático `http_server_request_duration_seconds` (por `service_name`). Además, el
contrato impone un **límite duro**: Booking corta a los **5 s**. Por eso cada saga que no termina a tiempo responde **202** con el
estado pendiente y sigue en segundo plano.

### SLI, SLO y SLA
- **SLI** (indicador): lo que se mide. Por ejemplo, el % de peticiones con respuesta < 1 s.
- **SLO** (objetivo): la meta interna. Por ejemplo, el 99 % en 30 días.
- **SLA** (acuerdo): lo prometido al cliente, con consecuencias si no se cumple.

**En el Reto 2 hay umbrales, pero no SLO formales** (`infra/observability/prometheus/alerts.yml`):

| Alerta | Condición | Tipo |
|---|---|---|
| `LatenciaAlta` | p95 > 1 s durante 5 min | Latencia |
| `ErroresAltos` | > 5 % de respuestas 5xx durante 5 min | Disponibilidad |
| `ServicioCaido`, `NodoDown`, `NodoDegradado` | Dependencia o nodo caído | Disponibilidad |
| `ColaCreciendo`, `MensajesEnColaDeFallidos` | > 100 mensajes listos; cualquier mensaje en la cola de fallidos (DLQ) | Mensajería |
| `SagaFallida`, `SagasCompensadas` | Una saga falló; > 5 compensadas en 15 min | Negocio |
| `StockSinEnviar`, `WebhooksAgotados` | Stock a Booking pendiente 10 min; un webhook agotó sus reintentos | Integración con Booking |

### Error budget
Si el SLO es 99 % de éxito, el **1 % restante es el presupuesto de errores**. Mientras quede presupuesto se puede desplegar y
experimentar; si se agota, se congela y se prioriza la estabilidad.

### Alertas por burn rate
En lugar de alertar por cada pico, se alerta según **qué tan rápido se consume el presupuesto**. Por ejemplo: una tasa 14 veces la
normal en 1 h agotaría el presupuesto mensual en ~2 días, y eso es una alerta urgente. Se combinan ventanas corta y larga para
evitar falsas alarmas.

### Apdex
Un índice de satisfacción de 0 a 1:

```
Apdex = (satisfechos + tolerantes / 2) / total
```

con un umbral *T*: satisfecho ≤ *T*; tolerante ≤ 4*T*; frustrado > 4*T*.

**Mejora posible:** el Reto 2 alerta por umbrales fijos. El paso siguiente sería definir un SLO, por ejemplo «99 % de las
peticiones de Booking con respuesta < 1 s, en 30 días», y reemplazar `ErroresAltos`/`LatenciaAlta` por alertas de **burn rate**
sobre ese SLO. Los datos ya existen; faltan las reglas de Prometheus.

### SLOs reales en la industria
Google SRE publica SLOs como «99,9 % de disponibilidad mensual» (~43 min de caída al mes). Los proveedores de nube (Azure, AWS)
publican SLA de 99,9 % a 99,99 % por servicio. **Una sola VM, como la del Reto 2, no tiene SLA alto**: Azure lo da solo con varias
instancias o zonas. Es un riesgo aceptado por el presupuesto (`Seguridad.md` §3).

## 10.5 Correlación de trazas y debugging distribuido

### El `trace_id` como hilo conductor
El `trace_id` une todos los spans de una petición. En el Reto 2 hay **dos hilos**, y conviene distinguirlos:

| | `trace_id` | `X-Correlation-Id` |
|---|---|---|
| Lo crea | OpenTelemetry | Booking o nuestro gateway |
| Alcance | Una petición HTTP y sus llamadas | **Todo el proceso de negocio**, incluida la mensajería y el trabajo en segundo plano |
| Cambia | Una traza nueva en cada petición del cliente | **Nunca** (`X-Request-Id` es el que cambia en cada salto) |
| Dónde se ve | Tempo | Logs, sagas (`saga_log`), eventos, webhooks a Booking y como atributo en las trazas |

### Encontrar el cuello de botella
En la traza, el span **más largo** del camino crítico es el cuello de botella. En el Reto 2, la vista **«Recorrido»** del panel
(`services/esb/src/composition/journey.ts` + `ecoairlines-web/src/components/journey/`) arma el grafo de una compra desde Tempo:
- cada servicio que tocó, con su tiempo;
- los pasos de la saga;
- los eventos publicados.

Los identificadores de reservas y pagos en las rutas se **enmascaran** (`maskIds`).

**Caso real (10/11):** la búsqueda por correlation ID en Telemetría **tumbaba la VM**, porque consultaba Loki sobre 7 días y tardaba
~24 s. Se corrigió buscando primero la ventana de tiempo de la saga y consultando solo ±10 minutos (T-2).

### Fallos en cascada
Un servicio lento retiene conexiones; quienes lo llaman se quedan esperando y también se vuelven lentos, y así hasta la entrada.

**Defensas en el Reto 2:**
- ***Timeouts*** en cada salto: los MS de respuesta esperan al ESB **4,5 s**, para alcanzar a responder antes de los 5 s de Booking.
- **Circuit breaker:** tras varios fallos seguidos, deja de llamar a la dependencia por un tiempo. Un error 4xx **no** cuenta,
  porque es culpa del cliente.
- **Nada que dependa de Booking bloquea a un cliente:** el stock y los webhooks salen en segundo plano, con reintentos.
- **Outbox:** el evento se guarda en la **misma transacción** que el cambio y un relé lo publica. Si RabbitMQ cae, no se pierde.
- **Cola de fallidos (DLQ)** con alerta.
- **`guardPool`:** si PostgreSQL corta las conexiones, el servicio **no se cae** (corregido el 12/11, regla de arquitectura 8).
- **Caddy:** si el gateway se reinicia, responde **503 con `Retry-After`** en lugar de un 502 vacío.

### Aplicación a la Saga de Reservas y reconstrucción de un incidente
**La saga «Crear reserva»** (ESB, `services/esb/src/sagas/`) recorre:

```
validar hold → validar pasajeros → reclamar la referencia de pago → consumir el hold → crear la reserva → emitir boletos
```

- Cada paso queda en **`saga_log`** con su estado.
- Si falla antes del **punto sin retorno**, se **compensa en orden inverso**: se liberan los asientos y la referencia de pago, y se
  publica `booking.failed`.
- Si falla después, **no se compensa: se reintenta**.

Con el `X-Correlation-Id` se ve en un solo lugar: la traza (Tempo), los pasos de la saga (`saga_log`), los logs (Loki) y los eventos
y entregas de webhooks (historial de la reserva). La E2E **E-7** prueba exactamente eso.

**Reconstrucción del incidente del 09–10/11** (`CAMBIOS.md`):
1. **Síntoma:** Booking veía `503 El ESB no respondió a tiempo` intermitentes, y su reserva 9M2XWF «no se pudo cancelar».
2. **Métricas** (Prometheus, 5xx por media hora): los 503 caían **solo en las ventanas de despliegue**. En un día sin desplegar
   hubo **un solo** 503.
3. **Recursos de la VM:** compilar las imágenes en la VM llevaba la presión de E/S al 73 % y la carga a 30–47. El ESB no respondía
   en los 4,5 s.
4. **Logs** (Loki) de la reserva 9M2XWF: Booking le hizo check-in y sus cancelaciones respondieron **409 `CUTOFF_PASSED` en
   < 0,1 s**, por una regla de negocio y no por un fallo.
5. **Arreglos:**
   - chequeos de salud livianos;
   - un 503 claro de Caddy;
   - una cancelación de administrador;
   - después (CD-1), **no compilar más en la VM**: las imágenes se construyen en GitHub.

---

# Semana 11 — Seguridad en integraciones

Detalle completo en `Informacion_General/Seguridad.md`.

## 11.1 OAuth2, JWT, mTLS y scopes

### Autenticación sin perímetro
Antes se confiaba en «estar dentro de la red». Con nube, APIs públicas y sistemas de terceros (Booking), **no hay perímetro**: cada
petición debe probar quién es, en cada salto.

### OAuth2 y sus flujos (grant types)

| Flujo | Para qué | En el Reto 2 |
|---|---|---|
| **Client credentials** | Máquina a máquina, sin usuario | **Booking**: `POST /api/v2/oauth2/token` con `client_id` y `client_secret` → JWT de partner. También los **servicios internos** obtienen así su token de servicio |
| Authorization code + PKCE | Usuario que entra desde una app de terceros | No se usa: la web es **nuestra**. El login (`mutation login`) emite el JWT directamente desde Identity |
| Refresh token | Renovar sin volver a pedir credenciales | No se usa: el token de la web dura la sesión del navegador (D54); el de servicio se renueva antes de vencer |
| Password (ROPC) | Usuario y contraseña directo | Desaconsejado por OAuth 2.1. Nuestro login se parece, pero es propio de la aplicación, no un flujo OAuth publicado a terceros |

### Anatomía de un JWT
`header.payload.firma`, en Base64URL:
- **Header:** `{"alg":"RS256","typ":"JWT","kid":"<id de la clave>"}`.
- **Payload (claims):** `iss` (`ecoairlines-identity`), `aud` (`ecoairlines`), `sub`, `exp`, `iat`, y los propios: `role` (CLIENTE o
  ADMIN), `scope` y `token_use` (`user`, `partner` o `service`).
- **Firma:** RSA-SHA256 sobre `header.payload` con la **clave privada** de Identity.

El payload **no está cifrado**, solo firmado: cualquiera lo puede leer. Por eso **nunca** lleva datos sensibles.

### HMAC vs. RSA

| | HMAC (HS256, simétrico) | RSA (RS256, asimétrico) |
|---|---|---|
| Claves | **Una** compartida, que firma y verifica | **Privada** para firmar, **pública** para verificar |
| Riesgo | Quien verifica también podría firmar | Quien verifica **no** puede firmar |
| En el Reto 2 | **Webhooks**: `X-Webhook-Signature: sha256=<HMAC del cuerpo>` con el secreto acordado con Booking; los eventos que llegan de Booking se verifican igual, sobre los **bytes exactos** recibidos | **JWT**: solo Identity tiene la clave privada; los otros 19 servicios verifican con la pública, que descargan del **JWKS** |

**Por qué RS256 para los tokens:** con HS256, los 19 servicios que verifican tendrían el secreto y **cualquiera de ellos podría
fabricar un token de administrador**. Con RS256, solo Identity puede firmar.

### Scopes y mTLS
- **Scopes:** permisos dentro del token. Por ejemplo, `flights:read`, `flights:book`, `flights:ops` y `flights:admin` (los del
  contrato) y `ecoairlines:internal` / `ecoairlines:esb` (los de servicio). Cada operación exige los suyos, tomados del contrato.
  **Un partner nunca recibe `flights:admin`** (`ms-g-identity/src/domain/rules.ts`).
- **mTLS:** los dos lados presentan un certificado. Así el servidor sabe **qué máquina** lo llama, además de cifrar el canal.

**El Reto 2 no usa mTLS** (no hay service mesh ni una CA interna, sección 8.4). Lo reemplaza con:
- **tokens de servicio firmados** en cada llamada interna;
- una red de Docker **no expuesta**: solo Caddy publica los puertos 80 y 443;
- reglas de arquitectura sobre **quién puede llamar a quién**.

Con mTLS se agregaría el cifrado del tráfico interno, que hoy viaja en texto plano **dentro de la VM**.

## 11.2 Autorización basada en roles (RBAC/ABAC)

### Autenticación vs. autorización
- **Autenticación:** ¿quién eres? En el Reto 2, verificar la firma y la vigencia del JWT. Si falla → **401**.
- **Autorización:** ¿qué puedes hacer? Comprobar el rol, los scopes y el dueño del recurso. Si falla → **403** (o **404**, ver
  abajo).

### RBAC vs. ABAC
- **RBAC** (por rol): el permiso depende del **rol**. En el Reto 2 hay solo **CLIENTE** y **ADMIN**, uno por usuario. ADMIN tiene
  `flights:ops` y `flights:admin`. El registro público crea solo CLIENTE; solo un ADMIN crea administradores y partners.
- **ABAC** (por atributos): el permiso depende de atributos del usuario, del recurso o del contexto. En el Reto 2:
  - **Dueño de la reserva:** el `ownerId` sale **siempre del token**, nunca del cuerpo. Es el `sub` para la web, y
    `partner:<client_id>:<X-User-Id>` para Booking (`X-User-Id` solo se lee con token de partner). Una reserva de otro dueño responde
    **404**, no 403, para no revelar que existe.
  - **Administrador:** el ESB envía `X-Actor-Id` y los MS de gestión permiten leer cualquier reserva (D41). Así funciona el check-in
    en mostrador (D57).
  - **Reglas de contexto:** siempre queda al menos un ADMIN activo, y nadie puede cambiar su propio rol.

### Guards y decoradores en NestJS
- **`ServiceTokenGuard`** (`packages/shared/src/auth/service-token.guard.ts`), un `CanActivate` de NestJS:
  - en los MS de gestión, solo acepta `token_use = service` con scope `ecoairlines:internal` (el del ESB);
  - el ESB acepta además `ecoairlines:esb` (el de los MS de respuesta);
  - un token de usuario o partner → 403; sin token o inválido → 401.
- **Decoradores propios:** `@ActorSub()` extrae el administrador de la petición (`ms-g-identity/src/http/admin.controller.ts`).
- **GraphQL:** la directiva **`@auth(scopes: [ECOAIRLINES_ADMIN])`** en `contract/gateway.graphql`, verificada por
  `graphql/directives.ts`. Por ejemplo, `adminCheckIn` solo lo puede llamar un ADMIN.
- **MS de respuesta:** la autenticación, los scopes y el dueño salen del contrato (`packages/shared/src/respuesta/principal.ts`).

### Principio de menor privilegio
Cada actor tiene solo los permisos que necesita:
- un partner, solo los scopes del contrato;
- **un MS de respuesta puede llamar al ESB, pero no a un MS de gestión** (su scope `ecoairlines:esb` es rechazado por los MS de
  gestión);
- **una base de datos y un usuario de PostgreSQL por servicio**: nadie lee la base de otro (`infra/postgres/01-bases-por-servicio.sh`);
- la clave **pública** de la pasarela en el navegador y la **secreta** solo en el ESB;
- el panel recibe solo **qué** pasajeros tienen asistencia médica, nunca el tipo (dato de salud).

## 11.3 WAF y Zero Trust API Security

### Web Application Firewall
Un **WAF** (Azure WAF, Cloudflare, ModSecurity) inspecciona el tráfico HTTP **antes** de la aplicación y bloquea patrones de
ataque conocidos (inyección SQL, XSS, bots), con reglas como el *OWASP Core Rule Set*.

### Del modelo perimetral a Zero Trust
- **Perimetral:** «adentro es confiable». Si un atacante entra, se mueve libre.
- **Zero Trust:** verificar **cada** petición (identidad, permisos, contexto), dar el menor privilegio y asumir que la red ya está
  comprometida.

**Zero Trust en el Reto 2:**
- **Cada salto interno lleva su token** (gateway → MS de respuesta → ESB → MS de gestión), y cada servicio lo verifica.
- El **dueño** viaja en `X-Owner-Id`/`X-Actor-Id`, que **solo pone el ESB**.
- Las **reglas de quién llama a quién** se verifican en cada push.
- Los **eventos de Booking** que llegan se verifican con HMAC y se deduplican por `id`.

### WAF vs. validación en el código

| | WAF | Validación en el código |
|---|---|---|
| Conoce | Patrones genéricos de ataque | **El contrato exacto** de cada operación |
| Detecta | Ataques conocidos, antes de llegar | Cualquier dato que no cumpla el esquema, aunque no «parezca» un ataque |
| Falla por | Falsos positivos o ataques nuevos | Un endpoint sin validar |

**El Reto 2 no tiene WAF:** Azure Application Gateway con WAF cuesta más que el crédito disponible. Se apoya en la **validación
estricta en el código**, que es la defensa que no se puede saltar:
- Ajv contra el contrato con `additionalProperties: false`;
- `sanitize` contra caracteres de control y contaminación de prototipos;
- límites de tamaño, de peticiones y de complejidad de GraphQL;
- consultas SQL **parametrizadas**: los valores que manda el cliente van siempre como parámetros (`$1, $2…`); solo se interpolan
  fragmentos y números que arma el propio código (por ejemplo, `LIMIT`/`OFFSET` ya validados).

Un WAF sería una **capa adicional**, no un reemplazo.

## 11.4 Cifrado TLS y prácticas criptográficas

### TLS, cadena de confianza y certificados autofirmados
- **TLS** cifra el canal y autentica al servidor con un **certificado** firmado por una **CA**.
- **Cadena de confianza:** certificado del sitio → CA intermedia → **CA raíz** que el navegador ya trae instalada.
- Un certificado **autofirmado** no tiene esa cadena: el navegador lo rechaza, salvo que se instale a mano. Solo sirve en desarrollo.

**En el Reto 2:**
- **Caddy** obtiene y **renueva automáticamente** un certificado de **Let's Encrypt** para
  `ecoairlines-reto2.northcentralus.cloudapp.azure.com`. No se usan certificados autofirmados.
- **HSTS** en el gateway en producción (helmet).
- La web va en **Azure Static Web Apps**, con HTTPS incluido.
- La conexión saliente a Booking es HTTPS. La URL de un webhook **debe** ser `https` en producción.
- **Dentro de la VM**, el tráfico entre contenedores, PostgreSQL y RabbitMQ va **sin TLS**, por la red privada de Docker y sin
  puertos publicados. Es la limitación descrita en mTLS (sección 11.1).

### Cifrado vs. hashing
- **Cifrado:** reversible con la clave. Se usa cuando **hay que recuperar** el dato.
- **Hashing:** irreversible. Se usa cuando solo hay que **comparar**.

| Dato | Técnica | Por qué | Dónde |
|---|---|---|---|
| Contraseñas de usuarios y secretos de partners | **Hash con `scrypt`** + sal propia; comparación en **tiempo constante** | Solo se compara; nunca se necesita el original. `scrypt` es lento a propósito, contra la fuerza bruta. Un correo inexistente tarda lo mismo que una contraseña incorrecta, para no revelar qué correos existen | `ms-g-identity/src/services/security.ts` |
| Secreto de cada webhook | **Cifrado AES-256-GCM** | **Hay que recuperarlo** para firmar cada entrega. GCM además detecta si el dato cifrado fue alterado. Solo se muestran sus últimos 4 caracteres | `ms-g-webhooks/src/domain/rules.ts` |
| Tarjetas | **No se guardan** | El navegador las envía directo a la Payment API; a EcoAirlines solo llega la `paymentReference`. La pasarela guarda marca y últimos 4 dígitos | Payment API |

### Buenas prácticas criptográficas y rotación de claves
**Buenas prácticas aplicadas:**
- algoritmos estándar de `node:crypto`, nunca uno propio;
- RSA de 2048 bits;
- IV aleatorio en cada cifrado GCM;
- secretos generados con un script (`scripts/cloud/generar-env.mjs`) y guardados **solo** en `infra/cloud/.env`, que no se sube al
  repositorio (que es público);
- las imágenes Docker no llevan secretos;
- GitHub *secret scanning* y *push protection* activados.

**Rotación de claves:**
- **Clave de firma de los JWT:** cada token lleva el `kid`. Para rotar, se configura la clave nueva en `IDENTITY_PRIVATE_KEY` y la
  anterior en `IDENTITY_PREVIOUS_PUBLIC_KEY`. El JWKS publica las dos, de modo que los tokens viejos siguen válidos hasta vencer, y
  los servicios releen el JWKS al ver un `kid` desconocido (`ms-g-identity/src/config/config.ts`).
- **Secreto de un partner:** un ADMIN lo **rota** desde el panel (`rotateSecret`). El nuevo se muestra **una sola vez** y queda
  registrado `secret_rotated_at`.

## 11.5 Seguridad en colas, mensajería y auditoría de eventos

### Proteger el broker (TLS y credenciales)
En el Reto 2:
- **RabbitMQ no tiene puertos publicados** en la nube: solo lo alcanzan los contenedores de la red interna.
- Sus credenciales vienen de `infra/cloud/.env` (`RABBITMQ_USER` y `RABBITMQ_PASSWORD`). Las de desarrollo solo sirven en local.
- **Limitación:** la conexión AMQP es **sin TLS** dentro de la VM y todos los servicios usan **el mismo usuario**.

### Control de acceso a colas y tópicos
Lo ideal es un **usuario por servicio** con permisos de RabbitMQ (`configure`/`write`/`read`) limitados a sus *exchanges* y colas:
que Offers solo pueda publicar `hold.*` y que Webhooks solo consuma su cola.

**Mejora posible:** hoy hay un usuario compartido. Separarlo sería coherente con «una base y un usuario por servicio». Se agregaría
la creación de usuarios y permisos en la definición de RabbitMQ y una `BUS_URL` por servicio.

**Hacia afuera, el control es fuerte:**
- los webhooks van **firmados con HMAC**;
- la URL de destino se valida contra **SSRF**: `https`, IP pública, sin `localhost`, sin redes privadas, sin `169.254.x` y sin
  credenciales en la URL; se vuelve a comprobar al entregar;
- D40: Booking recibe **solo los eventos de sus propias reservas**;
- los eventos **nunca** llevan la asistencia médica ni el secreto de un partner, y hay pruebas que lo comprueban.

### Auditoría con logs estructurados y correlation-id
- **Logs estructurados** (JSON) con `correlation_id`, `request_id` y `trace_id` en cada línea.
- `redact` (`packages/shared/src/logging/logging.ts`) oculta tokens, contraseñas, tarjetas, documentos, correo, teléfono y asistencia.
- Caddy **no registra cabeceras**, para no guardar `Authorization` ni cookies.

**Rastros de auditoría del negocio:**

| Qué | Dónde |
|---|---|
| Cada paso de cada saga, con su estado y error | `saga_log` (ESB) |
| Cada cambio de una reserva, con su fecha y su descripción, que indica el motivo y si lo hizo un administrador (por ejemplo, «Check-in en mostrador (administrador)») | Historial de la reserva (MS.G.Bookings) |
| Cada evento entrante de Booking, sin duplicados | `inbound_events` (ESB) |
| Cada intento de entrega de un webhook (DELIVERED, RETRYING, EXHAUSTED) | MS.G.Webhooks; se ve en el panel |
| Check-in anulado (no se borra: queda la historia) | `voided_check_ins` (MS.G.CheckIn) |

Con un `X-Correlation-Id` se reconstruye **quién hizo qué y cuándo** a través de todos los servicios (sección 10.5).

## 11.6 OWASP API Security Top 10 (2023) aplicado al proyecto

| # | Riesgo | Cómo lo enfrenta el Reto 2 |
|---|---|---|
| **API1** | *Broken Object Level Authorization* (BOLA): acceder a objetos ajenos cambiando un id | El dueño sale **del token**, nunca del cuerpo; una reserva o un hold ajeno responde **404**. Booking: `partner:<clientId>:<X-User-Id>` separa a sus usuarios |
| **API2** | *Broken Authentication* | JWT **RS256** con `exp`, `iss`, `aud` y `kid`; contraseñas con `scrypt`; **límite de intentos** de login y de token; mismo tiempo de respuesta para un correo inexistente |
| **API3** | *Broken Object Property Level Authorization*: exponer o permitir modificar propiedades indebidas | **Proyección de la salida** según el esquema (no salen `ownerId`, `fares` ni el `secret` `writeOnly`); `additionalProperties: false` en la entrada (*mass assignment*); el panel no recibe el tipo de asistencia médica |
| **API4** | *Unrestricted Resource Consumption* | *Rate limiting* (general, búsquedas, mapa de asientos); profundidad (10) y complejidad (1000) de GraphQL; límite de tamaño del cuerpo; TTL de los holds |
| **API5** | *Broken Function Level Authorization* | Scopes por operación desde el contrato; `@auth(scopes: [ECOAIRLINES_ADMIN])` en GraphQL; un partner nunca tiene `flights:admin`; un MS de gestión rechaza cualquier token que no sea del ESB |
| **API6** | *Unrestricted Access to Sensitive Business Flows* (abuso automatizado de un flujo) | Límite de búsquedas por dispositivo (`X-Device-Fingerprint`); **idempotencia** (no hay cobro ni reserva doble); referencia de pago de **uso único**; asiento con cambio **atómico** (nunca se vende dos veces) |
| **API7** | *Server Side Request Forgery* (SSRF) | La URL de los webhooks se valida al registrarla **y** al entregar: solo `https` e IP pública, sin `localhost`, redes privadas ni `169.254.x` |
| **API8** | *Security Misconfiguration* | **helmet** (CSP, HSTS); CORS solo para la web; introspección de GraphQL apagada en la nube; errores sin trazas internas (`INTERNAL_ERROR`); solo Caddy público; SSH solo por el 2222 desde IP permitidas |
| **API9** | *Improper Inventory Management*: APIs olvidadas o sin documentar | Todo contrato está en `contract/`; **no hay `/api/v1`** publicada (se retiró); Swagger del contrato v2; Caddy responde 404 a cualquier otra ruta |
| **API10** | *Unsafe Consumption of APIs*: confiar ciegamente en un tercero | Lo que llega de **Booking** se verifica: eventos con **firma HMAC** sobre los bytes exactos y deduplicados; referencia de pago validada (formato, fecha, **monto exacto**); respuestas de Booking con *timeout* y reintentos, sin bloquear al cliente |

**Riesgos aceptados** (`Seguridad.md` §3):
- usuarios de demostración con contraseña publicada, incluido un ADMIN, a pedido del grupo;
- una sola VM;
- la web sin CSP ni HSTS propios.

---

# Semana 12 — Interoperabilidad y estándares (Reto 3)

**Interoperabilidad** es la capacidad de que sistemas hechos por equipos distintos, con tecnologías distintas, intercambien datos
**y los usen correctamente** sin que nadie tenga que traducirlos a mano. En EcoAirlines conviven cinco protocolos, tres clientes
(Booking, la web y la app) y un socio externo (Booking) que no controlamos: la interoperabilidad no es un extra, es la razón de ser
del proyecto. Se suele separar en tres niveles; cada uno se apoya en el anterior.

| Nivel | Pregunta que responde | Si falla… |
|---|---|---|
| **Técnica** | ¿Los sistemas pueden **conectarse** y mover bytes? (red, protocolo, seguridad del canal) | No hay comunicación: tiempo de espera, conexión rechazada, TLS inválido |
| **Sintáctica** | ¿Entienden el **formato** de lo que reciben? (estructura, tipos, codificación) | El mensaje llega pero no se puede leer: JSON inválido, campo con otro tipo, XML que no cumple el XSD |
| **Semántica** | ¿Entienden **lo mismo** con cada dato? (significado, unidades, estados, identidades) | Es el error más peligroso: todo «funciona», pero un `CONFIRMED` o un `79.85` se interpretan distinto y el dato queda mal |

## 12.1 Interoperabilidad técnica: cómo se conectan

| Canal | Protocolo | Por qué ese |
|---|---|---|
| Booking → nosotros | HTTPS + REST (contrato v2) con OAuth2 `client_credentials` | Es lo que acordó el grupo; REST es el mínimo común entre equipos con lenguajes distintos |
| Web → BFF Web / BFF Admin | HTTPS + GraphQL; WebSocket (`graphql-ws`) para lo que cambia en vivo | La web pide exactamente los campos de cada pantalla |
| App móvil → BFF Móvil (Reto 3) | HTTPS + REST compacto | Respuestas pequeñas para teléfonos de gama baja y redes lentas (D60, D62) |
| ESB → MS.G.Offers | gRPC (HTTP/2 + Protobuf) | Contrato binario y tipado para la operación más frecuente (requisito del ingeniero) |
| ESB → MS.G.PostSale | SOAP 1.1 + WSDL | Simula un sistema heredado SOA (requisito del ingeniero) |
| Servicios ↔ bus | AMQP 0-9-1 (RabbitMQ) | Desacopla en el tiempo: quien publica no espera a quien consume |
| Nosotros → Booking (stock) | REST (D53; el gRPC de `booking-inventory.proto` queda como alternativa) | Booking publicó ese canal para todos los equipos; su gRPC no era alcanzable desde Internet (BKG-13) |
| Navegador / app → Payment API | HTTPS + REST | La tarjeta nunca pasa por nuestros servicios |

**Puntos clave:** una sola puerta pública (Caddy con TLS de Let's Encrypt); dentro, cada protocolo se traduce en un solo lugar (el
ESB habla gRPC y SOAP para que nadie más tenga que hacerlo). Cada servicio expone `/health` para que Docker y el monitoreo sepan si
puede atender.

## 12.2 Interoperabilidad sintáctica: el formato de los datos

Cada canal tiene su **contrato escrito antes del código** (semana 7) y un validador automático:

| Formato | Estándar | Dónde se valida |
|---|---|---|
| REST | **OpenAPI 3.0.3** (`contract/*.openapi.yaml`) | Ajv valida la entrada en los MS de respuesta y en el BFF Móvil; en la salida, el *Projector* deja solo lo que el contrato declara |
| gRPC | **Protobuf proto3** (`ms-g-offers.proto`) | El propio compilador de Protobuf |
| SOAP | **WSDL 1.1 + XSD** (`ms-g-post-sale.wsdl`, `.xsd`) | La librería SOAP contra el XSD |
| GraphQL | SDL (`bff-web.graphql`, `bff-admin.graphql`) | El esquema de GraphQL; una prueba valida cada consulta de la web contra el contrato de **su** BFF |
| Eventos | **AsyncAPI 3.0** + **CloudEvents 1.0** (`events.asyncapi.yaml`) | Envoltura común: `id`, `source`, `type`, `time`, `datacontenttype` |
| Errores | **RFC 7807 ProblemDetails** con `code`, `instance`, `correlation_id`, `timestamp` | En todos los servicios; los errores gRPC y los `soap:Fault` se traducen a ProblemDetails **sin perder el `code`** |

Formatos de dato estándar, para que no haya que adivinar:

| Dato | Formato | Ejemplo |
|---|---|---|
| Fechas y horas | RFC 3339 con zona | `2026-12-15T06:00:00-05:00` (la app muestra la hora **local del aeropuerto**, sin convertirla a la del teléfono) |
| Dinero | Decimal **como texto** + moneda ISO 4217 | `{ "currency": "USD", "total": "79.85" }` (evita errores de punto flotante) |
| Aeropuertos | Código IATA de 3 letras | `UIO`, `GYE` |
| Nacionalidad | ISO 3166-1 alfa-2 | `EC` |
| Teléfono | E.164 | `+593987654321` (validado en el BFF Móvil 1.1.0) |
| Identificadores de operación | UUID v4 | `Idempotency-Key`, `X-Correlation-Id` |

## 12.3 Interoperabilidad semántica: que todos entiendan lo mismo

Aquí está el trabajo más fino del proyecto:

- **Un vocabulario común: el contrato v2.** Los estados (`BookingStatus`: `PENDING` … `CANCELLED`; `TicketStatus`; estado del vuelo)
  son enumeraciones cerradas del contrato del grupo. Nadie inventa un estado: si Booking ve `CANCELLATION_PENDING`, significa lo
  mismo para todos los equipos. Una inconsistencia en el contrato no se «arregla» por nuestra cuenta: se registra en `HALLAZGOS.md`
  (serie BKG) y se acuerda con Booking.
- **Identidad sin ambigüedad.** El dueño de una reserva sale **siempre del token**: el `sub` (web y app) o
  `partner:<client_id>:<X-User-Id>` (Booking). Así un mismo número de usuario de dos socios distintos nunca es la misma persona
  (`packages/shared/src/respuesta/principal.ts`).
- **El mismo proceso tiene el mismo nombre en todos los protocolos.** El `X-Correlation-Id` viaja en HTTP, en la metadata gRPC
  (`x-correlation-id`), en el `<soap:Header>` y en el evento (`correlation_id` y la extensión `correlationid` de CloudEvents).
- **Errores con significado estable.** La app y la web deciden por el `code` (`SEAT_TAKEN`, `QUOTE_EXPIRED`,
  `IDEMPOTENCY_KEY_REUSED`…), nunca por el número HTTP. Un `DEADLINE_EXCEEDED` de gRPC y un `soap:Fault` sin respuesta significan lo
  mismo para el cliente: `503 PROVIDER_UNAVAILABLE` con `Retry-After`.
- **Eventos de otro dominio, traducidos a los nuestros.** Booking emite `ec.edu.epn.booking.pagos.payment.confirmed`,
  `…payment.failed` y `…paquetes.package.cancelled`; el ESB los traduce a la acción de nuestro dominio (confirmar o compensar una
  saga) y descarta los repetidos por su `id` (`inbound_events`).
- **Traducción por cliente en los BFF (Reto 3).** El BFF Móvil habla el idioma de la app: `cabins → rows → seats` pasa a
  `cabinas → filas → asientos`, `isAvailable` (o `status: AVAILABLE`) a `disponible`, y los nombres de los campos con error
  (`invalidParams`) se devuelven con los nombres que la app envió (`pasajeros`, no `passengers`). El **significado** no cambia; solo
  la forma.
- **Lo que un dato significa también decide quién lo ve.** La asistencia médica es un dato de salud: el BFF Móvil la quita del
  perfil (y el *Projector* la quitaría igual si se colara), y además la **conserva** al guardar, porque el backend reemplaza el
  perfil completo (hallazgo de M2).
- **Idempotencia con el mismo significado en ambos lados.** Una `Idempotency-Key` representa **una intención**. Hallazgo de M3: el
  ESB guarda también las respuestas 4xx bajo la clave; si el cliente corregía un dato y reintentaba con la misma clave, recibía
  `IDEMPOTENCY_KEY_REUSED`. Ahora la app genera la clave por intención (mismo cuerpo, misma clave) y la renueva tras un rechazo.

## 12.4 Normalización del intercambio de datos

- **Normalizar al entrar, no en cada pantalla.** La app tiene normalizadores (`mobile_react_native/src/types/index.ts`) que aceptan
  formas distintas (`marca` o `fareBrand`, número o texto en un precio) y **nunca inventan** un valor: un precio ausente se muestra
  como «Precio no disponible» (guía RDA3 §4.1).
- **Copias de lectura en vez de consultas cruzadas.** Cada servicio es dueño de sus datos; lo que otro necesita seguido le llega como
  copia publicada por la saga o por un evento (`fare_prices` en Offers, `scheduled_flights` en FlightStatus). Nadie lee la base de
  otro.
- **Entrega fiable:** *outbox* (el evento se guarda en la misma transacción que el cambio), 5 intentos con espera creciente y cola
  de fallidos (`packages/shared/src/bus/amqp.ts`).
- **Evolución sin romper (SemVer, semana 7).** El BFF Móvil pasó de 1.0.0 a **1.1.0** solo **agregando** campos y rutas (asientos,
  boletos, perfil): una app vieja ignora lo nuevo y una app nueva tolera su ausencia (`tramos` vacío ⇒ no ofrece elegir asiento).
  El contrato v2 del grupo no cambió.

## 12.5 Buenas prácticas entre dominios heterogéneos (lo que aprendimos)

1. **Contrato primero y un dueño por contrato.** El del grupo (v2) no se toca; los nuestros se versionan.
2. **Traducir en el borde, una sola vez.** El ESB traduce gRPC y SOAP; cada BFF traduce para su cliente. El núcleo no conoce a los
   clientes.
3. **Lector tolerante, escritor estricto.** Al recibir, aceptar variaciones razonables; al enviar, cumplir el contrato exacto
   (el *Projector* no deja salir campos que el contrato no declara).
4. **Nunca suponer: preguntar y registrar.** Cada duda con Booking quedó en `HALLAZGOS.md` con su estado.
5. **Pruebas de conformidad automáticas** contra el contrato (`npm run test:conformidad-v2`, 54 casos) y contratos de consumidor
   (Pact, semana 9).
6. **Un solo identificador para seguir un proceso** de punta a punta, en todos los protocolos (semana 10).

**No aplicado (y por qué):** un modelo canónico formal u ontologías (JSON-LD, RDF): con un solo socio y un contrato acordado, el
contrato v2 cumple el papel de modelo canónico. Estándares de la industria aérea como NDC de IATA: fuera del alcance académico; se
usan los códigos IATA de aeropuerto.

---

## Resumen: qué se aplicó y qué no

| Tema | Aplicado en los Retos 2 y 3 | No aplicado (y por qué) |
|---|---|---|
| Contratos | Schema-first en REST, gRPC, SOAP, GraphQL y AsyncAPI; validación con Ajv; SemVer; `/api/v2` | Avro/Kafka y Schema Registry (volumen bajo, VM de 4 GB; el repositorio cumple el papel de registro) |
| Gateway | Gateway propio (BFF REST + GraphQL), Caddy como proxy, ESB como agregador, *rate limiting*, JWT + API Key | Kong/Apigee (costo y lógica de traducción propia), caché de respuestas (datos que cambian en segundos), canary (una sola réplica) |
| Service mesh | Sus funciones en código: tokens de servicio, *circuit breaker*, reintentos, OpenTelemetry | Istio/Linkerd (sin Kubernetes, sin memoria para sidecars) |
| Pruebas | Pirámide (~1 650 + 63 web + 40 app móvil), Pact, conformidad, E2E con Playwright, CI con gates, cobertura con mínimos, mutaciones a mano | Snapshot testing, Pact Broker, Stryker, TDD sistemático |
| Observabilidad | OpenTelemetry, Prometheus, Tempo, Loki, Grafana, alertas, correlation ID, vista «Recorrido» | Jaeger/ELK (Tempo y Loki consumen menos), SLO formales y alertas por *burn rate* (mejora posible), *sampling* (se guarda el 100 %) |
| Seguridad | OAuth2 `client_credentials`, JWT RS256 + JWKS + rotación, HMAC, scopes, RBAC + dueño, Zero Trust interno, TLS público, `scrypt`, AES-256-GCM, OWASP Top 10 | mTLS y TLS interno, WAF (costo), usuario de RabbitMQ por servicio (mejora posible) |
| Interoperabilidad (S12, Reto 3) | Técnica (REST, gRPC, SOAP, GraphQL, AMQP, TLS), sintáctica (OpenAPI, proto3, WSDL/XSD, AsyncAPI, CloudEvents, RFC 7807, RFC 3339, ISO 4217, IATA, E.164) y semántica (enumeraciones del contrato v2, dueño desde el token, correlation ID, `code` estables, traducción por BFF); normalización y SemVer aditivo | Modelo canónico formal u ontologías (el contrato v2 cumple ese papel), NDC de IATA (fuera del alcance) |
