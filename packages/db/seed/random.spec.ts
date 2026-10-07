import { createRandom } from './random';

const draw = (seed: string) => {
  const random = createRandom(seed);
  return [random.int(1, 1000), random.uuid(), random.pick(['a', 'b', 'c']), random.uuid()];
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

  it('makes IDs in the shape of uuidv7, in rising order', () => {
    const random = createRandom('ids');
    const ids = Array.from({ length: 50 }, () => random.uuid());

    for (const id of ids) {
      expect(id).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
    }
    expect([...ids].sort()).toEqual(ids);
    expect(new Set(ids).size).toBe(ids.length);
  });

  it('keeps a topic unchanged, whatever was drawn elsewhere', () => {
    const quiet = createRandom('seed');
    const busy = createRandom('seed');
    busy.int(1, 10);
    busy.fork('clinics').uuid();

    expect(busy.fork('staff').uuid()).toBe(quiet.fork('staff').uuid());
    expect(quiet.fork('staff').uuid()).not.toBe(quiet.fork('clinics').uuid());
  });
});
