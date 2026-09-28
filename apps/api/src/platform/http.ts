import { VersioningType } from '@nestjs/common';
import type { NestExpressApplication } from '@nestjs/platform-express';
import cookieParser from 'cookie-parser';
import { ENV, type Env } from './env';
import { ProblemFilter } from './problem';

/** Everything the real server and the tests must set up in the same way. */
export function configureHttp(app: NestExpressApplication) {
  app.disable('x-powered-by');
  // Only our own proxies may say who the caller is. Anyone else's X-Forwarded-For is ignored,
  // so a caller who reaches the API directly cannot pick the address that rate limits see.
  app.set('trust proxy', app.get<Env>(ENV).TRUSTED_PROXIES);
  app.useBodyParser('json', { limit: '256kb' });
  app.use(cookieParser());
  app.setGlobalPrefix('api', { exclude: ['health/live', 'health/ready'] });
  app.enableVersioning({ type: VersioningType.URI, defaultVersion: '1' });
  app.useGlobalFilters(new ProblemFilter());
  app.enableShutdownHooks();
}
