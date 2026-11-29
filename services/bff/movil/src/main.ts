import './telemetry.js';
import 'reflect-metadata';
import { NestFactory } from '@nestjs/core';
import type { NestExpressApplication } from '@nestjs/platform-express';
import { createMovilRuntime, loadConfig, MovilModule, setupMovil } from './app.js';

/** bff-movil: REST en PORT (8080), rutas /api/bff/movil/*. Solo lo alcanza el gateway. */
const config = loadConfig(process.env);
const runtime = createMovilRuntime(config);
const app = await NestFactory.create<NestExpressApplication>(MovilModule.register(runtime), { bufferLogs: true, bodyParser: false });
setupMovil(app, runtime);
await app.listen(config.port);
