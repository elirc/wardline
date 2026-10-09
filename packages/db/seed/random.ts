import { createHash } from 'node:crypto';

export interface Random {
  /** A whole number from `min` to `max`, both included. */
  int(min: number, max: number): number;
  pick<T>(items: readonly T[]): T;
  chance(probability: number): boolean;
  bytes(length: number): Buffer;
  /**
   * A generator of its own for one topic, or for one row. Drawing more values from it leaves
   * what the others produce unchanged.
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

  const random: Random = {
    int: (min, max) => min + Math.floor((next() / 2 ** 32) * (max - min + 1)),
    pick: (items) => {
      if (items.length === 0) throw new Error('Nothing to pick from');
      return items[random.int(0, items.length - 1)] as (typeof items)[number];
    },
    chance: (probability) => next() / 2 ** 32 < probability,
    bytes: (length) => Buffer.from(Array.from({ length }, () => next() & 0xff)),
    fork: (topic) => createRandom(`${seed}/${topic}`),
  };
  return random;
}
