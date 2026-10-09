import { stableId } from './ids';

describe('stableId', () => {
  it('depends on the seed and the name, and on nothing else', () => {
    expect(stableId('seed', 'patient:north:17')).toBe(stableId('seed', 'patient:north:17'));
    expect(stableId('seed', 'patient:north:17')).not.toBe(stableId('seed', 'patient:north:18'));
    expect(stableId('seed', 'patient:north:17')).not.toBe(stableId('other', 'patient:north:17'));
  });

  it('is shaped like uuidv7, and a tick moves it later', () => {
    const first = stableId('seed', 'version:1:identity');
    const second = stableId('seed', 'version:1:demographics', 1);

    for (const id of [first, second]) {
      expect(id).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
    }
    expect(first < second).toBe(true);
  });
});
