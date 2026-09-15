import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { POLICY, ROLES, type Rule } from './policy';

/** Reads the tables in docs/permissions-matrix.md, which is the specification. */
function readMatrix(): Record<string, Rule> {
  const text = readFileSync(join(__dirname, '../../../docs/permissions-matrix.md'), 'utf8');
  const rows = text.split('\n').filter((line) => /^\| `[a-z.-]+:[a-z-]+` \|/.test(line));
  return Object.fromEntries(
    rows.map((line) => {
      const [name = '', ...cells] = line
        .split('|')
        .slice(1, -1)
        .map((cell) => cell.trim());
      const reach = ROLES.map((role, index) => [
        role,
        cells[index] === '-' ? 'none' : cells[index],
      ]);
      const rule = { reach: Object.fromEntries(reach), breakGlass: cells[ROLES.length] === 'yes' };
      return [name.replaceAll('`', ''), rule as Rule];
    }),
  );
}

describe('the permissions matrix', () => {
  const documented = readMatrix();

  it('lists the same permissions as the code', () => {
    expect(Object.keys(documented).sort()).toEqual(Object.keys(POLICY).sort());
  });

  it.each(Object.entries(POLICY))('agrees with the code on %s', (permission, rule) => {
    expect(rule).toEqual(documented[permission]);
  });
});
