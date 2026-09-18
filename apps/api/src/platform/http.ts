import { VersioningType } from '@nestjs/common';
import type { NestExpressApplication } from '@nestjs/platform-express';
import cookieParser from 'cookie-parser';
import { ProblemFilter } from './problem';

/** Everything the real server and the tests must set up in the same way. */
export function configureHttp(app: NestExpressApplication) {
  app.disable('x-powered-by');
  app.set('trust proxy', 'loopback, uniquelocal');
  app.useBodyParser('json', { limit: '256kb' });
  app.use(cookieParser());
  app.setGlobalPrefix('api', { exclude: ['health/live', 'health/ready'] });
  app.enableVersioning({ type: VersioningType.URI, defaultVersion: '1' });
  app.useGlobalFilters(new ProblemFilter());
  app.enableShutdownHooks();
}
