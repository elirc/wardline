import { blocksOverlap, createException, replaceAvailability, slotsQuery } from './scheduling';

const CLINIC = '0197a5b0-0000-7000-8000-00000000000a';
const TYPE = '0197a5b0-0000-7000-8000-00000000000b';
const block = (
  startsLocal: string,
  endsLocal: string,
  validFrom = '2026-01-01',
  validTo?: string,
) => ({
  startsLocal,
  endsLocal,
  capacity: 1,
  validFrom,
  validTo,
});
const pathsOf = (result: { error?: { issues: { path: PropertyKey[] }[] } }) =>
  result.error?.issues.map((issue) => issue.path.join('.'));

describe('availability blocks', () => {
  it('overlap when they share hours on a date when both are valid', () => {
    expect(blocksOverlap(block('09:00', '12:00'), block('11:30', '13:00'))).toBe(true);
    expect(blocksOverlap(block('09:00', '12:00'), block('12:00', '13:00'))).toBe(false);
    expect(
      blocksOverlap(
        block('09:00', '12:00', '2026-01-01', '2026-03-31'),
        block('09:00', '12:00', '2026-03-31'),
      ),
    ).toBe(true);
    expect(
      blocksOverlap(
        block('09:00', '12:00', '2026-01-01', '2026-03-31'),
        block('08:00', '12:00', '2026-04-01'),
      ),
    ).toBe(false);
  });

  it('are refused when one overlaps another, and the answer names it', () => {
    const day = { clinicId: CLINIC, weekday: 1 };
    const blocks = [block('09:00', '12:00'), block('13:00', '17:00'), block('16:00', '18:00')];
    expect(pathsOf(replaceAvailability.safeParse({ ...day, blocks }))).toEqual(['blocks.2']);
    expect(replaceAvailability.safeParse({ ...day, blocks: blocks.slice(0, 2) }).success).toBe(
      true,
    );
    expect(replaceAvailability.safeParse({ ...day, blocks: [] }).success).toBe(true);
  });

  it('must end after they start, in hours and in dates', () => {
    const day = { clinicId: CLINIC, weekday: 7 };
    const backwards = [
      block('12:00', '09:00'),
      block('13:00', '14:00', '2026-02-01', '2026-01-01'),
    ];
    expect(pathsOf(replaceAvailability.safeParse({ ...day, blocks: backwards }))).toEqual([
      'blocks.0.endsLocal',
      'blocks.1.validTo',
    ]);
    expect(replaceAvailability.safeParse({ ...day, weekday: 0, blocks: [] }).success).toBe(false);
  });
});

describe('exceptions', () => {
  const away = { clinicId: CLINIC, reason: 'Training day' };

  it('compare moments and not their spelling', () => {
    // As text, the first of these sorts after the second.
    const result = createException.safeParse({
      ...away,
      startsAt: '2026-10-12T09:00:00Z',
      endsAt: '2026-10-12T09:00:00.500Z',
    });
    expect(result.success).toBe(true);
  });

  it('must end after they start', () => {
    const result = createException.safeParse({
      ...away,
      startsAt: '2026-10-12T09:00:00Z',
      endsAt: '2026-10-12T09:00:00Z',
    });
    expect(pathsOf(result)).toEqual(['endsAt']);
  });
});

describe('a search for slots', () => {
  const query = { clinicId: CLINIC, typeId: TYPE };

  it('covers at most 14 days, counting both ends', () => {
    expect(slotsQuery.safeParse({ ...query, from: '2026-10-25', to: '2026-11-07' }).success).toBe(
      true,
    );
    expect(
      pathsOf(slotsQuery.safeParse({ ...query, from: '2026-10-25', to: '2026-11-08' })),
    ).toEqual(['to']);
    expect(
      pathsOf(slotsQuery.safeParse({ ...query, from: '2026-10-25', to: '2026-10-24' })),
    ).toEqual(['to']);
    expect(slotsQuery.safeParse({ ...query, from: '2026-10-25', to: '2026-10-25' }).success).toBe(
      true,
    );
  });
});
