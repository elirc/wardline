const { RuleTester } = require('eslint');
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
