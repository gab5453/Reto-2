# DEFENSA — Guía para presentar el Reto 3 (con la base del Reto 2)

Guion para la defensa de EcoAirlines: qué preparar, qué mostrar y en qué orden, y cómo responder las preguntas probables.
Detalle técnico: `ARQUITECTURA.md`, `EVENTOS.md` y `CRITERIOS.md`. Interoperabilidad (semana 12): `Informacion_General/Cuaderno.md`.
Decisiones: `PLAN/PLAN.md` §7 (D1–D62), `PLAN/PLAN_RETO3_BFF.md` y `PLAN/PLAN_RETO3_APP.md` (APP-D1–D6).

---

## 1. El mensaje en un minuto

> EcoAirlines pasó de un monolito en 4 capas a **microservicios en TypeScript** que integran **REST, gRPC, SOAP, GraphQL y
> mensajería con CloudEvents**. Booking nos vende vuelos por el **contrato v2 del grupo**, sin cambios desde el Reto 2. En el
> **Reto 3** cada tipo de cliente tiene **su propio BFF** (Booking, web, administración y móvil) y el cliente final tiene una **app
> React Native** que compra, elige asiento, hace check-in y muestra el pase con QR. Todo habla los mismos estándares (OpenAPI,
> CloudEvents, ProblemDetails, RFC 3339, ISO 4217), cada compra es **una saga** con compensación que se sigue con **un solo
> correlation ID**, y todo corre en **Azure** por menos de US$1 al día.

---

## 2. Antes de la defensa (checklist)

| Cuándo | Qué | Cómo |
|--------|-----|------|
| Días antes | Preguntar a Booking si ya activaron sus webhooks (BKG-15) | Si no, decirlo como limitación (§5) |
| El día anterior | Confirmar crédito de Azure | Portal → «Education» (`DESPLIEGUE_AZURE.md` §3.4) |
| El día anterior | Instalar en el teléfono el **APK más reciente** (enlace de EAS) y probar una compra | `npx eas-cli build -p android --profile preview` en `mobile_react_native/` |
| **1 h antes** | **Encender la VM** (tras días apagada, Ubuntu aplica parches y responde lento al principio) | `az vm start -g rg-ecoairlines-reto2 -n vm-ecoairlines-reto2` |
| 1 h antes | Si cambiaste de red, autorizar tu IP para SSH (la IP del proveedor cambia seguido) | `curl https://api.ipify.org` y `DESPLIEGUE_AZURE.md` §6 |
| 30 min antes | Comprobar el nodo | `curl https://ecoairlines-reto2.northcentralus.cloudapp.azure.com/api/v2/vuelos/health` → `"status":"HEALTHY"` |
| 30 min antes | Abrir en pestañas: la web, el panel **Administración → Reservas**, Swagger (`/api/docs/`), Grafana (`/grafana/`) | Web: `admin@ecoairlines.test` / `EcoAdmin2026`. Grafana: `GRAFANA_ADMIN_PASSWORD` de `infra/cloud/.env`. **No proyectar ese archivo** |
| 30 min antes | Teléfono: la app con sesión iniciada en una cuenta de cliente; la PWA instalada con un pase ya abierto una vez | Ver §3, pasos 3 y 8 |
| Al terminar | **Apagar la VM** (si no, sigue cobrando hasta las 23:00) | `az vm deallocate -g rg-ecoairlines-reto2 -n vm-ecoairlines-reto2` |

---

## 3. Guion de demostración (≈ 20 min)

### Paso 1 — La arquitectura (2 min)
Mostrar `PLAN/arquitectura-microservicios-v8.png`. Recorrerlo de arriba abajo: **3 clientes** (Booking, web, app) → Caddy → gateway
(solo enruta y revisa el token) → **4 BFF** → 5 MS de respuesta → ESB → 9 MS.G con su base cada uno. Señalar **dónde está cada
tecnología** (§3 de ARQUITECTURA).

### Paso 2 — Booking compra por el contrato v2 (2 min)
En Git Bash (el secreto es `BOOKING_CLIENT_SECRET` de `infra/cloud/.env`):
```bash
U=https://ecoairlines-reto2.northcentralus.cloudapp.azure.com/api/v2
TOKEN=$(curl -s -u "BOOKING_PROTOTIPO:$SECRETO" -d grant_type=client_credentials $U/oauth2/token | sed 's/.*"access_token":"\([^"]*\)".*/\1/')
curl -s -X POST $U/vuelos/search -H "Authorization: Bearer $TOKEN" -H 'Content-Type: application/json' \
  -H 'X-Correlation-Id: corr-defensa-001' \
  -d '{"itineraries":[{"origin":"UIO","destination":"GYE","departureDate":"<fecha de mañana>"}],"passengers":{"adults":1}}'
```
O desde Swagger (`/api/docs/`) con «Authorize». Puntos a decir: el token es **OAuth2 `client_credentials`**; el
`X-Correlation-Id` vuelve igual en la respuesta; un recurso ajeno responde `404`. **El contrato v2 no cambió en el Reto 3.**

### Paso 3 — La app móvil compra un vuelo (4 min) — el centro del Reto 3
Proyectar el teléfono (o mostrarlo en la cámara):
1. **Inicio:** buscar UIO → GYE. Señalar que solo aparecen las clases con cupo y el estado del vuelo con su color.
2. **Confirmación:** encender **«Viajo yo»** (copia el perfil guardado en Cuenta; es opcional porque quien compra no siempre viaja).
   En **Asientos (opcional)** elegir uno: el mismo mapa que la web (pasillo, ocupados, espacio extra).
3. **Pagar** con la tarjeta de prueba. Decir: la tarjeta va del teléfono a la Payment API; a nuestros servicios solo llega la
   `paymentReference`. Un doble toque o un corte de red **no cobra dos veces**: la `Idempotency-Key` es la misma mientras la
   intención sea la misma.
4. **Voucher:** el número de boleto de cada pasajero, **check-in** y el pase con su **QR**.
5. **Cuenta → Cerrar sesión:** varias personas pueden comprar desde el mismo teléfono; la sesión está cifrada (`expo-secure-store`).

### Paso 4 — El panel la ve aparecer sola (1 min)
Volver a la pestaña **Administración → Reservas**, sin recargar: en ≤ 15 s aparece la reserva recién hecha en la app (canal **Web**: la
app es un cliente directo, como la web), con su PNR y su estado. Decir: el panel consulta solo la primera página cada 15 s mientras la pestaña está visible; el módulo
administrativo sigue operativo y se queda en la web (la guía RDA3 prohíbe migrarlo al teléfono).

### Paso 5 — Una compra = una traza (2 min)
Grafana → Explore → Tempo → buscar por el correlation ID de la compra (o **Administración → Telemetría**). Mostrar que la traza
cruza **gateway → BFF Móvil → MS.Reservas → ESB → Offers (gRPC) → Bookings**, y en Loki los logs con el mismo `correlation_id`.
Si algo falla en la app, el mensaje trae ese mismo ID como **«código de soporte»**.

### Paso 6 — Interoperabilidad (2 min, semana 12)
Con un mismo dato, mostrar los tres niveles (Cuaderno, «Semana 12»):
- **Técnica:** la misma compra viajó por HTTPS/REST (app), gRPC (ESB → Offers) y AMQP (eventos).
- **Sintáctica:** abrir `contract/bff-movil.openapi.yaml` y `contract/vuelos-openapi-v2.yaml`: dinero como texto decimal con moneda
  ISO 4217, fechas RFC 3339, errores RFC 7807.
- **Semántica:** el mapa de asientos de Booking (`cabins → rows → seats`, `isAvailable`) y el de la app
  (`cabinas → filas → asientos`, `disponible`): **otra forma, el mismo significado**. Y los estados: `CANCELLED` significa lo mismo
  para Booking, la web y la app porque sale del contrato del grupo.

### Paso 7 — Resiliencia (2 min)
- **Stock:** Administración → Operaciones o `GET /vuelos/health`: el stock se envía a Booking en cada cambio; si Booking se cae,
  **la venta no se detiene**: se reintenta.
- **Alerta real** (opcional, por SSH): detener un servicio, mostrar `ServicioCaido` en Grafana a los ~75 s y el nodo `DEGRADED`;
  en la app, intentar cancelar una reserva (PostSale está detenido) muestra el error con su código de soporte (*circuit breaker*:
  responde rápido en vez de colgarse), mientras buscar y comprar siguen funcionando.
  Volver a levantarlo.
  ```bash
  ssh -p 2222 azureuser@ecoairlines-reto2.northcentralus.cloudapp.azure.com
  cd ~/reto2/infra && alias dc='docker compose -f docker-compose.yml -f cloud/docker-compose.cloud.yml --env-file cloud/.env'
  dc stop ms-g-post-sale     # … mostrar la alerta …     dc start ms-g-post-sale
  ```

### Paso 8 — PWA sin conexión (1 min, si hay tiempo)
En el teléfono: activar el **modo avión**, abrir EcoAirlines desde el ícono → «Viajes guardados» → el pase con su QR.
Decir qué se guarda (lo mínimo para abordar) y qué **nunca** (token, documento, tarjeta, salud), y que «Salir» lo borra (D52).

### Paso 9 — SOAP y gRPC por dentro (si lo piden)
- **SOAP:** `contract/ms-g-post-sale.wsdl`. En la VM: `curl -s http://localhost:4008/?wsdl | head` (no es público, a propósito).
- **gRPC:** `contract/ms-g-offers.proto` y la traza del paso 5 (los spans de gRPC entre el ESB y Offers).

---

## 4. Preguntas probables

### Reto 3

**¿Por qué un BFF por cliente y no una sola API para todos?**
Cada cliente necesita otra cosa: Booking, el contrato v2 exacto; la web, GraphQL con los campos de cada pantalla; el panel, datos de
todos los canales; el teléfono, respuestas pequeñas. Con un BFF por cliente, un cambio para la app no puede romper a Booking.
El gateway quedó como portero: solo enruta y revisa el token (D58–D62).

**¿Por qué el BFF Móvil es REST y no GraphQL como la web?**
Por el teléfono: vistas ya armadas (una petición por pantalla), sin cargar un motor GraphQL en la app y fáciles de cachear y de
limitar por dispositivo (D60).

**La guía RDA3 prohíbe tocar el backend. ¿Por qué cambiaron el BFF Móvil?**
Es un desvío consciente y aprobado (APP-D6). Para elegir asiento, ver el boleto y usar el perfil, la app necesitaba datos que ya
existían en los MS de respuesta (la web los usa), pero que el BFF Móvil no exponía. Cambió **solo** el BFF Móvil, de forma aditiva
(1.0.0 → 1.1.0): el contrato v2, los microservicios, el ESB y las bases no cambiaron, y Booking no se enteró. Está documentado en
`PLAN/PLAN_RETO3_APP.md` §7.

**¿Y la barra inferior, si la guía la prohíbe?**
También es un desvío aprobado (APP-D5): la guía prohíbe inventar secciones; las tres pestañas (Inicio, Reservas, Cuenta) existen de
verdad. No agregamos «Facturas» porque EcoAirlines no factura.

**¿Qué es interoperabilidad semántica en su proyecto? Un ejemplo.**
Que un dato signifique lo mismo en todos lados. El dueño de una reserva sale del token como `partner:<client_id>:<X-User-Id>`: el
usuario 7 de Booking y el usuario 7 de otro socio nunca se confunden. Otro: un error de gRPC `DEADLINE_EXCEEDED` y un `soap:Fault`
sin respuesta llegan al cliente como el mismo `503 PROVIDER_UNAVAILABLE`, porque el cliente decide por el `code`, no por el
protocolo.

**¿Qué pasa si se corta la red justo al pagar en la app?**
La app reintenta con la **misma** `Idempotency-Key` y el ESB devuelve la respuesta ya guardada: no hay doble cobro ni doble reserva.
Si el servidor **rechazó** la operación (por ejemplo, el asiento lo tomó otro), la app usa una clave nueva en el siguiente intento:
el ESB guarda también los rechazos, y con la misma clave repetiría el error (hallazgo de M3).

**¿Por qué no se puede cambiar el nombre de la cuenta?**
Ningún canal tiene esa operación (tampoco la web). El nombre de la cuenta solo se muestra en la cabecera; boletos, pases y reservas
usan los datos del **pasajero**, que sí se editan o se toman del perfil de viajero. Agregarlo tocaría Identity, el ESB, un MS y los
BFF: quedó fuera del alcance a propósito.

### Base del Reto 2

**¿Era necesario pasar a microservicios?**
Técnicamente no: la carga es mínima y el monolito ya tenía los dominios aislados. Lo hicimos porque el objetivo es **integrar
tecnologías distintas**, y eso solo tiene sentido entre procesos separados (PLAN §1). Lo hicimos contenido: librería común, una sola
receta de imagen para todos, un `docker compose up`, y migración por fases.

**¿Para qué un ESB si hay microservicios?**
Para que los MS.G **no se conozcan entre sí**: toda coordinación (sagas, composición) vive en un lugar. Una prueba de
arquitectura falla si un MS.G llama a otro.

**¿Qué pasa si falla un paso a mitad de una compra?**
La saga compensa en orden inverso: libera asientos y referencia de pago, anula o reembolsa, y publica `booking.failed`. El
estado de cada saga está en `saga_log`, así que un reinicio no la deja a medias.

**¿Y si Booking manda el mismo evento dos veces, o dos clientes piden el mismo asiento?**
Cuatro capas (EVENTOS §5): `inbound_events` por `id`, sagas idempotentes, referencia de pago única y cambio de estado del
asiento atómico en Offers. Lo último no es idempotencia: es control de concurrencia.

**¿Cómo cumplen el timeout de 5 s de Booking?**
Las sagas tienen un plazo de 3,5 s; si no alcanzan, responden `202` con el estado pendiente y terminan en segundo plano por
una cola diferida. El health se sirve desde caché (< 1 s).

**¿Por qué una VM y no Kubernetes o Container Apps?**
Por costo (D48): con un servicio siempre encendido por componente, Container Apps costaba US$100–130 al mes, más que todo el
crédito (US$90). La VM cuesta ≈US$0,034 por hora y se apaga entre pruebas.

**¿Por qué el contrato pedía gRPC para el stock y ustedes usan REST?**
Porque **Booking** publicó ese canal en Azure el 03/11 para todos los equipos; su servidor gRPC nunca fue alcanzable desde
Internet (BKG-13). El gRPC quedó como alternativa en el código (D53). Nuestro requisito de gRPC lo cumple el ESB → Offers.

**¿Cómo protegen los datos?**
Tres tipos de token RS256 con JWKS; el dueño sale del token, nunca del cuerpo; tarjetas solo en la Payment API; la asistencia
médica no sale en webhooks, logs, trazas **ni llega a la app**; secretos derivados o cifrados; solo Caddy es público en la VM.

---

## 5. Limitaciones (decirlas antes de que las encuentren)

| Limitación | Por qué | Qué se hizo |
|------------|---------|-------------|
| Webhooks y eventos de Booking aún no en real | Booking los activa «en unos días» desde el 03/11 (BKG-15) | Probados de punta a punta con `booking-simulado` |
| Una sola VM de 4 GiB | Presupuesto (D48) | Reinicio automático y alertas. Recrear todos los contenedores a la vez la exige: el 01/12 un servicio tardó en su chequeo de salud y el gateway no arrancó; repetir el despliegue lo resolvió |
| Respaldo de las bases manual | No se programó | Procedimiento en `DESPLIEGUE_AZURE.md` §7.5 |
| Dos desvíos de la guía RDA3 (barra inferior y BFF Móvil 1.1.0) | Aprobados por el responsable (APP-D5, APP-D6) | Justificados arriba; el contrato v2 y el resto del backend no cambiaron |
| La app no está en la CI | La CI cubre backend y web | Se verifica en local (`tsc`, 40 pruebas) y la compila EAS |
| El panel se actualiza cada 15 s (no al instante) | Sin suscripción de reservas en el BFF Admin; consultar es más simple y no cambia el contrato | Para el panel basta; una suscripción sería una mejora futura |
| La VM se apaga a las 23:00 | Cuidar el crédito | Encender antes de cada prueba con Booking |
| Auditoría externa pendiente | — | Ver `CRITERIOS.md` §6 |
