import type { PrismaClient } from './generated/client';

/** Tables that belong to the platform, not to one clinic group. See docs/data-model.md. */
const PLATFORM_MODELS = new Set([
  'ClinicGroup',
  'OutboxEvent',
  'ProcessedEvent',
  'WebhookDelivery',
]);

type Row = Record<string, unknown>;
interface Args {
  where?: Row;
  data?: Row | Row[];
  create?: Row;
  update?: Row;
}

/** Adds the clinic group to one query, or refuses it if it names a different group. */
export function scopeArgs(operation: string, input: unknown, clinicGroupId: string): Args {
  const args: Args = { ...(input as Args | undefined) };

  const own = (row: Row): Row => {
    if (row.clinicGroupId !== undefined && row.clinicGroupId !== clinicGroupId) {
      throw new Error('A row cannot be written to another clinic group');
    }
    return { ...row, clinicGroupId };
  };
  const unmoved = (row: Row): Row => {
    if ('clinicGroupId' in row) own(row);
    return row;
  };

  if (operation.startsWith('create')) {
    args.data = Array.isArray(args.data) ? args.data.map(own) : own(args.data ?? {});
    return args;
  }
  // AND keeps whatever the caller asked for, so a filter on another group finds nothing.
  const asked = args.where ?? {};
  args.where =
    asked.clinicGroupId === undefined || asked.clinicGroupId === clinicGroupId
      ? { ...asked, clinicGroupId }
      : { ...asked, AND: [asked.AND ?? [], { clinicGroupId }].flat() };
  if (operation === 'upsert') {
    args.create = own(args.create ?? {});
    args.update = unmoved(args.update ?? {});
  } else if (operation.startsWith('update')) {
    args.data = unmoved((args.data as Row | undefined) ?? {});
  }
  return args;
}

/**
 * A client that sees one clinic group only. Transactions started from it are scoped too. Raw
 * SQL is not, which is why it lives in *.sql.ts files. See ADR 2.
 */
export function scopeToGroup(prisma: PrismaClient, clinicGroupId: string): PrismaClient {
  const scoped = prisma.$extends({
    name: 'clinic-group-scope',
    query: {
      $allModels: {
        $allOperations({ model, operation, args, query }) {
          if (PLATFORM_MODELS.has(model)) return query(args);
          return query(scopeArgs(operation, args, clinicGroupId) as typeof args);
        },
      },
    },
  });
  // The extension changes queries and not types, so callers can keep using PrismaClient.
  return scoped as unknown as PrismaClient;
}
