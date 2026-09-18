import { Body, Headers, Param, ParseUUIDPipe, Query, type PipeTransform } from '@nestjs/common';
import type { z } from 'zod';
import { ProblemError } from './problem';

class ZodPipe<T extends z.ZodType> implements PipeTransform<unknown, z.output<T>> {
  constructor(private readonly schema: T) {}

  transform(value: unknown): z.output<T> {
    const result = this.schema.safeParse(value ?? {});
    if (result.success) return result.data;
    const fields = result.error.issues.map((issue) => ({
      path: issue.path.join('.'),
      message: issue.message,
    }));
    throw new ProblemError(400, 'invalid-request', undefined, fields);
  }
}

/** The request body, checked against a schema from @wardline/contracts. */
export const ZodBody = (schema: z.ZodType) => Body(new ZodPipe(schema));
export const ZodQuery = (schema: z.ZodType) => Query(new ZodPipe(schema));

const uuid = new ParseUUIDPipe({
  exceptionFactory: () => new ProblemError(404, 'route-not-found'),
});
export const IdParam = (name = 'id') => Param(name, uuid);

export const IdempotencyKey = () => Headers('idempotency-key');
