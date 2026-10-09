import type { Rows } from './build';

/** Saves round trips, and stays far below the 65,535 values that one statement may bind. */
const BATCH = 1000;

type Table = keyof Rows;
/**
 * The tables the seed writes to. Any Prisma client fits, whether its types were read from this
 * package's source or from its build.
 */
export type SeedClient = Record<Table, unknown>;
interface Model {
  findMany(args: { where: { id: { in: string[] } }; select: { id: true } }): Promise<Row[]>;
  createMany(args: { data: Row[] }): Promise<{ count: number }>;
}
interface Row {
  id?: string;
}

export type Counts = Record<Table, { built: number; inserted: number }>;

const isUniqueClash = (error: unknown) =>
  typeof error === 'object' && error !== null && 'code' in error && error.code === 'P2002';

/**
 * Inserts the rows whose ID is not there yet, and returns how many that was. A row that exists
 * is left as it is, including whatever someone has since changed.
 *
 * Only the ID decides. A new row that clashes with another on a slug, an address or a record
 * number is an error, because it means that the database holds something this seed did not
 * build. There is no transaction: a run that stops half way is finished by the next one.
 */
export async function writeRows(prisma: SeedClient, rows: Rows, counts: Partial<Counts> = {}) {
  for (const table of Object.keys(rows) as Table[]) {
    const data: Row[] = rows[table];
    const count = (counts[table] ??= { built: 0, inserted: 0 });
    count.built += data.length;
    // The delegates share these methods, and their argument types differ only in the row.
    const model = prisma[table] as Model;
    for (let from = 0; from < data.length; from += BATCH) {
      const batch = data.slice(from, from + BATCH);
      const ids = batch.flatMap(({ id }) => (id ? [id] : []));
      const found = await model.findMany({ where: { id: { in: ids } }, select: { id: true } });
      const there = new Set(found.map(({ id }) => id));
      const missing = batch.filter(({ id }) => !there.has(id));
      if (missing.length === 0) continue;
      try {
        count.inserted += (await model.createMany({ data: missing })).count;
      } catch (error) {
        if (!isUniqueClash(error)) throw error;
        throw new Error(
          `A new row for ${table} clashes with one that exists under another ID. This ` +
            'database was seeded by another version of the seed, or holds data of its own. ' +
            'For a local database, remove the volume with `docker compose down -v` and start again.',
          { cause: error },
        );
      }
    }
  }
  return counts as Counts;
}
