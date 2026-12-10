# Cuaderno — Temas de los Retos 2 y 3 aplicados a EcoAirlines

**Autor:** Gabriel Alejandro Vasconez Aveiga · **Equipo:** 5 (NODE_VUE_EQ5) · **Repositorio:** https://github.com/gab5453/Reto-2

EcoAirlines es una **aplicación híbrida de aerolínea**: los clientes buscan vuelos, reservan, pagan, eligen asiento y hacen
check-in desde la **web** y desde la **app móvil**, y la misma plataforma de microservicios atiende también a **Booking Prototipo**,
el sistema de reservas del grupo. Este cuaderno recorre el temario de las semanas 7 a 12 y explica cada tema con su aplicación en
el proyecto:

| Semana | Tema |
|---|---|
| 7 | Esquemas, compatibilidad y gestión de contratos |
| 8 | API Gateways y Service Mesh |
| 9 | Pruebas de integración y contract testing |
| 10 | Observabilidad y trazas distribuidas |
| 11 | Seguridad en integraciones |
| 12 | Interoperabilidad y estándares (Reto 3) |

Al final hay un anexo con lo que hace cada archivo del proyecto.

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
Cada servicio (OpenTelemetry SDK) ──OTLP──► OTel Collector ──► Prometheus ──► Alertmanager
                                                     ├──────► Tempo (trazas + grafo de servicios)
                                                     └──────► Loki (logs)
                                Prometheus · Tempo · Loki ──► Grafana  y  panel «Telemetría» de la web
```

### Cómo se ve cada pilar: ejemplos reales del proyecto

**Un log.** Un log es un registro de **un hecho puntual**. Si se escribe como texto libre («Error al cancelar la reserva») sirve
para leerlo a ojo, pero no para buscar ni contar. Por eso en el proyecto cada línea es un **objeto JSON** con campos fijos. Esta es una
línea real de `ms-vuelos` en la nube (01/12):

```json
{"timestamp":"2026-12-01T18:49:05.346Z","level":"info","service":"ms-vuelos",
 "correlation_id":"corr-49efc849-…","request_id":"req-2afa22ff-…",
 "type":"api_request","operation":"GET /health","status":200,"latency_ms":78}
```

Qué aporta cada campo:
- `timestamp` en UTC y formato ISO 8601: todas las líneas de todos los servicios se pueden ordenar en una sola línea de tiempo.
- `level` (`debug`, `info`, `warn`, `error`): permite filtrar solo lo grave. Una petición normal es `info`; una respuesta 5xx es
  `error` (en la misma salida se vio `"level":"error" … "status":503` cuando el chequeo de salud falló).
- `service`: de qué contenedor viene, sin depender del nombre del archivo.
- `correlation_id` y `request_id`: el proceso de negocio completo y el salto concreto (sección 10.5).
- `type`, `operation`, `status`, `latency_ms`: el «qué» y el «cuánto», listos para filtrar (`status >= 500`) o para calcular sin
  leer el texto.

**Una métrica.** Una métrica es un **número que se mide en el tiempo** y se agrega: no guarda cada petición, sino cuántas hubo y
cuánto tardaron, agrupadas por etiquetas. Por ejemplo, el histograma `http_server_request_duration_seconds` guarda, por
`service_name`, cuántas peticiones cayeron en cada rango de duración. De ahí Prometheus calcula el p95 o la tasa de errores
(sección 10.4). Es muy barata: ocupa lo mismo con 10 que con 10 000 peticiones.

**Una traza.** Una traza es **el recorrido de una petición** como un árbol de tramos (*spans*) con su duración. Permite ver, por
ejemplo, que una compra tardó 1,2 s y que 0,8 s se fueron en la llamada gRPC a Offers. Es la más cara de las tres, porque guarda un
registro por salto (sección 10.1, *sampling*).

### Un mismo fallo visto por los tres pilares
Supongamos que MS.G.PostSale (el servicio SOAP de cancelaciones) se detiene y un cliente intenta cancelar desde la app:
1. **Métricas:** sube la tasa de respuestas 5xx del ESB y de MS.Postventa. A los ~75 s se dispara la alerta `ServicioCaido` y el
   nodo pasa a `DEGRADED` (es la demostración del paso 7 de `DEFENSA.md`). La métrica dice **que algo anda mal y desde cuándo**.
2. **Trazas:** la traza de esa cancelación muestra el span del ESB hacia PostSale en **error**, y que todo lo anterior respondió
   bien. La traza dice **dónde** está el problema.
3. **Logs:** la línea del ESB con el mismo `correlation_id` dice **qué** pasó: `503 PROVIDER_UNAVAILABLE`, «MS.G.PostSale no
   está disponible». Después de 5 fallos seguidos, el *circuit breaker* responde al instante sin intentar (sección 10.5).
4. **El cliente:** la app muestra el mensaje con el **código de soporte**, que es ese mismo `correlation_id`. Con él, el
   administrador encuentra los tres rastros anteriores en un minuto.

Ninguno de los tres pilares basta solo: la métrica avisa pero no explica, la traza ubica pero no da el motivo, y el log explica pero
solo si se sabe qué buscar. Juntos, unidos por el `correlation_id`, responden **qué, dónde, por qué y desde cuándo**.

### Cardinalidad: qué va en cada pilar
La **cardinalidad** es la cantidad de valores distintos que puede tomar una etiqueta. En métricas importa mucho: Prometheus crea una
serie de tiempo **por cada combinación** de etiquetas. `service_name` tiene unas 20 opciones: bien. Un `correlation_id` es distinto
en cada compra: crearía millones de series y llenaría la memoria. Por eso:
- en **métricas** solo van etiquetas de pocos valores (servicio, método, código de estado, estado de la saga);
- el **`correlation_id`** va en **logs** (como campo) y en **trazas** (como atributo), que están hechos para datos únicos.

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

### El formato de `traceparent`, campo por campo
La cabecera tiene cuatro partes separadas por guiones. Ejemplo del estándar W3C:

```
traceparent: 00-4bf92f3577b34da6a3ce929d0e0e4736-00f067aa0ba902b7-01
             │  │                                │                └─ flags: 01 = esta traza se guarda (sampled)
             │  │                                └─ parent-id (16 hex): el span que hace la llamada
             │  └─ trace-id (32 hex): el mismo en TODO el árbol
             └─ versión del formato
```

Cuando un servicio recibe la petición, crea su span con **el mismo `trace-id`** y con el `parent-id` recibido como padre. Al llamar
al siguiente, envía un `traceparent` nuevo con **su propio** span como padre. Así cada salto agrega una rama sin que ningún servicio
tenga que conocer a los demás. Es la razón por la que el estándar es tan útil: un servicio en Java o en Python que reciba esta
cabecera continúa la misma traza que empezó un servicio en TypeScript.

### El Collector por dentro: recibir, procesar, exportar
El Collector de OpenTelemetry (`infra/otel/collector.yaml`) se arma con **tuberías** (*pipelines*), una por tipo de dato. Cada
tubería tiene tres etapas:

| Etapa | Qué hace | En el proyecto |
|---|---|---|
| **Receivers** | Reciben los datos | `otlp`: los servicios envían trazas, métricas y logs por OTLP |
| **Processors** | Los transforman en orden | `memory_limiter` (primero: si la memoria sube, rechaza antes de caerse); `attributes/sin-datos-sensibles` (borra `authorization`, `cookie`, firmas, API keys); `batch` (agrupa para enviar menos veces) |
| **Exporters** | Los envían al almacén | `otlp/tempo` (trazas), `prometheus` (métricas), `otlphttp/loki` (logs) |

Las tres tuberías del proyecto:
- **trazas:** `otlp` → `memory_limiter`, `sin-datos-sensibles`, `batch/trazas` → Tempo;
- **métricas:** `otlp` → `memory_limiter`, `batch` → Prometheus (las métricas no llevan cabeceras, no hace falta limpiarlas);
- **logs:** `otlp` → `memory_limiter`, `sin-datos-sensibles`, `batch` → Loki.

**Ventaja de tener el Collector en medio:** los servicios solo saben «enviar OTLP al Collector». Si mañana se cambia Tempo por Jaeger
o Loki por Elasticsearch, se cambia **un archivo de configuración**, no 20 servicios. Además, la limpieza de datos sensibles queda en
un solo lugar, como segunda barrera después de `redact` en el código (semana 11).

### Una compra desde la app, vista como traza (Reto 3)
Cuando la app reserva un vuelo, la traza que se ve en Tempo tiene, de forma simplificada, esta forma:

```
gateway             POST /api/bff/movil/reservas                 (SERVER)
└─ bff-movil        POST /reservas → llama a MS.Reservas            (SERVER + CLIENT)
   └─ ms-reservas   POST /api/v2/vuelos/bookings → llama al ESB     (SERVER + CLIENT)
      └─ esb        saga «Crear reserva»
         ├─ ms-g-offers    consumir el hold        (gRPC)
         ├─ ms-g-bookings  crear la reserva        (HTTP)
         └─ …              emitir boletos
```

El BFF Móvil es un salto más que en el Reto 2. Como está instrumentado con el mismo paquete (`packages/shared`), aparece en el árbol
sin configuración adicional.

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

### Ejemplos numéricos (para entender los conceptos con números)

**Percentiles frente al promedio.** Diez búsquedas tardan (en ms): 80, 90, 95, 100, 100, 110, 120, 130, 150 y **3 000** (una se
quedó esperando a la base de datos).
- **Promedio:** (80 + 90 + 95 + 100 + 100 + 110 + 120 + 130 + 150 + 3 000) / 10 = 3 975 / 10 = **397,5 ms**. Parece que «todo tarda
  unos 400 ms», y no es cierto para nadie: nueve tardaron ≤ 150 ms y una tardó 3 s.
- **p50 (mediana):** ordenadas, el valor del medio está entre 100 y 110 → **~105 ms**: lo que vive el usuario típico.
- **p90:** el 90 % tardó **≤ 150 ms**.
- **p99** (con muchas más peticiones): mostraría la cola lenta, **~3 s**: lo que vive el usuario con peor suerte.

Por eso la alerta `LatenciaAlta` mira el **p95** y no el promedio: el promedio mezcla a los rápidos con los lentos y esconde el
problema.

**Presupuesto de errores en minutos.** Un mes de 30 días tiene 30 × 24 × 60 = **43 200 minutos**.

| SLO de disponibilidad | Presupuesto de caída al mes | Cálculo |
|---|---|---|
| 99 % | 432 min ≈ **7,2 h** | 43 200 × 0,01 |
| 99,5 % | 216 min ≈ **3,6 h** | 43 200 × 0,005 |
| 99,9 % | **43,2 min** | 43 200 × 0,001 |
| 99,99 % | **4,3 min** | 43 200 × 0,0001 |

Cada «9» extra divide el margen entre 10. En el proyecto, solo el despliegue del 01/12 dejó la API sin gateway unos 8 minutos
(sección 10.5): con un SLO de 99,9 % eso habría consumido casi **la quinta parte** del presupuesto del mes en un solo despliegue.
Es un buen argumento para desplegar en horario acordado.

**Burn rate (velocidad de consumo).** Si el SLO es 99,9 %, el presupuesto es 0,1 % de errores. Si en la última hora falla el 1,44 %
de las peticiones, el *burn rate* es 1,44 / 0,1 = **14,4**: se gasta el presupuesto 14,4 veces más rápido de lo normal. A ese ritmo,
el presupuesto de 30 días se acaba en 30 / 14,4 ≈ **2,1 días**. Esa es la regla clásica del libro de SRE de Google para una alerta
**urgente** (ventana de 1 h). Una tasa de 6 durante 6 h, o de 1 durante 3 días, generan avisos menos urgentes.

**Apdex con números.** Con *T* = 1 s, de 100 peticiones: 80 tardan ≤ 1 s (satisfechas), 15 entre 1 y 4 s (toleradas) y 5 más de
4 s (frustradas):

```
Apdex = (80 + 15 / 2) / 100 = (80 + 7,5) / 100 = 0,875
```

Se suele leer así: ≥ 0,94 excelente; 0,85–0,93 bueno; 0,70–0,84 aceptable; < 0,70 malo. Un 0,875 es «bueno», pero el 5 % de
frustrados merece una traza.

**Ley de Little: latencia, throughput y concurrencia.** En un sistema estable, *N = λ × W*: peticiones en curso = llegadas por
segundo × tiempo que pasa cada una dentro. Si llegan 20 peticiones por segundo y cada una tarda 0,2 s, hay en promedio
20 × 0,2 = **4** en curso. Si una dependencia se pone lenta y cada petición pasa a tardar 5 s, con las mismas 20 por segundo hay
20 × 5 = **100** en curso: cien conexiones abiertas, cien bloques de memoria ocupados. Así un servicio lento **contagia** a quien lo
llama (los fallos en cascada de la sección 10.5), y por eso los *timeouts* y el *circuit breaker* son defensas de capacidad, no solo
de errores.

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

### El circuit breaker por dentro
El nombre viene de los interruptores eléctricos: cuando hay un cortocircuito, el interruptor «salta» y corta la corriente para que
no se queme la casa. Aquí, cuando una dependencia falla una y otra vez, el circuito «salta» y deja de llamarla un rato, para que los
clientes no se queden esperando y el servicio enfermo pueda recuperarse. Tiene tres estados
(`packages/shared/src/clients/circuit-breaker.ts`):

```
          5 fallos seguidos de red o de plazo
 CERRADO ─────────────────────────────────────► ABIERTO
 (llama normal)                                 (responde 503 al instante, sin llamar)
    ▲                                               │
    │ la llamada de prueba responde                 │ pasan 10 s
    │                                               ▼
    └──────────────────────────────────────── SEMIABIERTO
                 si la prueba falla, vuelve a ABIERTO   (deja pasar UNA llamada de prueba)
```

Detalles importantes del proyecto:
- **Qué cuenta como fallo:** solo los errores de **disponibilidad** (sin conexión, plazo vencido, 503). Un `409 SEAT_TAKEN` o un
  `400` **no** cuentan: el servicio respondió, es el cliente el que pidió algo inválido. Si contaran, cinco clientes con datos mal
  escritos «apagarían» un servicio sano.
- **Qué recibe el cliente con el circuito abierto:** `503 PROVIDER_UNAVAILABLE` con `Retry-After: 10`. Es honesto («no está
  disponible, intenta en 10 s») y llega en milisegundos en vez de después de varios segundos de espera.
- **Dónde se ve:** el `GET /vuelos/health` informa el estado de cada circuito (`circuit_breaker_estado`, exigido por el contrato v2
  §7).
- **Dónde se usa:** en el ESB hacia cada MS.G, en los MS de respuesta hacia el ESB y en el BFF Móvil hacia los MS de respuesta.

### Reintentos con espera creciente (*backoff*)
Reintentar de inmediato a un servicio caído solo lo hunde más. La técnica es **esperar cada vez más** entre intentos. En el bus del
proyecto (`packages/shared/src/bus/amqp.ts`), un mensaje que falla se reintenta así:

| Intento | Espera antes del intento |
|---|---|
| 1.º | — (el envío original) |
| 2.º | 1 s |
| 3.º | 5 s |
| 4.º | 30 s |
| 5.º | 2 min |
| Después | Cola de fallidos (`ecoairlines.dlx`) y alerta `MensajesEnColaDeFallidos` |

El número de intento viaja en la cabecera `x-attempts` del mensaje. Un reintento solo es seguro si la operación es **idempotente**
(semana 9 y sección 11.6): repetir «confirmar la reserva X» no debe confirmarla dos veces. Por eso reintentos e idempotencia siempre
van juntos.

**Tres reglas para reintentar bien:**
1. Solo errores **transitorios** (red, 503, plazo vencido). Un 400 fallará igual las 100 veces.
2. Con **límite**: al final, la cola de fallidos para que una persona lo revise.
3. Con la **misma clave de idempotencia**, si es una operación con efectos. La app móvil lo aplica con la `Idempotency-Key` por
   intención (semana 12).

### Depurar con el código de soporte (Reto 3)
Con la app, el flujo de soporte quedó así, de punta a punta:
1. El cliente ve un error en la app; debajo dice **«Código de soporte: corr-…»**. Es el `correlation_id` del ProblemDetails o, si
   no hubo respuesta (sin red), el que la app envió en su petición.
2. El cliente lo copia y lo envía (por correo o captura).
3. El administrador lo pega en **Administración → Telemetría** de la web.
4. El panel arma el **recorrido**: qué servicios tocó, cuánto tardó cada uno, en qué paso de la saga se quedó y qué eventos salieron.
5. Si hace falta más detalle, en Grafana se busca el mismo id en Loki (logs) y Tempo (trazas).

Sin ese código, el soporte tendría que preguntar «¿a qué hora fue? ¿qué vuelo?» y buscar a ciegas entre miles de líneas. Es la
observabilidad llevada hasta el usuario final; la idea viene de la guía de vuelos de Booking para el Reto 3.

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

**Segundo incidente: el despliegue del 01/12 que no levantó el gateway.**
1. **Síntoma:** `desplegar-imagenes.sh` terminó con `dependency failed to start: container ecoairlines-ms-vuelos-1 is unhealthy`.
2. **Estado real** (`docker ps` por SSH): todos los servicios estaban `healthy`, **menos el gateway, que estaba en `Created`**: nunca
   arrancó. Como toda la API pública pasa por él, la web y la app no respondían.
3. **Historial del chequeo de salud** de `ms-vuelos` (`docker inspect`): a las 18:47 un chequeo **no alcanzó a ejecutarse** y a las
   18:48 respondió **503**; desde las 18:49, todos 200. Fue la carga momentánea de recrear casi 30 contenedores a la vez en una VM de
   4 GB (unos 967 MB libres en ese momento).
4. **Causa:** el gateway declara que depende de los MS «sanos». Docker vio un `unhealthy` justo en ese minuto y abortó, aunque el
   servicio se recuperó solo segundos después.
5. **Arreglo:** volver a ejecutar el mismo script. Es seguro porque es **idempotente**: las imágenes ya estaban, los contenedores sanos
   no se recrearon y solo arrancó lo que faltaba. Terminó con «Humo OK».
6. **Lección:** un *health check* debe tolerar el arranque, por ejemplo con un periodo de gracia o más reintentos. Y un script de
   despliegue debe poder repetirse sin miedo. Sin los logs del chequeo, habría parecido un error del código de `ms-vuelos`.

### Preguntas de repaso (semana 10)
1. ¿Qué responde cada pilar (logs, métricas, trazas) y por qué no basta con uno solo?
2. ¿Por qué el `correlation_id` no debe ser una etiqueta de métrica?
3. Explica las cuatro partes de un `traceparent`. ¿Qué cambia y qué se mantiene en cada salto?
4. ¿Qué diferencia hay entre `trace_id` y `X-Correlation-Id`? ¿Cuál sobrevive a un mensaje de RabbitMQ?
5. Con un SLO de 99,9 % mensual, ¿cuántos minutos de caída se permiten? ¿Y con 99 %?
6. ¿Por qué la alerta de latencia usa el p95 y no el promedio? Da un ejemplo con números.
7. Describe los tres estados del *circuit breaker*. ¿Por qué un 409 no abre el circuito?
8. ¿Qué tres reglas hacen seguro un reintento? ¿Qué tiene que ver la idempotencia?
9. ¿Qué ventaja da tener un Collector entre los servicios y los almacenes de datos?
10. Reconstruye uno de los dos incidentes (09–10/11 o 01/12) indicando qué pilar dio cada pista.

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

### El flujo *client credentials* paso a paso (cómo entra Booking)
1. **Booking pide un token** con su identificador y su secreto (autenticación HTTP Basic):
   ```bash
   curl -u "BOOKING_PROTOTIPO:<secreto>" -d grant_type=client_credentials \
        https://ecoairlines-reto2.northcentralus.cloudapp.azure.com/api/v2/oauth2/token
   ```
2. **MS.G.Identity verifica** que el partner existe, que no está bloqueado y que el secreto coincide con su hash `scrypt`
   (sección 11.4). Si no, responde `401` y cuenta el intento para el límite de intentos.
3. **Responde el token** (forma fijada en `contract/ms-g-identity.openapi.yaml`):
   ```json
   { "access_token": "eyJhbGciOiJSUzI1NiIsImtpZCI6…", "token_type": "Bearer", "expires_in": 3600,
     "scope": "flights:read flights:hold flights:book flights:cancel flights:webhooks flights:ops" }
   ```
   `expires_in: 3600` significa una hora. Pasado ese tiempo, Booking pide otro: no hay *refresh token* en este flujo, porque
   la máquina siempre tiene su secreto a mano.
4. **Booking llama** a cualquier operación con `Authorization: Bearer <access_token>`, y con `X-User-Id` para indicar cuál de
   **sus** usuarios está comprando.
5. **Cada servicio verifica** el token por su cuenta (siguiente apartado), sin volver a preguntarle a Identity.

### Cómo verifica un servicio un JWT, paso a paso
Lo que hace cada MS de respuesta y cada BFF al recibir un token, en orden. Si falla cualquier paso, la respuesta es **401**:
1. **Separar** las tres partes y decodificar el *header* (Base64URL).
2. **Buscar la clave** por su `kid` en el JWKS de Identity (`/.well-known/jwks.json`), que se guarda en memoria una hora. Si el
   `kid` no está, se vuelve a descargar (así funciona la rotación de claves, sección 11.4).
3. **Comprobar la firma** RS256 con esa clave pública. Si alguien cambió una sola letra del *payload*, la firma ya no coincide.
4. **Comprobar las fechas:** `exp` (no vencido) e `iat` (no emitido «en el futuro»), con **30 s de tolerancia** por si los relojes
   de las máquinas no están perfectamente sincronizados (`packages/shared/src/auth/jwt.ts`).
5. **Comprobar el emisor y el destinatario:** `iss` = `ecoairlines-identity` y `aud` = `ecoairlines`. Un token válido de **otro**
   sistema no sirve aquí.
6. **Comprobar el tipo** (`token_use`): un token de usuario no sirve donde se exige uno de servicio, y al revés.
7. **Comprobar los permisos** (`scope` y rol) contra lo que exige la operación en el contrato. Aquí ya no es 401, sino **403**
   (sección 11.2).

Todo esto ocurre **sin red**, salvo la descarga ocasional del JWKS. Por eso los JWT escalan bien: Identity no se vuelve un cuello de
botella aunque haya miles de peticiones.

### Dónde guarda el token cada cliente
| Cliente | Dónde | Por qué |
|---|---|---|
| **Web** | `sessionStorage` (D54): una sesión por pestaña, se borra al cerrarla | Nada queda en el disco después de cerrar; el *service worker* de la PWA nunca guarda el token |
| **App móvil (Reto 3)** | `expo-secure-store` (APP-D1), que usa el almacén cifrado del sistema (en Android, el *Keystore*) | Otra app instalada no puede leerlo. Con «Cerrar sesión» se borra (varias personas pueden comprar desde el mismo teléfono) |
| **Booking** | En su servidor | Es máquina a máquina: el token nunca pasa por un navegador |
| **Servicios internos** | En memoria; se renueva antes de vencer | No se escribe en ningún lado |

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
- **GraphQL:** la directiva **`@auth(scopes: [ECOAIRLINES_ADMIN])`** en los contratos de los BFF (`contract/bff-admin.graphql`,
  `contract/bff-web.graphql`), verificada por el motor común `packages/graphql-bff/src/directives.ts`. Por ejemplo, `adminCheckIn`
  solo lo puede llamar un ADMIN.
- **MS de respuesta:** la autenticación, los scopes y el dueño salen del contrato (`packages/shared/src/respuesta/principal.ts`).

### 401, 403 o 404: casos concretos
Elegir bien el código de estado también es seguridad: un código mal elegido le da pistas al atacante.

| Situación | Respuesta | Por qué |
|---|---|---|
| Sin `Authorization`, o con un token vencido o mal firmado | **401** + `WWW-Authenticate: Bearer` | No sabemos quién es: que se identifique |
| Un CLIENTE llama a una operación de administrador | **403** | Sabemos quién es, pero su rol no alcanza |
| Un partner pide `flights:admin` al crear el token | Rechazado | Un partner nunca recibe ese permiso |
| El cliente A pide el voucher de una reserva del cliente B | **404** (no 403) | Un 403 confirmaría que esa reserva **existe**; con 404 no se distingue de un id inventado |
| Un evento de Booking (p. ej. `package.cancelled`) apunta a una reserva hecha en nuestra web | Rechazado: `403 FORBIDDEN` | Viene firmado por Booking, pero la reserva no es de su canal (`services/esb/src/inbound/inbound-handlers.ts`) |
| Un MS de respuesta intenta llamar directo a un MS de gestión | **403** | Su token es de servicio, pero con el scope equivocado (`ecoairlines:esb`) |

**El ataque que esto evita (BOLA, API1):** un atacante se registra, hace una reserva y ve en la URL
`/reservas/3f2a…/voucher`. Prueba a cambiar el id por otro. Si la API solo comprobara «tiene un token válido», le mostraría el
voucher de otra persona, con su nombre y su documento. En el proyecto el dueño se compara **siempre** con el del token y la
respuesta es 404, así que adivinar ids no sirve de nada.

### Los BFF como frontera de autorización (Reto 3)
Con los 4 BFF, cada tipo de cliente entra por **su** puerta, y cada puerta solo acepta a los suyos:

| Puerta | Quién entra | Qué pasa con los demás |
|---|---|---|
| `/api/v2/vuelos/*` (fachada de Booking) | Partners con sus scopes | Lo validan los MS de respuesta según el contrato v2 |
| `/api/bff/web/graphql` | Solo clientes (CUSTOMER) | Un token de ADMIN no sirve para comprar como cliente |
| `/api/bff/admin/graphql` | Solo ADMIN | Un cliente no puede usar ninguna operación del panel |
| `/api/bff/movil/*` | Solo clientes (CUSTOMER) | El gateway aplica una **tabla cerrada** de rutas (las del contrato móvil) y revisa el token **en la puerta**: una ruta que no está en la tabla responde 404 sin llegar al BFF |

Es **defensa en profundidad**: aunque un BFF tuviera un error, el gateway ya filtró, y aunque el gateway fallara, el BFF y los MS
de respuesta vuelven a comprobar el token y el dueño.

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

### Los principios de Zero Trust (NIST SP 800-207), en palabras simples
El documento de referencia es la publicación especial **800-207 del NIST** (EE. UU., 2020). Sus ideas centrales:
1. **Todo es un recurso a proteger:** no solo los servidores «importantes»; también cada microservicio, cada cola y cada base.
2. **La ubicación en la red no da confianza:** estar «dentro de Docker» no autoriza nada por sí solo.
3. **El acceso se decide petición por petición:** que ayer funcionara no significa que hoy esté permitido (los tokens vencen en una
   hora; un partner bloqueado deja de obtener tokens).
4. **La decisión usa varios datos:** identidad, tipo de token, permisos y, cuando aplica, el recurso concreto (el dueño).
5. **Menor privilegio:** cada actor recibe solo lo que necesita (sección 11.2).
6. **Vigilar y registrar todo:** sin observabilidad no hay forma de detectar un abuso (semana 10).

### Una petición, varios controles: comprar desde la app
Así recorre los controles una reserva hecha desde el teléfono (Reto 3). En cada salto **se vuelve a verificar**, aunque el anterior
ya lo hizo:

| # | Salto | Qué se comprueba |
|---|---|---|
| 1 | Teléfono → Caddy | TLS con certificado válido; el resto de rutas responde 404 |
| 2 | Caddy → gateway | La ruta está en la **tabla cerrada** del BFF Móvil; el token es válido y de un **cliente** |
| 3 | Gateway → BFF Móvil | Token otra vez; el cuerpo cumple el contrato móvil (Ajv); límite de búsquedas por dispositivo (`X-Device-Fingerprint`) |
| 4 | BFF Móvil → MS.Reservas | Token del cliente; el cuerpo cumple el contrato v2; el dueño sale del token |
| 5 | MS.Reservas → ESB | **Token de servicio** del MS (scope `ecoairlines:esb`); el ESB pone `X-Owner-Id` |
| 6 | ESB → MS.G | **Token de servicio** del ESB (`ecoairlines:internal`); cada MS.G rechaza cualquier otro |
| 7 | MS.G → PostgreSQL | Usuario y base **propios** del servicio: no puede leer la de otro |

Si un atacante lograra entrar en un contenedor, por ejemplo en un BFF, no podría hablar directo con un MS.G ni leer otra base.
Eso es «asumir que la red ya está comprometida» llevado a la práctica.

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

### Qué pasa cuando el teléfono se conecta: el *handshake* de TLS 1.3
Antes de enviar un solo byte de la petición, cliente y servidor se ponen de acuerdo en cómo cifrar. En TLS 1.3 basta **un viaje de
ida y vuelta**:
1. **ClientHello:** el teléfono saluda, dice qué cifrados soporta y envía su parte de un intercambio de claves (Diffie-Hellman de
   curva elíptica, ECDHE).
2. **ServerHello:** Caddy elige el cifrado y envía **su** parte del intercambio. Con las dos partes, cada lado calcula por su
   cuenta **la misma clave secreta**, sin que esa clave viaje nunca por la red.
3. **Certificado y firma:** Caddy envía su certificado de Let's Encrypt y firma la conversación con su clave privada. El teléfono
   comprueba la **cadena de confianza** hasta una CA raíz que ya trae instalada, y que el nombre del certificado coincide con
   `ecoairlines-reto2.northcentralus.cloudapp.azure.com`.
4. **Finished:** los dos confirman que vieron lo mismo. Desde aquí todo va cifrado (por ejemplo con AES-GCM).

Como la clave de cada sesión es nueva y desechable (ECDHE), aunque algún día robaran la clave privada del servidor, **no podrían
descifrar las conversaciones grabadas antes**. Esa propiedad se llama ***forward secrecy*** (secreto hacia adelante).

### Let's Encrypt y ACME: certificados gratis y automáticos
Let's Encrypt es una CA gratuita que solo emite certificados a quien **demuestra que controla el dominio**. Lo hace con el
protocolo **ACME**: la CA le pide al servidor que publique una respuesta a un desafío, y la comprueba desde Internet. Caddy hace
todo eso solo: pide el certificado la primera vez, lo guarda y lo **renueva antes de que venza** (hoy duran 90 días, y Let's
Encrypt anunció que irán bajando: renovar a mano dejará de ser práctico). Por eso el
proyecto nunca tuvo que comprar ni copiar un certificado a mano, y nunca usó uno autofirmado en la nube.

### Cifrado vs. hashing
- **Cifrado:** reversible con la clave. Se usa cuando **hay que recuperar** el dato.
- **Hashing:** irreversible. Se usa cuando solo hay que **comparar**.

| Dato | Técnica | Por qué | Dónde |
|---|---|---|---|
| Contraseñas de usuarios y secretos de partners | **Hash con `scrypt`** + sal propia; comparación en **tiempo constante** | Solo se compara; nunca se necesita el original. `scrypt` es lento a propósito, contra la fuerza bruta. Un correo inexistente tarda lo mismo que una contraseña incorrecta, para no revelar qué correos existen | `ms-g-identity/src/services/security.ts` |
| Secreto de cada webhook | **Cifrado AES-256-GCM** | **Hay que recuperarlo** para firmar cada entrega. GCM además detecta si el dato cifrado fue alterado. Solo se muestran sus últimos 4 caracteres | `ms-g-webhooks/src/domain/rules.ts` |
| Tarjetas | **No se guardan** | El navegador las envía directo a la Payment API; a EcoAirlines solo llega la `paymentReference`. La pasarela guarda marca y últimos 4 dígitos | Payment API |

### Cómo se guarda una contraseña: `scrypt`, sal y comparación en tiempo constante
Al registrarse alguien con la contraseña `EcoClave2026`, Identity **no** guarda ese texto. Hace esto
(`services/gestion/ms-g-identity/src/services/security.ts`, con `scrypt`, `randomBytes` y `timingSafeEqual` de `node:crypto`):
1. Genera una **sal** aleatoria de 16 bytes, distinta para cada usuario.
2. Calcula `scrypt(contraseña, sal)`. `scrypt` está diseñado para ser **lento y gastar memoria a propósito**: calcularlo una vez
   tarda milisegundos (no se nota al iniciar sesión), pero probar millones de contraseñas se vuelve carísimo para un atacante.
3. Guarda **la sal y el resultado**, nunca la contraseña.

Al iniciar sesión repite el cálculo con la sal guardada y compara. Tres detalles que marcan la diferencia:
- **¿Por qué la sal?** Sin ella, dos personas con la misma contraseña tendrían el mismo hash, y un atacante podría usar tablas ya
  calculadas (*rainbow tables*). Con sal distinta, cada hash hay que atacarlo por separado.
- **¿Por qué no SHA-256?** Porque es **rápido**: una tarjeta gráfica calcula miles de millones por segundo. Para contraseñas se
  quiere justo lo contrario.
- **¿Por qué comparar en tiempo constante?** Una comparación normal se detiene en el primer carácter distinto: si tarda un poco más,
  el atacante sabe que acertó el comienzo. `timingSafeEqual` tarda siempre lo mismo. Por la misma razón, un correo que no existe
  tarda lo mismo que una contraseña incorrecta: el tiempo de respuesta no revela qué correos están registrados.

### Cómo se cifra un secreto que hay que recuperar: AES-256-GCM
El secreto de cada webhook se necesita **en claro** para firmar cada entrega, así que no se puede guardar como hash. Se cifra con
**AES-256-GCM**:
- **AES-256:** cifrado simétrico con una clave de 256 bits que sale de `WEBHOOKS_ENCRYPTION_KEY` (en `infra/cloud/.env`, no en la
  base; el servicio no arranca en producción sin ella o si tiene menos de 32 caracteres).
- **IV aleatorio** en cada cifrado: el mismo secreto cifrado dos veces da dos resultados distintos, así que no se puede saber si
  dos partners tienen el mismo secreto.
- **GCM** agrega una **etiqueta de autenticación**: si alguien modifica un solo bit del dato cifrado en la base, al descifrar la
  etiqueta no coincide y se rechaza. Cifra **y** detecta manipulaciones.

Si alguien robara una copia de la base de datos, vería contraseñas imposibles de revertir y secretos imposibles de leer sin la clave,
que está en otro lugar.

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

### Firmar un webhook, paso a paso, y por qué «los bytes exactos»
Cuando EcoAirlines avisa a Booking que una reserva se confirmó:
1. Arma el CloudEvent en JSON (semana 12) y lo convierte a **bytes** una sola vez.
2. Calcula `HMAC-SHA256(secreto_compartido, bytes)` y lo envía en la cabecera `X-Webhook-Signature: sha256=<resultado>`.
3. Booking recibe, calcula el mismo HMAC con **su copia** del secreto sobre **los bytes recibidos**, y compara.

Si coinciden, Booking sabe dos cosas: que el mensaje lo mandó alguien que conoce el secreto (**autenticidad**) y que nadie lo cambió
en el camino (**integridad**). Lo mismo hace nuestro ESB con los eventos que llegan de Booking.

**¿Por qué sobre los bytes exactos y no sobre el JSON «interpretado»?** Porque `{"a":1,"b":2}` y `{"b":2,"a":1}` son el mismo objeto,
pero no los mismos bytes. Si el receptor primero convierte el JSON a objeto y luego lo vuelve a texto para verificar, el orden de los
campos, los espacios o los decimales pueden cambiar, y la firma de un mensaje legítimo fallaría. Al revés también es peligroso: dos
textos distintos que se interpretan igual podrían usarse para colar un cambio. Por eso se verifica **antes** de interpretar, sobre lo
que llegó tal cual.

**¿Y si alguien graba un webhook válido y lo vuelve a enviar (ataque de repetición)?** La firma sería válida, porque el mensaje es
auténtico. La defensa está en la **deduplicación por `id`**: cada CloudEvent tiene un UUID único, y el ESB guarda los ya procesados
en `inbound_events`. El segundo envío se reconoce y no hace nada. Es la misma idea de idempotencia de la semana 9, usada como
seguridad.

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

## 11.7 Seguridad de la cadena de suministro: las dependencias

### El problema
El código que escribimos es una parte pequeña de lo que se ejecuta. El proyecto instala **cientos de paquetes** de npm, y la mayoría
son dependencias de dependencias que nadie eligió a mano. Si uno de ellos tiene una vulnerabilidad, o si alguien publica
una versión maliciosa, entra al sistema sin que cambiemos una línea. A eso se le llama **ataque a la cadena de suministro**
(*supply chain*). Lo reconoce también OWASP Mobile como el riesgo M2.

### Las tres defensas del proyecto
1. **Auditoría en cada push** (`scripts/ci/auditoria.mjs`, en la CI): revisa las dependencias de **producción** contra la base de
   avisos de GitHub. Un aviso **alto o crítico** sin excepción vigente **detiene la CI**, y sin CI verde no se construyen imágenes ni
   se despliega. Una excepción solo se acepta con **fecha de vencimiento**, para que no quede olvidada.
2. **Regla de las 2 semanas:** ninguna librería ni imagen se instala si su versión tiene **menos de 14 días** publicada
   (`npm install --before=<fecha>`). Las versiones maliciosas suelen detectarse y retirarse en pocos días; esperar evita ser de los
   primeros en instalarlas.
3. **Dependabot y *secret scanning*** en GitHub: avisan de alertas nuevas y bloquean un push que contenga un secreto.

### Casos reales (Reto 3)
| Fecha | Dónde | Aviso | Qué se hizo |
|---|---|---|---|
| 18/11 | Motor GraphQL de los BFF | GHSA-c4qx (se venció la excepción con fecha) | Se actualizó el paquete y se quitó la excepción |
| 01/12 | Web | `react-router` 7.18.4: GHSA-2rq8 y GHSA-qhgm (solo afectan el renderizado en servidor; la web es SPA) | Aunque el riesgo real era bajo, la CI bloqueó; se subió a 7.18.5 (≥ 2 semanas) |
| 07/12 | Backend (gateway y BFF) | `ws` ≤ 8.22: GHSA-37g9 (DoS por respuestas *pong*) | 8.23.0 directo en el gateway y por `override` para `@nestjs/graphql`, porque la versión de este que lo corrige tenía solo 11 días |
| 07/12 | Web | `dompurify` (lo trae `jspdf` para el PDF del pase): GHSA-hrxw | 3.5.0, cambiando solo el *lockfile* |

**Lecciones:**
- Un aviso puede aparecer **sin que cambiemos nada**: el 07/12 la CI falló en un commit que solo tocaba documentación y pantallas.
- La regla de las 2 semanas a veces obliga a un arreglo intermedio (el `override`), que queda anotado para retirarlo cuando la
  versión correcta cumpla el plazo.
- Hay que leer el aviso: el de `react-router` no afectaba a una SPA, pero se corrigió igual, porque **una CI que se deja en rojo
  deja de vigilar**.

## 11.8 Seguridad de la app móvil (Reto 3)

Una app instalada en el teléfono de un cliente es un entorno que **no controlamos**: el APK se puede descomprimir y leer, y el
teléfono puede estar compartido, perdido o con otras apps curiosas. La referencia es el **OWASP Mobile Top 10 (2024)**:

| Riesgo | Qué es | En la app de EcoAirlines |
|---|---|---|
| **M1** Uso indebido de credenciales | Llaves o contraseñas dentro de la app | El APK solo lleva la **clave pública** de la pasarela (`pk_…`, que es pública por diseño). Ningún secreto: todo lo que va en el APK se puede leer |
| **M2** Cadena de suministro | Librerías vulnerables o maliciosas | Regla de 2 semanas; versiones fijadas en `package-lock.json`, que una prueba (`lockfile.test.mjs`) comprueba completo para que EAS instale exactamente lo revisado |
| **M3** Autenticación y autorización inseguras | Confiar en la app para decidir permisos | La app no decide nada: el BFF y los MS verifican token y dueño en cada petición |
| **M4** Validación de entrada y salida | Datos sin validar | La app valida para ayudar (fechas por calendario, cédula, edades); el **servidor valida igual** con el contrato |
| **M5** Comunicación insegura | Tráfico sin cifrar | Solo HTTPS (BFF Móvil y Payment API) |
| **M6** Privacidad | Exponer datos personales | La asistencia médica **nunca** llega a la app; el perfil es opcional; logs sin datos personales |
| **M8** Mala configuración | Opciones peligrosas o URLs equivocadas | Las URLs de la API y de la pasarela se fijan al compilar (variables `EXPO_PUBLIC_*`) y apuntan a HTTPS; no se cambian desde la app |
| **M9** Almacenamiento inseguro | Guardar datos sensibles en claro | Token y huella del dispositivo en `expo-secure-store` (cifrado del sistema); nada sensible en archivos o en el almacenamiento común |
| **M10** Criptografía insuficiente | Algoritmos débiles o caseros | La app no implementa criptografía propia: usa TLS del sistema y el almacén cifrado de Android |

Además, **la tarjeta nunca toca nuestros servidores**: la app la envía directo a la Payment API, que devuelve un *token* de un solo uso,
y a EcoAirlines solo llega la `paymentReference`. Y el botón **«Cerrar sesión»** borra el token del almacén seguro, porque varias
personas pueden comprar desde el mismo teléfono.

### Preguntas de repaso (semana 11)
1. Describe los cinco pasos del flujo *client credentials*. ¿Por qué no hay *refresh token*?
2. Enumera lo que comprueba un servicio al verificar un JWT. ¿Cuáles fallos dan 401 y cuáles 403?
3. ¿Por qué el proyecto usa RS256 y no HS256 para los tokens, pero HMAC para los webhooks?
4. ¿Por qué una reserva ajena responde 404 y no 403? Explica el ataque BOLA con un ejemplo.
5. ¿Qué dice el principio «la ubicación en la red no da confianza»? Da dos ejemplos del proyecto.
6. Explica el *handshake* de TLS 1.3 y qué es *forward secrecy*.
7. ¿Para qué sirve la sal en `scrypt`? ¿Por qué no usar SHA-256 para contraseñas?
8. ¿Por qué el secreto de un webhook se cifra con AES-GCM en vez de guardarse como hash?
9. ¿Por qué se firma el webhook sobre los bytes exactos? ¿Cómo se evita el ataque de repetición?
10. ¿Qué es un ataque a la cadena de suministro? Cuenta uno de los casos reales y cómo se resolvió.
11. Elige tres riesgos del OWASP Mobile Top 10 y explica cómo los enfrenta la app.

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

### Definición y por qué es difícil
La definición clásica del IEEE dice que la interoperabilidad es «la capacidad de dos o más sistemas o componentes de **intercambiar
información y de usar** la información intercambiada». Las dos mitades importan: intercambiar es lo técnico y lo sintáctico; **usar
bien** es lo semántico.

Es difícil porque cada sistema nace con sus propias decisiones: Booking escribe sus campos en inglés y nuestra app en español; uno
guarda el dinero como número y otro como texto; uno usa la hora local y otro UTC; para uno «cancelada» significa «ya devolví el
dinero» y para otro «pedí cancelar». Ninguna de esas decisiones está mal por sí sola. El problema aparece **en la frontera**, y por eso
la integración se diseña justo ahí: en los contratos, los BFF y el ESB.

### Un modelo por niveles: LCIM
El **Modelo de Niveles de Interoperabilidad Conceptual** (LCIM, de Tolk y Muguira) ordena los niveles como una escalera:

| Nivel | Nombre | Pregunta | En el proyecto |
|---|---|---|---|
| 0 | Ninguna | — | Sistemas aislados |
| 1 | Técnica | ¿Hay conexión? | HTTPS, gRPC, AMQP |
| 2 | Sintáctica | ¿Se entiende el formato? | OpenAPI, Protobuf, CloudEvents |
| 3 | Semántica | ¿Se entiende el significado? | Enumeraciones del contrato v2, `code` de error |
| 4 | Pragmática | ¿Se entiende **para qué** se usa el dato en el proceso? | Un `202` de una saga significa «sigue en curso, consulta después», no «terminé» |
| 5 | Dinámica | ¿Se entienden los **cambios de estado** en el tiempo? | La máquina de estados de la reserva (`PENDING` → `CONFIRMED` → `CANCELLATION_PENDING` → `CANCELLED`) y los eventos que avisan cada cambio |
| 6 | Conceptual | ¿Comparten el mismo modelo del mundo? | El contrato v2 del grupo, acordado entre todos los equipos |

Los niveles 4 y 5 explican varios hallazgos reales. Por ejemplo, la guía de vuelos de Booking advierte: «solo digan "cancelada" si
el servidor lo confirma», porque una app mostraba «cancelada» mientras el estado real era `CANCELLATION_PENDING`. Las dos partes
entendían la palabra, pero no el **momento** del proceso. La app de EcoAirlines dice «cancelada» solo si la respuesta trae
`estado: CANCELLED`.

### La interoperabilidad organizacional
Por encima de lo técnico está el acuerdo **entre personas y equipos**: quién es dueño de cada contrato, cómo se avisan los cambios y
cómo se resuelven las dudas. En el proyecto:
- el contrato v2 es **del grupo** y no se modifica por cuenta propia;
- cada duda o inconsistencia con Booking se registra en `HALLAZGOS.md` (serie BKG), con su estado;
- las credenciales se entregan por un canal privado, nunca por un chat abierto;
- los avisos de cambio se reciben y se aplican, como el nuevo canal de stock que Booking publicó el 03/11 (D53).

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

### Un CloudEvent real, campo por campo
Así sale hoy hacia Booking el aviso de una reserva confirmada (`packages/shared/src/cloudevents/cloudevents.ts`):

```json
{
  "specversion": "1.0",
  "type": "booking.confirmed",
  "source": "ecoairlines",
  "id": "4b7c1f0e-…",
  "time": "2026-12-07T22:19:05.609Z",
  "subject": "<bookingId>",
  "datacontenttype": "application/json",
  "correlationid": "corr-…",
  "data": { "…": "…" }
}
```

| Campo | Para qué sirve | Nivel |
|---|---|---|
| `specversion` | Qué versión del estándar se usa; el receptor sabe cómo leer el resto | Sintáctico |
| `type` | **Qué pasó**. El receptor decide qué hacer según este campo, sin abrir `data` | Semántico |
| `source` | **Quién** lo emite. Junto con `id`, identifica el evento en todo el ecosistema | Semántico |
| `id` | UUID único: permite descartar duplicados (sección 11.5) | Semántico |
| `time` | Cuándo ocurrió, en RFC 3339 y UTC | Sintáctico |
| `subject` | Sobre qué recurso (la reserva) | Semántico |
| `datacontenttype` | En qué formato viene `data` | Sintáctico |
| `correlationid` | Extensión propia: el proceso que lo causó (semana 10) | Semántico |
| `data` | El contenido del dominio, con el esquema de `events.asyncapi.yaml` | Ambos |

**Un cambio de formato bien llevado (12/11).** Antes, los eventos públicos salían como
`type: ec.edu.epn.booking.vuelos.booking.confirmed` y `source: /aerolineas/ecoairlines/vuelos`. El contrato vigente del grupo pidió
el `type` corto (`booking.confirmed`) y `source: ecoairlines`. Se cambió el emisor, y los eventos **ya guardados** con el formato
anterior se **normalizan al entregarlos** (webhook y `GET /vuelos/eventos`), sin cambiar su `id`. Así Booking recibe siempre el
formato vigente, y la deduplicación por `id` sigue funcionando. (`EVENTOS.md` §1 todavía muestra el ejemplo anterior.)

### Detalles sintácticos que causan errores reales
- **Dinero como texto decimal.** En binario, `0.1 + 0.2` da `0.30000000000000004`. Si el total de una reserva se suma así, un
  centavo de diferencia basta para que la validación del **monto exacto** de la referencia de pago la rechace. Por eso el contrato v2
  envía `"total": "79.85"` como texto, y las cuentas se hacen en **centavos enteros** (en la web, `lib/admin-bookings.ts` convierte a
  centavos para la liquidación).
- **Zonas horarias.** Un vuelo que sale de Quito a las 06:00 se envía como `2026-12-15T06:00:00-05:00`. Si la app lo convirtiera a la
  zona del teléfono, un viajero con el celular en hora de Madrid vería «12:00» y perdería el vuelo. La app muestra **la hora local del
  aeropuerto**, tal como viene en el texto RFC 3339.
- **Codificación de caracteres.** Todo viaja en **UTF-8**. Aun así, Excel abre mal un CSV con tildes si no lleva una marca al
  inicio (BOM). Por eso la liquidación que el panel exporta en CSV agrega esa marca (`settlementCsv`), y «Cancelación» no aparece
  como «CancelaciÃ³n».
- **Campos que sobran o faltan.** Un campo extra que el contrato no declara se rechaza en la entrada (`additionalProperties: false`)
  y se recorta en la salida (*Projector*). Un campo obligatorio ausente da `400` con el nombre del campo en `invalidParams`.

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

### Un mismo dato en tres formas: el asiento 14A
Seguir un solo dato a través de las fronteras muestra la diferencia entre forma y significado:

**1. Contrato v2 (lo que entiende Booking y lo que devuelve MS.Vuelos):**
```json
{ "cabins": [ { "cabinClass": "ECONOMY",
    "rows": [ { "rowNumber": 14,
      "seats": [ { "seatNumber": "14A", "isAvailable": true, "characteristics": ["WINDOW"] } ] } ] } ] }
```

**2. BFF Móvil 1.1.0 (lo que recibe la app):** solo la cabina comprada, con nombres en español:
```json
{ "segmentId": "…", "cabinas": [ { "cabina": "ECONOMY",
    "filas": [ { "fila": 14,
      "asientos": [ { "numero": "14A", "disponible": true, "caracteristicas": ["WINDOW"] } ] } ] } ] }
```
Si un proveedor mandara `status: "AVAILABLE"` en vez de `isAvailable`, el BFF lo traduce igual a `disponible: true`
(`services/bff/movil/src/views.ts`).

**3. Pantalla de la app:** el normalizador aplana las cabinas en filas, y el selector pinta un botón «A» en la fila 14, junto a la
ventana, en blanco si está libre. `WINDOW` se lee «ventana» para la accesibilidad, y el pasillo se dibuja entre los dos asientos
marcados `AISLE`.

**4. De vuelta, al reservar:** la app envía `assignedSeats: [{ "segmentId": "…", "seatNumber": "14A" }]`, ya en los nombres del
contrato v2, y la saga lo valida antes de cobrar. Si otro lo tomó en el medio, la respuesta es `409 SEAT_TAKEN` y la app pide
elegir otro.

En los cuatro pasos el dato **significa lo mismo**: «el asiento 14A, de ventana, está libre». Cambian el idioma de los campos, la
estructura y la presentación. Eso es interoperabilidad semántica: **traducir la forma sin perder el significado**.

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

## 12.6 Patrones de integración empresarial (EIP) presentes en el proyecto

El libro *Enterprise Integration Patterns* (Hohpe y Woolf, 2003) le puso nombre a las soluciones que se repiten al integrar
sistemas. Conocer los nombres ayuda a explicar el diseño en pocas palabras. Estos aparecen en EcoAirlines:

| Patrón | Idea | Dónde está |
|---|---|---|
| **Canonical Data Model** | Un modelo común entre todos, para no traducir cada par de sistemas por separado | El contrato v2 del grupo |
| **Message Translator** | Convertir un mensaje de un formato a otro | El ESB (gRPC y SOAP ↔ JSON) y cada BFF (contrato v2 ↔ vista de su cliente) |
| **Normalizer** | Llevar mensajes que llegan en formas distintas a una sola forma | Los normalizadores de la app; la normalización de eventos viejos al formato vigente |
| **Content Filter** | Quitar del mensaje lo que el receptor no debe ver | El *Projector*; el BFF Móvil sin la asistencia médica |
| **Content-Based Router** | Elegir el destino según el contenido | El enrutador del ESB; `/api/graphql` repartido entre los dos BFF según los campos pedidos |
| **Publish-Subscribe Channel** | Un emisor, muchos receptores que no se conocen | El *exchange* `ecoairlines.events` de RabbitMQ |
| **Guaranteed Delivery** | No perder un mensaje aunque el broker caiga | El *outbox* (el evento se guarda en la misma transacción) |
| **Dead Letter Channel** | Un lugar para los mensajes que no se pudieron procesar | `ecoairlines.dlx`, con alerta |
| **Idempotent Receiver** | Procesar una sola vez aunque llegue repetido | `inbound_events` por `id`; `Idempotency-Key` en el ESB |
| **Correlation Identifier** | Relacionar mensajes del mismo proceso | `X-Correlation-Id` / `correlationid` |
| **Process Manager** | Un coordinador que lleva el estado de un proceso de varios pasos | El orquestador de sagas del ESB, con `saga_log` |
| **Messaging Gateway** | Esconder la mensajería detrás de una interfaz simple | `packages/shared/src/bus/` (publicar y consumir sin conocer AMQP) |

**Ejemplo combinado.** Cuando Booking avisa que cobró (`ec.edu.epn.booking.pagos.payment.confirmed`):
1. el ESB lo recibe en `POST /integraciones/booking/eventos` (**Messaging Gateway**);
2. verifica la firma y, si ese `id` ya está en `inbound_events`, responde OK sin procesarlo (**Idempotent Receiver**);
3. lo traduce a la acción de nuestro dominio: `payment.confirmed` → saga «Emitir boletos» (**Message Translator**);
4. la saga ejecuta sus pasos y guarda cada uno en `saga_log`; su `sagaId` sale del `id` del evento, así que un reintento retoma la
   misma saga (**Process Manager**);
5. el cambio publica eventos propios, como `booking.ticket_issued` (**Publish-Subscribe** con **Guaranteed Delivery**);
6. todo se procesa con el mismo `correlationid` del evento (**Correlation Identifier**).

Seis patrones en un solo flujo, cada uno con un nombre que cualquier ingeniero de integración reconoce.

## 12.7 La app móvil: un cliente heterogéneo más (Reto 3)

La app es un caso de estudio de interoperabilidad, porque su contexto es muy distinto al de la web:

| Aspecto | Web | App móvil | Decisión |
|---|---|---|---|
| Red | Estable | Lenta, intermitente, con cortes | Respuestas pequeñas y una petición por pantalla (BFF Móvil REST compacto, D60) |
| Equipo | Computador | Teléfono de gama baja | Sin motor GraphQL en el teléfono; listas virtualizadas |
| Versiones | Siempre la última (se recarga) | Conviven versiones viejas instaladas | Cambios del contrato **solo aditivos** (1.0.0 → 1.1.0) |
| Idioma de los datos | Contrato v2 (inglés) | Vistas en español | El BFF traduce; el significado no cambia |
| Errores | ProblemDetails | ProblemDetails + **código de soporte** visible | La app decide por el `code`, y el usuario puede citar el `correlation_id` |

**Por qué el cambio aditivo es la clave en móvil.** En la web, al publicar una versión nueva todos la usan al recargar. En los
teléfonos, en cambio, cada persona actualiza cuando quiere: el servidor debe atender a la vez **apps viejas y nuevas**. Por eso el BFF
Móvil 1.1.0 solo **agregó**:
- una app 1.0 ignora los campos nuevos (`tramos`, `boletos`) y las rutas nuevas (asientos, perfil);
- una app 1.1 conectada a un servidor viejo recibe `tramos` vacío y simplemente no ofrece elegir asiento.

Quitar o renombrar un campo habría roto las apps ya instaladas: ese sería un cambio **mayor** (2.0.0), con una ruta nueva y un
periodo de convivencia.

**El lector tolerante en la práctica.** Los normalizadores de la app (`mobile_react_native/src/types/index.ts`) aceptan, por ejemplo,
`marca` o `fareBrand` y un precio como número o como texto, y nunca inventan un valor que falta (guía RDA3 §4.1). Así la app no se
rompe por una diferencia menor de forma, pero tampoco muestra datos falsos.

## 12.8 Un mismo asiento, dos clientes: sondeo, carrera y liberación (Reto 3)

Este es un problema de interoperabilidad **en el tiempo**: la app, la web y Booking leen y escriben el mismo inventario, y cada
uno ve una foto que puede quedar vieja en segundos.

### Elegir no es reservar
En la app, tocar un asiento **no lo aparta**. Al llegar a Confirmación, Offers retiene **cupos** (cuántos lugares de una cabina,
`holds.service.ts`), no números de asiento. El número se escribe en `booking_seats` **recién al consumir la retención**, después
de cobrar. Por eso, si el cliente abandona, no queda ningún asiento ocupado: al vencer la retención solo vuelven los cupos
(`expireIfDue` y `freeCupos`, `services/gestion/ms-g-offers/src/services/holds.service.ts:272` y `:281`).

### Sondeo (polling) en la app: avisar antes de pagar
Desde el 09/12 la app vuelve a pedir el mapa de asientos (`GET /api/bff/movil/ofertas/{offerId}/asientos`) y, si otro cliente
tomó un asiento elegido, lo quita y avisa «El asiento 14C de María Torres ya fue reservado por otro cliente. Elige otro.»

| Dónde | Cada cuánto | Archivo |
|---|---|---|
| Selector de asientos abierto | 5 s (`SONDEO_ASIENTOS_MS`) | `mobile_react_native/src/screens/SelectorAsientos.tsx:110` |
| Confirmación, con asientos elegidos | 10 s (`SONDEO_ASIENTOS_CONFIRMACION_MS`), en pausa mientras se paga | `mobile_react_native/src/screens/ConfirmacionScreen.tsx:177` |
| Justo antes de autorizar la tarjeta | una vez: si se perdió un asiento, no cobra | `mobile_react_native/src/screens/ConfirmacionScreen.tsx:210` |

La lógica es pura y tiene pruebas: `asientosPerdidos`, `sinPerdidos` y `mensajeAsientosPerdidos`
(`mobile_react_native/src/lib/reglas.ts:256`, `:266`, `:272`; pruebas en `src/lib/m3.test.ts`). Los tiempos están en
`mobile_react_native/src/config.ts:26-27`: como máximo 12 consultas por minuto, bajo el límite del BFF (60/min para el mapa).
El aviso usa `accessibilityLiveRegion="polite"` para que el lector de pantalla también lo anuncie.

**Sondeo vs. *push*.** El sondeo (*polling*) pregunta cada cierto tiempo; el *push* (WebSocket, SSE o notificación) recibe el
cambio al instante. Se eligió sondeo porque la guía RDA3 prohíbe cambiar el backend en el Reto 3 y el BFF Móvil es REST sin
suscripciones. Costo: el aviso puede tardar hasta 5 s (selector) o 10 s (Confirmación). Es lo mismo que hace el panel de la web
con `lib/auto-refresh.ts` (07/12).

### La carrera: dos pagos por el mismo asiento
El sondeo **no garantiza nada**: solo avisa antes. La garantía está en la base de datos de Offers:

1. **Revisión antes de cobrar:** la saga valida los asientos pedidos (`ValidateHold`) y responde `SEAT_TAKEN` sin cobrar
   (`services/esb/src/sagas/booking-sagas.ts:108`).
2. **Índice único:** `booking_seats_seat_uidx ON booking_seats (segment_id, seat_number)`
   (`services/gestion/ms-g-offers/src/repositories/postgres.store.ts:67`). Si dos clientes llegan al mismo tiempo, el
   `INSERT … ON CONFLICT DO NOTHING` (`:359`) deja pasar a uno solo.
3. **Todo o nada:** `consume` (`holds.service.ts:164`) corre en una transacción; si un asiento choca, se revierten también los de
   los acompañantes.
4. **Reembolso:** si al que perdió ya se le cobró, la compensación del paso de captura lo reembolsa, solo si el cobro fue de esa
   misma saga (`services/esb/src/sagas/support.ts:213`).

### Cuándo se libera un asiento
Todas las rutas terminan en `release()` (`services/gestion/ms-g-offers/src/services/inventory.service.ts:153`): devuelve el cupo,
borra la fila de `booking_seats` y avisa a Booking del stock nuevo (`markStock`). Es idempotente (una saga repetida no libera dos
veces).

| Situación | Quién libera | Dónde |
|---|---|---|
| Falla un paso después de guardar los asientos | Compensación de la saga «Crear reserva» | `booking-sagas.ts:148` |
| Pago fallido | Saga `PAYMENT_FAILED` → reserva `FAILED` | `booking-sagas.ts:292` |
| Cancelación | Saga de cancelación (y anula el check-in) | `booking-sagas.ts:515` |
| Cambio de fecha | Libera los vuelos viejos | `booking-sagas.ts:640` |
| Cambio de asiento | Se actualiza la misma fila: el número viejo queda libre | `postgres.store.ts:367` (`updateBookingSeat`) |

**Idea para la prueba:** la consistencia la da **una sola fuente de verdad con una restricción atómica** (el índice único), no
la interfaz. La app solo mejora la experiencia: avisa antes para que el cliente no se entere recién al pagar.

### Preguntas de repaso (semana 12)
1. Define interoperabilidad técnica, sintáctica y semántica con un ejemplo del proyecto para cada una.
2. ¿Por qué el error semántico es el más peligroso? Da un ejemplo con estados de una reserva.
3. Ubica en el modelo LCIM el problema de mostrar «cancelada» cuando el estado era `CANCELLATION_PENDING`.
4. Explica cada campo de un CloudEvent. ¿Cuáles sirven para deduplicar?
5. ¿Por qué el dinero viaja como texto decimal? ¿Qué pasaría con `0.1 + 0.2`?
6. ¿Por qué la app muestra la hora local del aeropuerto y no la del teléfono?
7. Sigue el asiento 14A por las cuatro formas. ¿Qué cambia y qué se mantiene?
8. ¿Qué es un *Canonical Data Model* y qué cumple ese papel en el proyecto?
9. Nombra cuatro patrones EIP del flujo «Booking avisa que cobró» y dónde actúa cada uno.
10. ¿Por qué en una app móvil los cambios del contrato deben ser aditivos? ¿Qué sería un cambio mayor?
11. ¿Qué es la interoperabilidad organizacional? Da dos ejemplos de la relación con Booking.
12. Elegir un asiento en la app, ¿lo reserva? ¿Qué se retiene y cuándo se escribe el número del asiento?
13. Dos clientes pagan el asiento 14C al mismo tiempo: ¿qué pieza decide quién se lo queda y qué pasa con el otro pago?
14. Sondeo vs. *push*: ¿por qué la app usa sondeo y cuál es su costo?

---

## Resumen: qué se aplicó y qué no

| Tema | Aplicado en los Retos 2 y 3 | No aplicado (y por qué) |
|---|---|---|
| Contratos | Schema-first en REST, gRPC, SOAP, GraphQL y AsyncAPI; validación con Ajv; SemVer; `/api/v2` | Avro/Kafka y Schema Registry (volumen bajo, VM de 4 GB; el repositorio cumple el papel de registro) |
| Gateway | Gateway propio (BFF REST + GraphQL), Caddy como proxy, ESB como agregador, *rate limiting*, JWT + API Key | Kong/Apigee (costo y lógica de traducción propia), caché de respuestas (datos que cambian en segundos), canary (una sola réplica) |
| Service mesh | Sus funciones en código: tokens de servicio, *circuit breaker*, reintentos, OpenTelemetry | Istio/Linkerd (sin Kubernetes, sin memoria para sidecars) |
| Pruebas | Pirámide (~1 650 + 63 web + 43 app móvil), Pact, conformidad, E2E con Playwright, CI con gates, cobertura con mínimos, mutaciones a mano | Snapshot testing, Pact Broker, Stryker, TDD sistemático |
| Observabilidad | OpenTelemetry, Prometheus, Tempo, Loki, Grafana, alertas, correlation ID, vista «Recorrido» | Jaeger/ELK (Tempo y Loki consumen menos), SLO formales y alertas por *burn rate* (mejora posible), *sampling* (se guarda el 100 %) |
| Seguridad | OAuth2 `client_credentials`, JWT RS256 + JWKS + rotación, HMAC, scopes, RBAC + dueño, Zero Trust interno, TLS público, `scrypt`, AES-256-GCM, OWASP Top 10 | mTLS y TLS interno, WAF (costo), usuario de RabbitMQ por servicio (mejora posible) |
| Interoperabilidad (S12, Reto 3) | Técnica (REST, gRPC, SOAP, GraphQL, AMQP, TLS), sintáctica (OpenAPI, proto3, WSDL/XSD, AsyncAPI, CloudEvents, RFC 7807, RFC 3339, ISO 4217, IATA, E.164) y semántica (enumeraciones del contrato v2, dueño desde el token, correlation ID, `code` estables, traducción por BFF); normalización y SemVer aditivo | Modelo canónico formal u ontologías (el contrato v2 cumple ese papel), NDC de IATA (fuera del alcance) |

---

# Anexo — Qué hace cada archivo

Versión en texto de la página de estudio (https://claude.ai/artifact/J4zB9ehwUNDcKjVJwrqHxF), generada desde el código el 10/12/2026.
Incluye los 362 archivos `.ts`/`.tsx` del repositorio, sin pruebas, configuración ni scripts. Para cada uno: cuántas líneas tiene, qué
hace (su comentario de cabecera) y sus elementos principales con **la línea donde empiezan**: exportaciones (`Nombre (línea)`) y
decoradores de NestJS (`@Controller`, `@Get`, `@Injectable`…; `×N` indica cuántas veces aparece). `@Inject` se omite porque está
en casi todos los constructores. Las rutas de cada tabla son relativas a la carpeta del área.

El orden sigue el camino de una petición: **clientes → gateway → BFF → MS de respuesta → ESB → MS.G → sistemas externos →
código común**. Si cambia el código, las líneas pueden moverse: búscalas por el nombre.

### App móvil (React Native, Reto 3) — `mobile_react_native/` (22 archivos)

Cliente del BFF Móvil (REST) y de la Payment API.

| Archivo | Líneas | Qué hace | Elementos principales (línea) |
|---|---:|---|---|
| `App.tsx` | 17 | EcoAirlines para clientes (Reto 3, RDA3): consume solo el BFF Móvil (`PLAN/PLAN_RETO3_APP.md`). | `App` (7) |
| `index.ts` | 9 | Punto de entrada de Expo: registra el componente `App` (`registerRootComponent`), igual en Expo Go que en el APK. |  |
| `src/api/client.ts` | 102 | Cliente HTTP del BFF Móvil (guía RDA3 §5): cabeceras, plazos y errores RFC 7807 en un solo lugar. - `X-Correlation-Id` nuevo por petición (trazabilidad de punta a punta en Grafana). - `Authorization: Bearer` con el token de la sesión, si hay. - `X-Device-Fingerprint`: el UUID de esta instalación (el BFF limita las búsquedas por dispositivo). La `Idempotency-Key` NO se pone aquí: la pasa quien llama, una por intento, para reutilizarla en los reintentos (§5.1). | `apiClient` (13), `avisarAlPerderSesion` (30), `problemaDe` (48), `codigoDeError` (55), `operacionRechazada` (63), `codigoSoporte` (76), +1 |
| `src/api/movil.ts` | 106 | Las 11 operaciones del BFF Móvil (tabla §2.1 de `PLAN/PLAN_RETO3_APP.md`): una función por ruta REAL. Todas lanzan el error y la PANTALLA decide qué mostrar (nunca un dato inventado). | `iniciarSesion` (43), `registrarse` (44), `listarAeropuertos` (47), `Busqueda` (49), `buscarVuelos` (56), `Seleccion` (59), +10 |
| `src/api/pagos.ts` | 97 | Payment API simulada (`contract/payment-api.openapi.yaml`): un sistema EXTERNO, como Stripe. La app tokeniza la tarjeta y autoriza el monto con la clave PÚBLICA (`pk_test_…`); al BFF Móvil solo llega `paymentReference` y el ESB captura el monto exacto en la saga. El número y el CVV viajan una sola vez, a la pasarela: no se guardan ni se registran en la app. | `Tarjeta` (21), `TarjetaDePrueba` (30), `tarjetasDePrueba` (40), `Autorizacion` (51), `IntentoPago` (64), `intentoPara` (73), +1 |
| `src/auth/sesion.ts` | 64 | Sesión del cliente (APP-D1): el token se guarda CIFRADO en el teléfono (`expo-secure-store`, Keystore de Android) hasta que vence o el usuario sale, como `sessionStorage` en la web. Nunca va a los logs. La huella del dispositivo (`X-Device-Fingerprint`, obligatoria para buscar) es un UUID por instalación, también aquí. | `SesionGuardada` (13), `sesionActual` (24), `huellaActual` (25), `cargarSesion` (30), `guardarSesion` (53), `borrarSesion` (60) |
| `src/auth/SesionContext.tsx` | 64 | Sesión de toda la app: con sesión se ven las pantallas del cliente; sin ella, solo el ingreso. | `SesionProvider` (20), `useSesion` (59) |
| `src/config.ts` | 28 | URLs de la app (guía RDA3 §5): se fijan con variables `EXPO_PUBLIC_*` en `.env` (ver `.env.example`), sin tocar el código. Todo lo que va aquí queda dentro del APK: solo datos públicos (la clave de la pasarela es la PÚBLICA, `pk_test_…`). | `API_URL` (8), `PAYMENT_API_URL` (11), `PAYMENT_PUBLIC_KEY` (12), `TIMEOUT_LECTURA` (15), `TIMEOUT_ESCRITURA` (16), `SONDEO_MS` (19), +2 |
| `src/lib/idempotencia.ts` | 18 | `Idempotency-Key` por INTENCIÓN (guía RDA3 §5.1 y guía de vuelos): la misma clave en todos los reintentos de la MISMA petición (un corte de red no crea dos reservas), y una clave nueva cuando el cliente cambia lo que envía. El ESB guarda la respuesta de cada clave 24 h, también la de un 4xx (solo libera los 5xx): si el cliente corrige un dato (otro asiento tras `SEAT_TAKEN`, una cédula mal escrita) y se reintentara con la misma clave y otro cuerpo, respondería `409 IDEMPOTENCY_KEY_REUSED`. | `Intencion` (8), `intencionPara` (14) |
| `src/lib/reglas.ts` | 311 | Reglas que la app REFLEJA para no ofrecer un botón que va a fallar (guía RDA3 §6). La última palabra la tiene siempre el backend: si rechaza, la pantalla muestra su mensaje. Funciones puras (se prueban sin teléfono). | `puedeCancelar` (15), `puedeHacerCheckIn` (22), `Badge` (28), `badgeVuelo` (34), `textoEstadoReserva` (67), `valorQr` (70), +12 |
| `src/navigation/AppNavigator.tsx` | 103 | Navegación (decisión del responsable, 01/12): barra inferior con SOLO tres pestañas reales —Inicio, Reservas y Cuenta— (la guía de vuelos la recomienda; la guía oficial RDA3 §1.1 prohíbe pestañas y secciones inventadas: por eso no hay «Facturas» ni nada que no exista). Cada pestaña tiene su pila native-stack: - Inicio: Buscar → Resultados (catálogo) → Detalle → Confirmación → Voucher. - Reservas: Mis reservas → Voucher. - Cuenta: datos de la cuenta y cerrar sesión. Sin sesión solo existe el Ingreso (las… | `RutasPila` (26), `PropsDe` (35), `AppNavigator` (92) |
| `src/screens/BuscarScreen.tsx` | 180 | Búsqueda (§7 Vuelos): aeropuertos de la API (origen ≠ destino), fechas con DateTimePicker desde hoy y pasajeros con al menos 1 adulto e infantes ≤ adultos. Las opciones salen de la API, no se escriben a mano en la app. | `BuscarScreen` (17) |
| `src/screens/ConfirmacionScreen.tsx` | 429 | Confirmación (guía §1.1 y §5.1): retiene la oferta, pide los pasajeros y la tarjeta y crea UNA reserva atómica. - Cada intención tiene su `Idempotency-Key`, generada UNA vez (useRef) y reutilizada en los reintentos: un timeout o un doble toque nunca crean dos holds ni dos reservas. - La tarjeta va a la Payment API; la autorización se guarda y se reutiliza si la reserva falla y se reintenta (no se cobra dos veces). - Sin carrito: una oferta, un `POST /reservas`. | `ConfirmacionScreen` (42) |
| `src/screens/CuentaScreen.tsx` | 170 | Cuenta (decisiones APP-D5 y APP-D6, 01/12): - Perfil de viajero OPCIONAL, como en la web: sirve para completar al primer pasajero cuando el cliente viaja él mismo («Viajo yo» en la compra). Sin la asistencia médica: la app no maneja datos de salud (el BFF conserva la de la web). - CERRAR SESIÓN: varias personas pueden comprar desde el mismo teléfono, cada una con su cuenta. Al salir se borra el token del almacén cifrado y se desmontan todas las pantallas (solo queda la huella del dispositivo, que es del teléfono). | `CuentaScreen` (19) |
| `src/screens/DetalleScreen.tsx` | 86 | Detalle y disponibilidad (§7 Vuelos): una tarifa por tramo, solo de las cabinas con cupos (las trae así el BFF). El precio de cada tarifa es para TODOS los pasajeros; el final se congela al retener la oferta. | `nombreCabina` (10), `DetalleScreen` (17) |
| `src/screens/IngresoScreen.tsx` | 76 | Ingreso y registro (solo clientes: un administrador recibe el mensaje del BFF y usa el panel de la web). | `IngresoScreen` (11) |
| `src/screens/MisReservasScreen.tsx` | 133 | Mis reservas (guía §6.C y §6.D): una sola petición trae cada reserva con su hora de salida y el estado del vuelo (lo agrega el BFF Móvil). Pull-to-refresh y sondeo de 12 s mientras la pantalla está visible. `epoch` descarta una respuesta de sondeo que salió ANTES de una acción (cancelar, refrescar): así un GET lento no repinta CONFIRMED sobre una reserva cancelada. | `MisReservasScreen` (17) |
| `src/screens/ResultadosScreen.tsx` | 112 | Resultados = el catálogo (guía §6.D): los 4 estados (cargando, error con Reintentar, vacío, datos), pull-to-refresh y un sondeo silencioso cada 12 s que se DETIENE al salir de la pantalla (también al pasar al detalle). Si el sondeo falla se conserva lo último real: nunca se muestran datos inventados. | `ResultadosScreen` (17), `TramoResumen` (97) |
| `src/screens/SelectorAsientos.tsx` | 291 | Elegir asiento (OPCIONAL, APP-D6), igual que en la web (`SeatMapPicker`): número de fila a la izquierda, el pasillo entre los dos asientos de pasillo, y los mismos colores (libre, tu elección, tu grupo con sus iniciales, ocupado y espacio extra). Mapa de UN tramo, solo de la cabina comprada. Nada se reserva aquí: los asientos viajan en `assignedSeats` al reservar y la saga los valida ANTES de cobrar (`SEAT_TAKEN`: se elige otro). Para no enterarse recién al pagar, el mapa se vuelve a pedir cada 5 s mientras el… | `PasajeroConAsiento` (13), `SelectorAsientos` (37) |
| `src/screens/VoucherScreen.tsx` | 222 | Voucher (guía §6.A–§6.C): el QR con el identificador REAL (el código del pase tras el check-in; antes, el PNR), el check-in y la cancelación. La app solo ofrece lo que el backend permitiría; si igual lo rechaza, se muestra su mensaje. | `VoucherScreen` (20) |
| `src/types/index.ts` | 411 | Tipos del BFF Móvil (`contract/bff-movil.openapi.yaml`) y normalizadores tolerantes (guía RDA3 §4.1). TypeScript no valida lo que llega del servidor: todo pasa por estos helpers en la frontera de la API. Nunca lanzan y nunca inventan valores: lo que falta queda `null` y la pantalla dice «no disponible». | `Json` (6), `Cabina` (8), `EstadoReserva` (9), `EstadoVuelo` (10), `Dinero` (12), `Usuario` (18), +12 |
| `src/ui/componentes.tsx` | 247 | Logo de EcoAirlines: una hoja verde con su nervadura, que sugiere también la estela de un avión (igual que en la web). | `COLOR` (13), `LogoHoja` (28), `Marca` (45), `useRellenoInferior` (57), `PieFijo` (67), `IconoInicio` (81), +12 |

### Web PWA (React) — `ecoairlines-web/` (88 archivos)

Cliente de los BFF Web y Admin (GraphQL) y de la Payment API.

| Archivo | Líneas | Qué hace | Elementos principales (línea) |
|---|---:|---|---|
| `src/api/admin.ts` | 1030 | Todo el panel va al BFF Admin (`/api/bff/admin/graphql`, D58): solo acepta administradores. | `AdminIndicators` (15), `getIndicators` (29), `SeatsByStatus` (42), `FlightOperation` (51), `FlightOperationsPage` (68), `getFlightOperations` (75), +12 |
| `src/api/client.ts` | 145 | Error de la API con el ProblemDetails del contrato (o un error de red, status 0). | `ApiError` (5), `Bff` (24), `GraphqlOptions` (26), `graphql` (46), `wsUrl` (84), `openSubscription` (94) |
| `src/api/operations.ts` | 273 | `COMPLETED` equivale al 200/201 del contrato REST; `ACCEPTED`, al 202 (la operación sigue en proceso). | `MONEY` (38), `SEGMENT` (40), `ITINERARY` (44), `PASSENGER` (45), `TICKET` (47), `BOOKING` (49), +12 |
| `src/api/payments.ts` | 81 | Tarjetas del entorno de prueba (botón «Usar tarjeta de prueba»). | `CardInput` (11), `TestCard` (20), `Payment` (30), `listTestCards` (64), `authorizeCard` (73) |
| `src/api/problem-messages.ts` | 75 | Mensajes para el usuario por `code` del enum ProblemDetails del contrato. | `friendlyMessage` (63) |
| `src/api/types.ts` | 352 | Asistencia médica o de movilidad. Dato de salud: nunca se registra ni se guarda en el navegador. | `CabinClass` (4), `PassengerType` (5), `FlightOperationalStatus` (6), `BookingStatus` (7), `ProblemDetails` (17), `MoneyAmount` (26), +12 |
| `src/App.tsx` | 90 | Raíz de la web: define las rutas de React Router (páginas públicas, reserva, mis viajes y panel de administración) y envuelve la app con la sesión. | `App` (42) |
| `src/auth/AuthContext.tsx` | 124 | La sesión vive en memoria y en `sessionStorage` (D54, precisa D52): sobrevive a recargar la página o abrir una URL en la misma pestaña, y se borra al cerrar la pestaña, al vencer el JWT (1 h) o con «Salir». Nunca en `localStorage`. Riesgo aceptado: un script inyectado podría leer el token (igual podría usar la sesión abierta). El login va por GraphQL (`login`/`register` → MS.Clientes → MS.G.Identity), como todo lo demás. | `UserRole` (8), `SessionUser` (10), `AuthProvider` (70), `useAuth` (119) |
| `src/auth/RequireAdmin.tsx` | 30 | Páginas de administración y observabilidad: exige sesión y rol ADMIN. Es solo para la interfaz; la API rechaza igualmente (401/403) cualquier petición sin el scope `ecoairlines:admin`. | `RequireAdmin` (11) |
| `src/auth/RequireAuth.tsx` | 16 | Redirige a /ingresar conservando la página de destino; sin conexión no se puede ingresar: lleva a lo guardado. | `RequireAuth` (6) |
| `src/booking/BookingFlowContext.tsx` | 36 | Selección en curso: oferta, tarifa por itinerario, pasajeros y hold creado. Vive en memoria. | `FareChoice` (4), `BookingFlow` (10), `BookingFlowProvider` (24), `useBookingFlow` (31) |
| `src/components/AdminUi.tsx` | 73 | Secciones del portal administrativo. Solo decide qué se muestra: el gateway verifica el scope en cada operación. | `AdminNav` (18), `Stat` (29), `DataTable` (40), `ChannelCell` (63) |
| `src/components/AirportOptions.tsx` | 27 | Opciones de un `<select>` de aeropuertos, agrupadas: la red nacional (una ciudad por provincia del Ecuador, PLAN_Provincias) con su provincia, y las ciudades internacionales. Solo los activos (M-1); `exclude` quita un código (p. ej. el origen en el selector de destino); `short` muestra solo el código; `keep` mantiene un código aunque esté desactivado (el valor actual). | `AirportOptions` (10) |
| `src/components/AssistanceFields.tsx` | 32 | Datos de una asistencia médica o de movilidad (tipo IATA, acompañante y notas). Es un dato de salud: vive solo en memoria, viaja por GraphQL y nunca se escribe en logs ni en el almacenamiento del navegador. | `AssistanceFields` (9) |
| `src/components/BoardingPassCard.tsx` | 48 | Un pase de abordar: el mismo con conexión (check-in) y sin ella (copia guardada). El QR se genera en el navegador. | `BoardingPassView` (5), `BoardingPassCard` (19) |
| `src/components/CardPayment.tsx` | 174 | Campos de la tarjeta con el botón «Usar tarjeta de prueba» (tarjetas de `GET /test-cards` de la pasarela). | `CardForm` (7), `useCardPayment` (53), `CardFields` (91) |
| `src/components/Co2Badge.tsx` | 17 | Sello de emisiones estimadas y compensadas (dato ilustrativo, solo del frontend). | `Co2Badge` (5) |
| `src/components/Countdown.tsx` | 29 | Cuenta regresiva hasta `expiresAt`; avisa una vez al llegar a cero. | `Countdown` (4) |
| `src/components/FlightDelayNotice.tsx` | 66 | Aviso de retraso o cancelación de los tramos que aún no salen (R-1): consulta el estado vigente de cada vuelo (el mismo que ve Booking en `GET /vuelos/flights/{n}/status`) y muestra la hora nueva. No muestra nada si todos van a tiempo. | `FlightDelayNotice` (17) |
| `src/components/Footer.tsx` | 41 | Pie de página común de la web. | `Footer` (5) |
| `src/components/FormFields.tsx` | 50 | Campos de formulario con etiqueta asociada (accesibles), compartidos por el checkout y el perfil. | `Field` (4), `SelectField` (37) |
| `src/components/Header.tsx` | 92 | Solo se muestran con sesión de administrador; la API exige igualmente el scope ecoairlines:admin. | `Header` (21) |
| `src/components/ItinerarySummary.tsx` | 59 | Ruta de un itinerario: horas locales, escalas, duración y emisiones estimadas. | `ItinerarySummary` (7) |
| `src/components/journey/JourneyGraph.tsx` | 61 | Grafo por capas en SVG (ver `layout.ts`): nodos, aristas y el punto viajero de la vista «Recorrido». | `JourneyGraph` (4) |
| `src/components/journey/JourneyView.tsx` | 244 | Vista «Recorrido» (PLAN_Telemetria_Asientos T-4, D-T2): el proceso de un correlation ID dibujado por capas, con un reproductor que lleva el punto de nodo en nodo en el orden real de las llamadas (desde los spans de Tempo). Cada salto dice la operación, cuándo empezó (desde el inicio del proceso), cuánto tardó y si falló. Sin datos personales: solo servicios, operaciones y tiempos. | `JourneyView` (35) |
| `src/components/journey/layout.ts` | 106 | Grafo por capas en SVG propio (PLAN_Telemetria_Asientos T-4, D-T2): Cliente → Gateway → MS de respuesta → ESB → MS de gestión → externos, de izquierda a derecha. Lo usan la vista «Recorrido» (con el punto que viaja de nodo en nodo) y el mapa en vivo. | `LAYERS` (7), `layerOf` (19), `nodeLabel` (29), `GraphNode` (40), `GraphEdge` (45), `NODE_W` (58), +5 |
| `src/components/journey/LiveSystemMap.tsx` | 142 | Mapa del sistema en vivo (PLAN_Telemetria_Asientos T-4): quién llama a quién en los últimos 5 minutos, del grafo de servicios que Tempo calcula a partir de las trazas (T-3). El grosor de cada flecha crece con las peticiones por minuto; en rojo, las que tuvieron errores. T-5: el servidor lo empuja por WebSocket cada vez que cambia; si no hay conexión en vivo, se pide cada 15 s con la pestaña visible (y se avisa). | `LiveSystemMap` (19), `LiveBadge` (136) |
| `src/components/LeafLogo.tsx` | 17 | Logo propio: una hoja verde con su nervadura, que sugiere también la estela de un avión. | `LeafLogo` (2) |
| `src/components/ProblemAlert.tsx` | 50 | Muestra un ProblemDetails del contrato en lenguaje claro. Para 409/429 con `Retry-After` muestra una cuenta regresiva y bloquea el reintento hasta que termine. | `ProblemAlert` (9) |
| `src/components/PwaStatus.tsx` | 36 | Avisos de la web progresiva. La versión nueva se instala solo si el cliente lo pide (`registerType: 'prompt'`): actualizar recarga la página y eso cerraría la sesión, que vive en memoria, quizá en plena compra. | `PwaStatus` (9) |
| `src/components/QrImage.tsx` | 20 | Genera el código QR del pase de abordar en el navegador (el contrato entrega el contenido en `barcode`). | `QrImage` (5) |
| `src/components/SearchWidget.tsx` | 256 | Por defecto se viaja hoy (quien tiene prisa no necesita elegir la fecha) y se vuelve en una semana. | `SearchWidget` (24) |
| `src/components/SeatMapPicker.tsx` | 110 | Mapa de asientos de un segmento (`GET /offers/{offerId}/seatmap`). Solo se pueden elegir asientos libres de la cabina comprada; los ya elegidos por otros pasajeros de la misma reserva se bloquean. Con `companions` (asiento → iniciales) esos asientos muestran las iniciales del acompañante y, si se pasa `onCompanionClick`, al tocarlos se cambia a ese pasajero. | `SeatMapPicker` (19) |
| `src/config.ts` | 23 | URLs configurables con variables de Vite (ver `.env.example`). | `GATEWAY_URL` (7), `BFF_URLS` (10), `PAYMENT_API_URL` (15), `PAYMENT_PUBLIC_KEY` (17), `BRAND` (19) |
| `src/data/airports.ts` | 108 | Aeropuertos de la red. Desde M-1 (PLAN_Telemetria_Asientos) el catálogo lo administra el panel («Aeropuertos») y la web lo pide al arrancar (`airports`, consulta pública del GraphQL); esta lista es la de respaldo si la API no responde. Se usa en los selectores y para estimar distancias (CO₂). | `AirportInfo` (9), `AIRPORTS` (21), `airportByCode` (58), `cityOf` (60), `loadAirports` (81), `useAirportsVersion` (106) |
| `src/lib/admin-bookings.ts` | 74 | `P****567`: el documento se ve completo solo si el administrador lo pide (D-O2). | `maskDocument` (8), `settlementOf` (14), `summaryText` (27), `settlementCsv` (52), `mergeFirstPage` (70) |
| `src/lib/auto-refresh.ts` | 28 | Vuelve a consultar cada `everyMs` mientras la pestaña está visible y hay conexión, y apenas la pestaña vuelve a verse. Así el panel muestra las ventas nuevas (web, app o Booking) sin recargar la página. Es una consulta liviana: no corre en segundo plano ni sin conexión, y se detiene al salir de la página. | `useAutoRefresh` (8) |
| `src/lib/boarding-pass-pdf.ts` | 117 | Dibuja los pases del check-in en mostrador (D57) en un PDF: una página A5 apaisada por pasajero y tramo. `jspdf` y `qrcode` se cargan con `import()` SOLO cuando el administrador pulsa el botón (CM-1 = A): no pesan en la web del pasajero ni en la PWA. El PDF se arma en el navegador y no se envía a ningún servidor. | `NAME_WIDTH` (16), `nameLayout` (22), `boardingPassesPdf` (34), `downloadBoardingPasses` (113) |
| `src/lib/boarding-pass-print.ts` | 131 | Contenido del pase de abordar impreso en mostrador (D57, `PLAN/Check_in_Mostrador.md`). Solo arma los datos (se prueba sin dibujar): el PDF lo dibuja `boarding-pass-pdf.ts`. NUNCA lleva el tipo de asistencia médica (dato de salud), el documento, el contacto ni datos de pago. | `PrintablePass` (11), `BOARDING_MINUTES_BEFORE` (42), `DOORS_CLOSE_MINUTES_BEFORE` (43), `minutesBefore` (60), `printablePasses` (77) |
| `src/lib/co2.ts` | 37 | Estimación ILUSTRATIVA de emisiones (contenido solo del frontend; la API no tiene este dato). kg CO₂ por pasajero-km según cabina, con un factor de ruta (desvíos y ascenso) de 1.08. | `distanceKm` (18), `estimateCo2Kg` (29), `treesEquivalent` (34) |
| `src/lib/format.ts` | 122 | Hora local del aeropuerto, tal como viene en el ISO con desfase del contrato (`2026-12-01T07:00:00-05:00`). | `formatMoney` (3), `localTime` (11), `localDate` (15), `formatDuration` (25), `formatDateTime` (32), `SALES_WINDOW_DAYS` (37), +10 |
| `src/lib/live.ts` | 61 | Suscripciones GraphQL por WebSocket (PLAN_Telemetria_Asientos T-5, D-T13) con el protocolo `graphql-transport-ws` del gateway. Cliente mínimo propio (sin dependencias): `connection_init` con el token → `connection_ack` → `subscribe` → `next`… Si la conexión no se abre, se rechaza o se corta, el estado pasa a `fallback` (el componente vuelve al refresco cada 15 s y lo avisa) y se reintenta conectar cada 30 s. | `LiveStatus` (10), `useLiveSubscription` (19) |
| `src/lib/observability.ts` | 276 | Copia en memoria por si localStorage no está disponible (modo privado, cuota agotada…). | `ObservabilityCategory` (18), `ObservabilityEvent` (20), `SessionMeta` (29), `BrowserEnvironment` (35), `BrowserSnapshot` (45), `initObservability` (230), +1 |
| `src/lib/offline-trips.ts` | 136 | Copia local de «Mis viajes» y de los pases de abordar para verlos sin conexión (PLAN.md §4.9, D52). Hace falta porque el service worker no puede guardarlos: GraphQL va por POST y, sin conexión, tampoco hay sesión (el token vive solo en memoria). Lo que se guarda es lo mínimo para abordar. NUNCA el token, documentos, contacto, asistencia médica ni datos de pago, y nada del administrador (solo escriben aquí las pantallas del cliente). «Salir» lo borra; cerrar la pestaña o que venza la sesión no, porque justo ahí… | `SavedTrip` (13), `SavedPass` (22), `OfflineData` (37), `saveTrips` (75), `removePasses` (89), `savePasses` (96), +2 |
| `src/lib/passenger-validation.ts` | 92 | Las mismas reglas que aplica la API al crear la reserva (422 VALIDATION_FAILED), para avisar antes de pagar: rangos de edad por tipo, documento válido y sin repetir dentro de la reserva. | `AGE_RANGES` (7), `ageOn` (14), `birthDateBounds` (24), `normalizeDocument` (32), `isValidEcuadorianId` (35), `PassengerIdentity` (49), +1 |
| `src/lib/request-ids.ts` | 61 | Identificador del navegador para el header obligatorio `X-Device-Fingerprint` de `POST /search`. No es un secreto ni identifica a la persona: es un UUID aleatorio por navegador. Si el almacenamiento no está disponible (modo privado), se usa uno por sesión en memoria. | `deviceFingerprint` (12), `useIdempotencyKey` (30), `retryWhileRunning` (49) |
| `src/lib/search-params.ts` | 42 | La búsqueda viaja en la URL (`/vuelos?tramos=UIO-BOG-2026-12-01,...&adultos=1`) para que los resultados se puedan recargar y compartir. Solo contiene datos públicos de la búsqueda. | `TripType` (3), `toQuery` (9), `fromQuery` (21) |
| `src/lib/use-online.ts` | 16 | `true` si el navegador cree tener conexión. Un `false` es seguro; un `true` no garantiza que el servidor responda. | `useOnline` (13) |
| `src/main.tsx` | 21 | Observabilidad del navegador (solo localStorage); el administrador la consulta en /admin/observabilidad. |  |
| `src/pages/admin/AdminAssistancePage.tsx` | 120 | Pasajeros con asistencia de un vuelo y fecha (`flightAssistance`; dato de salud: solo con el scope de administrador) y «Lista» (`markAssistanceReady`, saga que avisa a Check-in y a Bookings). No se guarda nada en el navegador. | `AdminAssistancePage` (11) |
| `src/pages/admin/AdminBookingDetailPage.tsx` | 210 | Detalle de cualquier reserva (panel O-1, solo lectura, D-O4): página propia para poder enlazarla (D-O1). | `AdminBookingDetailPage` (17) |
| `src/pages/admin/AdminBookingsPage.tsx` | 212 | Reservas de todos los canales (panel O-1, solo lectura). Buscar por PNR, por la orden de Booking (ORD-BKP-…) o por la referencia del pago (PAY-BKP-… o la de la Payment API): lo que antes obligaba a entrar a Swagger o a la base. | `AdminBookingsPage` (34) |
| `src/pages/admin/AdminDashboardPage.tsx` | 192 | Panel de administración (`adminIndicators` y demás operaciones de MS.Admin por GraphQL): indicadores con las ventas por canal (web y Booking), rutas programadas (crear, editar y dar de baja), flota y ventas por ruta. | `AdminDashboardPage` (27) |
| `src/pages/admin/AdminFlightsPanel.tsx` | 454 | Vuelos del panel de administración (`flightOperations` del contrato v2, → MS.Vuelos): ocupación por **fecha** (hoy por defecto), **aeropuerto de origen** o **ruta**, con los asientos por estado, los holds vigentes y las alertas de cada vuelo. El estado operativo se cambia con `updateFlightStatus` (saga "Cambiar estado de vuelo"; al cancelar se reembolsan las reservas). | `AdminFlightsPanel` (52) |
| `src/pages/admin/AdminObservabilityPage.tsx` | 142 | Observabilidad de la operación y del navegador (solo administradores; el backend está en Telemetría): - **Eventos:** lo publicado en el bus y sus entregas de webhooks (`eventHistory`). - **Flota:** rotación de cada avión por día (`fleetSchedule`). - **Navegador:** rendimiento, errores, recursos, interacciones y entorno, guardados solo en este navegador. | `AdminObservabilityPage` (14) |
| `src/pages/admin/AdminOperationsPage.tsx` | 19 | Operaciones: ocupación por vuelo y cabina, holds, alertas y cambio de estado de vuelo. | `AdminOperationsPage` (4) |
| `src/pages/admin/AdminPartnersPage.tsx` | 187 | Partners: sistemas B2B como Booking (`partners`, `createPartner`, `changePartnerStatus`, `rotatePartnerSecret`). El secreto se devuelve UNA sola vez: vive solo en el estado de esta pantalla, hasta que el administrador lo cierra o sale de ella. | `AdminPartnersPage` (22) |
| `src/pages/admin/AdminPricesPage.tsx` | 283 | Precios por cabina y familia, y promociones con Booking (`prices`, `referencePrices`, `priceHistory`, `savePrices`). Un solo «Guardar»: la saga cambia los multiplicadores en Schedule, los publica a Offers y guarda el acuerdo (descuento máximo 50 %, D35). | `AdminPricesPage` (44) |
| `src/pages/admin/AdminReportsPage.tsx` | 223 | Reportes del panel (O-3): ventas por día, canal y ruta, y la liquidación con Booking reserva por reserva, exportable a CSV para cuadrar con ellos. El período vive en la URL. Días en hora de Ecuador; lo cobrado es lo que se cobró de verdad (sin reservas fallidas ni pendientes de pago) y el neto, cobrado − reembolsado. | `AdminReportsPage` (15) |
| `src/pages/admin/AdminTelemetryPage.tsx` | 292 | Telemetría (V2.16, `telemetry` del GraphQL): salud, latencia y errores (Prometheus), colas (RabbitMQ), alertas (Alertmanager), integración con Booking y **búsqueda por correlation ID** (Loki, sagas y eventos). Si la plataforma de observabilidad está apagada, cada sección lo dice y el resto se sigue viendo. | `AdminTelemetryPage` (48) |
| `src/pages/admin/AdminUsersPage.tsx` | 209 | Usuarios y roles (`users`, `createUser`, `changeUserRole`, `changeUserStatus`; → MS.Admin → MS.G.Identity). Identity impide quitarse el rol a uno mismo y dejar el sistema sin administradores (`CANNOT_MODIFY_SELF`, `LAST_ADMIN`). | `AdminUsersPage` (16) |
| `src/pages/admin/AircraftTypesPanel.tsx` | 256 | Catálogo de tipos de avión (PLAN_Telemetria_Asientos M-2). Su dueño es MS.G.Schedule; antes eran 3 tipos fijos del código. - **Business y Economy siempre** (D-T8): así todo avión vende los 4 paquetes (Semilla, Brote y Bosque en Economy; Dosel en Business). Con los asientos y la configuración por fila se arma el mapa de asientos. - Un tipo **con aviones o rutas no cambia** (D-T7): sus mapas de asientos están vendidos y sus rotaciones calculadas; se crea otro. - Una ruta sin tipo elegido usa el de **menor… | `AircraftTypesPanel` (49) |
| `src/pages/admin/AirportsPanel.tsx` | 294 | Catálogo de aeropuertos (PLAN_Telemetria_Asientos M-1). Su dueño es MS.G.Schedule; antes era una lista fija del código. - El **código** (3 letras) es la clave: no se edita (D-T6). - Con rutas o aviones con base ahí, no se borra ni cambian su país, coordenadas ni huso horario (moverían horas y distancias de vuelos ya publicados): se **desactiva**, y deja de ofrecerse para rutas nuevas. Los buscadores de la web y de Booking lo toman de aquí. | `AirportsPanel` (48) |
| `src/pages/admin/BookingTimelinePanel.tsx` | 139 | Historial completo de una reserva (panel O-2): los cambios que guarda la reserva, las sagas que la tocaron (con sus pasos y el enlace a su traza) y los eventos que generó, con cada entrega a Booking. Se carga aparte: el detalle no lo espera. | `BookingTimelinePanel` (46) |
| `src/pages/admin/CounterCheckIn.tsx` | 107 | Check-in en mostrador (D57, `PLAN/Check_in_Mostrador.md`): el administrador hace el check-in de TODA la reserva (CM-2 = A) y le imprime los pases en PDF a un pasajero que no puede mostrar el suyo. El botón SIEMPRE intenta primero el check-in de lo pendiente (CM-4): una reserva puede tener pases y aun así tramos sin check-in (la vuelta de un ida y vuelta, que abre 48 h antes de SU salida; el vuelo nuevo tras un cambio de fecha, D56). Qué está pendiente lo decide el servidor (la ventana no se copia en la web); si… | `CounterCheckIn` (17) |
| `src/pages/admin/EventsPanel.tsx` | 206 | Bitácora de eventos de dominio (`eventHistory` del GraphQL, panel O-4): lo que publicaron los servicios en el bus, a qué reserva pertenece (enlace a su detalle), por qué canal, su correlation ID (enlace a la traza) y cómo se entregó a cada suscriptor de webhooks (Booking). Filtros por tipo, días y correlation ID. | `EventsPanel` (76) |
| `src/pages/admin/FleetPanel.tsx` | 225 | CRUD de la **flota** (extensión `/admin/aircraft`). Los tipos de avión se muestran como referencia (no se editan: definen el mapa de asientos). Los aviones se registran con tipo y base; la matrícula se asigna sola. Un avión libre se puede mover de base o retirar; si opera rutas, primero hay que quitárselas. Para usarlo, se elige en el formulario de "Rutas programadas". | `FleetPanel` (23) |
| `src/pages/admin/FleetSchedulePanel.tsx` | 229 | Horario de la flota (extensión `GET /admin/fleet-schedule`): qué vuelos opera cada avión en una fecha. El plan de flota del GDS encadena los vuelos de cada avión (sale de donde aterrizó, después de su tiempo en tierra), así que ningún avión aparece en dos vuelos a la vez. El horario se publica para las próximas 13 semanas. Con el filtro por aeropuerto, el administrador ve un punto en concreto: sus llegadas (vuelos con ese destino), sus salidas o ambas, en orden de hora, y solo los aviones que pasan por ahí. | `FleetSchedulePanel` (33) |
| `src/pages/admin/PricingPanel.tsx` | 189 | Tarifa base y precios por ruta (PLAN_Telemetria_Asientos P-1). La tarifa de un adulto en un vuelo directo, sin impuestos, es (cargo fijo + precio por km × km) × multiplicador del paquete; si la ruta tiene precio exacto para un paquete, se usa ese (D-T12). La misma saga «Guardar precios» guarda en Schedule y publica a Offers; las reservas ya hechas conservan su precio. | `PricingPanel` (23) |
| `src/pages/admin/RoutesPanel.tsx` | 402 | CRUD de **rutas programadas** (extensión `/admin/routes`). Una ruta es una línea de ida y vuelta con sus días y su tipo de avión; al guardarla, el horario se publica en el GDS y los vuelos quedan a la venta (o dejan de estarlo) al instante. Las rutas con pasajeros no se pueden editar ni dar de baja: para esos vuelos está el estado operativo. | `RoutesPanel` (83) |
| `src/pages/booking/AssistancePanel.tsx` | 128 | Ver, pedir, cambiar o quitar la asistencia médica de cada pasajero (dato de salud: `booking.assistance`). | `AssistancePanel` (10) |
| `src/pages/booking/BaggagePanel.tsx` | 116 | Precio por maleta × cantidad: el monto que calcula PostSale y el ESB captura. | `BaggagePanel` (10) |
| `src/pages/booking/CancelPanel.tsx` | 91 | Cotiza primero (monto a reembolsar y penalidad) y pide confirmación explícita antes de cancelar. | `CancelPanel` (11) |
| `src/pages/booking/CheckInPanel.tsx` | 90 | Panel de check-in dentro del detalle de una reserva. | `CheckInPanel` (10) |
| `src/pages/booking/DateChangePanel.tsx` | 134 | Panel de cambio de fecha dentro del detalle de una reserva (busca, cotiza y paga la diferencia). | `DateChangePanel` (10) |
| `src/pages/booking/SeatChangePanel.tsx` | 112 | Cambio de asientos de uno o varios pasajeros a la vez (`changeSeats` del contrato v2: todos o ninguno). No tiene costo en EcoAirlines, así que no pide tarjeta. El mapa sale de `seatMap`: el `offerId` de una reserva se arma con sus itinerarios (`itinerario~itinerario`), que Offers reconstruye a partir de sus ids. | `SeatChangePanel` (22) |
| `src/pages/BookingDetailPage.tsx` | 334 | Tras cancelar, cambiar o hacer check-in, el aviso «¡Reserva confirmada!» de la compra ya no corresponde: se borra del historial del navegador (si no, vuelve a salir al recargar o al volver atrás). | `BookingDetailPage` (29) |
| `src/pages/checkout/SeatSelectionPanel.tsx` | 153 | Selección de asientos de todo el grupo en un solo panel: una pestaña por tramo, la lista de pasajeros a la izquierda y el mapa a la derecha. Se elige al pasajero y con un clic en el mapa queda su asiento; luego pasa solo al siguiente pasajero sin asiento. Tocar el asiento de un acompañante cambia a ese pasajero. | `CheckoutPassenger` (5), `SeatSelection` (16), `SeatSelectionPanel` (25) |
| `src/pages/CheckoutPage.tsx` | 384 | seats[passengerId][segmentId] = seatNumber | `CheckoutPage` (35) |
| `src/pages/FlightStatusPage.tsx` | 97 | Página pública de estado de vuelo (número de vuelo y fecha). | `FlightStatusPage` (11) |
| `src/pages/GreenCommitmentPage.tsx` | 72 | Página informativa del compromiso ambiental de la aerolínea. | `GreenCommitmentPage` (12) |
| `src/pages/HomePage.tsx` | 117 | Ilustración propia del hero: colinas, hojas y la estela de un avión. | `HomePage` (15) |
| `src/pages/LoginPage.tsx` | 78 | Solo se permiten redirecciones internas tras el login (evita open redirect con `?next=https://…`). | `LoginPage` (11) |
| `src/pages/MyTripsPage.tsx` | 135 | La lista completa (sin filtros) queda para verla sin conexión (PLAN.md §4.9). | `MyTripsPage` (14) |
| `src/pages/NotFoundPage.tsx` | 14 | Página 404 para rutas que no existen. | `NotFoundPage` (4) |
| `src/pages/OfflineTripsPage.tsx` | 62 | Tus viajes y pases guardados en este dispositivo. No llama a ningún servicio ni pide sesión: tiene que abrir en modo avión. | `OfflineTripsPage` (10) |
| `src/pages/ProfilePage.tsx` | 128 | Perfil del cliente (`myProfile` / `saveMyProfile` del GraphQL, MS.Clientes). Usa los campos de pasajero del contrato; al reservar, el checkout lo copia al primer pasajero. | `ProfilePage` (26) |
| `src/pages/ResultsPage.tsx` | 234 | Total del grupo en centavos, a partir del precio por tipo de pasajero del contrato. | `ResultsPage` (16) |

### Gateway — `services/gateway/` (14 archivos)

Única puerta: enruta `/api/v2/vuelos/*` y `/api/bff/*`, revisa el token y aplica límites.

| Archivo | Líneas | Qué hace | Elementos principales (línea) |
|---|---:|---|---|
| `src/app.module.ts` | 63 | Gateway (V2.13; BFF-1, D58–D59): la única puerta pública. Autentica, limita, correlaciona y ENRUTA (Semana 8, §8.1): - fachada REST del contrato v2 (`/api/v2/vuelos/*`, Booking) → los 5 MS de respuesta; - GraphQL de la web → los BFF (`/api/bff/web/graphql` → bff-web, `/api/bff/admin/graphql` → bff-admin, y `/api/graphql` repartido entre los dos, D61), HTTP y WebSocket; - REST de la app móvil → el BFF Móvil (`/api/bff/movil/*` → bff-movil, D62), con su tabla cerrada y el token verificado; - Swagger… | `SERVICE` (22), `GatewayModuleOptions` (24), `createRuntime` (28), `GatewayModule` (34), `setupGateway` (57)<br>Decoradores: `@Module` (33) |
| `src/bff/movil.controller.ts` | 87 | BFF Móvil detrás del gateway (BFF-2, D62): `/api/bff/movil/*` → bff-movil. Como en la fachada de Booking, el gateway hace lo de la puerta y nada más (Semana 8, §8.1): 1. busca la operación en la tabla cerrada de `bff-movil.openapi.yaml` (`404`; otro método → `405` con `Allow`), sin molestar al BFF con rutas que no existen; 2. en una operación protegida verifica el token con la JWKS de Identity (`401` sin token, con uno inválido o vencido, o con uno de servicio). El rol CLIENTE, los límites y el contrato los… | `MovilProxyController` (26)<br>Decoradores: `@Controller` (25), `@All` (31) |
| `src/bff/proxy.controller.ts` | 97 | Los BFF GraphQL detrás del gateway (D58–D59): el gateway NO resuelve campos (Semana 8, §8.1), solo los ENRUTA. - `/api/bff/web/graphql` → bff-web y `/api/bff/admin/graphql` → bff-admin, tal cual. - `/api/graphql` (se mantiene para la web publicada, D61) → el BFF que corresponda (`BffRouting`). El BFF recibe el mismo cuerpo, el token (lo vuelve a verificar: `@auth`), la huella, la IP del cliente (`X-Forwarded-For`), la ruta pública original (`X-Forwarded-Path`, para el `instance` de los errores) y el mismo… | `BffProxyController` (23)<br>Decoradores: `@Controller` (22), `@All` (28) |
| `src/bff/routing.ts` | 76 | Reparto de `/api/graphql` (D61) entre el BFF Web y el BFF Admin, con los campos raíz de sus contratos: 1. si la operación pide un campo que solo tiene el BFF Admin → bff-admin; 2. si pide uno que solo tiene el BFF Web → bff-web; 3. si solo pide campos comunes (`login`, `me`, `airports`, `flightStatus`) → según el rol del token (ADMIN → bff-admin); sin token o con uno inválido → bff-web, que responde como siempre (los campos públicos no piden token). Un documento que no se puede leer va al BFF Web, que responde… | `LEGACY_GRAPHQL_PATH` (8), `GRAPHQL_ROUTES` (11), `BffRouting` (31) |
| `src/bff/ws-proxy.ts` | 105 | Protocolo de las suscripciones (graphql-ws). | `attachWebSocketProxy` (27) |
| `src/config.ts` | 94 | Los 5 MS de respuesta (el `x-microservice` del contrato v2): la fachada REST de Booking los llama directo. | `RESPONSE_SERVICES` (4), `ResponseService` (5), `SERVICE_INFO` (8), `GRAPHQL_BFFS` (17), `GraphqlBff` (18), `BFFS` (20), +5 |
| `src/docs.ts` | 35 | El contrato v2 del grupo tal cual (D26), con un solo cambio **en memoria**: se antepone este gateway (`/api/v2`, relativo al origen) a `servers` para que «Try it out» funcione. El archivo nunca se modifica y los servidores originales se conservan. | `DOCS_JSON_PATH` (8), `contractDocument` (14), `setupDocs` (21) |
| `src/http.ts` | 40 | Rutas GraphQL: la que se mantiene (D61) y las de los dos BFF (D58). El gateway solo las enruta. | `DOCS_PATH` (6), `GRAPHQL_PATHS` (8), `MOVIL_PATH` (10), `applyGatewaySecurity` (21) |
| `src/main.ts` | 14 | gateway: HTTP y WebSocket en PORT (8080): `/api/v2/vuelos/*` (REST del contrato v2), GraphQL hacia los BFF y `/api/docs` (Swagger). |  |
| `src/rest/rest.controller.ts` | 103 | Fachada REST del contrato v2 (PLAN.md §4.4): `/api/v2/vuelos/*` y `/api/v2/oauth2/token`, con el alias `/oauth2/token` en la raíz mientras Booking no responda BKG-03. Por cada petición: 1. busca la operación en la tabla cerrada (`404` si no existe, `405` con `Allow` si es otro método); 2. en una operación protegida verifica el token con la JWKS de Identity: de usuario o de partner (`401` sin token, con uno inválido o vencido, o con un token de servicio). Los scopes, el dueño y el contrato los valida el MS, que… | `RestController` (24) |
| `src/rest/routes.ts` | 49 | Tabla cerrada de la fachada REST (PLAN.md §4.4, D26): las **30 operaciones** de `vuelos-openapi-v2.yaml`, cada una hacia el MS de respuesta de su `x-microservice`, más `POST /oauth2/token` (el `tokenUrl` del contrato, en MS.Clientes). Las operaciones propias (`/ecoairlines/...`) **no** se publican en REST: la web las usa por GraphQL (D23). Se arma con los contratos de los 5 MS y, al arrancar, se comprueba contra el contrato del grupo: si falta o sobra una operación, o una apunta a otro MS, el gateway no arranca. | `GROUP_CONTRACT` (12), `PARTNER_TOKEN_OPERATION` (13), `RestRoutes` (15), `buildRestRoutes` (21) |
| `src/runtime.ts` | 32 | Lo que el gateway arma una vez al arrancar (y que las pruebas pueden reemplazar: el verificador y las URL de los destinos). | `GATEWAY_RUNTIME` (8), `GatewayRuntime` (11) |
| `src/telemetry.ts` | 5 | Primer import de main.ts: la instrumentación de `http` debe aplicarse antes de cargar NestJS. |  |
| `src/upstream.ts` | 60 | Llamadas del gateway a los 5 MS de respuesta (fachada REST de Booking) y a los BFF (GraphQL de la web, D58–D59): la única red que conoce, nunca el ESB ni un MS.G. Cada llamada lleva el mismo `X-Correlation-Id` del proceso y un `X-Request-Id` nuevo para el salto (D31), tiene plazo y pasa por el circuit breaker de ese destino: si no responde (red o plazo), `503 PROVIDER_UNAVAILABLE` con `Retry-After`. Una respuesta del destino, aunque sea un error, se devuelve tal cual: ya respondió. | `UpstreamRequest` (11), `UpstreamResponse` (19), `Upstreams` (30) |

### BFF Móvil (REST) — `services/bff/movil/` (7 archivos)

Vistas compactas en español para la app (contrato `bff-movil.openapi.yaml`).

| Archivo | Líneas | Qué hace | Elementos principales (línea) |
|---|---:|---|---|
| `src/app.ts` | 188 | Lo que el BFF arma una vez al arrancar (las pruebas reemplazan el verificador y las URL de los MS). | `SERVICE` (38), `MOVIL_CONTRACT` (39), `MOVIL_PREFIX` (41), `loadConfig` (43), `MOVIL_RUNTIME` (45), `MovilRuntime` (48), +4<br>Decoradores: `@Controller` (79), `@All` (85), `@Module` (160) |
| `src/config.ts` | 59 | Los MS de respuesta que usa el BFF Móvil (nunca MS.Admin: el panel es del BFF Admin). | `MOVIL_SERVICES` (5), `MovilConfig` (7), `loadMovilConfig` (35) |
| `src/handlers.ts` | 226 | Lo que recibe cada handler: la entrada ya validada contra `bff-movil.openapi.yaml` y el cliente a los MS del usuario. | `MovilContext` (27), `Reply` (38), `Handler` (44), `HANDLERS` (133) |
| `src/main.ts` | 13 | bff-movil: REST en PORT (8080), rutas /api/bff/movil/*. Solo lo alcanza el gateway. |  |
| `src/ms-client.ts` | 78 | Llama a la operación REST de un MS de respuesta **en nombre del usuario** (su token, su huella y su IP; D46): el MS vuelve a verificar el token y toma el dueño de su `sub`. Un error del MS (`ProblemDetails`) se relanza con el mismo `code`, `type`, `detail`, `invalidParams` y `Retry-After`; la app lo recibe con el `instance` de la ruta móvil. Si el MS no responde, `503 PROVIDER_UNAVAILABLE` (lo lanza `Upstreams`, con su circuit breaker). | `MsCall` (5), `MsResult` (11), `MsClient` (23) |
| `src/telemetry.ts` | 5 | Primer import de main.ts: la instrumentación de `http` debe aplicarse antes de cargar NestJS. |  |
| `src/views.ts` | 236 | Vistas del BFF Móvil (`contract/bff-movil.openapi.yaml`): traducen la petición compacta de la app al contrato del MS de respuesta y **recortan** la respuesta del MS a lo que la app muestra. Son funciones puras (sin red): no deciden precios, cupos ni reglas; solo cambian la forma (eso sigue en los MS de gestión y en las sagas, D62). | `Any` (6), `cents` (11), `dinero` (13), `fromMoney` (14), `Pasajeros` (18), `breakdown` (26), +12 |

### BFF Web (GraphQL) — `services/bff/web/` (4 archivos)

Solo CUSTOMER (contrato `bff-web.graphql`).

| Archivo | Líneas | Qué hace | Elementos principales (línea) |
|---|---:|---|---|
| `src/app.ts` | 20 | BFF Web (PLAN/PLAN_RETO3_BFF.md, D58–D59): el backend GraphQL a la medida del CLIENTE en el navegador. Contrato `contract/bff-web.graphql`; ruta `/api/bff/web/graphql` (el gateway le reenvía las peticiones, y también las de `/api/graphql` que son del cliente, D61). Solo acepta el rol CUSTOMER y solo habla con los MS de respuesta. | `BFF_WEB` (9), `loadConfig` (19) |
| `src/main.ts` | 14 | bff-web: HTTP y WebSocket en PORT (8080), GraphQL en /api/bff/web/graphql. Solo lo alcanza el gateway. |  |
| `src/resolvers.ts` | 136 | Resolvers del BFF Web (`contract/bff-web.graphql`): lo que el CLIENTE hace en el navegador. Cada campo llama a UNA operación REST de un MS de respuesta (la flecha "→ MS.<servicio> <operationId>" del contrato), con el token del usuario: la web pasa por la misma validación, seguridad y sagas que Booking. Nada aquí llama al ESB ni a un MS.G. | `webResolvers` (28) |
| `src/telemetry.ts` | 5 | Primer import de main.ts: la instrumentación de `http` debe aplicarse antes de cargar NestJS. |  |

### BFF Admin (GraphQL) — `services/bff/admin/` (4 archivos)

Solo ADMIN (contrato `bff-admin.graphql`).

| Archivo | Líneas | Qué hace | Elementos principales (línea) |
|---|---:|---|---|
| `src/app.ts` | 20 | BFF Admin (PLAN/PLAN_RETO3_BFF.md, D58–D59): el backend GraphQL a la medida del ADMINISTRADOR (panel, operaciones, reportes y observabilidad). Contrato `contract/bff-admin.graphql`; ruta `/api/bff/admin/graphql` (el gateway le reenvía las peticiones, y también las de `/api/graphql` que son del panel, D61). Solo acepta el rol ADMIN y solo habla con los MS de respuesta. | `BFF_ADMIN` (9), `loadConfig` (19) |
| `src/main.ts` | 14 | bff-admin: HTTP y WebSocket en PORT (8080), GraphQL en /api/bff/admin/graphql. Solo lo alcanza el gateway. |  |
| `src/resolvers.ts` | 230 | Resolvers del BFF Admin (`contract/bff-admin.graphql`): el panel del ADMINISTRADOR (indicadores, usuarios y partners, precios, rutas y flota, operaciones y retrasos, reservas de todos los canales, mostrador y reportes) y la OBSERVABILIDAD (historial de eventos, telemetría, recorrido y mapa en vivo). Cada campo llama a UNA operación REST de un MS de respuesta con el token del administrador. Nada aquí llama al ESB ni a un MS.G (MS.Admin habla con el ESB). | `adminResolvers` (26) |
| `src/telemetry.ts` | 5 | Primer import de main.ts: la instrumentación de `http` debe aplicarse antes de cargar NestJS. |  |

### Motor común de los BFF GraphQL — `packages/graphql-bff/` (13 archivos)

Servidor, directivas, errores, escalares y suscripciones.

| Archivo | Líneas | Qué hace | Elementos principales (línea) |
|---|---:|---|---|
| `src/common-resolvers.ts` | 41 | Los campos que están en los DOS BFF GraphQL (D58): `login` y `me` (el administrador también inicia sesión), `airports` (los buscadores y los formularios de rutas) y `flightStatus` (la web y el mostrador del panel). Cada uno llama a UNA operación de un MS de respuesta con el token del usuario, igual que el resto de los resolvers. | `Any` (10), `Resolver` (11), `id` (13), `authPayload` (16), `commonQueries` (20), `commonMutations` (31), +2 |
| `src/config.ts` | 72 | URL base de cada MS de respuesta, sin `/api/v2` (p. ej. `http://ms-vuelos:8080`). | `BffConfig` (4), `loadBffConfig` (44) |
| `src/context.ts` | 137 | Llama a la operación REST de un MS de respuesta en nombre del usuario (su token, su huella y su IP). Un error del MS (`ProblemDetails`) se lanza como error GraphQL con el mismo `code`. | `GqlContext` (9), `BffRole` (25), `authenticateUser` (36), `requireUser` (57), `MsCall` (67), `MsResult` (73), +2 |
| `src/directives.ts` | 125 | Directivas de los contratos GraphQL (`gateway.graphql` y sus subconjuntos `bff-web.graphql` y `bff-admin.graphql`): - `@auth(scopes)`: token de usuario con TODOS los scopes (los valores del enum `Scope`, p. ej. `FLIGHTS_READ` = `flights:read`). - `@public`: sin autenticación. - `@constraint`: `pattern`, `minimum`, `maximum`, `minItems`, `maxItems` de argumentos y campos de input, validados antes del resolver; el error lleva los nombres de GraphQL (`input.passengers[0].documentNumber`). - `@idempotent`: la… | `scopeOf` (28), `applyDirectives` (83) |
| `src/errors.ts` | 109 | `instance` de los errores: la ruta PÚBLICA por la que entró la petición. Un BFF corre detrás del gateway, que le informa esa ruta en `X-Forwarded-Path` (`/api/bff/web/graphql`, o `/api/graphql` si llegó por la ruta que se mantiene, D61). La fija el servidor por petición (`server.ts`); fuera de una petición (una suscripción) vale la ruta pública del BFF. | `setDefaultPublicPath` (14), `runWithPublicPath` (17), `currentPublicPath` (18), `Problem` (25), `setProblemCodes` (37), `graphqlCode` (58), +5 |
| `src/index.ts` | 13 | Punto de entrada del paquete: reexporta el motor común de los BFF GraphQL (servidor, directivas, errores, escalares, suscripciones). |  |
| `src/limits.ts` | 74 | Contrato `gateway.graphql`, TRANSPORTE: profundidad máxima 10 y complejidad máxima 1000. | `MAX_DEPTH` (16), `MAX_COMPLEXITY` (17), `depthLimit` (20), `complexityPlugin` (58) |
| `src/live-topics.ts` | 214 | Los temas vivos del BFF (uno por clave). | `LiveTopics` (155), `journeyTopic` (182), `systemMapTopic` (205) |
| `src/mappers.ts` | 211 | Traducción entre las formas REST de los MS de respuesta y los tipos de `gateway.graphql`. Casi todos los tipos son iguales al contrato v2; aquí solo está lo que cambia de nombre o de forma. | `scopeToEnum` (8), `enumToScope` (9), `eventToEnum` (12), `enumToEvent` (13), `eventNameOf` (15), `webPayment` (18), +12 |
| `src/scalars.ts` | 71 | Escalares de `gateway.graphql`. Validan lo que llega (argumentos y variables): un valor inválido es un error del documento (`400`, `VALIDATION_FAILED`) antes de llamar a ningún MS. Lo que sale ya lo validó el MS contra su contrato, así que al serializar solo se exige el tipo de JavaScript correcto. | `scalarResolvers` (45) |
| `src/server.ts` | 241 | Lo que el BFF arma una vez al arrancar (las pruebas reemplazan el verificador y las URL de los MS). | `Resolvers` (34), `BffToolkit` (37), `BffDefinition` (48), `LEGACY_GRAPHQL_PATH` (62), `BffRuntime` (65), `createBffRuntime` (81), +5<br>Decoradores: `@Module` (199) |
| `src/subscriptions.ts` | 92 | Suscripción `bookingEvents` (D47, propuesta): el equivalente en tiempo real de los webhooks para la web. El BFF Web no conoce el bus (solo habla con los MS de respuesta): **consulta el feed `GET /vuelos/eventos` de MS.Vuelos** con el token del usuario cada `pollMs`, y el feed ya filtra por dueño (MS.G.Webhooks: un CLIENTE solo ve los eventos de sus reservas). Al conectarse se avanza hasta el final del feed sin emitir nada: llegan solo los eventos nuevos. Si MS.Vuelos no responde se sigue intentando; si el token… | `FeedSubscription` (20), `bookingEventsSubscriber` (86) |
| `src/upstream.ts` | 3 | El cliente de los MS de respuesta vive en shared (lo usa también el BFF Móvil, que no carga GraphQL, D62). |  |

### MS.Vuelos (respuesta) — `services/respuesta/ms-vuelos/` (3 archivos)

| Archivo | Líneas | Qué hace | Elementos principales (línea) |
|---|---:|---|---|
| `src/main.ts` | 14 | ms-vuelos: HTTP en PORT (5001 en local, 8080 en el contenedor), bajo `/api/v2`. Solo llama al ESB. |  |
| `src/service.ts` | 116 | MS.Vuelos (contract/ms-vuelos.openapi.yaml): las 9 operaciones del contrato v2 con `x-microservice: MS.Vuelos`. Cada una es una llamada al ESB (enrutador, orquestador o composición); la plantilla común valida, autentica y proyecta. | `SERVICE` (8), `CLIENT_ID` (9), `DEFAULT_PORT` (10), `VuelosOptions` (18), `vuelosHandlers` (23), `definition` (113) |
| `src/telemetry.ts` | 5 | Arranca OpenTelemetry (startTelemetry de @ecoairlines/shared) antes de cargar NestJS; main.ts lo importa en su primera línea. |  |

### MS.Reservas (respuesta) — `services/respuesta/ms-reservas/` (3 archivos)

| Archivo | Líneas | Qué hace | Elementos principales (línea) |
|---|---:|---|---|
| `src/main.ts` | 14 | ms-reservas: HTTP en PORT (5002 en local, 8080 en el contenedor), bajo `/api/v2`. Solo llama al ESB. |  |
| `src/service.ts` | 203 | MS.Reservas (contract/ms-reservas.openapi.yaml): las 12 operaciones del contrato v2 con `x-microservice: MS.Reservas` y las propias de la web (reserva con asistencia y la asistencia médica). El dueño (D29) siempre sale del token. **Pagos (D28):** con token de partner el `paymentReference` se valida (Booking ya cobró); con token de usuario se captura en la Payment API. Lo decide el ESB por el dueño; aquí el cuerpo pasa exacto al contrato. | `SERVICE` (25), `CLIENT_ID` (26), `DEFAULT_PORT` (27), `reservasHandlers` (79), `definition` (200) |
| `src/telemetry.ts` | 5 | Arranca OpenTelemetry (startTelemetry de @ecoairlines/shared) antes de cargar NestJS; main.ts lo importa en su primera línea. |  |

### MS.Postventa (respuesta) — `services/respuesta/ms-postventa/` (3 archivos)

| Archivo | Líneas | Qué hace | Elementos principales (línea) |
|---|---:|---|---|
| `src/main.ts` | 14 | ms-postventa: HTTP en PORT (5003 en local, 8080 en el contenedor), bajo `/api/v2`. Solo llama al ESB. |  |
| `src/service.ts` | 89 | MS.Postventa (contract/ms-postventa.openapi.yaml): las 6 operaciones del contrato v2 con `x-microservice: MS.Postventa`. Las consultas son composiciones del ESB (Bookings + Offers + PostSale) y los cambios, sagas. El reembolso de una cancelación se calcula (`CALCULATED`) para Booking y se ejecuta (`SETTLED`) para la web: lo decide el ESB por el dueño. | `SERVICE` (9), `CLIENT_ID` (10), `DEFAULT_PORT` (11), `postventaHandlers` (33), `definition` (86) |
| `src/telemetry.ts` | 5 | Arranca OpenTelemetry (startTelemetry de @ecoairlines/shared) antes de cargar NestJS; main.ts lo importa en su primera línea. |  |

### MS.Clientes (respuesta) — `services/respuesta/ms-clientes/` (3 archivos)

| Archivo | Líneas | Qué hace | Elementos principales (línea) |
|---|---:|---|---|
| `src/main.ts` | 14 | ms-clientes: HTTP en PORT (5004 en local, 8080 en el contenedor), bajo `/api/v2`. Solo llama al ESB. |  |
| `src/service.ts` | 120 | MS.Clientes (contract/ms-clientes.openapi.yaml): las 3 operaciones de webhooks del contrato v2, el token de partner (`POST /oauth2/token`, el `tokenUrl` del contrato) y las propias de la web: registro, login y perfil. | `SERVICE` (8), `CLIENT_ID` (9), `DEFAULT_PORT` (10), `clientesHandlers` (70), `definition` (117) |
| `src/telemetry.ts` | 5 | Arranca OpenTelemetry (startTelemetry de @ecoairlines/shared) antes de cargar NestJS; main.ts lo importa en su primera línea. |  |

### MS.Admin (respuesta) — `services/respuesta/ms-admin/` (3 archivos)

| Archivo | Líneas | Qué hace | Elementos principales (línea) |
|---|---:|---|---|
| `src/main.ts` | 14 | ms-admin: HTTP en PORT (5005 en local, 8080 en el contenedor), bajo `/api/v2`. Solo llama al ESB. |  |
| `src/service.ts` | 190 | MS.Admin (contract/ms-admin.openapi.yaml): el panel de administración. Solo token de usuario con `ecoairlines:admin` (rol ADMIN); cada llamada lleva `X-Actor-Id` = `sub` del administrador (auditoría y acceso a datos de cualquier dueño). | `SERVICE` (8), `CLIENT_ID` (9), `DEFAULT_PORT` (10), `adminHandlers` (77), `definition` (187) |
| `src/telemetry.ts` | 5 | Arranca OpenTelemetry (startTelemetry de @ecoairlines/shared) antes de cargar NestJS; main.ts lo importa en su primera línea. |  |

### ESB — `services/esb/` (42 archivos)

Enrutador, sagas con compensación, composición y entrada de eventos de Booking.

| Archivo | Líneas | Qué hace | Elementos principales (línea) |
|---|---:|---|---|
| `src/app.module.ts` | 181 | Conexiones al bus interno y al de Booking (si están configurados) y el relé del outbox. | `SERVICE` (30), `BOOKING_EXCHANGE` (32), `BOOKING_QUEUE` (33), `Buses` (36), `EsbLifecycle` (44), `EsbModuleOptions` (106), +2<br>Decoradores: `@Injectable` (43), `@Module` (113) |
| `src/clients/aircraft-catalog.ts` | 39 | Tipos de avión para Offers (PLAN_Telemetria_Asientos M-2). El dueño es MS.G.Schedule; la saga «Publicar horario» los pide antes de publicar y se los manda a Offers con el horario (mapa de asientos y cupos por cabina). Si Schedule no responde, van los que ya tiene el ESB (al principio, la semilla de shared). | `refreshAircraftTypes` (20) |
| `src/clients/airport-catalog.ts` | 73 | Lectura periódica (se apaga con `AIRPORT_SYNC_MS=0`, como en las pruebas). | `refreshAirports` (16), `replaceCatalog` (28), `applyAirportWrite` (35), `toCatalog` (41), `AirportCatalogSync` (54) |
| `src/clients/circuit-breaker.ts` | 3 | Circuit breaker por MS.G: vive en `@ecoairlines/shared` (V2.12) porque también lo usan los MS de respuesta hacia el ESB. |  |
| `src/clients/contract-files.ts` | 13 | Busca `contract/<archivo>` subiendo desde este módulo (en el repositorio y en la imagen Docker, que copia `contract/`). | `findContractFile` (6) |
| `src/clients/observability.client.ts` | 196 | Adaptador de la plataforma de observabilidad (V2.16, D50) para la composición del panel: Prometheus (latencia, errores), Loki (pasos de un proceso por su `correlation_id`), la API de administración de RabbitMQ (colas) y Alertmanager (alertas). Solo lectura. Si una pieza no está configurada o no responde: `503 PROVIDER_UNAVAILABLE` (el panel lo muestra así). | `ObservabilityUrls` (9), `TraceStep` (31), `ObservabilityClient` (41) |
| `src/clients/offers.client.ts` | 128 | Cliente gRPC de MS.G.Offers (`contract/ms-g-offers.proto`). Cada llamada lleva en la metadata el token de servicio, `x-correlation-id` (sin cambios), un `x-request-id` nuevo y `x-owner-id`, con plazo (`deadline`) y circuit breaker. Un error se traduce de vuelta a ProblemDetails desde el trailer `x-problem-details-bin`, así no se pierde el `code` del contrato (p. ej. `SEAT_TAKEN` o `HOLD_EXPIRED`). | `OffersClient` (43) |
| `src/clients/payment-api.client.ts` | 88 | Adaptador de la Payment API simulada (canal web, D7 y D28; la usan las sagas de V2.10). Es un sistema externo: se autentica con la clave secreta `sk_test_…` (no con el token de servicio de D41), que nunca sale del servidor ni se escribe en logs. - `capture`: cobra el monto EXACTO autorizado, una sola vez (idempotente por `orderId` = `sagaId`). - `void`: anula una autorización sin capturar (compensación antes del pago). - `refund`: reembolso (cancelación web o compensación después de capturar); `Idempotency-Key`… | `Payment` (7), `Refund` (14), `PaymentOperation` (22), `PaymentApiClient` (38) |
| `src/clients/post-sale.client.ts` | 101 | Cliente SOAP de MS.G.PostSale. El WSDL se lee UNA vez del contrato (`contract/ms-g-post-sale.wsdl`, con su XSD al lado) y por cada llamada se crea un cliente liviano sobre ese WSDL ya interpretado: las cabeceras SOAP `CorrelationId` (sin cambios) y `RequestId` (nuevo por salto) son de esa llamada y no se mezclan entre llamadas simultáneas. El token de servicio va en la cabecera HTTP `Authorization`. Un `soap:Fault` vuelve a ser el ProblemDetails de su `PostSaleFault` (`code` y `status`). | `SOAP_PATH` (9), `POST_SALE_OPERATIONS` (10), `PostSaleOperation` (20), `PostSaleClient` (31) |
| `src/clients/rest.client.ts` | 130 | Cliente REST hacia un MS.G. Cada llamada lleva el token de servicio, `X-Owner-Id`/`X-Actor-Id`, el MISMO `X-Correlation-Id` y un `X-Request-Id` nuevo (D31), con plazo (`timeoutMs`) y circuit breaker. Si el MS.G no responde → 503 `PROVIDER_UNAVAILABLE`; sus respuestas (también los errores, ya en ProblemDetails v2) se devuelven sin cambios. | `Caller` (6), `RestRequest` (11), `RestResponse` (26), `FORWARDED_RESPONSE_HEADERS` (33), `RestClient` (40), `problemFrom` (112) |
| `src/clients/service-token.ts` | 3 | Token de servicio (`client_credentials`, D41): vive en `@ecoairlines/shared` (V2.12) porque también lo piden los MS de respuesta. |  |
| `src/clients/upstreams.ts` | 53 | Los clientes hacia los 9 MS.G y la Payment API, con un mismo token de servicio (D41). | `SERVICE_NAMES` (11), `Upstreams` (24), `UPSTREAMS` (52) |
| `src/composition/composition.service.ts` | 395 | Composición (solo lectura, PLAN.md §4.2): varios MS.G **en paralelo** y una respuesta. Ninguna escribe; si una fuente indispensable falla, la consulta falla con su ProblemDetails (no se inventan datos). | `OperationsQuery` (43), `CompositionService` (62), `traceWindow` (384) |
| `src/composition/dates.ts` | 12 | Fecha local de la red de EcoAirlines (UIO, GYE y BOG están en UTC−5 todo el año, sin horario de verano): "hoy" del panel y del health es la fecha de Ecuador, no la de UTC. | `localDate` (7), `DATE` (9), `IATA` (10), `FLIGHT_NUMBER` (11) |
| `src/composition/health.service.ts` | 168 | Composición "Health del nodo" (PLAN.md §4.2; contrato v2 `getHealth`: debe responder en < 1 s). Se calcula en SEGUNDO PLANO cada `healthRefreshMs` consultando en paralelo el `/health` de los 9 MS.G (y de la Payment API si está configurada), la base y el bus del ESB, los holds activos (Offers) y los vuelos de hoy (FlightStatus); la petición solo lee la caché. - `DOWN` (503) si cae una pieza sin la que no se puede vender a Booking (base del ESB, Identity, Offers o Bookings). - `DEGRADED` si cae o se degrada… | `DependencyState` (10), `DependencyHealth` (12), `VuelosHealth` (20), `Snapshot` (35), `OwnChecks` (47), `OWN_CHECKS` (51), +1 |
| `src/composition/journey.ts` | 207 | Vista «Recorrido» (PLAN_Telemetria_Asientos T-4): de los spans de Tempo de un proceso (todas las trazas con su `correlation_id`) a un grafo por capas y los **saltos** en orden de tiempo, para que el panel dibuje el punto viajando de nodo en nodo. Un salto es una llamada de un servicio a otro: el span CLIENTE de quien llama y el span SERVIDOR que provocó en el otro (su hijo). Una petición que entra desde fuera (sin padre en la traza) sale del nodo «cliente». Una llamada sin span servidor del otro lado (un… | `RawSpan` (14), `JourneyLayer` (27), `JourneyHop` (29), `Journey` (44), `CLIENT_NODE` (55), `layerOf` (59), +3 |
| `src/composition/post-sale.composition.ts` | 111 | Consultas de postventa (contrato v2: `getCancellationQuote`, `getBaggageOptions`, `searchDateChange`). Leen la reserva en Bookings y piden a PostSale la cotización u oferta (que PostSale guarda con vencimiento); no cambian la reserva. La búsqueda de cambio de fecha además consulta las alternativas en Offers y el ESB recuerda los itinerarios de cada oferta hasta que se confirma (`change_offers`). | `PostSaleComposition` (20)<br>Decoradores: `@Injectable` (19) |
| `src/config/config.ts` | 145 | Configuración del ESB. Las direcciones de los MS.G llegan por configuración (Docker Compose o la nube), nunca escritas en el código. En producción son obligatorias las de los 9 MS.G, la JWKS y el secreto del ESB en Identity, el bus y la base; la Payment API (canal web, V2.15) y el bus de Booking (BKG-01) son opcionales. | `REST_SERVICES` (7), `RestService` (8), `EsbConfig` (10), `ESB_CONFIG` (60), `urlVariable` (78), `loadConfig` (95) |
| `src/http/caller.ts` | 26 | Mismas formas que validan los MS.G (D29): `sub` (UUID) del usuario web, `partner:<clientId>:<X-User-Id>` (reservas y holds de un usuario de Booking) o `partner:<clientId>` (lo que es del partner completo, como sus suscripciones de webhooks). | `callerOf` (17), `CallerContext` (25) |
| `src/http/composition.controller.ts` | 130 | Composición (solo lectura): varios MS.G en paralelo, una respuesta (`contract/esb.openapi.yaml`). | `CompositionController` (19) |
| `src/http/inbound.controller.ts` | 44 | Entrada de eventos de Booking por webhook (BKG-01, `events.asyncapi.yaml` → `bookingEventsWebhookIn`). No lleva token: el gateway publica `/api/integraciones/booking/eventos` y la autenticación es la firma HMAC del cuerpo con el secreto compartido. Responde `202` en cuanto el evento quedó guardado (el proceso sigue en segundo plano, dentro del plazo de 5 s de Booking). | `InboundController` (16)<br>Decoradores: `@Controller` (15), `@Post` (22), `@HttpCode` (23), `@Get` (30), `@UseGuards` (31) |
| `src/http/router.controller.ts` | 50 | Enrutador del ESB (`contract/esb.openapi.yaml`): `/router/<servicio><ruta del MS.G>` para los MS.G REST y `POST /router/offers/<Rpc>` para MS.G.Offers (gRPC). Solo lo llaman los MS de respuesta, con token de servicio. | `RouterController` (24) |
| `src/http/sagas.controller.ts` | 262 | Orquestador (V2.10, `contract/esb.openapi.yaml`): una operación por saga, con la entrada del contrato v2 ya validada por el MS de respuesta. Toda escritura admite `Idempotency-Key` (D6). También las consultas de postventa, que necesitan Bookings y PostSale. Solo con token de servicio. | `SagasController` (46) |
| `src/inbound/events-publisher.ts` | 36 | Publicación de los eventos del ESB (`booking.*`, `flight.*` y los internos) con el dueño en `x-owner-id` (filtro D40 de Webhooks). Desde V2.11 van al **outbox** de la base `esb`: el relé los publica en RabbitMQ con confirmación del broker. Si el bus está caído, el evento queda pendiente y sale cuando vuelve. Guardar dos veces el mismo `id` (una saga que se reanuda) no lo duplica. Sin bus (pruebas), los eventos quedan en memoria. | `EventsPublisher` (11), `EVENTS_PUBLISHER` (15), `OutboxEventsPublisher` (17), `InMemoryEventsPublisher` (28) |
| `src/inbound/inbound-event.ts` | 75 | Eventos que publica Booking y consume la aerolínea (contrato v2 §8; `events.asyncapi.yaml`, entrada del ESB): `payment.confirmed` → "Emitir boletos", `payment.failed` → "Pago fallido", `package.cancelled` → "Cancelar" (`SAGA_COMPENSATION`). | `INBOUND_TYPES` (9), `InboundName` (14), `BOOKING_ROUTING_KEYS` (17), `PaymentEventData` (22), `PackageCancelledData` (29), `toInboundRecord` (39) |
| `src/inbound/inbound-handlers.ts` | 94 | Lo que hace el ESB con cada evento de Booking (D34, capa 2: idempotente aunque el evento llegue repetido con OTRO `id`). Primero se comprueba que el evento sea legítimo (reserva del canal Booking, su referencia de pago y su monto); después se ejecuta la saga con un `sagaId` derivado del `id` del evento: un reintento del mismo evento retoma la misma saga. - `payment.confirmed` → "Emitir boletos"; - `payment.failed` → "Pago fallido"; - `package.cancelled` → "Cancelar" con `SAGA_COMPENSATION` (100 % sin penalidad,… | `InboundHandlers` (26) |
| `src/inbound/inbound.service.ts` | 122 | Entrada de eventos de Booking (PLAN.md §4.2, D34; BKG-01: el canal está por confirmar, así que se aceptan las dos vías). 1. **Webhook** firmado (`POST /integraciones/booking/eventos`, `X-Webhook-Signature` con el secreto compartido) o **AMQP** (exchange `booking.events`): se valida el CloudEvent y se guarda en `inbound_events` por su `id`. Si ese `id` ya llegó, se responde OK y NO se procesa otra vez (capa 1). 2. Un trabajador lo procesa con el MISMO `correlationid` del evento (si hay varias réplicas, cada… | `RETRY_DELAYS_MS` (10), `ReceiveResult` (12), `InboundService` (28) |
| `src/main.ts` | 13 | ESB: HTTP en PORT (4000 en local, 8080 en el contenedor). `rawBody` para verificar la firma de los eventos de Booking. |  |
| `src/repositories/esb.store.ts` | 602 | Datos propios del ESB (base `esb`, PLAN.md §4.6): - `idempotency_claims`: una fila por (`scope`, `Idempotency-Key`) con el `request_hash` y la respuesta guardada, 24 h (D6). - `inbound_events`: cada CloudEvent recibido de Booking, por su `id` (D34, capa 1): uno repetido no se vuelve a procesar. - `saga_log` (V2.10): el estado de cada saga y sus pasos hechos, para reanudarla o compensarla tras un reinicio. - `change_offers` (V2.10): las alternativas de cambio de fecha que vio el cliente, hasta que confirma o… | `IDEMPOTENCY_TTL_MS` (15), `IDEMPOTENCY_LEASE_MS` (17), `INBOUND_LEASE_MS` (19), `SAGA_LEASE_MS` (21), `SagaStatus` (23), `SagaStep` (25), +12 |
| `src/router/route-events.ts` | 60 | Eventos internos que produce el ENRUTADOR después de una escritura que salió bien (`events.asyncapi.yaml`: los produce el ESB desde su outbox; "nunca salen de EcoAirlines"). Solo los consume MS.G.Webhooks para el historial del administrador. - `user.created` / `user.role_changed` / `user.blocked` (también al activar): `UserChange`. - `partner.created` / `partner.blocked` / `partner.secret_rotated`: `PartnerChange`, **nunca** con el secreto. - `booking.assistance_requested`: solo QUE cambió la asistencia de un… | `RouteEvent` (14), `routeEvent` (53), `ROUTE_EVENT_OPERATIONS` (59) |
| `src/router/router.service.ts` | 133 | Enrutador (PLAN.md §4.2): reenvía la petición a UN MS.G si está en la tabla de rutas. Transversal: idempotencia en las escrituras con `Idempotency-Key` (D6), correlation ID sin cambios y `X-Request-Id` nuevo por salto (D31), y errores de gRPC traducidos a ProblemDetails v2 (los de los MS.G REST ya vienen así y se devuelven tal cual). | `RouterRequest` (14), `problemResponse` (29), `RouterService` (46) |
| `src/router/routes.ts` | 130 | Tabla del **Enrutador** (PLAN.md §4.2): una petición, un MS.G, sin coordinación. Solo lo que está aquí se reenvía; lo que coordina varios MS.G es del orquestador (sagas, V2.10) o de la composición. Cada ruta es idéntica a la del contrato del MS.G (`contract/ms-g-*.openapi.yaml`): una prueba lo comprueba, y `contract/esb.openapi.yaml` (`x-esb-routes`) la publica. El ESB la expone como `/router/<servicio><ruta>`, p. ej. `GET /router/bookings/bookings/{bookingId}`. | `RestRoute` (10), `REST_ROUTES` (26), `OFFERS_ROUTES` (100), `MatchedRoute` (102), `matchRoute` (118), `pathExists` (129) |
| `src/sagas/booking-sagas.ts` | 735 | Dependencias comunes de las sagas de reservas. | `SagaDeps` (42), `CreateBookingInput` (69), `CreateBookingSaga` (96), `IssueTicketsInput` (236), `IssueTicketsSaga` (243), `PaymentFailedSaga` (280), +12 |
| `src/sagas/deferred.ts` | 50 | Reintentos diferidos del ESB por RabbitMQ (`events.asyncapi.yaml` → `esbDeferred`; PLAN.md §4.2: "mensaje diferido en RabbitMQ, TTL + dead letter"). Cuando una saga queda pendiente (después del punto sin retorno, o con una compensación que no pudo hacerse), se publica una `DeferredTask` en la cola de espera de esa demora (`esb.deferred.wait.<demora>`, con TTL fijo: sin bloqueo "cabeza de fila"); al vencer, el *dead letter* la lleva a `esb.deferred` y el ESB retoma la saga en ese momento. Es un acelerador: si… | `DEFERRED_QUEUE` (12), `waitQueue` (15), `DeferredTask` (17), `DeferredScheduler` (26) |
| `src/sagas/engine.ts` | 310 | Lo que ve cada saga mientras corre: sus pasos y datos (`sagaId`, dueño, administrador). | `RETRY_DELAYS_MS` (20), `SagaMeta` (22), `SagaDefinition` (30), `SagaOutcome` (35), `SagaContext` (43), `SagaEngine` (112) |
| `src/sagas/operations-sagas.ts` | 311 | "Cambiar estado de vuelo" (D37): FlightStatus valida la transición y la guarda → Bookings da las reservas afectadas → - `CANCELLED`: Offers **cierra la venta** (stock 0 para Booking) y se **cancela cada reserva** con `FLIGHT_CANCELLED` (reembolso completo, asientos liberados), cada una como saga hija; - `DEPARTED`: los asientos `CHECKED_IN` pasan a `BOARDED`; → `flight.status_changed` (+ `flight.cancelled` por compatibilidad). Compensación (si falla antes de cancelar reservas): reabrir la venta y restaurar el… | `FlightStatusInput` (26), `FlightStatusSaga` (40), `RoutePricesInput` (118), `SavePricesInput` (123), `SavePricesSaga` (138), `PublishTimetableInput` (237), +1<br>Decoradores: `@Injectable` (39 ×3) |
| `src/sagas/sagas.service.ts` | 119 | Las 11 sagas del orquestador, por HTTP. Cada operación respeta el timeout de 5 s de Booking: si la saga no termina en `sagaDeadlineMs`, se responde `202` con su estado y la saga sigue en segundo plano (y la retoma el trabajador de recuperación si la réplica se cae). Un error de negocio vuelve con su ProblemDetails, ya compensado. | `SagasService` (32)<br>Decoradores: `@Injectable` (31) |
| `src/sagas/support.ts` | 248 | Lo que el ESB lee de una reserva (`BookingView` de ms-g-bookings). | `Segment` (10), `Itinerary` (17), `Passenger` (23), `Fare` (31), `BookingView` (41), `BookingFares` (56), +12 |
| `src/telemetry.ts` | 5 | Primer import de main.ts: la instrumentación de `http` debe aplicarse antes de cargar NestJS. |  |
| `src/transversal/booking-reference.ts` | 48 | Validador de referencias de pago de Booking (canal B2B, D28; hallazgo BKG-02). La aerolínea NO cobra: solo comprueba 1. el **formato** (`PAY-BKP-AAAAMMDD-NNNNNN` del contrato; configurable con `BOOKING_PAYMENT_REFERENCE_PATTERN` hasta que Booking lo confirme), con una fecha real que no esté en el futuro; 2. el **monto**, si Booking lo envía: igual al precio congelado (`AMOUNT_MISMATCH`). El **uso único** lo garantiza MS.G.Bookings (`payment_records`, índice único) en el paso `claim` de la saga. | `assertBookingPaymentReference` (10), `assertAmountMatches` (26) |
| `src/transversal/idempotency.service.ts` | 73 | Idempotencia del contrato v2 (D6: se resuelve en el ESB). Con `Idempotency-Key` (UUID): - primera vez: se reserva la clave, se ejecuta y se guarda la respuesta 24 h junto con el `request_hash`; - misma clave y mismo `request_hash`: se devuelve la respuesta guardada (`Idempotent-Replayed: true`) sin ejecutar nada; - misma clave y otro cuerpo: `409 IDEMPOTENCY_KEY_REUSED`; - misma clave mientras la primera sigue en curso: se espera un poco y se repite su respuesta; si no termina, `409` con `Retry-After` (nunca se… | `IdempotentResult` (8), `IdempotencyService` (23) |
| `src/transversal/ids.ts` | 25 | UUID estable a partir de un texto (formato de la versión 5): el mismo evento o la misma saga dan siempre el mismo `sagaId`, así un reintento no se duplica en los MS.G (Offers, Bookings y PostSale son idempotentes por `sagaId`). | `stableUuid` (7), `stableEventId` (17) |

### MS.G.Identity — `services/gestion/ms-g-identity/` (18 archivos)

Usuarios, tokens RS256 y JWKS.

| Archivo | Líneas | Qué hace | Elementos principales (línea) |
|---|---:|---|---|
| `src/app.module.ts` | 55 | PostgreSQL si hay DATABASE_URL; en memoria si no (pruebas y arranque local rápido). | `SERVICE` (16), `createRepository` (19), `IdentityModule` (23), `setupApp` (50)<br>Decoradores: `@Module` (22) |
| `src/config/config.ts` | 92 | Configuración de MS.G.Identity por variables de entorno. En producción (NODE_ENV=production) los secretos son OBLIGATORIOS: sin ellos el servicio no arranca (los valores por defecto solo sirven en local y están en el repositorio). | `IdentityConfig` (8), `IDENTITY_CONFIG` (29), `responseSecretVariable` (38), `devResponseSecret` (40), `loadConfig` (42) |
| `src/domain/model.ts` | 92 | Modelo de MS.G.Identity (contract/ms-g-identity.openapi.yaml v1.2.0 y modelo conceptual v4: users, roles, role_scopes, partner_clients). Un usuario tiene UN solo rol (D17); no hay rol OPS (D30). | `RoleName` (5), `AccountStatus` (6), `PARTNER_SCOPES` (8), `PartnerScope` (9), `RESPONSE_CLIENT_IDS` (15), `ResponseClientId` (16), +6 |
| `src/domain/rules.ts` | 65 | Reglas de negocio de Identity (PLAN.md §4.10 y contrato). Son funciones puras: se prueban sin base de datos. | `normalizeEmail` (10), `assertAdminChangeAllowed` (16), `assertCanLogin` (35), `resolvePartnerScopes` (42), `grantedScopes` (60) |
| `src/http/admin-actor.guard.ts` | 32 | Va después de ServiceTokenGuard en las operaciones de administración (D41): `X-Actor-Id` debe ser el `sub` de un ADMIN activo en esta base. El ESB ya validó el token del usuario; esto evita que un ESB con un error actúe en nombre de un cliente o de un administrador bloqueado después de emitido su token. | `AdminActorGuard` (14), `ActorSub` (29)<br>Decoradores: `@Injectable` (13) |
| `src/http/admin.controller.ts` | 88 | Gestión del administrador (contrato: Usuarios, Partners, Roles). Solo el ESB (token de servicio) y en nombre de un ADMIN activo (`X-Actor-Id`); el orden de los guards da 401 → 403 del token → 403 del actor. | `AdminController` (15) |
| `src/http/auth.controller.ts` | 72 | Registro, login y clave pública (contrato: Autenticación). Sin token: los llama el ESB por la ruta pública. | `AuthController` (13), `OAuthErrorFilter` (41), `OAuthController` (58) |
| `src/http/dto.ts` | 98 | DTO de los esquemas de contract/ms-g-identity.openapi.yaml (`additionalProperties: false` lo aplica el ValidationPipe). | `RegisterDto` (26), `LoginDto` (37), `CreateUserDto` (45), `ChangeRoleDto` (50), `ChangeStatusDto` (55), `CreatePartnerDto` (63), +2<br>Decoradores: `@IsString` (27 ×4), `@Transform` (30 ×2), `@IsIn` (46 ×3), `@IsOptional` (59 ×8), `@Matches` (64) |
| `src/main.ts` | 13 | MS.G.Identity: HTTP en PORT (4001 en local, 8080 en el contenedor). Sin la configuración obligatoria no arranca. |  |
| `src/repositories/identity.repository.ts` | 69 | Acceso a los datos de Identity (base `identity`). Dos implementaciones con el mismo comportamiento: en memoria (pruebas y local sin DATABASE_URL) y PostgreSQL. Los servicios dependen solo de esta interfaz. | `IDENTITY_REPOSITORY` (7), `UserFilter` (9), `AdminChange` (15), `PartnerPatch` (16), `Page` (18), `IdentityRepository` (23), +2 |
| `src/repositories/in-memory.repository.ts` | 101 | Implementación en memoria (pruebas y local sin DATABASE_URL). Los datos se pierden al reiniciar. | `InMemoryIdentityRepository` (5) |
| `src/repositories/postgres.repository.ts` | 266 | PostgreSQL (base `identity`, usuario `identity_svc`; D10). Tablas del modelo conceptual v4: `roles`, `role_scopes`, `users` (un solo rol por `role_id`) y `partner_clients`. Se crean al arrancar si no existen. | `PostgresIdentityRepository` (84) |
| `src/services/accounts.service.ts` | 134 | Registro, login y gestión de usuarios por el administrador (contrato: Autenticación y Usuarios). | `AccountsService` (13)<br>Decoradores: `@Injectable` (12) |
| `src/services/partners.service.ts` | 186 | Error de OAuth2 (RFC 6749 §5.2): el único formato de error que no es ProblemDetails (contrato, `/oauth2/token`). | `OAuthError` (11), `ClientCredentials` (22), `PartnersService` (30) |
| `src/services/security.ts` | 51 | Límite de intentos por clave (IP o client_id) en una ventana de 1 minuto. | `hashSecret` (11), `verifySecret` (20), `newClientSecret` (28), `AttemptLimiter` (31), `seedSub` (47) |
| `src/services/seed.ts` | 58 | Al arrancar: crea las tablas, los roles con sus scopes, el administrador, los clientes de prueba (solo en local) y el partner Booking. Es idempotente: en cada arranque se vuelven a aplicar ADMIN_PASSWORD y BOOKING_CLIENT_SECRET. | `BOOKING_CLIENT_ID` (10), `IdentitySeed` (24)<br>Decoradores: `@Injectable` (23) |
| `src/services/tokens.service.ts` | 65 | Emite los tres tipos de token (contrato de Identity, "Tokens emitidos"), todos RS256 con `kid`, y publica la JWKS. También es el TOKEN_VERIFIER de Identity: verifica con sus propias claves, sin llamarse por red. | `ESB_CLIENT_ID` (8), `ESB_SCOPE` (9), `INTERNAL_CLIENT_IDS` (12), `TokensService` (20) |
| `src/telemetry.ts` | 5 | Primer import de main.ts: la instrumentación de `http` debe aplicarse antes de cargar NestJS (la de `pg` llega en V2.16). |  |

### MS.G.Schedule — `services/gestion/ms-g-schedule/` (20 archivos)

Rutas, flota y horario.

| Archivo | Líneas | Qué hace | Elementos principales (línea) |
|---|---:|---|---|
| `src/app.module.ts` | 57 | Las pruebas pasan uno con su propia clave; en ejecución se usa la JWKS de Identity. | `SERVICE` (16), `ScheduleModuleOptions` (18), `ScheduleModule` (25), `setupApp` (52)<br>Decoradores: `@Module` (24) |
| `src/config/config.ts` | 34 | Configuración de MS.G.Schedule por variables de entorno. En producción (NODE_ENV=production) `IDENTITY_JWKS_URL` es obligatoria. La URL de Identity llega por configuración: un MS.G no nombra a otro en el código (prueba de arquitectura). | `ScheduleConfig` (5), `SCHEDULE_CONFIG` (18), `loadConfig` (20) |
| `src/domain/dates.ts` | 26 | Fechas y horas locales con desfase fijo (copiado de `gds-ids.ts` del monolito). | `localToUtcMs` (3), `formatLocalIso` (10), `localDateOf` (18), `addDays` (22) |
| `src/domain/model.ts` | 131 | Modelo de MS.G.Schedule (contract/ms-g-schedule.openapi.yaml y modelo conceptual v4: scheduled_routes, route_aircraft, aircraft, fare_class_prices, price_changes, promotion_agreements). | `Source` (8), `RouteRecord` (18), `AircraftRecord` (19), `ScheduleState` (21), `ScheduleChanges` (27), `WEEKDAY_CODES` (34), +12 |
| `src/domain/rules.ts` | 210 | Reglas de Schedule (de `AdminRoutesService` y `AdminFleetService` del monolito, con los códigos del contrato). Funciones puras: se prueban sin base de datos. | `MIN_MULTIPLIER` (14), `MAX_MULTIPLIER` (15), `MAX_PROMOTION_DISCOUNT` (17), `RouteRequest` (19), `assertAirport` (32), `assertAircraftType` (41), +11 |
| `src/domain/seed-network.ts` | 40 | Red de PRUEBA con la que arranca Schedule (decisión del responsable, 25/10): un solo avión con su horario, para probar el flujo completo. En la nube el administrador agrega más rutas y aviones desde el panel. La red "todos con todos" del monolito (`DEFAULT_ROUTES`, 90 rutas y 149 aviones) sigue en `timetable.ts` para las pruebas del motor. HC-N01 (Airbus A320neo, base Quito), todos los días: EA100 UIO 07:00 → GYE · EA101 GYE 09:00 → UIO (nacional) EA102 UIO 13:00 → BOG · EA103 BOG 16:30 → UIO (internacional:… | `SEED_FLEET` (13), `SEED_ROUTES` (15) |
| `src/domain/timetable.ts` | 521 | Error de un horario que no se puede operar; `issues` explica cada conflicto con su código. | `Weekday` (37), `ALL_WEEKDAYS` (38), `WEEKDAY_NAMES` (39), `SALES_WINDOW_DAYS` (50), `FleetAircraft` (53), `ScheduledFlight` (61), +12 |
| `src/http/dto.ts` | 259 | P-1: estado completo de la tarifa base (cargo fijo y precio por km) y de los precios exactos por ruta. | `ScheduledRouteRequestDto` (37), `RouteChangeRequestDto` (60), `CreateRouteQuery` (68), `SoldSeatsQuery` (73), `AircraftRequestDto` (78), `UpdateAircraftRequestDto` (86), +11<br>Decoradores: `@Matches` (38 ×9), `@IsArray` (50 ×4), `@IsOptional` (53 ×5), `@ValidateNested` (61), `@IsInt` (64) |
| `src/http/schedule.controller.ts` | 240 | Rutas, flota y horario (contrato: Rutas, Flota, Horario). Solo el ESB, con su token de servicio. | `ScheduleController` (34), `PricingController` (109), `AirportsController` (172), `AircraftTypesController` (213)<br>Decoradores: `@Controller` (32 ×3), `@UseGuards` (33 ×3), `@Get` (37 ×11), `@Post` (42 ×2), `@Put` (54 ×5) |
| `src/main.ts` | 13 | MS.G.Schedule: HTTP en PORT (4004 en local, 8080 en el contenedor). |  |
| `src/repositories/in-memory.repository.ts` | 137 | Implementación en memoria (pruebas y local sin DATABASE_URL). `work` es síncrona: cada cambio ya es atómico. | `InMemoryScheduleRepository` (19) |
| `src/repositories/postgres.repository.ts` | 547 | PostgreSQL (base `schedule`, usuario `schedule_svc`; D10). Tablas del modelo conceptual v4. Se crean al arrancar. `schedule_meta.version` sube con cada cambio de rutas o flota (las réplicas saben si su horario en caché está viejo). | `PostgresScheduleRepository` (210) |
| `src/repositories/schedule.repository.ts` | 89 | Acceso a los datos de Schedule (base `schedule`). Dos implementaciones con el mismo comportamiento: en memoria (pruebas y local sin DATABASE_URL) y PostgreSQL. | `SCHEDULE_REPOSITORY` (19), `Page` (21), `ScheduleWork` (27), `PriceWork` (28), `AirportWork` (30), `AircraftTypeWork` (31), +4 |
| `src/services/aircraft-types.service.ts` | 156 | Catálogo de tipos de avión (PLAN_Telemetria_Asientos M-2). Schedule es su dueño (tabla `aircraft_types`, sembrada con los 3 de siempre si está vacía). Cada cambio actualiza el catálogo en memoria de este proceso (lo leen las reglas de rutas y el motor del horario); a Offers le llega con la publicación del horario. - Business y Economy siempre (D-T8): todo avión vende los 4 paquetes. - Un tipo con aviones o rutas no cambia (D-T7): sus mapas de asientos están vendidos y sus rotaciones calculadas; se crea otro. | `AircraftTypeInput` (17), `toAircraftTypeDto` (39), `AircraftTypesService` (87)<br>Decoradores: `@Injectable` (86) |
| `src/services/airports.service.ts` | 151 | Catálogo de aeropuertos (PLAN_Telemetria_Asientos M-1). Schedule es su dueño: la tabla `airports`, sembrada con los 34 de siempre. Cada cambio actualiza también el catálogo en memoria de este proceso (`AIRPORTS` de shared), que es el que leen las reglas de rutas y el motor del horario. Al ESB y a Offers les llega por el ESB. | `AirportInput` (7), `toAirportDto` (35), `AirportsService` (54)<br>Decoradores: `@Injectable` (53) |
| `src/services/pricing.service.ts` | 170 | Precios por clase (contrato: Precios). Guardar es un paso de la saga "Guardar precios y descuento máximo": aquí se valida, se guarda y queda el historial; el ESB publica la tabla a Offers (`PublishFarePrices`). | `PricingInput` (18), `FarePriceInput` (26), `PricingService` (37)<br>Decoradores: `@Injectable` (36) |
| `src/services/promotions.service.ts` | 76 | Acuerdo de promociones B2B (D35, contrato v2 `GET/PUT /vuelos/promociones/contrato`). Lo define el administrador en «Precios por clase»: un solo descuento máximo de 0 a 50 %. El partner solo lo consulta. | `PromotionsService` (15)<br>Decoradores: `@Injectable` (14) |
| `src/services/schedule.service.ts` | 354 | Rutas, flota y horario (contrato: Rutas, Flota, Horario). Cada cambio de rutas arma el horario completo con el cambio (`buildTimetable` asigna los aviones y comprueba que ninguno quede en dos lugares a la vez) y solo si es operable lo guarda. Publicar a Offers y emitir `schedule.published` lo hace el ESB (saga "Publicar horario"). | `ScheduleService` (47) |
| `src/services/seed.ts` | 60 | Al arrancar: crea las tablas y, si la base está vacía, siembra la red de prueba (un avión con su horario, `seed-network.ts`, `source = NETWORK`). Los precios de referencia y el acuerdo "sin promociones" con Booking se crean si faltan. Nunca pisa cambios del administrador. | `BOOKING_PARTNER_ID` (10), `ScheduleSeed` (18)<br>Decoradores: `@Injectable` (17) |
| `src/telemetry.ts` | 5 | Primer import de main.ts: la instrumentación de `http` debe aplicarse antes de cargar NestJS (la de `pg` llega en V2.16). |  |

### MS.G.Offers (gRPC) — `services/gestion/ms-g-offers/` (17 archivos)

Búsqueda, precios, holds, asientos y stock hacia Booking.

| Archivo | Líneas | Qué hace | Elementos principales (línea) |
|---|---:|---|---|
| `src/app.module.ts` | 118 | Crea las tablas al arrancar y vence los holds pasados de hora cada `sweepIntervalMs` (aunque nadie los consulte). | `SERVICE` (19), `OffersLifecycle` (23), `OffersModuleOptions` (74), `OffersModule` (83), `setupApp` (112)<br>Decoradores: `@Injectable` (22), `@Module` (82) |
| `src/config/config.ts` | 52 | Configuración de MS.G.Offers por variables de entorno. En producción `IDENTITY_JWKS_URL` y un destino del stock (`BOOKING_STOCK_URL` o `BOOKING_GRPC_ADDRESS`) son obligatorios (la dirección de Identity llega por configuración: un MS.G no nombra a otro en el código). | `OffersConfig` (6), `OFFERS_CONFIG` (29), `loadConfig` (31) |
| `src/domain/catalog.ts` | 287 | Catálogo: identificadores, conexiones, precios y mapa de asientos. Copiado de `MockGdsService`, `gds-ids.ts` y `network.ts` del monolito (mismas fórmulas); los vuelos ahora vienen de la copia publicada por Schedule y los multiplicadores de la copia `fare_prices` (D35). | `AIRLINE` (22), `TERMINALS` (24), `MAX_OPTIONS_PER_ROUTE` (29), `MIN_SALE_LEAD_MINUTES` (31), `buildSegmentId` (39), `parseSegmentId` (40), +12 |
| `src/domain/model.ts` | 185 | Modelo de MS.G.Offers (contract/ms-g-offers.proto; modelo conceptual v4: flights_for_sale, inventory, booking_seats, holds, fare_prices, promotion_rules, stock_sync, outbox). | `SeatStatus` (7), `TAKEN_STATUSES` (9), `TakenStatus` (10), `HoldStatus` (11), `SalesChannel` (12), `SeatCharacteristic` (13), +12 |
| `src/grpc/codec.ts` | 46 | Conversión entre el dominio (nombres del contrato v2, p. ej. `ECONOMY`) y los mensajes del proto (enums con prefijo, p. ej. `CABIN_CLASS_ECONOMY`). proto-loader ya convierte los campos snake_case ↔ camelCase. | `toEnum` (8), `fromEnum` (9), `cabin` (14), `itinerary` (22), `offer` (23), `hold` (27), +2 |
| `src/grpc/offers.server.ts` | 362 | Servidor gRPC de MS.G.Offers (`contract/ms-g-offers.proto`, puerto 50061) más `grpc.health.v1.Health`. Cada llamada: 1. toma `x-correlation-id` de la metadata (o lo crea) y lo devuelve junto con su `x-request-id`; 2. exige el token de servicio del ESB en `authorization` (D41); 3. traduce los errores a código gRPC + `ProblemDetails` serializado en el trailer `x-problem-details-bin`; 4. después de una operación, pide el envío del stock a Booking (en segundo plano, D33). | `OffersGrpcServer` (59) |
| `src/main.ts` | 15 | MS.G.Offers: gRPC en GRPC_PORT (50061) y HTTP solo para /health en PORT (4009 en local, 8080 en el contenedor). |  |
| `src/repositories/in-memory.store.ts` | 228 | Implementación en memoria. Las transacciones se ejecutan una tras otra (cola) y cada cambio guarda cómo deshacerse: si `work` lanza, se revierte todo, igual que un ROLLBACK. | `InMemoryOffersStore` (27) |
| `src/repositories/offers.store.ts` | 117 | El asiento lo tiene otro (choque en el índice único de `booking_seats`). | `OFFERS_STORE` (23), `CupoState` (26), `SeatTakenError` (29), `OffersTx` (38), `OffersStore` (98) |
| `src/repositories/postgres.store.ts` | 481 | PostgreSQL (base `offers`, usuario `offers_svc`; D10). Sin duplicados (D34): - cupos: `UPDATE … WHERE <quedan suficientes>` (condicional; dos holds por el último cupo → uno solo gana); - asientos: índice único (segment_id, seat_number) → el segundo recibe SEAT_TAKEN; - holds: el cambio de estado es condicional (`WHERE status = 'HELD'`): nunca se liberan ni se consumen dos veces. | `PostgresOffersStore` (216) |
| `src/services/catalog.service.ts` | 198 | Búsqueda, mapa de asientos y alternativas (`CatalogService` del proto). Solo lee: nunca cambia cupos. | `SearchLeg` (29), `checkPassengers` (36), `CatalogService` (52) |
| `src/services/common.ts` | 98 | Lecturas de una transacción con caché (una búsqueda pide los mismos vuelos e inventarios varias veces). | `problem` (7), `validation` (14), `offerGone` (15), `noCupos` (16), `channelOf` (19), `markStock` (25), +2 |
| `src/services/holds.service.ts` | 319 | Holds (`HoldService` del proto). Un hold retiene cupos HELD por 5–30 min y congela el precio. Cada cambio de estado es condicional (`updateHoldIf`): un hold no se libera, vence ni consume dos veces aunque lleguen dos peticiones a la vez. | `DEFAULT_TTL_MINUTES` (10), `PassengerSeatRequest` (12), `AssignedSeat` (18), `HoldsService` (39) |
| `src/services/inventory.service.ts` | 346 | Inventario y asientos de las reservas (`InventoryService` y `PublishingService` del proto). Las operaciones de saga llevan `sagaId`: repetirlas devuelve el resultado anterior sin efecto doble. | `SeatOperationResult` (30), `InventoryService` (52) |
| `src/services/offers-events.ts` | 19 | Relé del outbox de Offers (V2.11): `hold.created` y `hold.expired` se guardan en la misma transacción que el hold y este relé los publica en el bus interno (con el dueño en `x-owner-id`, para el filtro D40 de Webhooks). El servidor gRPC lo "patea" después de cada operación; además corre cada segundo. | `OffersEvents` (11)<br>Decoradores: `@Injectable` (10) |
| `src/services/stock-sync.service.ts` | 162 | Stock hacia Booking (D33): Offers es CLIENTE de `inventory.InventoryStockService/PushStockUpdate` (`booking-inventory.proto`, sin cambios). Cada cambio de cupos deja pendiente, en su misma transacción, el valor ABSOLUTO de esa cabina (`stock_sync`); este componente lo envía en segundo plano. Nunca bloquea la operación del cliente: si Booking no responde, reintenta con espera creciente (1 s, 2 s, 4 s… hasta 60 s). Si llegan varios cambios antes de enviar, se manda solo el último. Desde V2.20 (D53) Booking en… | `findContractFile` (14), `StockSyncService` (50) |
| `src/telemetry.ts` | 5 | Primer import de main.ts: la instrumentación de `http` debe aplicarse antes de cargar NestJS (gRPC y `pg` llegan en V2.16). |  |

### MS.G.Bookings — `services/gestion/ms-g-bookings/` (12 archivos)

Reservas, pasajeros y boletos.

| Archivo | Líneas | Qué hace | Elementos principales (línea) |
|---|---:|---|---|
| `src/app.module.ts` | 57 | Crea las tablas al arrancar y cierra la base al apagar. | `SERVICE` (11), `BookingsModuleOptions` (25), `BookingsModule` (32), `setupApp` (52)<br>Decoradores: `@Injectable` (14), `@Module` (31) |
| `src/config/config.ts` | 26 | Configuración de MS.G.Bookings por variables de entorno. En producción `IDENTITY_JWKS_URL` es obligatoria (la dirección de Identity llega por configuración: un MS.G no nombra a otro en el código). | `BookingsConfig` (5), `BOOKINGS_CONFIG` (13), `loadConfig` (15) |
| `src/domain/model.ts` | 162 | Modelo de MS.G.Bookings (contract/ms-g-bookings.openapi.yaml; contrato v2 §10). La reserva es un agregado: se guarda completa, y lo que debe ser único en todo el sistema (PNR, hold, referencia de pago, documento por vuelo) va en tablas propias con índice único. La asistencia (dato de salud) también va aparte. | `BookingStatus` (8), `SalesChannelCode` (9), `PaymentProvider` (10), `PaymentOperation` (11), `AssistanceType` (12), `PassengerItem` (14), +12 |
| `src/domain/rules.ts` | 200 | Reglas de Bookings, migradas de `passenger-rules.ts`, `passenger-identity-rules.ts` y `booking-records.ts` del monolito, con los códigos del contrato v2. Funciones puras: se prueban sin base de datos. | `MAX_EXTRA_BAGS` (13), `AGE_RANGES` (19), `ageOn` (26), `normalizeDocument` (32), `isValidEcuadorianId` (35), `identityKey` (50), +10 |
| `src/http/bookings.controller.ts` | 174 | Operaciones de MS.G.Bookings (contract/ms-g-bookings.openapi.yaml). Solo el ESB, con su token de servicio. | `BookingsController` (40)<br>Decoradores: `@Controller` (38), `@UseGuards` (39), `@Post` (43 ×9), `@HttpCode` (44 ×8), `@Delete` (56 ×2) |
| `src/http/dto.ts` | 249 | Reporte de ventas (panel O-3): rango obligatorio, en días de Ecuador. | `MoneyDto` (34), `BreakdownDto` (41), `PassengerDto` (63), `ValidatePassengersDto` (87), `ClaimPaymentDto` (93), `PurchasedFareDto` (103), +12<br>Decoradores: `@Matches` (35 ×6), `@IsOptional` (36 ×10), `@IsEmail` (49), `@IsString` (54 ×8), `@IsInt` (60) |
| `src/main.ts` | 13 | MS.G.Bookings: HTTP en PORT (4006 en local, 8080 en el contenedor). |  |
| `src/repositories/bookings.store.ts` | 83 | Datos de Bookings (base `bookings`). Dos implementaciones con el mismo comportamiento: en memoria y PostgreSQL. Todo se hace dentro de `transaction` (si `work` lanza, no queda nada); la reserva leída con `booking()` queda bloqueada hasta el final. | `BOOKINGS_STORE` (7), `BookingFilter` (9), `InsertResult` (20), `BookingsTx` (22), `BookingsStore` (52), `encodeCursor` (60), +2 |
| `src/repositories/in-memory.store.ts` | 94 | En memoria: transacciones en fila y con deshacer (como un ROLLBACK) si `work` lanza. | `InMemoryBookingsStore` (9) |
| `src/repositories/postgres.store.ts` | 257 | PostgreSQL (base `bookings`, usuario `bookings_svc`; D10). La reserva completa va en `bookings.data` (jsonb) con columnas para filtrar; lo que debe ser único en todo el sistema tiene su índice único: - `pnr` y `hold_id` (un hold no se usa en dos reservas: HOLD_ALREADY_CONSUMED); - `payment_records.payment_reference` (una referencia de pago se usa una sola vez: D34); - `passenger_documents (segment_id, identity_key)` (un mismo documento una sola vez por vuelo). La asistencia (dato de salud) va en su propia tabla. | `PostgresBookingsStore` (98) |
| `src/services/bookings.service.ts` | 836 | MS.G.Bookings: la reserva y todo lo que le pertenece. Nunca llama a otro servicio: cada método es un paso de una saga del ESB (PLAN §4.2) o una consulta. Sin duplicados (D34): reserva idempotente por `bookingId`, un hold por reserva, una referencia de pago una sola vez, un documento una sola vez por vuelo, boletos emitidos una sola vez. | `Caller` (62), `CreateBookingCommand` (67), `BookingsService` (88) |
| `src/telemetry.ts` | 5 | Primer import de main.ts: la instrumentación de `http` debe aplicarse antes de cargar NestJS (la de `pg` llega en V2.16). |  |

### MS.G.PostSale (SOAP) — `services/gestion/ms-g-post-sale/` (8 archivos)

Cancelaciones, reembolsos y cambios de fecha.

| Archivo | Líneas | Qué hace | Elementos principales (línea) |
|---|---:|---|---|
| `src/app.module.ts` | 51 | Plantilla común + el servicio SOAP. Se llama ANTES de `app.init()`: la ruta SOAP debe quedar antes del 404 de NestJS. | `SERVICE` (9), `PostSaleModuleOptions` (22), `PostSaleModule` (28), `setupApp` (47)<br>Decoradores: `@Injectable` (11), `@Module` (27) |
| `src/config/config.ts` | 26 | Configuración de MS.G.PostSale por variables de entorno. En producción `IDENTITY_JWKS_URL` es obligatoria (la dirección de Identity llega por configuración: un MS.G no nombra a otro en el código). | `PostSaleConfig` (5), `POST_SALE_CONFIG` (13), `loadConfig` (15) |
| `src/domain/rules.ts` | 193 | Reglas de postventa (contract/ms-g-post-sale.xsd; contrato v2: cancelación, cambio de fecha, maletas). Funciones puras: se prueban sin base de datos ni SOAP. Los importes se calculan en centavos enteros. | `QUOTE_TTL_MINUTES` (7), `MAX_DATE_CHANGE_OFFERS` (8), `MAX_EXTRA_BAGS` (9), `Money` (11), `PurchasedFare` (18), `BookingContext` (30), +12 |
| `src/main.ts` | 13 | MS.G.PostSale: SOAP en /soap/post-sale (WSDL en ?wsdl) y /health, en PORT (4008 en local, 8080 en el contenedor). |  |
| `src/repositories/post-sale.store.ts` | 159 | Datos de PostSale (base `post_sale`): cotizaciones de cancelación y ofertas de cambio, que vencen en 15 minutos y se usan una sola vez (`status` + `saga_id`). En memoria (pruebas) o PostgreSQL, con el mismo comportamiento. | `POST_SALE_STORE` (9), `Stored` (11), `PostSaleTx` (17), `PostSaleStore` (26), `InMemoryPostSaleStore` (36), `PostgresPostSaleStore` (104) |
| `src/services/post-sale.service.ts` | 114 | MS.G.PostSale: los "documentos de negocio" con vencimiento de la postventa (cotizaciones de cancelación y ofertas de cambio, 15 min) y el límite y precio de las maletas. No toca reservas ni inventario: eso lo hacen Bookings y Offers en otros pasos. | `PostSaleService` (26)<br>Decoradores: `@Injectable` (25) |
| `src/soap/soap.server.ts` | 259 | Servidor SOAP 1.1 document/literal de MS.G.PostSale (contract/ms-g-post-sale.wsdl + .xsd, sin cambios), en `/soap/post-sale` y con el WSDL en `?wsdl` (el XSD importado se sirve al lado, en `/soap/ms-g-post-sale.xsd`). - Autenticación: `Authorization: Bearer` con el token de servicio del ESB (D41), en la cabecera HTTP. - Cabeceras SOAP (contrato v2 §6): `CorrelationId` (sin cambios) y `RequestId` en la petición y en la respuesta. - Errores: `soap:Fault` (soap:Client de negocio o datos, soap:Server en… | `SOAP_PATH` (27), `findContractFile` (30), `mountSoap` (144) |
| `src/telemetry.ts` | 5 | Primer import de main.ts: la instrumentación de `http` debe aplicarse antes de cargar NestJS (la de `pg` llega en V2.16). |  |

### MS.G.CheckIn — `services/gestion/ms-g-check-in/` (8 archivos)

Check-in y pases de abordar.

| Archivo | Líneas | Qué hace | Elementos principales (línea) |
|---|---:|---|---|
| `src/app.module.ts` | 51 | Módulo NestJS de MS.G.CheckIn: registra controladores, servicio y repositorio con la plantilla EcoServiceModule. | `SERVICE` (9), `CheckInModuleOptions` (22), `CheckInModule` (28), `setupApp` (48)<br>Decoradores: `@Injectable` (11), `@Module` (27) |
| `src/config/config.ts` | 26 | Configuración de MS.G.CheckIn por variables de entorno. En producción `IDENTITY_JWKS_URL` es obligatoria (la dirección de Identity llega por configuración: un MS.G no nombra a otro en el código). | `CheckInConfig` (5), `CHECK_IN_CONFIG` (13), `loadConfig` (15) |
| `src/domain/boarding.ts` | 72 | Pase de abordar (MS.G.CheckIn): grupo, posición y código de barras. El código sigue el formato IATA BCBP (Resolución 792, campos obligatorios de un tramo, "M1"), el que leen los escáneres de los aeropuertos en un PDF417: M1 \| NOMBRE (20) \| E \| PNR (7) \| ORIGEN (3) \| DESTINO (3) \| AEROLÍNEA (3) \| VUELO (5) \| DÍA JULIANO (3) \| CABINA (1) \| ASIENTO (4) \| SECUENCIA (5) \| ESTADO (1) \| TAMAÑO DE CAMPOS OPCIONALES (2, "00") p. ej. `M1TORRES/MARIA EXK7P2Q UIOGYEEA 0100 299Y012A0001 100` (60 caracteres). | `CheckInRecord` (10), `AssistanceReadyRecord` (33), `boardingGroup` (46), `julianDay` (55), `bcbp` (62) |
| `src/http/check-in.controller.ts` | 104 | Operaciones de MS.G.CheckIn. Solo el ESB, con su token de servicio. | `CheckInController` (55) |
| `src/main.ts` | 13 | MS.G.CheckIn: HTTP en PORT (4007 en local, 8080 en el contenedor). |  |
| `src/repositories/check-in.store.ts` | 296 | Datos de CheckIn (base `check_in`, tabla `check_ins` con PK booking + segmento + pasajero). En memoria (pruebas) o PostgreSQL, con el mismo comportamiento. `lockSegment` serializa los check-ins de un mismo vuelo (posición de abordaje). | `CHECK_IN_STORE` (9), `CheckInTx` (11), `CheckInStore` (34), `InMemoryCheckInStore` (45), `PostgresCheckInStore` (186) |
| `src/services/check-in.service.ts` | 178 | MS.G.CheckIn: registra el check-in por pasajero y segmento y genera los pases. No valida la ventana de 48 h ni los boletos (lo hacen FlightStatus y Bookings en pasos anteriores de la saga); sí que no haya un check-in previo (sin duplicados). | `RegisterCheckIn` (6), `CheckInService` (26) |
| `src/telemetry.ts` | 5 | Primer import de main.ts: la instrumentación de `http` debe aplicarse antes de cargar NestJS (la de `pg` llega en V2.16). |  |

### MS.G.FlightStatus — `services/gestion/ms-g-flight-status/` (8 archivos)

Estado de los vuelos.

| Archivo | Líneas | Qué hace | Elementos principales (línea) |
|---|---:|---|---|
| `src/app.module.ts` | 78 | Al arrancar: tablas y suscripción a `schedule.published` (si hay bus). | `SERVICE` (10), `SCHEDULE_QUEUE` (12), `FlightStatusLifecycle` (16), `FlightStatusModuleOptions` (43), `FlightStatusModule` (51), `setupApp` (74)<br>Decoradores: `@Injectable` (15), `@Module` (50) |
| `src/config/config.ts` | 28 | Configuración de MS.G.FlightStatus. En producción `IDENTITY_JWKS_URL` y `BUS_URL` son obligatorias (sin el bus no llega el horario: `schedule.published`, D4). La dirección de Identity llega por configuración, nunca escrita en el código. | `FlightStatusConfig` (5), `FLIGHT_STATUS_CONFIG` (14), `loadConfig` (16) |
| `src/domain/status.ts` | 171 | Estado operativo de un vuelo (contract/ms-g-flight-status.openapi.yaml). El horario es una PROYECCIÓN del evento `schedule.published` (D4): FlightStatus nunca llama a Schedule. | `FlightOperationalStatus` (7), `TRANSITIONS` (10), `isFinal` (20), `ScheduledFlightRecord` (23), `FlightState` (38), `INITIAL_STATE` (49), +5 |
| `src/http/flight-status.controller.ts` | 74 | Operaciones de MS.G.FlightStatus. Solo el ESB, con su token de servicio. | `FlightStatusController` (39)<br>Decoradores: `@Matches` (13 ×2), `@Type` (17), `@IsOptional` (21 ×7), `@IsIn` (29), `@Controller` (37) |
| `src/main.ts` | 13 | MS.G.FlightStatus: HTTP en PORT (4005 en local, 8080 en el contenedor). |  |
| `src/repositories/flight-status.store.ts` | 219 | Datos de FlightStatus (base `flight_status`): proyección `scheduled_flights`, `overrides` (estado actual por vuelo y fecha), `status_changes` (historial) y los eventos ya aplicados (idempotencia del consumidor). En memoria o PostgreSQL. | `FLIGHT_STATUS_STORE` (9), `FlightStatusTx` (11), `FlightStatusStore` (26), `InMemoryFlightStatusStore` (39), `PostgresFlightStatusStore` (146) |
| `src/services/flight-status.service.ts` | 171 | MS.G.FlightStatus: estado operativo de cada vuelo y fecha, cambios con transiciones válidas e historial. El horario es la proyección de `schedule.published` (D4). Emitir `flight.status_changed` y calcular las reservas afectadas lo hace el ESB. | `SchedulePublishedData` (9), `FlightStatusService` (22) |
| `src/telemetry.ts` | 5 | Primer import de main.ts: la instrumentación de `http` debe aplicarse antes de cargar NestJS (la de `pg` llega en V2.16). |  |

### MS.G.Customers — `services/gestion/ms-g-customers/` (4 archivos)

Perfil del cliente.

| Archivo | Líneas | Qué hace | Elementos principales (línea) |
|---|---:|---|---|
| `src/app.module.ts` | 63 | En producción `IDENTITY_JWKS_URL` es obligatoria (la URL de Identity es configuración, no código). | `SERVICE` (6), `CustomersConfig` (8), `loadConfig` (17), `CustomersModule` (41), `setupApp` (60)<br>Decoradores: `@Injectable` (29), `@Module` (40) |
| `src/customers.ts` | 145 | Operaciones de MS.G.Customers. Solo el ESB, con su token de servicio. | `ProfileDto` (27), `Profile` (40), `PROFILES_STORE` (42), `ProfilesStore` (44), `InMemoryProfilesStore` (54), `PostgresProfilesStore` (72), +2 |
| `src/main.ts` | 12 | MS.G.Customers: HTTP en PORT (4002 en local, 8080 en el contenedor). |  |
| `src/telemetry.ts` | 5 | Primer import de main.ts: la instrumentación de `http` debe aplicarse antes de cargar NestJS (la de `pg` llega en V2.16). |  |

### MS.G.Webhooks — `services/gestion/ms-g-webhooks/` (8 archivos)

Suscripciones y entrega firmada (HMAC) de eventos.

| Archivo | Líneas | Qué hace | Elementos principales (línea) |
|---|---:|---|---|
| `src/app.module.ts` | 96 | Al arrancar: tablas, consumidor del bus y despachador de entregas (cada `dispatchIntervalMs`). | `SERVICE` (10), `EVENTS_QUEUE` (12), `WebhooksLifecycle` (16), `WebhooksModuleOptions` (61), `WebhooksModule` (69), `setupApp` (92)<br>Decoradores: `@Injectable` (15), `@Module` (68) |
| `src/config/config.ts` | 44 | Configuración de MS.G.Webhooks. En producción son obligatorias `IDENTITY_JWKS_URL`, `BUS_URL` (de ahí llegan los eventos) y `WEBHOOKS_ENCRYPTION_KEY` (cifra los secretos de las suscripciones); las URL de suscripción deben ser https y públicas. | `WebhooksConfig` (5), `WEBHOOKS_CONFIG` (23), `loadConfig` (25) |
| `src/domain/rules.ts` | 154 | El secreto se necesita en claro para firmar: se guarda cifrado con AES-256-GCM (clave de WEBHOOKS_ENCRYPTION_KEY). | `PUBLIC_EVENTS` (7), `PublicEventName` (12), `RETRY_DELAYS_MS` (15), `DELIVERY_TIMEOUT_MS` (16), `SubscriptionRecord` (18), `EventRecord` (28), +9 |
| `src/http/webhooks.controller.ts` | 87 | Operaciones de MS.G.Webhooks. Solo el ESB, con su token de servicio. | `WebhooksController` (48) |
| `src/main.ts` | 13 | MS.G.Webhooks: HTTP en PORT (4003 en local, 8080 en el contenedor). |  |
| `src/repositories/webhooks.store.ts` | 313 | Datos de Webhooks (base `webhooks`: `subscriptions`, `event_log`, `deliveries`). En memoria (pruebas) o PostgreSQL. `claimDue` toma las entregas que tocan y les pone un plazo de 30 s: dos réplicas no envían la misma entrega a la vez. | `WEBHOOKS_STORE` (9), `HistoryFilter` (11), `WebhooksStore` (20), `InMemoryWebhooksStore` (51), `PostgresWebhooksStore` (197) |
| `src/services/webhooks.service.ts` | 202 | MS.G.Webhooks: suscripciones, `event_log`, entrega de CloudEvents firmados con reintentos (1 min → 6 h) y el feed de respaldo. Es la única pieza que llama hacia afuera (a la URL de cada suscriptor). Filtro de destinatarios D40. | `WebhooksService` (31) |
| `src/telemetry.ts` | 5 | Primer import de main.ts: la instrumentación de `http` debe aplicarse antes de cargar NestJS (la de `pg` llega en V2.16). |  |

### Payment API simulada (externo) — `services/externos/payment-api/` (9 archivos)

Pasarela de tarjetas del canal web y móvil.

| Archivo | Líneas | Qué hace | Elementos principales (línea) |
|---|---:|---|---|
| `src/app.module.ts` | 70 | Payment API simulada (V2.15, D7, D28, D49): pasarela de pagos con tarjeta del canal web. Es un SISTEMA EXTERNO (como Stripe): no es un microservicio de EcoAirlines, no usa los tokens de Identity y solo la llaman el navegador y el ESB. | `SERVICE` (14), `PaymentsLifecycle` (17), `PaymentApiModuleOptions` (27), `PaymentApiModule` (32), `setupApp` (55)<br>Decoradores: `@Injectable` (16), `@Module` (31) |
| `src/config.ts` | 62 | Configuración de la Payment API simulada (contract/payment-api.openapi.yaml). Es un sistema externo con sus propias claves: `pk_test_…` para el navegador y `sk_test_…` para el ESB. En producción las dos y `DATABASE_URL` son obligatorias. | `PaymentApiConfig` (5), `PAYMENT_API_CONFIG` (24), `loadConfig` (36) |
| `src/domain/cards.ts` | 72 | Reglas de las tarjetas (contract/payment-api.openapi.yaml, "Datos de tarjeta", D7). Funciones puras: reciben el número y el CVV y devuelven lo único que se guarda (marca, últimos 4 y el resultado de prueba). El número y el CVV no salen de aquí. | `CardBrand` (7), `TestOutcome` (9), `TestCard` (11), `TEST_CARDS` (22), `passesLuhn` (33), `brandOf` (47), +2 |
| `src/domain/payments.ts` | 142 | Pagos de la pasarela simulada (contract/payment-api.openapi.yaml). Modelo autorizar → capturar de las pasarelas reales: - el navegador **autoriza** (reserva el monto); el ESB **captura** el monto exacto una sola vez, **anula** o **reembolsa**; - los estados que dependen del tiempo se calculan al leer (sin temporizadores): un pago `PENDING` pasa a `AUTHORIZED` al cumplirse `pendingUntil`, y una autorización sin capturar vence (`EXPIRED`) en `authorizationExpiresAt`; - las transiciones son funciones puras sobre… | `MoneyAmount` (11), `PaymentMethodRecord` (16), `StoredStatus` (29), `PaymentStatus` (30), `CaptureOperation` (31), `PaymentRecord` (33), +8 |
| `src/http/payments.controller.ts` | 170 | Claves de la pasarela, ANTES de validar el cuerpo (sin la clave correcta no se informa nada del formato): el navegador usa la pública `pk_test_…` (`X-Api-Key`) con un límite de intentos por IP; el ESB, la secreta `sk_test_…` (`Authorization: Bearer`). La clave pública en una operación del ESB → `401`. | `PaymentKeysGuard` (71), `PaymentsController` (99) |
| `src/main.ts` | 13 | Payment API simulada: HTTP en PORT (4010 en local, 8080 en el contenedor). |  |
| `src/repositories/payments.store.ts` | 296 | Datos de la Payment API (base `payment`: `payment_methods`, `payments`, `used_references`, `refunds`, `idempotency_keys`). En memoria (pruebas) o PostgreSQL. Las transiciones de un pago o de un token se aplican de forma ATÓMICA: en PostgreSQL con `SELECT … FOR UPDATE` dentro de una transacción, así dos capturas simultáneas de la misma referencia no cobran dos veces y un token de tarjeta no paga dos veces (D34). | `PAYMENTS_STORE` (11), `IdempotencyScope` (13), `IdempotencyClaim` (15), `PaymentsStore` (21), `InMemoryPaymentsStore` (54), `PostgresPaymentsStore` (189) |
| `src/services/payments.service.ts` | 162 | Identificadores opacos con el formato del contrato: `pm_…`, `pay_…`, `re_…` (base 62). | `Result` (19), `PaymentsService` (28)<br>Decoradores: `@Injectable` (27) |
| `src/telemetry.ts` | 5 | Primer import de main.ts: la instrumentación de `http` debe aplicarse antes de cargar NestJS. |  |

### Booking simulado (externo) — `services/externos/booking-simulado/` (8 archivos)

Imita a Booking Prototipo para probar la integración.

| Archivo | Líneas | Qué hace | Elementos principales (línea) |
|---|---:|---|---|
| `src/app.module.ts` | 30 | El servidor gRPC se resuelve después de crear el módulo: su health check lo consulta en cada `/health`. | `SERVICE` (10), `AppModule` (21), `setupApp` (24)<br>Decoradores: `@Module` (16) |
| `src/grpc/inventory.server.ts` | 109 | Servidor gRPC `inventory.InventoryStockService` de Booking (contract/booking-inventory.proto, contrato v2 §9), para que MS.G.Offers pruebe el envío de stock (D33) sin depender del despliegue de Booking. Valida lo que el contrato dice de cada campo y responde `success: false` con el motivo si algo no cumple. | `findContractFile` (29), `validateStock` (38), `InventoryGrpcServer` (48)<br>Decoradores: `@Injectable` (47) |
| `src/main.ts` | 13 | booking-simulado: HTTP en PORT (4090) y gRPC en GRPC_PORT (50051, el puerto del contrato v2 §9). |  |
| `src/simulator/events.controller.ts` | 87 | Emisor de los eventos que Booking publica hacia la aerolínea (contrato v2 §8, events.asyncapi.yaml): `payment.confirmed`, `payment.failed` y `package.cancelled`. Los envía firmados por la vía webhook propuesta en BKG-01 (`AIRLINE_EVENTS_URL`, p. ej. https://<gateway>/api/integraciones/booking/eventos). Sin URL, solo devuelve el evento. | `EventsController` (48)<br>Decoradores: `@IsIn` (18), `@IsUUID` (21), `@IsOptional` (24 ×4), `@IsString` (25 ×2), `@IsNumberString` (29) |
| `src/simulator/simulator.store.ts` | 65 | Lo que el simulador recibió de EcoAirlines, en memoria (solo pruebas). | `ReceivedWebhook` (4), `ReceivedStock` (16), `SimulatorStore` (29)<br>Decoradores: `@Injectable` (28) |
| `src/simulator/stock.controller.ts` | 37 | Stock por REST, como lo publicó Booking en Azure (V2.20): `POST /api/v2/inventory/stock` con `service_id`, `item_id`, `date`, `time_slot` y `available_units`. Responde `success: true` si lo acepta y 400 con el motivo si no. Mismas reglas que el gRPC. | `StockController` (11)<br>Decoradores: `@Controller` (10), `@Post` (16), `@HttpCode` (17) |
| `src/telemetry.ts` | 5 | Primer import de main.ts: la instrumentación de `http` debe aplicarse antes de cargar NestJS/Express. |  |
| `src/webhooks/webhooks.controller.ts` | 81 | Receptor de webhooks con las MISMAS reglas que el de Booking (`POST /api/v2/webhooks/vuelos`, BKG-16, 12/11/2026), así la CI detecta si EcoAirlines deja de cumplirlas: - `Content-Type` exactamente `application/cloudevents+json` (con `application/json` lo rechaza) → si no, 400. - `X-Webhook-Signature: sha256=<HMAC-SHA256 en hex del cuerpo>` con el secreto compartido → si no, 401. - CloudEvent 1.0: `id` **UUID v4**, `type` corto del contrato (`booking.checked_in`), `source`, `time` ISO 8601 y `data` objeto → si… | `invalidCloudEvent` (21), `webhookSecret` (32), `WebhooksController` (35) |

### Código común (`packages/shared`) — `packages/shared/` (33 archivos)

Plantilla de servicio, seguridad, bus, errores, clientes y kit de respuesta.

| Archivo | Líneas | Qué hace | Elementos principales (línea) |
|---|---:|---|---|
| `src/auth/jwt.ts` | 135 | Cliente de la JWKS de MS.G.Identity para los demás servicios: la descarga al primer uso, la guarda una hora y la vuelve a pedir si aparece un `kid` desconocido (rotación de claves). | `TokenUse` (9), `TokenClaims` (11), `Jwk` (26), `publicJwk` (38), `SignOptions` (45), `signJwt` (52), +5 |
| `src/auth/service-token.guard.ts` | 107 | TOKEN_VERIFIER de los MS.G que no son Identity: verifica con la JWKS de Identity. La URL llega por configuración (`IDENTITY_JWKS_URL`), nunca escrita en el código: un MS.G no nombra a otro (prueba de arquitectura, regla 4). | `TOKEN_VERIFIER` (14), `INTERNAL_SCOPE` (15), `ESB_CALLER_SCOPE` (17), `ACCEPTED_SERVICE_SCOPES` (19), `TokenVerifier` (21), `RequestWithToken` (26), +4 |
| `src/bus/amqp.ts` | 289 | Bus interno de EcoAirlines (RabbitMQ; `contract/events.asyncapi.yaml`): - Exchange `ecoairlines.events` (topic, durable) y routing key = nombre corto del evento (`booking.confirmed`…). Cada mensaje es el CloudEvent completo en JSON, persistente; `correlationid` va también en las propiedades AMQP y el dueño del hold o la reserva, en la cabecera `x-owner-id` (filtro D40 de MS.G.Webhooks; nunca sale en el webhook). - Se publica con **confirmación del broker** (`publish` resuelve cuando RabbitMQ guardó el mensaje):… | `EVENTS_EXCHANGE` (19), `DEAD_LETTER_EXCHANGE` (20), `OWNER_HEADER` (21), `ATTEMPTS_HEADER` (22), `RETRY_DELAYS_MS` (24), `BusMessage` (28), +2 |
| `src/bus/outbox.ts` | 111 | Outbox (`events.asyncapi.yaml`, V2.11): el productor guarda el evento en SU base, en la misma transacción que el cambio (o en el mismo paso de la saga, en el ESB), y este relé lo publica después. Así no se pierden eventos si RabbitMQ está caído, ni se publican eventos de cambios que no se guardaron. - Cada ronda toma los pendientes con un plazo (`leaseMs`): dos réplicas no publican el mismo a la vez; si una se cae a la mitad, al vencer el plazo otra lo retoma. - Publica en orden, con confirmación del broker, y… | `OutboxEntry` (15), `OutboxSource` (21), `RelayLogger` (27), `OutboxRelay` (32) |
| `src/clients/circuit-breaker.ts` | 61 | Circuit breaker por MS.G (contrato v2 §7: cada llamada con timeout y circuit breaker; el health lo informa en `circuit_breaker_estado`). Tras `threshold` fallas seguidas de red o de plazo, el circuito se ABRE y las llamadas fallan al instante con 503 durante `openMs`; luego pasa a HALF_OPEN y deja pasar UNA llamada de prueba: si responde, se cierra. Un error de negocio (4xx) no cuenta como falla: el servicio respondió. | `CircuitState` (3), `CircuitBreaker` (11), `isUnavailable` (60) |
| `src/clients/response-services.ts` | 72 | Llamadas de un BFF a los MS de respuesta (la única red que conoce: nunca el ESB ni un MS.G). Cada llamada lleva el mismo `X-Correlation-Id` del proceso y un `X-Request-Id` nuevo para el salto (D31), tiene plazo y pasa por el circuit breaker de ese MS: si no responde (red o plazo), `503 PROVIDER_UNAVAILABLE` con `Retry-After`. Una respuesta del MS, aunque sea un error, se devuelve tal cual: el MS ya respondió. | `RESPONSE_SERVICES` (10), `ResponseService` (11), `RESPONSE_SERVICE_URLS` (14), `UpstreamRequest` (22), `UpstreamResponse` (30), `Upstreams` (42) |
| `src/clients/service-token.ts` | 58 | Token de servicio: `client_credentials` contra MS.G.Identity (`POST /oauth2/token`, `token_use = service`). El ESB recibe el scope `ecoairlines:internal` (D41) y cada MS de respuesta `ecoairlines:esb` (D44). Se guarda en memoria y se renueva 60 s antes de vencer; si varias llamadas lo piden a la vez, se pide una sola vez. El token nunca se escribe en logs. | `TokenSource` (5), `ServiceTokenProvider` (16) |
| `src/cloudevents/cloudevents.ts` | 95 | CloudEvents 1.0 en modo estructurado (contrato v2 §8 y `contract/events.asyncapi.yaml`). - `type` público: el nombre corto del evento (`booking.checked_in`), como lo usa Booking; interno: `ec.ecoairlines.internal.<evento>` (nunca sale de EcoAirlines). `source` = `ecoairlines`. Hasta el 12/11/2026 el público era `ec.edu.epn.booking.vuelos.<evento>` y el `source` `/aerolineas/ecoairlines/vuelos` (contrato §8 anterior): Booking pidió el formato corto (BKG-16) y el responsable lo priorizó sobre el contrato del… | `CLOUDEVENT_SOURCE` (14), `LEGACY_PUBLIC_TYPE_PREFIX` (16), `INTERNAL_TYPE_PREFIX` (18), `CLOUDEVENTS_CONTENT_TYPE` (21), `WEBHOOK_SIGNATURE_HEADER` (22), `CloudEvent` (24), +7 |
| `src/contract/vuelos-v2.ts` | 3356 | Tipos TypeScript del contrato de Vuelos v2, generados con openapi-typescript desde `contract/vuelos-openapi-v2.yaml` (no se edita a mano). | `paths` (6), `webhooks` (521), `components` (522), `$defs` (1986), `operations` (1987) |
| `src/correlation/correlation.ts` | 116 | Correlation ID del contrato de Vuelos v2 (§6) y decisión D31 de PLAN.md: - `X-Correlation-Id` identifica TODO el proceso de negocio. Lo crea el gateway de Booking (o el primer servicio si no llega) y se propaga SIN CAMBIOS por HTTP, gRPC, SOAP y RabbitMQ. Se devuelve en toda respuesta. - `X-Request-Id` identifica UN salto. Se conserva el recibido si es válido; si no, este servicio crea uno. - `trace_id` es el de OpenTelemetry: distinto de los dos anteriores. El correlation ID viaja como atributo del span. | `CORRELATION_HEADER` (13), `REQUEST_ID_HEADER` (14), `CORRELATION_KEY` (16), `REQUEST_ID_KEY` (17), `CorrelationContext` (22), `newCorrelationId` (29), +9 |
| `src/database/pool.ts` | 24 | Lo único que se necesita de un `pg.Pool` (la librería compartida no depende de `pg`). | `ErrorEmittingPool` (4), `guardPool` (19) |
| `src/domain/aircraft.ts` | 164 | Tipos de avión de EcoAirlines. Hasta PLAN_Telemetria_Asientos M-2 eran constantes del código; ahora su dueño es MS.G.Schedule (tabla `aircraft_types`, editable desde el panel) y aquí está la **semilla** (los 3 de siempre, copiados de `seed/network.ts` y `seed/timetable.ts` del monolito) y el **catálogo de cada proceso**: arranca con la semilla y se actualiza con lo que le llega (Schedule de su base; Offers de la publicación del horario). Se lee como siempre: `AIRCRAFT_LAYOUTS[tipo]`, `TURNAROUND_MINUTES[tipo]`… | `CabinClass` (8), `AircraftType` (10), `CabinLayout` (12), `AircraftTypeSpec` (23), `SEED_AIRCRAFT_TYPES` (35), `AIRCRAFT_TYPES` (71), +12 |
| `src/domain/airports.ts` | 91 | Aeropuertos de la red simulada. Los desfases horarios son fijos (sin horario de verano): es una simplificación del mock, no del contrato. Red nacional (PLAN_Provincias): la capital de cada una de las 24 provincias del Ecuador, haya o no aeropuerto real, y los aeropuertos reales que no están en su capital (Manta, Santa Rosa, Salinas). Los que no tienen aeropuerto usan un código propio de 3 letras (no es IATA oficial) y su nombre dice «(simulado)». | `Airport` (9), `BASE_NETWORK_AIRPORTS` (24), `SEED_AIRPORTS` (27), `AIRPORTS` (71), `registerAirports` (74), `removeAirport` (79), +1 |
| `src/domain/money.ts` | 46 | Importes del contrato (`MoneyAmount`): strings decimales con 2 decimales. Internamente se opera en centavos enteros para evitar errores de redondeo de punto flotante. Copiado del monolito del Reto 1 (`EcoAirlines.DataAccess/src/common/money.ts`, retirado en V2.21). | `MoneyAmount` (5), `DEFAULT_CURRENCY` (12), `toCents` (14), `formatCents` (18), `moneyFromCents` (22), `sumMoney` (26), +3 |
| `src/domain/passenger-counts.ts` | 43 | `PassengerBreakdown` del contrato con sus valores por defecto aplicados. Copiado del monolito (`EcoAirlines.DataAccess/src/common/passenger-counts.ts`). | `PassengerType` (5), `PassengerCounts` (7), `resolvePassengerCounts` (14), `seatsRequired` (24), `countsByType` (28), `countPassengers` (39) |
| `src/health/health.ts` | 77 | `GET /health` de cada servicio. Lo consulta la Composición del ESB para el health del contrato v2 (`dependencias`) y el orquestador de contenedores. Responde 200 si todas las dependencias están arriba (o en memoria) y 503 si alguna cayó. | `DependencyStatus` (9), `HealthCheck` (11), `ServiceInfo` (17), `HEALTH_CHECKS` (22), `SERVICE_INFO` (23), `HealthReport` (25), +2 |
| `src/index.ts` | 21 | @ecoairlines/shared — código común de los microservicios (V2.2). La telemetría NO se exporta aquí: debe iniciarse antes de cargar NestJS, con `import { startTelemetry } from '@ecoairlines/shared/telemetry/telemetry.js'` en la primera línea del `main.ts` de cada servicio. |  |
| `src/logging/logging.ts` | 96 | Logger de NestJS en JSON (se activa con `app.useLogger`). | `redact` (14), `JsonLogger` (49), `createRequestLogMiddleware` (73), `requestLogEnabled` (94) |
| `src/problem-details/problem-details.filter.ts` | 58 | Convierte cualquier error en un ProblemDetails v2 (`application/problem+json`): - ProblemDetailsException: se responde tal cual (con Retry-After si corresponde). - HttpException de Nest (ruta inexistente, JSON inválido…): código genérico del contrato según el status. - Cualquier otro error: 500 INTERNAL_ERROR sin detalle; el mensaje y el stack solo van al log. Siempre agrega `instance`, `correlation_id` y `timestamp`. | `ProblemDetailsFilter` (13)<br>Decoradores: `@Catch` (12) |
| `src/problem-details/problem-details.ts` | 149 | Error de negocio con la forma de ProblemDetails. `instance`, `correlation_id` y `timestamp` los completa el filtro. | `CONTRACT_PROBLEM_CODES` (11), `ContractProblemCode` (54), `ProblemCode` (56), `InvalidParam` (58), `ProblemDetails` (63), `ProblemOptions` (75), +4 |
| `src/respuesta/app.ts` | 313 | Lo que el despachador necesita, armado una vez al arrancar. | `API_PREFIX` (28), `OperationContext` (30), `Reply` (51), `Handler` (60), `ResponseServiceDefinition` (62), `ResponseConfig` (75), +8 |
| `src/respuesta/contract.ts` | 223 | Documentos YAML del contrato cargados una vez, y navegación por `$ref` (archivo + puntero JSON). | `Json` (13), `SchemaRef` (15), `Parameter` (20), `Operation` (27), `findContractDir` (47), `ContractFiles` (58), +3 |
| `src/respuesta/esb-client.ts` | 125 | Error que devolvió el ESB (o el MS.G detrás), con su ProblemDetails original y su `Retry-After`. | `EsbCall` (12), `EsbResponse` (26), `EsbProblem` (36), `EsbClient` (54), `withQuery` (119) |
| `src/respuesta/http-security.ts` | 163 | Ventana fija en memoria (por instancia, como el monolito). Con varias réplicas el límite es por réplica; un almacenamiento compartido (Redis) quedaría para V2.14 si hiciera falta. | `SecurityConfig` (12), `loadSecurityConfig` (30), `CORS_ALLOWED_HEADERS` (50), `CORS_EXPOSED_HEADERS` (51), `earlyErrorHandler` (64), `applyHttpSecurity` (75), +2 |
| `src/respuesta/index.ts` | 14 | Plantilla de los MS de respuesta (V2.12): `import { ... } from '@ecoairlines/shared/respuesta/index.js'`. No se exporta desde el índice principal para que los MS.G no carguen Ajv ni helmet. |  |
| `src/respuesta/links.ts` | 40 | Enlaces HATEOAS (`Links` del contrato v2): las acciones disponibles según el estado del recurso, con la ruta pública `/api/v2/vuelos/...` (la que publica el gateway). | `Link` (7), `Links` (8), `publicPath` (10), `bookingLinks` (16), `holdLinks` (35) |
| `src/respuesta/principal.ts` | 101 | Quién llama a un MS de respuesta (D22, D29, D41; PLAN.md §4.3 y §4.10): - **usuario** de la web (`token_use = user`): equivale al `BearerAuth` del contrato. Dueño = su `sub`; `X-User-Id` se ignora. - **partner** (`token_use = partner`, Booking): dueño = `partner:<clientId>:<X-User-Id>` (o `partner:<clientId>` sin él). Solo con este token se lee `X-User-Id`. - un **token de servicio** (del ESB o de otro MS) se rechaza con `401`: solo lo aceptan el ESB y los MS.G. El dueño **nunca** sale del cuerpo. | `Principal` (15), `isPublic` (35), `authenticate` (39), `ownerOf` (76), `partnerOwnerOf` (92), `actorOf` (98) |
| `src/respuesta/proto.ts` | 40 | Traducción entre el mapeo JSON de proto3 que usa el enrutador del ESB para MS.G.Offers (D43: enums por nombre, `CABIN_CLASS_ECONOMY`) y los valores del contrato v2 (`ECONOMY`). Los `*_UNSPECIFIED` (el 0 de proto3) no existen en el contrato: se quitan (o quedan `null` donde el contrato lo admite). | `fromProto` (25), `cabinToProto` (39) |
| `src/respuesta/sagas.ts` | 50 | Sagas que no terminan en el plazo del ESB (4,5 s: menos que el timeout de 5 s de Booking). El ESB responde `202` con el `sagaId` y la saga sigue (V2.10). Como el ESB guarda ese `202` para la `Idempotency-Key`, un reintento con la misma clave lo repite: aquí se consulta el estado real de la saga (`GET /sagas/{sagaId}`, solo su dueño o un administrador). - `COMPLETED` → su resultado, como si hubiera terminado a tiempo; - `FAILED` / `COMPENSATED` → su error (el mismo ProblemDetails del paso que falló); - en curso… | `SagaOutcome` (13), `sagaOutcome` (22), `stillRunning` (38), `replayHeaders` (49) |
| `src/respuesta/validation.ts` | 249 | Validadores compilados de un contrato (uno por operación, al arrancar). | `ValidatedInput` (68), `ContractValidator` (78), `Projector` (178) |
| `src/service/service.ts` | 44 | Plantilla de servicio (V2.2 del plan). Cada microservicio importa `EcoServiceModule.forRoot(...)` en su módulo raíz y llama a `configureService(app, ...)` al arrancar, en lugar de copiar este código: - `GET /health` con sus dependencias; - X-Correlation-Id / X-Request-Id en toda respuesta (también en errores) y en el contexto de la petición; - log JSON por petición (`api_request_logs`) y logger JSON de NestJS; - ProblemDetails v2 para cualquier error y validación de DTOs estricta (`additionalProperties: false`… | `EcoServiceOptions` (17), `EcoServiceModule` (22), `configureService` (32) |
| `src/telemetry/metrics.ts` | 53 | Métricas de negocio de EcoAirlines (V2.16, PLAN.md §4.7): las que necesitan las alertas del plan y que la instrumentación HTTP no da. Llegan a Prometheus por el Collector (`ecoairlines_*`). Sin OTEL_EXPORTER_OTLP_ENDPOINT (pruebas) el API de OpenTelemetry devuelve instrumentos vacíos y nada de esto hace trabajo. Los instrumentos se crean al primer uso: un medidor pedido antes de que arranque el SDK quedaría vacío para siempre. Nunca llevan datos personales: solo tipos, estados y nombres de servicios. | `countSagaFinished` (18), `countWebhookDelivery` (24), `recordDependency` (30), `recordNodeStatus` (36), `observeGauge` (42) |
| `src/telemetry/telemetry.ts` | 72 | OpenTelemetry (§4.7 del plan): trazas de cada petición HTTP entrante y saliente (`http` y `fetch`) y gRPC, exportadas por OTLP/HTTP al Collector. Se activa solo si existe OTEL_EXPORTER_OTLP_ENDPOINT (p. ej. http://otel-collector:4318); sin ella (pruebas, local sin Docker) no hace nada. Debe llamarse ANTES de importar NestJS/Express, para que la instrumentación de `http` se aplique: cada servicio lo hace en la primera línea de su `main.ts` (`import './telemetry.js'`). El correlation ID no es el trace_id: viaja… | `startTelemetry` (37) |
