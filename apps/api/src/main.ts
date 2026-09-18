import 'reflect-metadata';
import { NestFactory } from '@nestjs/core';
import type { NestExpressApplication } from '@nestjs/platform-express';
import { Logger } from 'nestjs-pino';
import { AppModule } from './app.module';
import { ENV, type Env } from './platform/env';
import { configureHttp } from './platform/http';

async function main() {
  const app = await NestFactory.create<NestExpressApplication>(AppModule, {
    bufferLogs: true,
    // Webhook signatures cover the exact bytes that were sent.
    rawBody: true,
  });
  app.useLogger(app.get(Logger));
  configureHttp(app);
  await app.listen(app.get<Env>(ENV).API_PORT);
}

void main();
