# PLAN — Reto 3 (RDA3): app móvil React Native para clientes de EcoAirlines

| | |
|---|---|
| Fecha | 29/11/2026 |
| Estado | **Terminado (29/11)**: APP-0 a APP-5 ✅; APK probado en un celular real; commit `a6b6199` (§6). **Mejoras (01/12, §7):** M1 ✅, M2 ✅ (BFF Móvil 1.1.0 desplegado con `d6f8e71`) y M3 ✅ (probado en Expo Go); falta el APK nuevo |
| Guía | `GUIA_MIGRACION_REACT_NATIVE_SOCIOS_RDA3.md` (Expo + TypeScript; socio de **Vuelos**, §7) |
| Qué es | Una app **solo para el cliente**: lo esencial de la parte de clientes de la web, resumido para gastar pocos recursos en teléfonos de gama baja. Consume **solo** el BFF Móvil (`/api/bff/movil`, `contract/bff-movil.openapi.yaml`) y la Payment API para la tarjeta |
| Qué NO cambia | **Nada fuera de `mobile_react_native/`** (regla de oro de la guía, §1): ni el backend, ni los contratos, ni Compose, ni la CI. Los 4 BFF ya están desplegados (`PLAN/PLAN_RETO3_BFF.md`) |
| Costo | US$0 de Azure aparte de la VM encendida mientras se prueba (≈US$0,034/h). Expo Go y la cuenta de Expo son gratis; EAS da compilaciones gratuitas al mes |

---

## 1. Decisiones (29/11)

| # | Decisión | Elegido | Motivo |
|---|---|---|---|
| APP-D1 | ¿Dónde vive la sesión? | **`expo-secure-store`** (aprobada por el responsable) | Token cifrado en el teléfono hasta que vence (1 h) o el usuario sale, como `sessionStorage` en la web. Ahí también va la huella del dispositivo (`X-Device-Fingerprint`, un UUID por instalación) |
| APP-D2 | ¿Contra qué API se prueba? | **La nube** (`https://ecoairlines-reto2.northcentralus.cloudapp.azure.com/api/bff/movil`) | El Docker local publica el gateway solo en `127.0.0.1`: el teléfono no lo alcanza, y cambiarlo sería tocar `infra/`. La guía también pide la URL vigente de Azure (§5.2). La VM debe estar encendida al probar |
| APP-D3 | ¿Qué se deja fuera respecto a la web? | Elegir asiento, maletas, cambio de fecha, perfil, asistencia médica, PWA sin conexión y todo el panel | Menos pantallas y menos peticiones. El asiento se asigna solo en el check-in. Todo eso sigue en la web |
| APP-D4 | ¿Qué versión de Expo? | **SDK 58** (`expo@58.0.25`, del 12/11) y las librerías nativas que elija `npx expo install` para ese SDK, todas con ≥2 semanas | Es el SDK actual: Expo Go (Play Store) solo abre el SDK más reciente |

**Ajuste previo (hecho el 29/11, `4988b61`):** el ESLint de la raíz ignora `mobile_react_native/`, para que la app no rompa la CI.

---

## 2. Tabla §2.1 de la guía: las rutas reales (solo lectura del contrato)

URL base: `EXPO_PUBLIC_API_URL` = `https://…/api/bff/movil`.

| Función en la app | Método + ruta real | Body / query / cabeceras | Respuesta |
|---|---|---|---|
| Iniciar sesión / registrarse | `POST /sesion`, `POST /registro` | `{ email, password }` / `{ fullName, email, password }` | `{ token, expiraEn, usuario { nombre, email } }` |
| Aeropuertos (selectores) | `GET /aeropuertos` (público) | — | `[{ codigo, ciudad, pais }]` |
| Catálogo = buscar vuelos | `POST /vuelos/buscar` | `{ origen, destino, fechaIda, fechaRegreso?, pasajeros }` + `X-Device-Fingerprint` | `{ ofertas: [{ offerId, total, itinerarios: [{ salida, llegada, escalas, duracionMinutos, vuelos, tarifas: [{ cabina, marca, total, cupos }] }] }] }` |
| Detalle y disponibilidad | (no hay ruta aparte: la oferta de la búsqueda trae sus tarifas con **cupos**) | — | — |
| Retener la oferta | `POST /holds` + `Idempotency-Key` | `{ offerId, selecciones, pasajeros }` | `{ holdId, expiraEn, total }` |
| Pago (tarjeta) | Payment API: `POST /payment-methods` y `POST /payments` (clave pública `pk_test`) | tarjeta → token → autorizar el monto | `paymentReference` |
| Crear reserva | `POST /reservas` + `Idempotency-Key`, **45 s** | `{ holdId, pasajeros: [PassengerItem], paymentReference }` | `201`/`202` `{ bookingId, pnr, estado, total }` |
| Mis reservas | `GET /mis-reservas?limite&cursor` | token | `{ reservas: [{ …, salida, vuelo { numero, estado, demoraMinutos } }], siguienteCursor }` |
| Voucher (QR) | `GET /reservas/{id}/voucher` | token | `{ pnr, tramos, pasajeros, pases: [{ asiento, puerta, codigo, tipoCodigo }] }` |
| Check-in | `POST /reservas/{id}/check-in` + `Idempotency-Key` | — | el voucher con los pases |
| Cancelar | `GET …/cotizacion-cancelacion` y `POST …/cancelar` + `Idempotency-Key`, **45 s** | `{ quoteId, motivo? }` | `{ estado, reembolso }` |

---

## 3. Pantallas (navegación `native-stack`, sin pestañas, §1.1)

```
Ingreso (login / registro)
   └─► Buscar (origen, destino, fechas, pasajeros) ──► Resultados (catálogo) ──► Detalle (tarifa por tramo)
                                                                                    └─► Confirmación (pasajeros + tarjeta) ──► Voucher (QR)
   «Mis reservas» en la cabecera ──► Mis reservas ──► Voucher (QR · check-in · cancelar)
```

| Pantalla | Qué hace | Reglas de la guía que aplica |
|---|---|---|
| Ingreso | Login y registro (solo clientes; un ADMIN recibe el mensaje del BFF) | §5.2: token en `Authorization: Bearer` |
| Buscar | Selectores de aeropuertos de la API (**origen ≠ destino**), fechas con `DateTimePicker` (`minimumDate` hoy), ida o ida y vuelta, contadores de pasajeros (≥ 1 adulto, **infantes ≤ adultos**, máx. 9) | §7 Vuelos |
| Resultados | `FlatList` con los 4 estados (cargando, error con **Reintentar**, vacío «No hay vuelos disponibles», datos), **pull-to-refresh** y **sondeo cada 12 s** que se detiene al salir; si el sondeo falla, se conserva lo último | §1.1 (sin mocks), §6.D |
| Detalle | Itinerarios con horario, escalas y duración; **solo las cabinas con cupos** (ya filtradas por el BFF) | §7 Vuelos |
| Confirmación | Retiene la oferta (cuenta regresiva del hold), formulario de cada pasajero, tarjeta con «Usar tarjeta de prueba», **un** `POST /reservas` con la clave de idempotencia del intento (`useRef`), botón deshabilitado mientras envía (doble toque = una reserva) | §1.1 (sin carrito), §5.1 |
| Mis reservas | Lista con **badge** del estado del vuelo (A tiempo, Demorado, En vuelo, Cancelado), pull-to-refresh y sondeo de 12 s con `epochRef` (una respuesta vieja no repinta una reserva recién cancelada) | §6.C, §6.D, §7 |
| Voucher | QR con `react-native-qrcode-svg`: el **código del pase** (BCBP) si ya hizo check-in, si no `BOOKING-RESERVA:<PNR>`. Botón **Check-in** (desde 48 h antes de la salida) y **Cancelar** (si el vuelo no salió: muestra la cotización y el backend decide) | §6.A, §6.B |

**Regla de cancelación (§6.A):** nuestra política **no** es de 24 h: se puede cancelar hasta la salida y el reembolso depende de la
tarifa (lo calcula Post-sale). La app ofrece cancelar si la salida es futura y la reserva está activa, y siempre muestra la
cotización antes de confirmar.

---

## 4. Código (`mobile_react_native/`, estructura de la guía §4)

```
mobile_react_native/
├── App.tsx · app.json · eas.json (APK, perfil preview) · .env.example · .gitignore (el de la guía §2)
└── src/
    ├── config.ts                 EXPO_PUBLIC_API_URL, EXPO_PUBLIC_PAYMENT_API_URL, EXPO_PUBLIC_PAYMENT_PUBLIC_KEY (pública)
    ├── api/client.ts             axios: Content-Type/Accept, X-Correlation-Id por petición, token, huella; 20 s / 45 s; mensajeDeError (detail del ProblemDetails)
    ├── api/movil.ts              una función por operación de la tabla §2
    ├── api/pagos.ts              Payment API (tokenizar y autorizar)
    ├── auth/sesion.ts            expo-secure-store (APP-D1)
    ├── types/index.ts            tipos + normalizadores tolerantes (aNumero, extraerLista, normalizarOferta…), sin `any`
    ├── lib/reglas.ts             puedeCancelar, puedeHacerCheckIn, badge del vuelo, totales (funciones puras, con pruebas)
    ├── navigation/AppNavigator.tsx
    └── screens/                  Ingreso, Buscar, Resultados, Detalle, Confirmacion, MisReservas, Voucher
```

Prohibido (§1.1): carrito, mocks o valores inventados (un precio ausente se muestra «Precio no disponible»), pantallas de
administración, pestañas inferiores, claves secretas en la app (solo la `pk_test` pública).

---

## 5. Fases

| Fase | Qué | Cómo se verifica |
|---|---|---|
| **APP-0** | Crear el proyecto Expo SDK 58 (TypeScript), dependencias con ≥2 semanas (`npx expo install`), `.gitignore`, `.env.example`, `eas.json` | `npx tsc --noEmit` y `npx expo install --check` sin errores; `git status` solo en `mobile_react_native/` |
| **APP-1** | Base: config, cliente HTTP, tipos y normalizadores, sesión, navegación, pantalla de Ingreso | Pruebas unitarias de normalizadores y reglas; login real contra la nube |
| **APP-2** | Buscar, Resultados (sondeo y pull-to-refresh) y Detalle | Búsqueda real contra la nube; estados vacío y error |
| **APP-3** | Confirmación: hold, pasajeros, tarjeta, reserva y Voucher | Compra real con la tarjeta de prueba; doble toque = una reserva |
| **APP-4** | Mis reservas, check-in y cancelación | Check-in y cancelación reales; el estado no «rebota» con el sondeo |
| **APP-5** | Checklist §10, prueba en tu celular con **Expo Go**, APK con EAS (`eas build -p android --profile preview`, con tu cuenta) y la **guía de uso de Expo Go** para ti | Todo el checklist marcado; APK instalado en un celular real |

Al final: una entrada en `CAMBIOS.md` y un commit (lo que va fuera de `mobile_react_native/`, solo documentación, se sube aparte
cuando termine el RDA3).

---

## 6. Resultado (29/11)

**Hecho:** `mobile_react_native/` (commit `a6b6199`, 35 archivos, nada fuera de la carpeta). Expo SDK 58 (`expo@58.0.25`) y
todas las librerías con ≥ 2 semanas. Las 7 pantallas del §3 y la tabla §2.1 en `mobile_react_native/README.md`.

**Cambios pedidos por el responsable al probarla (29/11):**
1. **Logo:** la hoja de la web en SVG (ingreso y cabecera), la paleta de colores de la web y el ícono del lanzador (normal y
   adaptativo de Android) generados desde los íconos de la web.
2. **El botón «Pagar» quedaba tapado** por la barra de navegación de Android (edge-to-edge en Android 15): todas las pantallas con
   scroll reservan ese alto (`useRellenoInferior`). Error mío: no lo había previsto.
3. **Fecha de nacimiento con calendario**, limitado a las fechas válidas para el tipo de pasajero el día del vuelo (las mismas
   reglas del backend: adulto ≥ 15, joven 12–14, niño 2–11, infante < 2 también el día del último vuelo; nunca futura). También el
   vencimiento del pasaporte (no antes del último vuelo) y la cédula ecuatoriana se validan en la app antes de enviar (mismo algoritmo
   del backend; comparado en 60 000 números al azar).

**APK (APP-5):** EAS, perfil `preview`, con la cuenta del responsable; la clave pública de la pasarela como variable de EAS (el
`.env` no viaja). El primer build falló en «Install dependencies»: el `package-lock.json` generado en Windows (npm 11) omitía
`@emnapi/core` y `@emnapi/runtime` (opcionales de otra plataforma, vía `vitest`) y el `npm ci` de EAS (Linux, Node 22, npm 10) los
exige. Reproducido en Docker con `node:22.23.5` y corregido completando el lock con ese npm (solo esas 2 entradas; ninguna versión
cambió). El segundo build funcionó y el APK se probó en un celular real.

**Checklist §10 de la guía:**

| Punto | Resultado |
|---|---|
| `git status` sin cambios fuera de `mobile_react_native/` | ✅ (el ajuste de ESLint y este plan se subieron antes de empezar) |
| Tabla §2.1 completa y solo esas rutas | ✅ (`README.md` de la app; 11 operaciones del BFF Móvil + Payment API) |
| `[]` → estado vacío con **Reintentar**, sin datos falsos | ✅ (`EstadoLista` en `ListEmptyComponent`; normalizadores sin valores inventados) |
| Lo creado en Azure aparece sin reinstalar | ✅ (sondeo de 12 s y pull-to-refresh en Resultados y Mis reservas) |
| Doble toque en «Confirmar» = una sola reserva | ✅ (`Idempotency-Key` por intención con `useRef` + bloqueo mientras envía; replay del ESB) |
| Sin carrito ni administración | ✅ (revisado en el código; un ADMIN no puede ingresar a la app) |
| `npx tsc --noEmit` sin errores y APK en un celular real | ✅ |

**Verificación:** `tsc --noEmit` sin errores; 23 pruebas unitarias (normalizadores, reglas de cancelación, check-in, badge, QR,
pasajeros, edades y cédula); prueba de humo de la capa de API contra la nube (`NUBE=1`); bundle de Android con Metro; APK en un
celular real.

**Pendiente menor:** desde el 10/12 actualizar `expo` a 58.1.x y `expo-crypto` a 58.0.9 (hoy tienen menos de 2 semanas) para que
`npx expo install --check` quede limpio.

---

## 7. Mejoras (01/12): guía de vuelos de Booking y pedidos del responsable

**Origen:** Booking envió `guia-reto3-app-movil-vuelos.md` (la escribió el equipo que hizo la app de Booking en Flutter, sobre
`booking-core-api` y Supabase). Se comparó con la app: lo de Supabase, `booking-core-api/api/v1` y `seat-locks` es de SU app (el
contrato v2 del grupo no tiene `seat-locks`); el resto aplica y casi todo ya se cumplía. El responsable pidió además un botón para
cerrar sesión (varias personas pueden comprar desde el mismo teléfono).

**Decisiones (01/12):**
- **APP-D5, barra inferior:** solo **Inicio · Reservas · Cuenta**. La guía de vuelos la recomienda; la guía oficial RDA3 §1.1
  prohíbe pestañas y secciones inventadas. El responsable eligió la barra con tres pestañas que existen de verdad (sin «Facturas»).
  Se desvía de la guía oficial a conciencia.
- **APP-D6, asientos, boleto y perfil:** se agregan. Cambia **solo el BFF Móvil** (contrato 1.1.0): todo ya existía en los MS de
  respuesta (la web lo usa). No cambian los MS de respuesta, el ESB, los MS.G, las bases ni el contrato v2. El **gateway** no cambia
  su código, pero se **redespliega**: su imagen lleva una copia del contrato móvil y con ella arma la tabla de rutas al arrancar.

| Fase | Qué | Estado |
|---|---|---|
| **M1** (app) | Pestañas Inicio · Reservas · Cuenta; **cerrar sesión** con confirmación (Cuenta); «Continuar» y «Pagar» **fijos abajo**; **código de soporte** (`correlation_id`) en cada error; «cancelada» solo si el servidor responde `CANCELLED`; el sondeo de Mis reservas ya no pierde las páginas de «Ver más»; el pago reutiliza su intento (token y clave) si se reintenta con la misma tarjeta; filas que pasan a dos líneas con letra grande; margen real de la barra de estado. Prueba nueva `lockfile.test.mjs` (el `npm install` de Windows volvió a quitar `@emnapi/*` del lock) | ✅ 28 pruebas |
| **M2** (BFF Móvil 1.1.0) | `tramos` con `segmentId` en cada itinerario; `GET /ofertas/{offerId}/asientos` (solo la cabina pedida); `boletos` en el voucher; `GET` y `PUT /perfil` sin la asistencia médica. **Hallazgo:** MS.G.Customers reemplaza el perfil completo: el BFF lee el actual y conserva la asistencia guardada en la web; si no puede leerlo (no es 404), no guarda | ✅ 45 pruebas del BFF, 1 650 en la suite |
| **M3** (app) | Perfil opcional en Cuenta; «Viajo yo: usar mi perfil» (apagado por defecto: quien compra no siempre viaja); elegir asiento opcional; número de boleto en el voucher. **Hallazgo:** el ESB guarda también las respuestas 4xx bajo la `Idempotency-Key`; si el cliente corregía algo tras un rechazo y reintentaba con la misma clave, recibía `IDEMPOTENCY_KEY_REUSED`. Ahora la clave va por **intención** (`lib/idempotencia.ts`: misma clave solo con el mismo cuerpo) y se renueva tras un rechazo (`operacionRechazada`: 4xx salvo 429 y la petición en curso) en retener, reservar, check-in y cancelar | ✅ 40 pruebas, `tsc`, `expo export`; probado en Expo Go contra la nube |

**Fuera de alcance (01/12):** el **nombre de la cuenta** (el de Identity, en la cabecera de Cuenta) no se puede editar: ningún
servicio tiene esa operación, tampoco la web. Agregarla tocaría Identity, el ESB, un MS de respuesta y los BFF, fuera de APP-D6.
No afecta las compras: boletos, pases y reservas usan los datos del **pasajero** (editables o tomados del perfil de viajero, que es
otro dato y puede tener otro nombre). Lo decidió el responsable.
