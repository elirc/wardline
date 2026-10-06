// Enforces ADR 1: a domain module is used only through its index file, and only by the
// modules the domain map allows. A test keeps MAY_CALL in step with docs/domain-map.md.
const { posix } = require('node:path');

const FOUNDATION = ['identity', 'clinics', 'privacy'];

const MAY_CALL = {
  identity: [],
  // Only to end a person's sessions when they leave. Identity calls nobody, so there is no loop.
  clinics: ['identity'],
  privacy: [],
  patients: FOUNDATION,
  scheduling: [...FOUNDATION, 'patients'],
  visits: [...FOUNDATION, 'patients', 'scheduling'],
  orders: [...FOUNDATION, 'patients', 'visits'],
  billing: [...FOUNDATION, 'patients', 'visits'],
  portal: [...FOUNDATION, 'patients', 'scheduling', 'visits', 'orders', 'billing'],
  notifications: [...FOUNDATION, 'patients', 'scheduling'],
  reporting: FOUNDATION,
};

const MODULES = '/apps/api/src/modules/';

function locate(path) {
  const start = path.indexOf(MODULES);
  if (start === -1) return null;
  const [name, ...inside] = path.slice(start + MODULES.length).split('/');
  return { name, inside: inside.join('/') };
}

/** @type {import('eslint').Rule.RuleModule} */
module.exports = {
  meta: {
    type: 'problem',
    schema: [],
    messages: {
      internal: "Import '{{to}}' through its index file, not '{{path}}'.",
      direction: "'{{from}}' may not call '{{to}}'. Use an event, or ask the caller to pass it in.",
      unknown: "Add the module '{{name}}' to MAY_CALL and to docs/domain-map.md.",
    },
  },
  create(context) {
    const file = context.filename.replaceAll('\\', '/');
    const from = locate(file);

    function check(node) {
      const path = node.source?.value;
      if (typeof path !== 'string' || !path.startsWith('.')) return;
      const to = locate(posix.join(posix.dirname(file), path));
      if (!to || to.name === from?.name) return;
      if (to.inside !== '' && to.inside !== 'index') {
        context.report({ node, messageId: 'internal', data: { to: to.name, path } });
      }
      if (!from) return;
      if (!MAY_CALL[from.name]) {
        context.report({ node, messageId: 'unknown', data: { name: from.name } });
      } else if (!MAY_CALL[from.name].includes(to.name)) {
        context.report({ node, messageId: 'direction', data: { from: from.name, to: to.name } });
      }
    }

    return {
      ImportDeclaration: check,
      ExportNamedDeclaration: check,
      ExportAllDeclaration: check,
      ImportExpression: check,
      TSImportType: check,
    };
  },
};

module.exports.FOUNDATION = FOUNDATION;
module.exports.MAY_CALL = MAY_CALL;
