import type { IncomingMessage, Server } from 'node:http';
import type { Duplex } from 'node:stream';
import { Logger } from '@nestjs/common';
import WebSocket, { type RawData, WebSocketServer } from 'ws';
import { BFF_INFO, type GraphqlBff } from '../config.js';
import type { GatewayRuntime } from '../runtime.js';
import { GRAPHQL_ROUTES } from './routing.js';

/** Protocolo de las suscripciones (graphql-ws). */
const PROTOCOL = 'graphql-transport-ws';
/** Mensajes que se guardan mientras se abre la conexión con el BFF (el cliente manda `connection_init` y luego espera). */
const MAX_PENDING = 20;

/** Códigos de cierre que se pueden reenviar tal cual (los 4xxx de graphql-ws, p. ej. 4403, y los normales). */
const forwardableCode = (code: number) => (code >= 4000 && code <= 4999) || code === 1000 || code === 1001 || code === 1011 || code === 1013;

const wsUrl = (httpBase: string, path: string) => `${httpBase.replace(/^http/, 'ws')}${path}`;

/**
 * Suscripciones GraphQL (WebSocket) hacia los BFF (D58–D59): el gateway no las resuelve, solo **une** la conexión del navegador
 * con la del BFF y copia los mensajes en los dos sentidos.
 * - `/api/bff/web/graphql` y `/api/bff/admin/graphql`: se conecta enseguida a su BFF.
 * - `/api/graphql` (D61): espera el primer mensaje (`connection_init`, que trae el token) y conecta al BFF Admin si el token es
 *   de un administrador (recorrido y mapa en vivo) o al BFF Web si no (avisos de sus reservas).
 * El BFF verifica el token y cierra con 4403 si no sirve; ese cierre llega igual al navegador.
 */
export function attachWebSocketProxy(server: Server, runtime: GatewayRuntime): void {
  const logger = new Logger('BFF-WS');
  const wss = new WebSocketServer({ noServer: true, handleProtocols: (protocols) => (protocols.has(PROTOCOL) ? PROTOCOL : false) });

  server.on('upgrade', (request: IncomingMessage, socket: Duplex, head: Buffer) => {
    const path = new URL(request.url ?? '/', 'http://gateway').pathname;
    if (!(path in GRAPHQL_ROUTES)) {
      socket.end('HTTP/1.1 404 Not Found\r\nConnection: close\r\n\r\n');
      return;
    }
    wss.handleUpgrade(request, socket, head, (client) => bridge(client, request, path));
  });

  function bridge(client: WebSocket, request: IncomingMessage, path: string): void {
    const pending: { data: RawData; isBinary: boolean }[] = [];
    let upstream: WebSocket | undefined;
    let choosing = false;
    const forwardedFor = request.headers['x-forwarded-for'];
    const ip = (typeof forwardedFor === 'string' ? forwardedFor.split(',')[0]?.trim() : undefined) || request.socket.remoteAddress || '';

    const closeClient = (code: number, reason: string | Buffer) => {
      if (client.readyState === WebSocket.OPEN || client.readyState === WebSocket.CONNECTING) client.close(forwardableCode(code) ? code : 1011, reason);
    };

    const connect = (bff: GraphqlBff) => {
      const socket = new WebSocket(wsUrl(runtime.config.upstreams[bff], BFF_INFO[bff].path), PROTOCOL, {
        headers: { 'x-forwarded-for': ip, 'x-forwarded-path': path },
        handshakeTimeout: 5_000,
      });
      upstream = socket;
      socket.on('open', () => {
        for (const message of pending.splice(0)) socket.send(message.data, { binary: message.isBinary });
      });
      socket.on('message', (data, isBinary) => {
        if (client.readyState === WebSocket.OPEN) client.send(data, { binary: isBinary });
      });
      socket.on('close', (code, reason) => closeClient(code, reason));
      socket.on('error', (error) => {
        logger.warn(`${bff} no aceptó la suscripción: ${error.message}`);
        closeClient(1011, `${bff} no está disponible.`);
      });
    };

    /** Primer mensaje en `/api/graphql`: el token de `connection_init` decide el BFF. */
    const choose = async (data: RawData) => {
      choosing = true;
      let authorization: string | undefined;
      try {
        const message = JSON.parse(data.toString()) as { type?: string; payload?: Record<string, unknown> };
        const value = message.payload?.['authorization'] ?? message.payload?.['Authorization'];
        if (typeof value === 'string') authorization = value;
      } catch {
        // Un mensaje ilegible: el BFF Web lo rechazará con el código de graphql-ws.
      }
      connect((await runtime.bffRouting.isAdmin(authorization)) ? 'bff-admin' : 'bff-web');
    };

    client.on('message', (data, isBinary) => {
      if (upstream?.readyState === WebSocket.OPEN) {
        upstream.send(data, { binary: isBinary });
        return;
      }
      if (pending.length >= MAX_PENDING) {
        client.close(1008, 'Demasiados mensajes antes de abrir la suscripción.');
        return;
      }
      pending.push({ data, isBinary });
      if (!upstream && !choosing) void choose(data);
    });
    client.on('close', () => {
      if (upstream && (upstream.readyState === WebSocket.OPEN || upstream.readyState === WebSocket.CONNECTING)) upstream.terminate();
    });
    client.on('error', () => upstream?.terminate());

    const fixed = GRAPHQL_ROUTES[path];
    if (fixed) connect(fixed);
  }
}
