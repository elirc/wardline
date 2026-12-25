import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { orderStatus } from '@wardline/contracts';
import { canBecome, NEXT_STATUSES } from '../../src/modules/orders/transitions';

/** The arrows between statuses in the order diagram of docs/data-model.md. */
function readDiagram(): string[] {
  const text = readFileSync(join(__dirname, '../../../../docs/data-model.md'), 'utf8');
  const diagram = text
    .split('```')
    .find((block) => block.includes('stateDiagram-v2') && block.includes('acknowledged'));
  return [...(diagram ?? '').matchAll(/^\s*(\w+) --> (\w+)$/gm)].map(
    ([, from, to]) => `${from} --> ${to}`,
  );
}

describe('order statuses', () => {
  it('change as the diagram in the data model says', () => {
    const coded = Object.entries(NEXT_STATUSES).flatMap(([from, next]) =>
      next.map((to) => `${from} --> ${to}`),
    );
    expect(coded.length).toBeGreaterThan(0);
    expect(coded.sort()).toEqual(readDiagram().sort());
  });

  it('cover every status of the contract', () => {
    expect(Object.keys(NEXT_STATUSES).sort()).toEqual([...orderStatus.options].sort());
  });

  it('let only a draft be signed, and nothing follow a cancellation', () => {
    expect(orderStatus.options.filter((status) => canBecome(status, 'signed'))).toEqual(['draft']);
    expect(NEXT_STATUSES.cancelled).toEqual([]);
    expect(canBecome('signed', 'draft')).toBe(false);
  });
});
