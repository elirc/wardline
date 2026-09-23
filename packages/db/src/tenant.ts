import type { PrismaClient } from './generated/client';

/** Tables that belong to the platform, not to one clinic group. See docs/data-model.md. */
const PLATFORM_MODELS = new Set(['OutboxEvent', 'ProcessedEvent', 'WebhookDelivery']);

const GROUP = 'ClinicGroup';
const NO_NEW_GROUPS = 'A clinic group cannot be created from inside a clinic group';

/** The column that says which group a row belongs to. */
const groupKeyOf = (model: string) => (model === GROUP ? 'id' : 'clinicGroupId');

/**
 * Relation writes that pick an existing row. Prisma rewrites every column of the foreign key,
 * the group included, so these would move a row between groups and satisfy the constraint.
 */
const MOVES = new Set(['connect', 'connectOrCreate', 'disconnect', 'set']);

type Row = Record<string, unknown>;
interface Args {
  where?: Row;
  data?: Row | Row[];
  create?: Row;
  update?: Row;
}

/** What Prisma knows about each table. `kind` is "object" for a relation. */
export type Models = Record<
  string,
  { fields: readonly { name: string; kind: string; type: string }[] }
>;

/** Adds the clinic group to one query, or refuses it if it could touch a different group. */
export function scopeArgs(
  models: Models,
  model: string,
  operation: string,
  input: unknown,
  clinicGroupId: string,
): Args {
  const args: Args = { ...(input as Args | undefined) };
  const key = groupKeyOf(model);

  const checked = (name: string, row: Row): Row => {
    const named = row[groupKeyOf(name)];
    if (named !== undefined && named !== clinicGroupId) {
      throw new Error('A row cannot be written to another clinic group');
    }
    for (const field of models[name]?.fields ?? []) {
      const writes = row[field.name];
      if (field.kind !== 'object' || !writes || typeof writes !== 'object') continue;
      for (const [write, payload] of Object.entries(writes)) {
        if (payload === undefined) continue;
        if (MOVES.has(write)) {
          throw new Error(`Set the ID column instead of using ${write} on ${name}.${field.name}`);
        }
        // Creating a group from one of its rows would move that row into the new group.
        if (field.type === GROUP && write !== 'update') throw new Error(NO_NEW_GROUPS);
        for (const nested of nestedRows(write, payload)) checked(field.type, nested);
      }
    }
    return row;
  };
  const own = (row: Row): Row => ({ ...checked(model, row), clinicGroupId });

  if (model === GROUP && (operation.startsWith('create') || operation === 'upsert')) {
    throw new Error(NO_NEW_GROUPS);
  }
  if (operation.startsWith('create')) {
    args.data = Array.isArray(args.data) ? args.data.map(own) : own(args.data ?? {});
    return args;
  }
  // AND keeps whatever the caller asked for, so a filter on another group finds nothing.
  const asked = args.where ?? {};
  args.where =
    asked[key] === undefined || asked[key] === clinicGroupId
      ? { ...asked, [key]: clinicGroupId }
      : { ...asked, AND: [asked.AND ?? [], { [key]: clinicGroupId }].flat() };
  if (operation === 'upsert') {
    args.create = own(args.create ?? {});
    args.update = checked(model, args.update ?? {});
  } else if (operation.startsWith('update')) {
    args.data = checked(model, (args.data as Row | undefined) ?? {});
  }
  return args;
}

/** The rows inside one nested write, such as `{ create: [...] }` on a relation. */
function nestedRows(write: string, payload: unknown): Row[] {
  const items = [payload].flat() as Row[];
  switch (write) {
    case 'create':
      return items;
    case 'createMany':
    case 'updateMany':
      return items.flatMap<Row>((item) => item.data as Row | Row[]);
    case 'update':
      return items.map((item) => (item.data as Row | undefined) ?? item);
    case 'upsert':
      return items.flatMap((item) => [item.create as Row, item.update as Row]);
    default:
      return [];
  }
}

function modelsOf(prisma: PrismaClient): Models {
  // Prisma does not document this property. If an upgrade removes it, nothing may run unscoped.
  const { _runtimeDataModel: known } = prisma as unknown as {
    _runtimeDataModel?: { models?: Models };
  };
  if (!known?.models?.ClinicGroup) throw new Error('Prisma no longer describes its models');
  return known.models;
}

/**
 * A client that sees one clinic group only. Transactions started from it are scoped too. Raw
 * SQL is not, which is why it lives in *.sql.ts files. See ADR 2.
 */
export function scopeToGroup(prisma: PrismaClient, clinicGroupId: string): PrismaClient {
  const models = modelsOf(prisma);
  const scoped = prisma.$extends({
    name: 'clinic-group-scope',
    query: {
      $allModels: {
        $allOperations({ model, operation, args, query }) {
          if (PLATFORM_MODELS.has(model)) return query(args);
          return query(scopeArgs(models, model, operation, args, clinicGroupId) as typeof args);
        },
      },
    },
  });
  // The extension changes queries and not types, so callers can keep using PrismaClient.
  return scoped as unknown as PrismaClient;
}
