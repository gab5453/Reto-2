# EcoAirlines — Microservicios, BFF y app móvil (Retos 2 y 3)

Aerolínea ficticia con identidad ecológica, integrada con **Booking Prototipo** mediante el **contrato de Vuelos v2** del grupo.
Proyecto académico de *Integración de Sistemas*: microservicios en TypeScript que integran **REST, gRPC, SOAP, GraphQL y mensajería
con CloudEvents**, con un **BFF por tipo de cliente** (Booking, web, panel y app móvil), sagas, observabilidad de punta a punta, una
web progresiva (PWA) y una **app React Native** (Reto 3), desplegados en Azure.

> EcoAirlines es ficticia: vuelos, precios y cifras ambientales son ilustrativos. La versión 1 (monolito en 4 capas, Reto 1) se
> retiró en V2.21: su documentación está en [`historico/reto1/`](historico/reto1) y su código en el commit `7cdd384`.

**Autor:** Gabriel Alejandro Vasconez Aveiga · **Equipo:** 5 (NODE_VUE_EQ5) · **Repositorio:** https://github.com/gab5453/Reto-2
(rama `feature/v2-microservicios`).

## En línea (Azure)

| | URL |
|---|-----|
| **Web** (PWA: compra, «Mis viajes», check-in, administración) | https://nice-hill-090e19c10.1.azurestaticapps.net |
| **App móvil** (Android) | APK compilado con EAS (ver [App móvil](#app-móvil-reto-3)) |
| **API del contrato v2** (la usa Booking) | https://ecoairlines-reto2.northcentralus.cloudapp.azure.com/api/v2/vuelos/health |
| **BFF Móvil** (la usa la app) | https://ecoairlines-reto2.northcentralus.cloudapp.azure.com/api/bff/movil/aeropuertos |
| **Swagger** del contrato v2 | https://ecoairlines-reto2.northcentralus.cloudapp.azure.com/api/docs/ |
| **Grafana** (con usuario y contraseña) | https://ecoairlines-reto2.northcentralus.cloudapp.azure.com/grafana/ |

La VM se apaga a las 23:00 de Ecuador para cuidar el crédito: encenderla según [`DESPLIEGUE_AZURE.md`](DESPLIEGUE_AZURE.md) §5.
Tarjeta de prueba: `4242 4242 4242 4242` (botón «Usar tarjeta de prueba» en el pago, en la web y en la app).

**Usuarios de prueba** (en local y en la nube; es un proyecto académico):

| Rol | Correo | Contraseña |
|-----|--------|------------|
| Administrador (panel en `/admin` de la web; la app no lo admite) | `admin@ecoairlines.test` | `EcoAdmin2026` |
| Cliente | `demo@ecoairlines.test` | `EcoDemo2026` |
| Cliente | `maria@ecoairlines.test` | `EcoMaria2026` |
| Cliente | `luis@ecoairlines.test` | `EcoLuis2026` |

## Arquitectura en una imagen

```
Web (GraphQL) ──┐                    ┌─ bff-web (cliente) ─┐  ┌─ MS.Vuelos ─┐              ┌─ Identity · Customers · Webhooks · Schedule
App móvil (REST)┼─▶ Caddy ─▶ Gateway ├─ bff-admin (panel) ─┼─▶├─ MS.Reservas ├─▶ ESB ──────▶├─ FlightStatus · Bookings · CheckIn  (REST)
Booking (REST) ─┘   HTTPS   (enruta) ├─ bff-movil (app) ───┤  ├─ MS.Postventa│   enrutador  ├─ Offers  (gRPC)  ──stock (REST)──▶ Booking
                                     └─ /api/v2/vuelos ────┘  ├─ MS.Clientes │   sagas      └─ PostSale (SOAP)
                                        (BFF Booking)         └─ MS.Admin ───┘   composición
                                                                                 eventos ◀── Booking      PostgreSQL · RabbitMQ · OpenTelemetry
```

- **Capas:** cada una solo llama a la de abajo. Un MS.G nunca llama a otro: solo el ESB los coordina. Una base de datos por servicio.
- **Servicios:** gateway, 3 BFF en contenedor (`bff-web`, `bff-admin`, `bff-movil`; el de Booking es la fachada del gateway),
  5 MS de respuesta, ESB (11 sagas), 9 MS.G y 2 externos simulados (Payment API y Booking).
- Diagrama completo: [`PLAN/arquitectura-microservicios-v8.png`](PLAN/arquitectura-microservicios-v8.png). Detalle:
  [`ARQUITECTURA.md`](ARQUITECTURA.md). Eventos: [`EVENTOS.md`](EVENTOS.md).

## Puesta en marcha (local)

Requisitos: **Node.js 24**, npm y **Docker Desktop** (conviene limitar su memoria con `.wslconfig`, ver `PASOS_FINALES.md` §1).

```bash
npm ci                     # dependencias de todos los servicios (workspaces)
npm run infra:up           # servicios, PostgreSQL, RabbitMQ, observabilidad y Booking simulado
# Una vez, en una base nueva: publica el horario con la saga del ESB (el mismo script de la nube)
docker compose -f infra/docker-compose.yml exec -T -e ADMIN_PASSWORD=EcoAdmin2026 esb node --input-type=module < scripts/cloud/publicar-horario.mjs

cd ecoairlines-web && npm ci && npm run dev   # web en http://localhost:5173
```

| Local | URL |
|-------|-----|
| Gateway (REST v2, BFF, Swagger) | http://localhost:8088/api/v2/vuelos/health · `/api/bff/web/graphql` · `/api/bff/admin/graphql` · `/api/bff/movil/aeropuertos` · `/api/docs/` |
| Grafana | http://localhost:3001 (usuario `admin`, contraseña de desarrollo en `infra/docker-compose.yml`) |
| RabbitMQ | http://localhost:15672 |
| Booking simulado | http://localhost:4090/simulador/stock · `/simulador/webhooks` |

Los usuarios de prueba de arriba también existen en local (`services/gestion/ms-g-identity/src/services/seed.ts`).

Para ahorrar memoria, la observabilidad y el simulador se pueden detener (`docker compose stop otel-collector prometheus …`): ver
`PASOS_FINALES.md` §1.3.

## App móvil (Reto 3)

[`mobile_react_native/`](mobile_react_native) es una app **solo para clientes** (Expo SDK 58, React Native 0.88): buscar vuelos,
reservar con pago, elegir asiento, mis reservas, voucher con QR, check-in, cancelar y perfil de viajero. Usa **solo** el BFF Móvil
(`/api/bff/movil`, [`contract/bff-movil.openapi.yaml`](contract/bff-movil.openapi.yaml)) y la Payment API para la tarjeta.
Mientras el cliente elige, la app vuelve a consultar el mapa de asientos (cada 5 s en el selector y cada 10 s en la confirmación,
y una vez más antes de cobrar): si otro cliente reservó un asiento elegido, lo quita y avisa que elija otro. La garantía final
la da Offers (índice único por asiento y `SEAT_TAKEN` antes de cobrar).
Es un proyecto aparte, con sus propias dependencias, y se prueba contra la nube (la VM debe estar encendida).

```bash
cd mobile_react_native                                 # todos los comandos, dentro de esta carpeta
npm ci
npx tsc --noEmit && npm test                          # tipos y 43 pruebas de reglas y normalizadores
npx expo start                                        # escanear el QR con Expo Go
npx eas-cli@27.10.0 build -p android --profile preview  # APK (versión fijada; la clave pública de pagos va como variable de EAS)
```

Detalle (variables `EXPO_PUBLIC_*`, EAS y el lock de dependencias): [`mobile_react_native/README.md`](mobile_react_native/README.md).
Plan y decisiones de la app: [`PLAN/PLAN_RETO3_APP.md`](PLAN/PLAN_RETO3_APP.md). Los 4 BFF: [`PLAN/PLAN_RETO3_BFF.md`](PLAN/PLAN_RETO3_BFF.md).

## Calidad

```bash
npm run typecheck && npm run lint && npm test     # tipos, lint y la suite v2 (≈1 650 pruebas; las de PostgreSQL/RabbitMQ reales corren en la CI)
npm run test:conformidad-v2                        # las 30 operaciones del contrato v2 contra CONFORMANCE_BASE_URL
npm run test:pact                                  # contratos de consumidor (Pact)
cd ecoairlines-web && npm run lint && npm run build
```

- **Arquitectura:** `tests/arquitectura-v2` falla si un MS.G llama a otro, si algo distinto de Offers, Webhooks o el ESB habla
  con Booking, si un BFF llama a algo que no sea un MS de respuesta, si el BFF Móvil carga GraphQL, o si la web usa algo distinto
  de sus dos BFF y la Payment API.
- **Contratos primero:** todo contrato está en [`contract/`](contract); los del grupo (`vuelos-openapi-v2.yaml`,
  `booking-inventory.proto`) no se modifican.
- **CI (GitHub Actions):** tipos, lint, auditoría de dependencias, pruebas con PostgreSQL y RabbitMQ reales, Pact, Playwright y la
  web. Si pasa, se construyen las imágenes ARM64 y se despliegan con `scripts/cloud/desplegar-imagenes.sh <host> <commit>`.
- La app no está en la CI: se verifica en local (tipos y pruebas) y la compila EAS.

## Documentos

| Documento | Contenido |
|-----------|-----------|
| [`ARQUITECTURA.md`](ARQUITECTURA.md) | Componentes, tecnologías, flujos, datos, seguridad, observabilidad y despliegue |
| [`EVENTOS.md`](EVENTOS.md) | CloudEvents, bus RabbitMQ, webhooks a Booking, eventos entrantes y stock |
| [`CRITERIOS.md`](CRITERIOS.md) | Cada requisito de los Retos 2 y 3 con su evidencia y estado |
| [`DEFENSA.md`](DEFENSA.md) | Guía de la defensa del Reto 3: checklist, demostración paso a paso, preguntas probables y limitaciones |
| [`DESPLIEGUE_AZURE.md`](DESPLIEGUE_AZURE.md) | La nube: costos, encender y apagar, desplegar, secretos, problemas frecuentes |
| [`PASOS_FINALES.md`](PASOS_FINALES.md) | Recursos que consume el sistema, hospedaje (decidido: Azure) y pendientes |
| [`PLAN/PLAN.md`](PLAN/PLAN.md) | Plan por fases y **registro de decisiones D1–D62** |
| [`PLAN/PLAN_RETO3_BFF.md`](PLAN/PLAN_RETO3_BFF.md) | Los 4 BFF (D58–D62) |
| [`PLAN/PLAN_RETO3_APP.md`](PLAN/PLAN_RETO3_APP.md) | La app móvil: alcance, decisiones APP-D1–D6 y mejoras |
| [`CAMBIOS.md`](CAMBIOS.md) | Bitácora de cada fase: qué se pidió, cómo se hizo y cómo se verificó |
| [`HALLAZGOS.md`](HALLAZGOS.md) | Hallazgos y preguntas para Booking (serie BKG) |
| [`Informacion_General/Informe_Tecnico_EcoAirlines.pdf`](Informacion_General/Informe_Tecnico_EcoAirlines.pdf) | Informe técnico del proyecto (PDF, 13 páginas): arquitectura, componentes, comunicación, seguridad, pruebas y despliegue |
| [`Informacion_General/Cuaderno.md`](Informacion_General/Cuaderno.md) | Temario de las semanas 7 a 12 aplicado al proyecto y anexo con qué hace cada archivo `.ts`/`.tsx` (con líneas) |
| [`Informacion_General/`](Informacion_General) | Seguridad, pruebas, patrones y diagramas v8 |
| [`CLAUDE.md`](CLAUDE.md) / [`GEMINI.md`](GEMINI.md) | Reglas del programador (Claude) y del auditor (Gemini) |

## Flujo de trabajo

1. Cada fase se propone, se aprueba, se implementa y se verifica (pruebas, navegador, teléfono y nube), y se registra en `CAMBIOS.md`.
2. Los contratos del grupo **no se modifican**: las dudas van a `HALLAZGOS.md` (serie BKG).
3. Gemini audita cada fase; el responsable aprueba antes de cada commit.
