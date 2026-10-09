import { createRandom } from './random';

const draw = (seed: string) => {
  const random = createRandom(seed);
  return [random.int(1, 1000), random.pick(['a', 'b', 'c']), random.bytes(4).toString('hex')];
};

describe('createRandom', () => {
  it('gives the same values for the same seed', () => {
    expect(draw('one')).toEqual(draw('one'));
    expect(draw('one')).not.toEqual(draw('two'));
  });

  it('stays inside the range it was given', () => {
    const random = createRandom('range');
    const values = Array.from({ length: 500 }, () => random.int(3, 7));

    expect(new Set(values)).toEqual(new Set([3, 4, 5, 6, 7]));
  });

  it('keeps a topic unchanged, whatever was drawn elsewhere', () => {
    const quiet = createRandom('seed');
    const busy = createRandom('seed');
    busy.int(1, 10);
    busy.fork('clinics').int(1, 10);

    const value = (random: typeof quiet, topic: string) => random.fork(topic).int(1, 1e9);
    expect(value(busy, 'staff')).toBe(value(quiet, 'staff'));
    expect(value(quiet, 'staff')).not.toBe(value(quiet, 'clinics'));
  });
});
