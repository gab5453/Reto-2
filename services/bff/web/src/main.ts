import './telemetry.js';
import 'reflect-metadata';
import { NestFactory } from '@nestjs/core';
import type { NestExpressApplication } from '@nestjs/platform-express';
import { BffGraphqlModule, createBffRuntime, setupBff } from '@ecoairlines/graphql-bff';
import { BFF_WEB, loadConfig } from './app.js';

/** bff-web: HTTP y WebSocket en PORT (8080), GraphQL en /api/bff/web/graphql. Solo lo alcanza el gateway. */
const config = loadConfig(process.env);
const runtime = createBffRuntime(BFF_WEB, config);
const app = await NestFactory.create<NestExpressApplication>(BffGraphqlModule.register(runtime), { bufferLogs: true, bodyParser: false });
setupBff(app, runtime);
await app.listen(config.port);
