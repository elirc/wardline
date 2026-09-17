const { readFileSync } = require('node:fs');
const { join } = require('node:path');
const { RuleTester } = require('eslint');
const { parser } = require('typescript-eslint');
const rule = require('./module-boundaries');

const tester = new RuleTester({ languageOptions: { sourceType: 'module', ecmaVersion: 2023 } });
const at = (path) => `/repo/apps/api/src/modules/${path}`;

tester.run('module-boundaries', rule, {
  valid: [
    { code: "import { PatientsService } from '../patients';", filename: at('scheduling/a.ts') },
    { code: "import { x } from './slots';", filename: at('scheduling/a.ts') },
    { code: "import { x } from '../../slots';", filename: at('scheduling/http/v1/a.ts') },
    { code: "import { x } from '../../platform/audit';", filename: at('billing/a.ts') },
    { code: "import { x } from './modules/billing';", filename: '/repo/apps/api/src/app.ts' },
  ],
  invalid: [
    {
      code: "import { x } from '../billing/claims.repository';",
      filename: at('patients/search.sql.ts'),
      errors: [{ messageId: 'internal' }, { messageId: 'direction' }],
    },
    {
      code: "const claims = import('../billing/claims.repository');",
      filename: at('reporting/a.ts'),
      errors: [{ messageId: 'internal' }, { messageId: 'direction' }],
    },
    {
      code: "type Claim = import('../billing/claims.repository').Claim;",
      filename: at('portal/a.ts'),
      languageOptions: { parser },
      errors: [{ messageId: 'internal' }],
    },
    {
      code: "import { x } from '../patients/patients.repository';",
      filename: at('scheduling/a.ts'),
      errors: [{ messageId: 'internal' }],
    },
    {
      code: "import { x } from '../billing';",
      filename: at('visits/a.ts'),
      errors: [{ messageId: 'direction' }],
    },
    {
      code: "export * from '../scheduling';",
      filename: at('patients/index.ts'),
      errors: [{ messageId: 'direction' }],
    },
    {
      code: "import { x } from '../patients';",
      filename: at('surprises/a.ts'),
      errors: [{ messageId: 'unknown' }],
    },
  ],
});

describe('MAY_CALL', () => {
  const map = readFileSync(join(__dirname, '../docs/domain-map.md'), 'utf8');
  const arrows = [...map.matchAll(/^ +(\w+) --(?: .+ --)?> (\w+)$/gm)].map(([, from, to]) => [
    from,
    to,
  ]);

  it('allows exactly the calls that the domain map draws', () => {
    const drawn = arrows.map(([from, to]) => `${from} calls ${to}`);
    const allowed = Object.entries(rule.MAY_CALL).flatMap(([from, names]) =>
      names.filter((to) => !rule.FOUNDATION.includes(to)).map((to) => `${from} calls ${to}`),
    );
    expect(allowed.sort()).toEqual(drawn.sort());
  });
});
