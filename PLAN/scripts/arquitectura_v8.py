"""Arquitectura de microservicios v8 de EcoAirlines (Reto 2): como está implementada (29/11/2026).
Base: la v7 (15/11); lo rojo de la v7 pasa a negro. En rojo, lo nuevo desde la v7: los 4 BFF (PLAN/PLAN_RETO3_BFF.md, D58–D62):
Booking (la fachada REST del gateway), Web y Admin (GraphQL, contenedores propios) y Móvil (REST, sin GraphQL); el gateway ya no
resuelve GraphQL, solo enruta; la web usa sus dos BFF; la app React Native del Reto 3 (siguiente) usará solo el BFF Móvil."""
import sys
import matplotlib
matplotlib.use("Agg")
import matplotlib.pyplot as plt
from matplotlib.patches import FancyBboxPatch, Ellipse, Rectangle

OUT = sys.argv[1]
NEW = "#d32f2f"      # nuevo desde la v7
BLUE = "#1f5fa6"
ORANGE = "#d35400"
PURPLE = "#5b3fb0"
TEAL = "#138a72"
BROWN = "#795548"    # integración con Booking (sistema externo)
GRAYL = "#555555"
DASH = (0, (4, 3))
DOT = (0, (2, 2))
DASHDOT = (0, (6, 2, 1.5, 2))

fig, ax = plt.subplots(figsize=(34.5, 28.5))
ax.set_xlim(0, 146)
ax.set_ylim(-25.0, 98)
ax.axis("off")


def box(x, y, w, h, fc, ec, lw=1.6, ls="-", r=0.8, z=1):
    ax.add_patch(FancyBboxPatch((x, y), w, h, boxstyle=f"round,pad=0,rounding_size={r}", fc=fc, ec=ec, lw=lw, ls=ls, zorder=z))


def path(points, color, ls="-", lw=1.7, arrow=True, both=False, label="", lseg=0, lfrac=0.5, fs=8.5):
    xs, ys = zip(*points)
    ax.plot(xs, ys, color=color, lw=lw, ls=ls, zorder=3)
    for tip, tail, on in ((points[-1], points[-2], arrow), (points[0], points[1], both)):
        if on:
            ax.annotate("", xy=tip, xytext=tail, zorder=4,
                        arrowprops=dict(arrowstyle="-|>", color=color, lw=lw, shrinkA=0, shrinkB=0, mutation_scale=15))
    if label:
        (x1, y1), (x2, y2) = points[lseg], points[lseg + 1]
        ax.text(x1 + (x2 - x1) * lfrac, y1 + (y2 - y1) * lfrac, label, fontsize=fs, color=color, ha="center", va="center",
                zorder=6, bbox=dict(fc="white", ec="none", pad=0.4))


def cylinder(x, y, w, h, label):
    ec = "#555555"
    ax.add_patch(Rectangle((x, y), w, h, fc="#efeee6", ec="none", zorder=2))
    ax.plot([x, x], [y, y + h], color=ec, lw=1.3, zorder=2)
    ax.plot([x + w, x + w], [y, y + h], color=ec, lw=1.3, zorder=2)
    ax.add_patch(Ellipse((x + w / 2, y), w, 0.9, fc="#efeee6", ec=ec, lw=1.3, zorder=2))
    ax.add_patch(Ellipse((x + w / 2, y + h), w, 0.9, fc="#f7f6f0", ec=ec, lw=1.3, zorder=2))
    ax.text(x + w / 2, y + h / 2 - 0.1, label, ha="center", va="center", fontsize=9.5, fontweight="bold", zorder=3)


def lines_at(x, y0, step, items, fs, base="#333333"):
    for i, (t, new) in enumerate(items):
        ax.text(x, y0 - i * step, t, ha="center", fontsize=fs, zorder=4,
                color=NEW if new else base, fontweight="bold" if new else "normal")


ax.text(73, 96.6, "EcoAirlines — Arquitectura de microservicios (v8): los 4 BFF antes del Reto 3 (29/11/2026)",
        ha="center", fontsize=21, fontweight="bold")
ax.text(73, 94.6, "Base: la v7. En rojo, lo nuevo desde la v7: un BFF por tipo de cliente (D58–D62) — Booking (fachada REST del gateway) · Web y Admin "
        "(GraphQL, contenedores propios) · Móvil (REST compacto, sin GraphQL) — y el gateway ya no resuelve GraphQL: solo autentica, limita y ENRUTA",
        ha="center", fontsize=11.5, color=NEW)

# ================= 1. Datos y 2. MS.G =================
TOPC = 85.5
box(0.5, 19.5, 11, TOPC - 19.5, "#f7f6f0", "#999999")
ax.text(6, TOPC - 1.4, "1. Datos", ha="center", fontsize=14, fontweight="bold")
ax.text(6, TOPC - 2.6, "una base por servicio", ha="center", fontsize=9)
ax.text(6, TOPC - 3.7, "PostgreSQL 17 · un usuario c/u", ha="center", fontsize=8.2)
box(13, 19.5, 20.8, TOPC - 19.5, "#f7f9fc", "#999999")
ax.text(23.4, TOPC - 1.4, "2. Microservicios de gestión (MS.G)", ha="center", fontsize=13.5, fontweight="bold")
ax.text(23.4, TOPC - 2.6, "dueños de sus datos · nunca se llaman entre sí", ha="center", fontsize=9)

msg = [  # clave, nombre, protocolo, detalle [(línea, nueva en v6)], relleno, borde, cambiado en v6
    ("identity", "MS.G.Identity", "REST", (("usuarios · un rol · partners (client_credentials) · JWKS", False),
     ("tokens de servicio: ESB y MS respuesta (D41, D44)", False)), "#e3f0fa", BLUE, False),
    ("webhooks", "MS.G.Webhooks", "REST", (("CloudEvents firmados · reintentos · historial · feed /eventos", False),
     ("+ FORMATO DE BOOKING: type corto · id v4 (BKG-16)", False)), "#e3f0fa", BLUE, False),
    ("schedule", "MS.G.Schedule", "REST", (("rutas · flota · horario · precios · acuerdo B2B", False),
     ("+ AEROPUERTOS · TIPOS DE AVIÓN · TARIFA BASE (M, P-1)", False)), "#e3f0fa", BLUE, False),
    ("offers", "MS.G.Offers", "gRPC", (("inventario · asientos · holds (TTL) · stock a Booking (REST)", False),
     ("+ ASIENTO VALIDADO ANTES DE COBRAR (T-1) · copias", False)), "#ddf3e6", "#1d7a46", False),
    ("flight_status", "MS.G.FlightStatus", "REST", (("estado · transiciones válidas · puerta · historial", False),
     ("+ RETRASOS: impacto en el siguiente vuelo (R-1)", False)), "#e3f0fa", BLUE, False),
    ("customers", "MS.G.Customers", "REST", (("perfil · asistencia predeterminada", False), ("", False)), "#e3f0fa", BLUE, False),
    ("bookings", "MS.G.Bookings", "REST", (("reservas · boletos · asistencia médica · pagos", False),
     ("+ BÚSQUEDA POR PNR/ORDEN/PAGO · REPORTE (O-1, O-3)", False)), "#e3f0fa", BLUE, False),
    ("post_sale", "MS.G.PostSale", "SOA · SOAP/WSDL", (("cotizaciones · ofertas de cambio · maletas", False),
     ("combo cancelado: 100 % sin penalidad (D42)", False)), "#f6ead2", "#8a5300", False),
    ("check_in", "MS.G.CheckIn", "REST", (("check-in (exige boletos) · pases QR · asistencia", False),
     ("+ ANULAR CHECK-IN al cancelar o cambiar fecha (D56)", False)), "#e3f0fa", BLUE, False),
]
Y = {}
MSG_R = 32.5
for i, (key, name, proto, detail, fc, ec, changed) in enumerate(msg):
    yc = 79 - i * 6.85
    Y[key] = yc
    cylinder(1.5, yc - 1.4, 9, 2.8, key)
    box(14.3, yc - 2.5, MSG_R - 14.3, 5.0, fc, NEW if changed else ec, lw=2.4, z=2)
    ax.text(23.4, yc + 1.45, name, ha="center", fontsize=11, fontweight="bold", zorder=3)
    ax.text(23.4, yc + 0.35, proto, ha="center", fontsize=8.5, color=ec, fontweight="bold", zorder=3)
    for j, (line, new) in enumerate(detail):
        if line:
            ax.text(23.4, yc - 0.75 - j * 1.05, line, ha="center", fontsize=7.2, zorder=3,
                    color=NEW if new else "#333333", fontweight="bold" if new else "normal")
    ax.plot([10.5, 14.3], [yc, yc], color="#777777", lw=1.2, zorder=1)

# ================= 3. ESB =================
ESB_L, ESB_R = 41.8, 75.0
PL, PR = 43.3, 73.5
PC = (PL + PR) / 2
box(ESB_L, 7.0, ESB_R - ESB_L, TOPC - 7.0, "#eeeee8", "#888888")
ax.text((ESB_L + ESB_R) / 2, TOPC - 1.4, "3. ESB", ha="center", fontsize=15, fontweight="bold")
ax.text((ESB_L + ESB_R) / 2, TOPC - 2.6, "lógica de negocio", ha="center", fontsize=9)


def panel(y, h, title, subtitle, color, lines, fs=8.6, step=1.42, title_new=False):
    box(PL, y, PR - PL, h, "white", NEW if title_new else color, lw=2.2 if title_new else 2, r=0.3, z=2)
    ax.add_patch(Rectangle((PL + 0.5, y + h - 2.1), PR - PL - 1, 1.7, fc=color, ec="none", zorder=3))
    ax.text(PC, y + h - 1.25, title, ha="center", va="center", fontsize=11.5, fontweight="bold", color="white", zorder=4)
    ax.text(PC, y + h - 3.0, subtitle, ha="center", va="center", fontsize=8.5, color=color, style="italic", zorder=4)
    for i, (t, new) in enumerate(lines):
        ax.text(PL + 0.8, y + h - 4.6 - i * step, t, fontsize=fs, va="center", zorder=4,
                color=NEW if new else "black", fontweight="bold" if new else "normal")


ENR, ORQ, COMP, ADP = (62.6, 19.4), (39.6, 22.4), (25.0, 13.9), (15.3, 9.0)
panel(*ENR, "Enrutador", "un solo MS.G, sin coordinación", BLUE, [
    ("/router/<servicio>/<ruta del MS.G>: tabla cerrada de rutas (D43) · 57 rutas", False),
    ("Registro · login · token de partner · usuarios y partners → Identity", False),
    ("Buscar · mapa de asientos · hold → Offers (JSON del proto → gRPC)", False),
    ("Admin: precios por clase · TARIFA BASE y PRECIO POR RUTA → Schedule", False),
    ("Admin: flota · AEROPUERTOS · TIPOS DE AVIÓN → Schedule (M-1, M-2)", False),
    ("Acuerdo de promociones (GET /vuelos/promociones/contrato) → Schedule", False),
    ("Estado de vuelo (GET) · RETRASO → FlightStatus · Perfil → Customers", False),
    ("Suscripciones de webhooks · feed GET /vuelos/eventos → Webhooks", False),
    ("Reservas · asistencia · BUSCAR POR PNR · REPORTE DE VENTAS → Bookings", False),
    ("Pases de abordar · asistencia lista → CheckIn", False),
], fs=8.0)
panel(*ORQ, "Orquestador (Saga) · 11 sagas", "varios MS.G en orden + compensación · estado en saga_log", ORANGE, [
    ("Crear reserva: Offers (hold + ASIENTOS PEDIDOS, T-1) → Bookings → pago* → Offers", False),
    ("Emitir boletos (/tickets o payment.confirmed) · Pago fallido (payment.failed)", False),
    ("Cambiar asientos (atómico): Bookings → Offers → pago* → Bookings", False),
    ("Check-in: Bookings → FlightStatus → Offers → CheckIn → Bookings", False),
    ("   + EN MOSTRADOR: el administrador como actor (X-Actor-Id, D57)", False),
    ("Cancelar (reasonCode) · combo · por el admin: + ANULA EL CHECK-IN (D56)", False),
    ("Cambiar fecha (+ ANULA EL CHECK-IN VIEJO, D56) · maletas: … → PostSale → pago*", False),
    ("Vuelo cancelado (PATCH): FlightStatus → Offers (cierra venta) → Cancelar c/u", False),
    ("Guardar precios → Offers · Publicar horario + AEROPUERTOS y TIPOS (M-1, M-2)", False),
    ("pago* Booking: validar referencia (única) y monto; NO se cobra", False),
    ("pago* web: capturar · anular · reembolsar en la Payment API (sk_test, D49)", False),
    ("Plazo 3,5 s: si no alcanza → 202 y termina en la cola esb.deferred", False),
    ("(esperas con TTL + dead letter) · pago pendiente: espera hasta 45 s", False),
], fs=7.9, step=1.4)
panel(*COMP, "Composición (solo lectura)", "varios MS.G en paralelo, sin escribir", TEAL, [
    ("Health del nodo (semáforo de Booking): desde caché, < 1 s", False),
    ("Operaciones: ocupación por vuelo y cabina · holds activos · alertas", False),
    ("Panel admin: indicadores · ventas · eventos y entregas (Webhooks)", False),
    ("HISTORIAL DE LA RESERVA: cambios + sagas + eventos (O-2)", False),
    ("IMPACTO DE UN RETRASO: avión y reservas afectadas (R-1)", False),
    ("Pasajeros con asistencia por vuelo (para el aeropuerto)", False),
    ("Telemetría: Prometheus · Loki · VENTANA AUTOMÁTICA (T-2)", False),
    ("RECORRIDO (trazas de Tempo) · MAPA EN VIVO (T-3, T-4)", False),
    ("PASES DE UNA RESERVA PARA EL PANEL (imprimir, D57)", False),
], fs=7.9, step=1.1)
panel(*ADP, "Integración con Booking (entrada de eventos)", "un evento repetido nunca cobra ni vende dos veces", BROWN, [
    ("webhook: POST /integraciones/booking/eventos (firma HMAC)", False),
    ("o AMQP booking.events (opcional: BOOKING_BUS_URL)", False),
    ("sin duplicados: inbound_events (id) + sagas idempotentes", False),
], fs=8.2, step=1.3)
box(PL, 7.9, PR - PL, 6.6, "white", GRAYL, lw=2, r=0.3, z=2)
ax.text(PC - 3.3, 13.7, "Transversal", ha="center", fontsize=11, fontweight="bold", color=GRAYL, zorder=4)
ax.text(PC - 2.8, 12.5, "X-Correlation-Id intacto en HTTP · gRPC · SOAP · AMQP", ha="center", fontsize=7.4, zorder=4)
ax.text(PC - 2.8, 11.4, "X-Request-Id por salto · Idempotency-Key 24 h (Idempotent-Replayed)", ha="center", fontsize=7.4, zorder=4)
ax.text(PC - 2.8, 10.3, "token de servicio a los MS.G (D41) · X-Owner-Id · X-Actor-Id", ha="center", fontsize=7.4, zorder=4)
ax.text(PC - 2.8, 9.2, "gRPC / SOAP Fault → ProblemDetails v2 · OTLP", ha="center", fontsize=7.4, zorder=4)
cylinder(PR - 4.6, 9.4, 3.8, 2.2, "esb")

# --------- buses verticales entre MS.G y ESB ---------
BARS = {"event": 34.6, "enr": 36.4, "orq": 38.2, "comp": 40.0}
OFF = {"enr": 1.5, "orq": 0.5, "comp": -0.5, "event": -1.5}
COLORS = {"enr": BLUE, "orq": ORANGE, "comp": TEAL}
STYLE = {"enr": ("-", 1.7), "orq": ("-", 1.7), "comp": (DOT, 1.2)}
targets = {
    "enr": ["identity", "webhooks", "schedule", "offers", "flight_status", "customers", "bookings", "check_in"],
    "orq": ["schedule", "offers", "flight_status", "bookings", "post_sale", "check_in"],
    "comp": ["identity", "webhooks", "schedule", "offers", "flight_status", "bookings", "check_in"],
}
source_y = {k: y + h / 2 for k, (y, h) in {"enr": ENR, "orq": ORQ, "comp": COMP}.items()}
for bus, keys in targets.items():
    x, c = BARS[bus], COLORS[bus]
    ls, lw = STYLE[bus]
    ys = [Y[k] + OFF[bus] for k in keys] + [source_y[bus]]
    ax.plot([x, x], [min(ys), max(ys)], color=c, lw=lw + 0.6, ls=ls, zorder=3)
    path([(PL, source_y[bus]), (x, source_y[bus])], c, ls=ls, lw=lw, arrow=False)
    ax.plot([x], [source_y[bus]], "o", color=c, ms=5, zorder=4)
    for k in keys:
        path([(x, Y[k] + OFF[bus]), (MSG_R, Y[k] + OFF[bus])], c, ls=ls, lw=lw)

# eventos (morado): Webhooks y FlightStatus consumen; Offers publica
EX = BARS["event"]
ax.plot([EX, EX], [5.5, Y["webhooks"] + OFF["event"]], color=PURPLE, lw=2, ls=DASH, zorder=3)
for k in ("webhooks", "flight_status"):
    path([(EX, Y[k] + OFF["event"]), (MSG_R, Y[k] + OFF["event"])], PURPLE, ls=DASH, lw=1.7)
path([(MSG_R, Y["offers"] + OFF["event"]), (EX, Y["offers"] + OFF["event"])], PURPLE, ls=DASH, lw=1.7)

box(EX - 0.6, -3, ESB_R - EX + 0.6, 8.5, "#ebe6fb", PURPLE, lw=2)
EBC = (EX - 0.6 + ESB_R) / 2
ax.text(EBC, 4.3, "Event Bus interno (RabbitMQ) · «ecoairlines.events» · formato CloudEvents 1.0", ha="center", fontsize=10.5, fontweight="bold", color=PURPLE)
ax.text(EBC, 2.85, "publican (con outbox): ESB (booking.*, flight.status_changed, schedule.published, pricing.changed, user.*, partner.*) · Offers (hold.*)",
        ha="center", fontsize=7.4, color=PURPLE)
ax.text(EBC, 1.45, "colas: webhooks.events · flight-status.schedule · esb.deferred (+ esperas con TTL) · fallidos: ecoairlines.dlx",
        ha="center", fontsize=7.6, color=PURPLE)
ax.text(EBC, 0.05, "consumen: Webhooks (entrega a Booking + feed) · FlightStatus (proyección del horario) · ESB (sagas diferidas)",
        ha="center", fontsize=7.6, color=PURPLE)
ax.text(EBC, -1.35, "internos, nunca salen: schedule.published · pricing.changed · user.* · partner.* · asistencia médica",
        ha="center", fontsize=7.6, color=PURPLE)
path([(60, 7.0), (60, 5.5)], PURPLE, ls=DASH, lw=1.8, both=True)

# Payment API (canal web propio)
box(14.3, 0.4, MSG_R - 14.3, 8.0, "#fbe9f0", "#c2185b", lw=2.0, ls="--")
ax.text(23.4, 7.2, "Payment API · tarjeta (simulada)", ha="center", fontsize=10.5, fontweight="bold", color="#c2185b")
lines_at(23.4, 5.9, 1.2, [("Luhn · CVV · tarjetas de prueba · solo web", False),
                          ("navegador: tokenizar + autorizar (pk_test)", False),
                          ("ESB: capturar · anular · reembolsar (sk_test)", False),
                          ("nube: misma VM, Caddy /payment-api (D49)", False),
                          ("en ventas de Booking NO se usa: cobra Booking", False)], 7.8)
path([(PL, 9.0), (23.4, 9.0), (23.4, 8.4)], GRAYL, lw=1.6, label="capturar · anular · reembolsar", lseg=0, lfrac=0.32)

# ================= 4. Microservicios de respuesta =================
RL, RR = 80.4, 96.6
RCX = (RL + RR) / 2
box(79.2, 23.5, 19.2, TOPC - 23.5, "#f6f4fd", "#6655aa")
ax.text(88.8, TOPC - 1.4, "4. Microservicios de respuesta", ha="center", fontsize=13, fontweight="bold", color="#3b2f86")
ax.text(88.8, TOPC - 2.6, "token · scopes · DTOs · ProblemDetails v2", ha="center", fontsize=8.5, color="#3b2f86")
ax.text(88.8, TOPC - 3.8, "token propio hacia el ESB (D44)", ha="center", fontsize=8.3, color="#3b2f86")
resp = [  # clave, centro, alto, nombre, líneas (texto, nuevo), borde, relleno, cambiado
    ("vuelos", 75.6, 8.6, "MS.Vuelos", [("búsqueda · asientos · estado", False), ("operaciones · cambiar estado", False),
                                       ("health · eventos · promociones", False), ("9 operaciones del contrato", False),
                                       ("catálogo de aeropuertos (M-1)", False)], BLUE, "#e3f0fa", False),
    ("clientes", 66.6, 4.8, "MS.Clientes", [("registro · login · perfil · webhooks", False)], BLUE, "#e3f0fa", False),
    ("reservas", 57.5, 7.4, "MS.Reservas", [("hold · reserva · emitir boletos", False), ("cambiar asientos · check-in · pases", False),
                                           ("asistencia · 12 operaciones", False)], ORANGE, "#fbeae0", False),
    ("postventa", 48.0, 6.0, "MS.Postventa", [("maletas · cambio de fecha", False), ("cotizar · cancelar (reasonCode)", False)], ORANGE, "#fbeae0", False),
    ("admin", 33.0, 11.0, "MS.Admin", [("usuarios · partners · precios y descuento", False), ("reservas · reportes (O-1, O-3)", False),
                                      ("rutas · flota · aeropuertos · tipos (M)", False), ("retrasos · cancelar como admin", False),
                                      ("telemetría · recorrido · mapa en vivo", False),
                                      ("+ CHECK-IN EN MOSTRADOR · PASES (D57)", False),
                                      ("estado y ocupación → vía MS.Vuelos", False)], TEAL, "#e2f4ef", False),
]
RY = {}
for key, yc, h, name, lines, ec, fc, changed in resp:
    RY[key] = yc
    box(RL, yc - h / 2, RR - RL, h, fc, NEW if changed else ec, lw=2.2, z=2)
    ax.text(RCX, yc + h / 2 - 1.3, name, ha="center", fontsize=11, fontweight="bold", zorder=3)
    for i, (line, new) in enumerate(lines):
        ax.text(RCX, yc + h / 2 - 2.8 - i * (1.15 if len(lines) > 5 else 1.3), line, ha="center", fontsize=7.8, zorder=3,
                color=NEW if new else "#333333", fontweight="bold" if new else "normal")

# respuesta → ESB (canales verticales en el hueco, cada línea con el color de su grupo)
path([(RL, 77.5), (PR, 77.5)], BLUE)                                    # Vuelos → enrutador
path([(RL, 74.3), (77.0, 74.3), (77.0, 59.0), (PR, 59.0)], ORANGE)     # Vuelos → orquestador (PATCH estado)
path([(RL, 72.6), (77.7, 72.6), (77.7, 36.6), (PR, 36.6)], TEAL, ls=DOT, lw=1.4)  # Vuelos → composición
path([(RL, 66.6), (PR, 66.6)], BLUE)                                    # Clientes
path([(RL, 59.8), (76.3, 59.8), (76.3, 64.2), (PR, 64.2)], BLUE)       # Reservas → enrutador
path([(RL, 55.5), (PR, 55.5)], ORANGE)                                  # Reservas → orquestador
path([(RL, 48.0), (PR, 48.0)], ORANGE)                                  # Postventa → orquestador
path([(RL, 36.0), (78.4, 36.0), (78.4, 63.2), (PR, 63.2)], BLUE)       # Admin → enrutador
path([(RL, 34.0), (79.0, 34.0), (79.0, 41.0), (PR, 41.0)], ORANGE)     # Admin → orquestador
path([(RL, 30.5), (PR, 30.5)], TEAL, ls=DOT, lw=1.4)                    # Admin → composición

# ================= 5. BFF (nuevo en la v8, D58–D62) =================
BL, BR = 100.6, 113.4
BC = (BL + BR) / 2
BUS = 98.6
box(99.7, 23.0, 14.6, TOPC - 23.0, "#fff8f0", NEW, lw=2.2, ls="--")
ax.text(BC + 0.3, TOPC - 1.3, "5. BFF (D58–D62)", ha="center", fontsize=13, fontweight="bold", color=NEW)
ax.text(BC + 0.3, TOPC - 2.5, "un backend por tipo de cliente", ha="center", fontsize=8.3, color=NEW)
bffs = [  # centro, alto, líneas (texto, negrita)
    (75.4, 13.4, [("bff-web · GraphQL", True), ("/api/bff/web/graphql", False), ("solo CLIENTE (rol, D58)", False),
                  ("búsqueda · hold · reserva y pago", False), ("mis reservas · check-in · perfil", False),
                  ("bff-web.graphql (generado)", False), ("Apollo · heap ≤ 192 MB", False)]),
    (60.4, 13.4, [("bff-admin · GraphQL", True), ("/api/bff/admin/graphql", False), ("solo ADMIN", False),
                  ("panel · flota · precios · reportes", False), ("observabilidad: telemetría,", False),
                  ("recorrido y mapa en vivo (WS)", False), ("bff-admin.graphql (generado)", False)]),
    (44.6, 14.2, [("bff-movil · REST", True), ("/api/bff/movil/* · 11 rutas", False), ("solo CLIENTE · SIN GraphQL", False),
                  ("vistas recortadas y agregadas:", False), ("mis reservas + estado del vuelo", False),
                  ("voucher + pases: 1 petición", False), ("búsqueda: 13 KB vs 66 KB web", False), ("Idempotency-Key · ≈ 89 MB", False)]),
    (29.9, 10.6, [("BFF Booking · REST", True), ("= la fachada del gateway", False), ("/api/v2/vuelos/* · 30 op.", False),
                  ("contrato v2 SIN cambios", False), ("token de partner (OAuth2)", False)]),
]
for yc, h, lines in bffs:
    box(BL, yc - h / 2, BR - BL, h, "#fff3e0", NEW, lw=2.0, z=2)
    for i, (t, bold) in enumerate(lines):
        ax.text(BC, yc + h / 2 - 1.3 - i * 1.55, t, ha="center", fontsize=8.6 if bold else 7.6, zorder=3,
                fontweight="bold" if bold else "normal", color=NEW if bold else "#333333")
    path([(BL, yc), (BUS, yc)], "#444444", lw=1.5, arrow=False)
    ax.plot([BUS], [yc], "o", color="#444444", ms=5, zorder=4)
# los BFF (y la fachada de Booking) hablan SOLO con los MS de respuesta (regla de arquitectura 10)
ys = [yc for yc, _, _ in bffs] + list(RY.values())
ax.plot([BUS, BUS], [min(ys), max(ys)], color="#444444", lw=2.1, zorder=3)
for key, yc in RY.items():
    path([(BUS, yc), (RR, yc)], "#444444", lw=1.5)
ax.text(BC + 0.3, 23.9, "solo llaman a los MS de respuesta", ha="center", fontsize=7.0, color=NEW, fontweight="bold")

# ================= 6. Gateway =================
GL, GR = 115.6, 128.1
GC = (GL + GR) / 2
box(GL, 23.5, GR - GL, TOPC - 23.5 - 1.5, "#ddf3ee", "#155e4d", lw=2.2)
ax.text(GC, 81.3, "6. Gateway", ha="center", fontsize=14, fontweight="bold", color="#155e4d")
for yy, t, new in [
    (78.9, "la ÚNICA puerta pública", False),
    (77.7, "autentica · limita · correlaciona", False),
    (76.5, "y ENRUTA (Semana 8, §8.1)", True),
    (74.6, "+ ya NO resuelve GraphQL:", True),
    (73.4, "sin Apollo (regla 9)", True),
    (71.2, "GraphQL de la web (HTTP y WS):", False),
    (70.0, "/api/bff/web/… → bff-web", True),
    (68.8, "/api/bff/admin/… → bff-admin", True),
    (67.6, "/api/graphql se mantiene (D61):", True),
    (66.4, "reparte por campos o por rol", True),
    (63.6, "+ /api/bff/movil/* → bff-movil", True),
    (62.4, "tabla cerrada + token (puerta)", True),
    (59.4, "REST /api/v2/vuelos/* (Booking)", False),
    (58.2, "30 operaciones · Swagger /api/docs", False),
    (57.0, "token de partner (OAuth2):", False),
    (55.8, "/api/v2/oauth2/token → Identity", False),
    (54.6, "+ X-User-Id del usuario final", False),
    (51.6, "verifica el token (JWKS);", False),
    (50.4, "BFF y MS lo vuelven a verificar", False),
    (49.2, "(CLIENTE · ADMIN · partner)", False),
    (42.6, "X-Correlation-Id:", False),
    (41.4, "lo recibe o lo crea;", False),
    (40.2, "lo devuelve siempre", False),
    (36.5, "rate limit · helmet", False),
    (35.3, "CORS solo la web publicada", False),
    (34.1, "introspección apagada (nube)", False),
]:
    ax.text(GC, yy, t, ha="center", fontsize=8.3, fontweight="bold" if new else "normal", color=NEW if new else "#222222")
for yc, _, _ in bffs:
    path([(GL, yc), (BR, yc)], "#444444", lw=1.6)

# UI · PWA (web propia)
UL, UR = 130.5, 142.5
UC = (UL + UR) / 2
box(UL, 55.0, UR - UL, 28.5, "#fbe9f0", "#c2185b", lw=2.2)
ax.text(UC, 80.8, "UI · PWA", ha="center", fontsize=14, fontweight="bold")
ax.text(UC, 79.0, "ecoairlines-web (React 19)", ha="center", fontsize=8.8)
lines_at(UC, 76.6, 1.4, [("manifest · instalable", False), ("service worker: solo la app", False), ("pases offline: copia mínima", False),
                         ("local; «Salir» la borra (D52)", False), ("GraphQL con fetch propio (D51)", False),
                         ("+ CLIENTE → BFF Web (BFF-3)", True), ("+ PANEL y en vivo → BFF Admin", True),
                         ("pago: tarjeta → Payment API", False), ("Static Web App (Azure, Free)", False),
                         ("admin: usuarios, partners, precios,", False), ("reservas · reportes · retrasos", False),
                         ("aeropuertos · tipos · recorrido · mapa", False), ("mostrador: pase en PDF (D57)", False),
                         ("avisos tras el check-in (D56)", False)], 8.0)
path([(UL, 75.4), (GR, 75.4)], "#333333", lw=1.9, label="GraphQL", lfrac=0.5)
path([(UL, 60.4), (GR, 60.4)], "#333333", lw=1.9, label="GraphQL", lfrac=0.5)

# App móvil del Reto 3 (siguiente: aún no existe; consumirá SOLO el BFF Móvil)
box(UL, 85.0, UR - UL, 7.4, "#fff8f6", NEW, lw=2.2, ls="--")
lines_at(UC, 91.0, 1.35, [("App móvil (Reto 3)", True), ("React Native + Expo · SIGUIENTE", True), ("REST con axios · sondeo 12 s", False),
                          ("solo /api/bff/movil", False)], 8.2)
path([(UL, 88.6), (GC, 88.6), (GC, TOPC - 1.5)], NEW, ls=DASH, lw=1.9, label="REST", lseg=0, lfrac=0.5)

# Booking Prototipo (sistema externo)
BKL, BKR = UL, UR
box(BKL, 24.5, BKR - BKL, 29.0, "#efebe9", BROWN, lw=2.6)
ax.text(UC, 51.2, "Booking Prototipo", ha="center", fontsize=12.5, fontweight="bold", color=BROWN)
ax.text(UC, 49.7, "agregador del grupo (RDA2)", ha="center", fontsize=8.5)
lines_at(UC, 47.6, 1.4, [("en Azure: booking-core-api", False), ("nuestro nodo: NODE_VUE_EQ5", False), ("", False),
                         ("cobra al cliente: envía", False), ("paymentReference", False),
                         ("→ llama al contrato v2 (OAuth2)", False), ("← recibe stock (REST, Offers)", False),
                         ("← webhooks CloudEvents (BKG-16)", False),
                         ("→ payment.* · package.cancelled", False),
                         ("← SEAT_TAKEN antes de cobrar", False), ("← retrasos (estado de vuelo)", False),
                         ("Autos · Alojamientos · Atracciones", False)], 8.0)
path([(BKL, 29.9), (GR, 29.9)], "#333333", lw=1.9, label="REST", lfrac=0.5)

# ================= Integración con Booking (marrón): carriles por debajo de todo =================
ADP_Y2 = 18.6
# stock: MS.G.Offers → Booking (REST, D53; el gRPC de D33 queda como alternativa)
SY = Y["offers"] - 1.9
path([(14.3, SY), (12.8, SY), (12.8, -5.0), (143.4, -5.0), (143.4, 33.0), (BKR, 33.0)], BROWN, ls=DASHDOT, lw=2.0,
     label="stock por REST desde Offers (D53): POST booking-core-api.azurewebsites.net/api/v2/inventory/stock · service_id NODE_VUE_EQ5 · item_id = vuelo-cabina · reintentos",
     lseg=2, lfrac=0.5, fs=8.3)
# eventos de Booking → ESB
path([(BKR, 35.5), (144.2, 35.5), (144.2, -6.1), (76.3, -6.1), (76.3, ADP_Y2), (PR, ADP_Y2)], BROWN, ls=DASHDOT, lw=2.0,
     label="eventos de Booking → Caddy → ESB: POST /integraciones/booking/eventos (HMAC) · payment.confirmed · payment.failed · package.cancelled",
     lseg=2, lfrac=0.5, fs=8.3)
# webhooks: MS.G.Webhooks → Booking
WY = Y["webhooks"] - 1.9
path([(14.3, WY), (12.25, WY), (12.25, -7.2), (145.0, -7.2), (145.0, 38.0), (BKR, 38.0)], BROWN, ls=DASHDOT, lw=2.0,
     label="webhooks: POST de CloudEvents firmados (HMAC-SHA256) · reintentos 1 min → 6 h · respaldo: GET /vuelos/eventos", lseg=2, lfrac=0.42, fs=8.3)

# ================= 7. Observabilidad =================
box(79.2, -3, 19.2, 23.6, "#eceff1", "#607d8b", lw=2.2, ls="--")
ax.text(88.8, 19.0, "7. Observabilidad", ha="center", fontsize=11.5, fontweight="bold", color="#263238")
for i, (line, bold, new) in enumerate([
    ("OpenTelemetry Collector", True, False), ("recibe OTLP de los 21 servicios (+ 3 BFF)", False, True),
    ("logs: correlation_id · request_id · trace_id", False, False), ("(sin tokens, tarjetas ni salud)", False, False),
    ("la misma pila en local y en la VM (D50):", False, False),
    ("Prometheus · métricas", False, False), ("Tempo · trazas (1 compra = 1 traza)", False, False), ("Loki · logs", False, False),
    ("Alertmanager · 12 reglas · Grafana /grafana/", False, False),
    ("TEMPO → GRAFO DE SERVICIOS → PROMETHEUS", False, False), ("tablero «Mapa del sistema en vivo» (T-3)", False, False),
    ("LÍMITES DE TEMPO: no satura la VM (10/11)", False, False),
]):
    ax.text(88.8, 17.2 - i * 1.4, line, ha="center", fontsize=8.0, fontweight="bold" if (bold or new) else "normal",
            color=NEW if new else "#263238")
path([(PR, 26.2), (78.4, 26.2), (78.4, 12.0), (79.2, 12.0)], TEAL, ls=DOT, lw=1.4)

# ================= Leyenda =================
box(100.7, -3, 41.8, 23.6, "white", "#999999", r=0.3)
ax.text(101.7, 18.7, "Leyenda", fontsize=12, fontweight="bold")
for i, (c, ls, t) in enumerate([(BLUE, "-", "Flujo directo (enrutador)"), (ORANGE, "-", "Flujo orquestado (saga)"),
                                (TEAL, DOT, "Consulta compuesta (solo lectura)"), (PURPLE, DASH, "Evento asíncrono (bus interno)"),
                                (BROWN, DASHDOT, "Integración con Booking (externo)"), ("#444444", "-", "Gateway / clientes")]):
    yy = 16.9 - i * 1.5
    ax.plot([101.7, 105.2], [yy, yy], color=c, ls=ls, lw=2)
    ax.text(106.0, yy, t, fontsize=9, va="center")
for i, (fc, ec, t) in enumerate([("#e3f0fa", BLUE, "MS.G REST (7)"), ("#ddf3e6", "#1d7a46", "MS.G gRPC (Offers)"),
                                 ("#f6ead2", "#8a5300", "MS.G SOA (PostSale)"), ("#fff3e0", NEW, "BFF: un backend por tipo de cliente (D58)"), ("white", NEW, "Borde o texto rojo: nuevo o modificado desde la v7 · rayado rojo: siguiente fase")]):
    yy = 7.9 - i * 1.4
    ax.add_patch(Rectangle((101.7, yy - 0.55), 3.5, 1.1, fc=fc, ec=ec, lw=1.8))
    ax.text(106.0, yy, t, fontsize=9, va="center")
ax.text(101.7, 1.0, "Cada línea conserva el color de su grupo · • = unión con su bus", fontsize=7.8, color="#555555")
ax.text(101.7, -0.3, "Morado: flecha HACIA el bus = publica · DESDE el bus = consume", fontsize=7.8, color=PURPLE, fontweight="bold")
ax.text(101.7, -1.6, "Booking entra por /api/v2/vuelos y /integraciones · la web por sus 2 BFF · la app móvil por /api/bff/movil", fontsize=7.8, color=BROWN, fontweight="bold")

# ================= 8. Despliegue =================
box(0.5, -24.3, 145.0, 16.1, "#fff8f6", NEW, lw=2.4, ls="--")
ax.text(73, -9.6, "8. Despliegue en Azure (D48, D49, D50) y CI/CD con GitHub Actions (CD-1)", ha="center", fontsize=13, fontweight="bold", color="#b71c1c")
for i, (line, new) in enumerate([
    ("VM B2pls_v2 (2 vCPU ARM, 4 GiB, North Central US) · Docker Compose con 29 contenedores · reinicio automático", False),
    ("Caddy + Let's Encrypt, lo ÚNICO público (443): /api/* · /oauth2/* · /health → Gateway · /integraciones/booking/eventos → ESB · /payment-api/* → Payment API · /grafana/ → Grafana", False),
    ("Web PWA: Azure Static Web App (Free) · el ESB, los MS, PostgreSQL y RabbitMQ no salen de la VM · SSH solo por el puerto 2222 desde IP permitidas", False),
    ("healthchecks livianos (wget) · Caddy responde 503 con CORS mientras un servicio reinicia · los 11 pools de PostgreSQL con guardPool (no se caen si la base corta)", False),
    ("CI: calidad (tipos · lint · auditoría de dependencias) → ~1 640 pruebas con cobertura mínima → PostgreSQL y RabbitMQ reales → Pact → E2E Playwright · web · Dependabot", False),
    ("CD: la VM ya no compila · CI en verde → 21 imágenes ARM64 en GHCR (sha del commit) → desplegar-imagenes.sh <host> <commit>: pull + prueba de humo · volver atrás = commit anterior", False),
    ("DESDE LA v7: 3 contenedores BFF (bff-web y bff-admin con Apollo, heap ≤ 192 MB · bff-movil sin GraphQL, ≤ 128 MB) · Caddy: 503 en formato GraphQL también en las rutas de los BFF web y admin", True),
    ("Local: el mismo docker compose (30 contenedores, + Booking simulado para probar stock, webhooks y payment.* sin Booking) · VM ≈ US$0,034/h encendida", False),
]):
    ax.text(73, -11.4 - i * 1.6, line, ha="center", fontsize=9.2, color=NEW if new else "#333333", fontweight="bold" if new else "normal")

fig.savefig(OUT, dpi=100, bbox_inches="tight", facecolor="white")
print("ok", OUT)
