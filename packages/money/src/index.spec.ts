import { allocateCents, formatCents, multiplyCents, parseCents, sumCents } from './index';

describe('money', () => {
  it('refuses fractions of a cent', () => {
    expect(() => sumCents([100, 0.5])).toThrow(RangeError);
    expect(() => multiplyCents(100, 1.5)).toThrow(RangeError);
  });

  it.each([
    [100, [1, 1, 1], [34, 33, 33]],
    [-100, [1, 1, 1], [-34, -33, -33]],
    [5, [0, 1], [0, 5]],
    [0, [3, 7], [0, 0]],
    [1001, [50, 30, 20], [501, 300, 200]],
  ])('splits %d by %j without losing a cent', (total, weights, expected) => {
    const parts = allocateCents(total, weights);
    expect(parts).toEqual(expected);
    expect(sumCents(parts)).toBe(total);
  });

  it('refuses weights that add up to nothing', () => {
    expect(() => allocateCents(100, [0, 0])).toThrow(RangeError);
  });

  it.each([
    ['12', 1200],
    ['12.5', 1250],
    ['1,250.05', 125005],
    ['12.345', null],
    ['1,25', null],
    ['-3', null],
    ['', null],
  ])('reads %j as %p', (text, cents) => {
    expect(parseCents(text)).toBe(cents);
  });

  it('formats for people', () => {
    expect(formatCents(125005)).toBe('$1,250.05');
    expect(formatCents(-500)).toBe('-$5.00');
  });

  it.each(['JPY', 'KWD'])('refuses %s, which does not have two decimals', (currency) => {
    expect(() => formatCents(500, currency)).toThrow(RangeError);
  });
});
