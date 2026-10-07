import type { Rows } from './build';

/** Saves round trips, and stays far below the 65,535 values that one statement may bind. */
const BATCH = 1000;

type Table = keyof Rows;
/**
 * The tables the seed writes to. Any Prisma client fits, whether its types were read from this
 * package's source or from its build.
 */
export type SeedClient = Record<Table, unknown>;
interface Inserts {
  createMany(args: { data: unknown[]; skipDuplicates: true }): Promise<{ count: number }>;
}

export type Counts = Record<Table, { built: number; inserted: number }>;

/**
 * Inserts what is not there yet, and returns how much that was. Rows keep their IDs between
 * runs, so a row that exists is left as it is, including whatever someone has since changed.
 * There is no transaction: a run that stops half way is finished by the next one.
 */
export async function writeRows(prisma: SeedClient, rows: Rows, counts: Partial<Counts> = {}) {
  for (const table of Object.keys(rows) as Table[]) {
    const data: unknown[] = rows[table];
    const count = (counts[table] ??= { built: 0, inserted: 0 });
    count.built += data.length;
    for (let from = 0; from < data.length; from += BATCH) {
      // The delegates share this method, and their argument types differ only in the row.
      const inserts = prisma[table] as Inserts;
      const batch = data.slice(from, from + BATCH);
      count.inserted += (await inserts.createMany({ data: batch, skipDuplicates: true })).count;
    }
  }
  return counts as Counts;
}
