import { completeVisit, MAX_SERVICE_CODES } from './visits';

describe('completing a visit', () => {
  const line = (code: string, quantity = 1) => ({ code, quantity });
  const parse = (serviceCodes: unknown) => completeVisit.safeParse({ version: 1, serviceCodes });

  it('keeps codes in upper case, without the spaces around them', () => {
    expect(parse([line(' ov-20 '), line('vac.flu', 2)]).data?.serviceCodes).toEqual([
      line('OV-20'),
      line('VAC.FLU', 2),
    ]);
  });

  it('takes a visit with nothing to bill', () => {
    expect(parse([]).success).toBe(true);
  });

  it('wants each code once, also when only the case differs', () => {
    expect(parse([line('OV-20'), line('ov-20', 2)]).success).toBe(false);
  });

  it.each([
    ['an empty code', line('')],
    ['a code that starts with a dash', line('-OV')],
    ['a code of 21 characters', line('A'.repeat(21))],
    ['a quantity of zero', line('OV-20', 0)],
    ['half a service', line('OV-20', 0.5)],
    ['a thousand of one service', line('OV-20', 1000)],
  ])('refuses %s', (_what, bad) => {
    expect(parse([bad]).success).toBe(false);
  });

  it(`refuses more than ${MAX_SERVICE_CODES} codes`, () => {
    const many = Array.from({ length: MAX_SERVICE_CODES + 1 }, (_, n) => line(`C${n}`));
    expect(parse(many).success).toBe(false);
    expect(parse(many.slice(1)).success).toBe(true);
  });
});
