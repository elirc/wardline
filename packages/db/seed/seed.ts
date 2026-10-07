import { hash } from '@node-rs/argon2';
import { buildGroup, type Rows } from './build';
import { createRandom } from './random';
import type { Shape } from './shape';
import { writeRows, type Counts, type SeedClient } from './write';

/**
 * One hash serves every account, because hashing is slow on purpose and the full seed has
 * thousands of people. The salt comes from the seed too, so a second run builds the same rows.
 */
export const hashPassword = (shape: Shape) =>
  hash(shape.password, {
    // Argon2id with the costs that sign-in uses for a new password.
    memoryCost: 19_456,
    timeCost: 2,
    parallelism: 1,
    salt: createRandom(shape.seed).fork('password').bytes(16),
  });

/** The rows of every group, one group at a time, so the full seed never holds them all. */
export function* buildAll(shape: Shape, passwordHash: string): Generator<Rows> {
  const random = createRandom(shape.seed);
  for (const group of shape.groups) {
    yield buildGroup(group, random.fork(`group/${group.slug}`), passwordHash);
  }
}

/** Builds the shape and inserts whatever is missing. Safe to run again. */
export async function seed(prisma: SeedClient, shape: Shape): Promise<Counts> {
  const counts: Partial<Counts> = {};
  for (const rows of buildAll(shape, await hashPassword(shape))) {
    await writeRows(prisma, rows, counts);
  }
  return counts as Counts;
}
