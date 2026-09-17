import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { POLICY, ROLES, type Rule } from './policy';

const COLUMNS = ['PHY', 'NUR', 'FD', 'BIL', 'CA', 'SA', 'PAT', 'Break-glass'];

const cellsOf = (line: string) =>
  line
    .split('|')
    .slice(1, -1)
    .map((cell) => cell.trim());

/** Reads the tables in docs/permissions-matrix.md, which is the specification. */
function readMatrix() {
  const text = readFileSync(join(__dirname, '../../../docs/permissions-matrix.md'), 'utf8');
  const tables = text.split(/\n{2,}/).filter((block) => block.startsWith('| Permission |'));
  const headers = tables.map((table) => cellsOf(table.split('\n')[0] ?? '').slice(1));
  // Every row counts, whatever its name looks like. A misspelt one must not go unnoticed.
  const rows = tables.flatMap((table) => table.trim().split('\n').slice(2)).map(cellsOf);
  const rules = rows.map(([name = '', ...cells]) => {
    const reach = ROLES.map((role, index) => [role, cells[index] === '-' ? 'none' : cells[index]]);
    const rule = { reach: Object.fromEntries(reach), breakGlass: cells[ROLES.length] === 'yes' };
    return [name.replaceAll('`', ''), rule as Rule] as const;
  });
  return { headers, names: rules.map(([name]) => name), rules: Object.fromEntries(rules) };
}

describe('the permissions matrix', () => {
  const documented = readMatrix();

  it('has its columns in the order the cells are read in', () => {
    expect(documented.headers.length).toBeGreaterThan(0);
    for (const header of documented.headers) expect(header).toEqual(COLUMNS);
  });

  it('lists the same permissions as the code, each once', () => {
    expect([...documented.names].sort()).toEqual(Object.keys(POLICY).sort());
  });

  it.each(Object.entries(POLICY))('agrees with the code on %s', (permission, rule) => {
    expect(rule).toEqual(documented.rules[permission]);
  });
});
