/**
 * Genera los contratos GraphQL de los dos BFF de la web (PLAN/PLAN_RETO3_BFF.md, fase BFF-0):
 *   contract/bff-web.graphql    BFF Web   (/api/bff/web/graphql, solo el rol CLIENTE)
 *   contract/bff-admin.graphql  BFF Admin (/api/bff/admin/graphql, solo el rol ADMIN)
 *
 * Los dos son SUBCONJUNTOS de contract/gateway.graphql (que se mantiene completo para /api/graphql, BFF-D3): se copian los
 * campos raíz de cada BFF tal cual (descripciones, argumentos y directivas @auth/@public/@idempotent/@constraint) y solo los
 * tipos que esos campos alcanzan. Así un BFF no puede desviarse del esquema base sin que falle la prueba
 * `tests/arquitectura-v2/bff-graphql.spec.ts`, que además comprueba que entre los dos cubren todos los campos del gateway.
 *
 * Uso (desde la raíz del repositorio):  node contract/tools/generar_bff_graphql.mjs
 *         Solo comprobar (sin escribir): node contract/tools/generar_bff_graphql.mjs --check
 */
import { readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Kind, parse, print } from 'graphql';

const CONTRACT = join(dirname(fileURLToPath(import.meta.url)), '..');

/**
 * Campos raíz de cada BFF. `login`, `me`, `airports` y `flightStatus` están en los dos: el administrador también inicia sesión
 * y el panel consulta el estado de un vuelo (mostrador y operaciones).
 */
export const BFF_FIELDS = {
  web: {
    Query: ['searchFlights', 'airports', 'seatMap', 'flightStatus', 'hold', 'bookings', 'booking', 'dateChangeOptions', 'me', 'myProfile'],
    Mutation: [
      'register', 'login', 'saveMyProfile', 'holdInventory', 'releaseHold', 'createBooking', 'issueTickets', 'changeSeats',
      'savePassengerAssistance', 'deletePassengerAssistance', 'addBaggage', 'confirmDateChange', 'cancelBooking', 'checkIn',
    ],
    Subscription: ['bookingEvents'],
  },
  admin: {
    Query: [
      'airports', 'flightStatus', 'me', 'webhookSubscriptions', 'adminIndicators', 'users', 'user', 'roles', 'partners', 'partner', 'prices',
      'referencePrices', 'priceHistory', 'routes', 'route', 'aircraftTypes', 'fleet', 'aircraft', 'fleetSchedule',
      'flightOperations', 'promotionAgreement', 'flightAssistance', 'flightDelayImpact', 'eventHistory', 'adminBookings',
      'adminBooking', 'adminBoardingPasses', 'adminSalesReport', 'telemetry',
    ],
    Mutation: [
      'login', 'registerWebhook', 'deleteWebhook', 'createUser', 'changeUserRole', 'changeUserStatus', 'createPartner',
      'changePartnerStatus', 'rotatePartnerSecret', 'savePrices', 'createRoute', 'updateRoute', 'deleteRoute', 'createAirport',
      'updateAirport', 'deleteAirport', 'createAircraftType', 'updateAircraftType', 'deleteAircraftType', 'createAircraft',
      'updateAircraftBase', 'deleteAircraft', 'updateFlightStatus', 'adminCancelBooking', 'adminCheckIn', 'markAssistanceReady',
    ],
    Subscription: ['traceProgress', 'liveSystemMap'],
  },
};

/** Enums que el código lee del esquema aunque ningún campo los alcance (errores y scopes). */
const ALWAYS = ['ProblemCode', 'Scope'];

const HEADER = {
  web: `# =====================================================================================================================
# EcoAirlines — BFF Web (/api/bff/web/graphql) · contrato v1.0.0 · Reto 2, fase BFF-0 (PLAN/PLAN_RETO3_BFF.md)
# =====================================================================================================================
#
# QUÉ ES
#   El backend a la medida del CLIENTE en el navegador: búsqueda, ofertas, hold, reserva y pago, mis reservas, postventa,
#   check-in, perfil y aviso en vivo (WebSocket \`graphql-transport-ws\`). Solo acepta tokens de usuario con rol CLIENTE.
#   No contiene ni un campo del panel de administración (está en bff-admin.graphql).
#
# DE DÓNDE SALE
#   Es un SUBCONJUNTO de contract/gateway.graphql (que sigue completo para /api/graphql, BFF-D3): mismos campos, argumentos,
#   descripciones y directivas. Lo genera \`node contract/tools/generar_bff_graphql.mjs\`: NO editarlo a mano; los cambios se
#   hacen en gateway.graphql y se regenera. Transporte, seguridad, idempotencia y errores: los del encabezado de gateway.graphql.
#   Cada campo llama a UN microservicio de respuesta (→ MS.<servicio> <operationId>), nunca al ESB ni a un MS.G.
# =====================================================================================================================
`,
  admin: `# =====================================================================================================================
# EcoAirlines — BFF Admin (/api/bff/admin/graphql) · contrato v1.0.0 · Reto 2, fase BFF-0 (PLAN/PLAN_RETO3_BFF.md)
# =====================================================================================================================
#
# QUÉ ES
#   El backend a la medida del ADMINISTRADOR: panel e indicadores, usuarios y partners, precios, rutas y flota, operaciones y
#   retrasos, reservas de todos los canales, mostrador, reportes y OBSERVABILIDAD (historial de eventos, telemetría, recorrido
#   y mapa en vivo por WebSocket). Solo acepta tokens de usuario con rol ADMIN. No contiene compras ni el perfil del cliente
#   (están en bff-web.graphql); \`login\`, \`me\`, \`airports\` y \`flightStatus\` están en los dos.
#
# DE DÓNDE SALE
#   Es un SUBCONJUNTO de contract/gateway.graphql (que sigue completo para /api/graphql, BFF-D3): mismos campos, argumentos,
#   descripciones y directivas. Lo genera \`node contract/tools/generar_bff_graphql.mjs\`: NO editarlo a mano; los cambios se
#   hacen en gateway.graphql y se regenera. Transporte, seguridad, idempotencia y errores: los del encabezado de gateway.graphql.
#   Cada campo llama a UN microservicio de respuesta (→ MS.<servicio> <operationId>), nunca al ESB ni a un MS.G.
# =====================================================================================================================
`,
};

const named = (type) => (type.kind === Kind.NAMED_TYPE ? type.name.value : named(type.type));

/** El esquema del BFF: directivas y escalares completos, raíces filtradas y solo los tipos alcanzables. */
export function buildBffSdl(gatewaySdl, bff) {
  const document = parse(gatewaySdl);
  const roots = BFF_FIELDS[bff];
  const definitions = new Map();
  for (const definition of document.definitions) if (definition.name) definitions.set(definition.name.value, definition);

  for (const [root, fields] of Object.entries(roots)) {
    const type = definitions.get(root);
    const missing = fields.filter((field) => !type.fields.some((f) => f.name.value === field));
    if (missing.length) throw new Error(`gateway.graphql no tiene ${root}.${missing.join(', ')}`);
  }

  // Tipos alcanzables desde los campos raíz elegidos (argumentos, campos de objetos e inputs, interfaces y uniones).
  const reachable = new Set(ALWAYS);
  const pending = [];
  const add = (name) => {
    if (!reachable.has(name)) {
      reachable.add(name);
      pending.push(name);
    }
  };
  for (const [root, fields] of Object.entries(roots)) {
    for (const field of definitions.get(root).fields.filter((f) => fields.includes(f.name.value))) {
      add(named(field.type));
      for (const argument of field.arguments ?? []) add(named(argument.type));
    }
  }
  for (const name of ALWAYS) pending.push(name);
  while (pending.length) {
    const definition = definitions.get(pending.pop());
    if (!definition) continue; // escalar estándar (String, Int…)
    for (const field of definition.fields ?? []) {
      add(named(field.type));
      for (const argument of field.arguments ?? []) add(named(argument.type));
    }
    for (const iface of definition.interfaces ?? []) add(iface.name.value);
    for (const member of definition.types ?? []) add(member.name.value);
  }

  const kept = document.definitions.flatMap((definition) => {
    if (definition.kind === Kind.DIRECTIVE_DEFINITION || definition.kind === Kind.SCALAR_TYPE_DEFINITION || definition.kind === Kind.SCHEMA_DEFINITION) {
      return [definition];
    }
    const name = definition.name?.value;
    if (name in roots) return [{ ...definition, fields: definition.fields.filter((f) => roots[name].includes(f.name.value)) }];
    return reachable.has(name) ? [definition] : [];
  });
  return `${HEADER[bff]}\n${print({ kind: Kind.DOCUMENT, definitions: kept })}\n`;
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  const gateway = readFileSync(join(CONTRACT, 'gateway.graphql'), 'utf8');
  const check = process.argv.includes('--check');
  let stale = false;
  for (const bff of Object.keys(BFF_FIELDS)) {
    const file = join(CONTRACT, `bff-${bff}.graphql`);
    const sdl = buildBffSdl(gateway, bff);
    if (check) {
      let current = '';
      try {
        current = readFileSync(file, 'utf8');
      } catch {
        // no existe todavía
      }
      if (current !== sdl) {
        stale = true;
        console.error(`${file} no está al día: ejecuta node contract/tools/generar_bff_graphql.mjs`);
      }
    } else {
      writeFileSync(file, sdl);
      console.log(`escrito ${file}`);
    }
  }
  if (stale) process.exit(1);
}
