import { createHash } from 'node:crypto';

/** IDs are stamped from this moment on, one millisecond apart, so reruns produce the same ones. */
const ID_EPOCH = Date.UTC(2026, 0, 1);

export interface Random {
  /** A whole number from `min` to `max`, both included. */
  int(min: number, max: number): number;
  pick<T>(items: readonly T[]): T;
  chance(probability: number): boolean;
  /** Shaped like the database's `uuidv7()`, so seeded rows also land together in the index. */
  uuid(): string;
  bytes(length: number): Buffer;
  /**
   * A generator of its own for one topic. Adding a topic, or drawing more values in one, leaves
   * what the others produce unchanged, and with it the IDs of rows that are already seeded.
   */
  fork(topic: string): Random;
}

/** The same seed always gives the same values, on every machine. */
export function createRandom(seed: string): Random {
  // sfc32, seeded from a hash so that similar seeds still give unrelated streams.
  const digest = createHash('sha256').update(seed).digest();
  let a = digest.readUInt32LE(0);
  let b = digest.readUInt32LE(4);
  let c = digest.readUInt32LE(8);
  let d = digest.readUInt32LE(12);
  const next = () => {
    const t = (((a + b) | 0) + d) | 0;
    d = (d + 1) | 0;
    a = b ^ (b >>> 9);
    b = (c + (c << 3)) | 0;
    c = ((c << 21) | (c >>> 11)) + t;
    c |= 0;
    return t >>> 0;
  };
  for (let i = 0; i < 12; i += 1) next();

  let ids = 0;
  const random: Random = {
    int: (min, max) => min + Math.floor((next() / 2 ** 32) * (max - min + 1)),
    pick: (items) => {
      if (items.length === 0) throw new Error('Nothing to pick from');
      return items[random.int(0, items.length - 1)] as (typeof items)[number];
    },
    chance: (probability) => next() / 2 ** 32 < probability,
    bytes: (length) => Buffer.from(Array.from({ length }, () => next() & 0xff)),
    uuid: () => {
      const id = random.bytes(16);
      id.writeUIntBE(ID_EPOCH + ids, 0, 6);
      ids += 1;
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
    },
    fork: (topic) => createRandom(`${seed}/${topic}`),
  };
  return random;
}
