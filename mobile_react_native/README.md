# EcoAirlines — app móvil para clientes (Reto 3, RDA3)

App React Native (Expo SDK 58 + TypeScript) para **clientes** de EcoAirlines: buscar vuelos, reservar y pagar, ver sus reservas,
hacer el check-in y mostrar el pase con código QR. Es un **cliente**: consume solo el **BFF Móvil**
(`/api/bff/movil`, contrato `../contract/bff-movil.openapi.yaml`) y la Payment API para la tarjeta. No modifica nada del backend
(guía `../GUIA_MIGRACION_REACT_NATIVE_SOCIOS_RDA3.md`, §1). Plan: `../PLAN/PLAN_RETO3_APP.md`.

## Rutas reales que usa (tabla §2.1 de la guía)

| Función en la app | Método + ruta | Body / query / cabeceras | Respuesta |
|---|---|---|---|
| Ingresar / crear cuenta | `POST /sesion`, `POST /registro` | `{ email, password }` / `{ fullName, email, password }` | `{ token, expiraEn, usuario }` |
| Aeropuertos | `GET /aeropuertos` | — | `[{ codigo, ciudad, pais }]` |
| Catálogo (buscar) | `POST /vuelos/buscar` | `{ origen, destino, fechaIda, fechaRegreso?, pasajeros }` + `X-Device-Fingerprint` | `{ ofertas: [...] }` (tarifas con **cupos**) |
| Detalle y disponibilidad | la oferta de la búsqueda (no hay ruta aparte) | — | — |
| Retener la oferta | `POST /holds` + `Idempotency-Key` | `{ offerId, selecciones, pasajeros }` | `{ holdId, expiraEn, total }` |
| Pagar (tarjeta) | Payment API `POST /payment-methods` y `POST /payments` (clave pública) | tarjeta → token → monto | `paymentReference` |
| Crear reserva | `POST /reservas` + `Idempotency-Key`, 45 s | `{ holdId, pasajeros, paymentReference }` | `{ bookingId, pnr, estado, total }` |
| Mis reservas | `GET /mis-reservas?limite&cursor` | token | `{ reservas: [... vuelo { estado } ], siguienteCursor }` |
| Voucher (QR) | `GET /reservas/{id}/voucher` | token | `{ pnr, tramos, pasajeros, pases }` |
| Check-in | `POST /reservas/{id}/check-in` + `Idempotency-Key` | — | voucher con los pases |
| Cancelar | `GET …/cotizacion-cancelacion` y `POST …/cancelar` + `Idempotency-Key`, 45 s | `{ quoteId, motivo? }` | `{ estado, reembolso }` |

## Configuración

Copiar `.env.example` a `.env` (no se sube). Las variables `EXPO_PUBLIC_*` quedan dentro del APK: solo URL públicas y la clave
**pública** de la pasarela (`pk_test_…`, la `PAYMENT_PUBLISHABLE_KEY` de `../infra/cloud/.env`). Se prueba contra la **nube**: la VM
debe estar encendida.

## Comandos (PowerShell: un comando por línea, sin `&&`)

```powershell
cd mobile_react_native
npm install
npx tsc --noEmit            # verificación de tipos (obligatoria antes de compilar)
npm test                    # pruebas de normalizadores y reglas
npx expo start              # servidor de desarrollo: escanear el QR con Expo Go
```

Prueba de humo de la capa de API contra la nube (solo lectura): `$env:NUBE = "1"; npx vitest run src/api/nube.smoke.test.ts`.

`npx expo install --check` avisa que `expo` 58.1.0 y `expo-crypto` 58.0.9 son más nuevas: se publicaron el 26/11 y la regla del
proyecto pide versiones con 2 semanas o más. Se actualizan desde el 10/12 (`npx expo install expo expo-crypto`).

## APK con EAS (cuenta gratuita de Expo)

```powershell
npx eas-cli login
npx eas-cli init                                   # vincula el proyecto a tu cuenta (agrega projectId en app.json)
npx eas-cli env:create --environment preview --name EXPO_PUBLIC_PAYMENT_PUBLIC_KEY --value <pk_test_…> --visibility plaintext
npx eas-cli build -p android --profile preview     # al terminar, EAS da el enlace para descargar el APK
```

El `.env` no viaja a la nube de EAS (está en `.gitignore`): por eso la clave pública se registra como variable de EAS
(`eas.json` → perfil `preview` usa el entorno `preview`). Las URL tienen como valor por defecto las de la nube (`src/config.ts`).

**Si cambian las dependencias:** EAS instala con `npm ci` en Linux con Node 22 (npm 10). Un `package-lock.json` generado en
Windows puede omitir dependencias opcionales de otras plataformas y el build falla en «Install dependencies» con
`Missing: … from lock file` (pasó el 29/11 y otra vez el 01/12 con `@emnapi/*`, que trae `vitest`). `lockfile.test.mjs` lo
detecta (`npm test` falla antes de compilar). Se completa el lock con el mismo npm de EAS:

```bash
docker run --rm -v "<ruta de mobile_react_native>:/app" -w /app node:22.23.5 npm install --package-lock-only --before=<hoy menos 14 días>
```

## Estructura

```
App.tsx                      SafeAreaProvider + sesión + navegación
src/config.ts                URL y plazos (20 s lectura, 45 s escritura, sondeo 12 s)
src/api/client.ts            axios: X-Correlation-Id, token, huella, errores ProblemDetails
src/api/movil.ts             las 11 operaciones del BFF Móvil
src/api/pagos.ts             Payment API (tokenizar y autorizar)
src/auth/                    sesión en expo-secure-store y su contexto
src/types/index.ts           tipos y normalizadores tolerantes (guía §4.1)
src/lib/reglas.ts            cancelar, check-in, badge del vuelo, QR, pasajeros y formatos
src/navigation/              native-stack: Buscar → Resultados → Detalle → Confirmación → Voucher; Mis reservas en la cabecera
src/screens/                 Ingreso, Buscar, Resultados, Detalle, Confirmacion, MisReservas, Voucher
```
