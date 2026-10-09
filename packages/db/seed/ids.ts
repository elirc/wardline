import { createHash } from 'node:crypto';

/** Every seeded ID carries this moment, so seeded rows sit together in the index. */
const ID_EPOCH = Date.UTC(2026, 0, 1);

/**
 * The ID of the row with this name, such as `patient:north-shore:17`. It comes from the name
 * and the seed alone, and never from the random generator, so a builder can draw more or
 * fewer values without moving an ID. It is shaped like the database's `uuidv7()`.
 *
 * `tick` moves the ID's moment forward by milliseconds, for rows that are read in ID order.
 */
export function stableId(seed: string, name: string, tick = 0): string {
  const id = createHash('sha256').update(`${seed}\n${name}`).digest().subarray(0, 16);
  id.writeUIntBE(ID_EPOCH + tick, 0, 6);
  id[6] = 0x70 | (id.readUInt8(6) & 0x0f);
  id[8] = 0x80 | (id.readUInt8(8) & 0x3f);
  const hex = id.toString('hex');
  return [
    hex.slice(0, 8),
    hex.slice(8, 12),
    hex.slice(12, 16),
    hex.slice(16, 20),
    hex.slice(20),
  ].join('-');
}
