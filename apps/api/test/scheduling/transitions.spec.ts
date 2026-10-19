import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { appointmentStatus } from '@wardline/contracts';
import { canBecome, isUpcoming, NEXT_STATUSES } from '../../src/modules/scheduling/transitions';

/** The arrows between statuses in the appointment diagram of docs/data-model.md. */
function readDiagram(): string[] {
  const text = readFileSync(join(__dirname, '../../../../docs/data-model.md'), 'utf8');
  const diagram = text
    .split('```')
    .find((block) => block.includes('stateDiagram-v2') && block.includes('booked'));
  return [...(diagram ?? '').matchAll(/^\s*(\w+) --> (\w+)$/gm)].map(
    ([, from, to]) => `${from} --> ${to}`,
  );
}

describe('appointment statuses', () => {
  it('change as the diagram in the data model says', () => {
    const coded = Object.entries(NEXT_STATUSES).flatMap(([from, next]) =>
      next.map((to) => `${from} --> ${to}`),
    );
    expect(coded.length).toBeGreaterThan(0);
    expect(coded.sort()).toEqual(readDiagram().sort());
  });

  it('cover every status of the contract', () => {
    expect(Object.keys(NEXT_STATUSES).sort()).toEqual([...appointmentStatus.options].sort());
  });

  it('let only booked and confirmed appointments be moved or cancelled', () => {
    expect(appointmentStatus.options.filter(isUpcoming)).toEqual(['booked', 'confirmed']);
    expect(canBecome('cancelled', 'booked')).toBe(false);
    expect(canBecome('checked_in', 'cancelled')).toBe(false);
  });
});
