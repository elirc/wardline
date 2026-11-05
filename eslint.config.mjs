import { fileURLToPath } from 'node:url';
import js from '@eslint/js';
import reactHooks from 'eslint-plugin-react-hooks';
import globals from 'globals';
import tseslint from 'typescript-eslint';
import moduleBoundaries from './eslint-rules/module-boundaries.js';

const rawSql = {
  selector: 'MemberExpression[property.name=/^\\$(query|execute)Raw/]',
  message: 'Raw SQL skips tenant scoping. Put it in a *.sql.ts file (ADR 2).',
};

const unreservedSlot = {
  selector:
    'CallExpression[callee.object.property.name="appointment"][callee.property.name=/^(create|upsert)/]',
  message: 'Only SlotReservations.fill writes an appointment, after reserveSlot (ADR 5).',
};

export default tseslint.config(
  { ignores: ['**/dist/**', '**/coverage/**', 'packages/db/src/generated/**'] },
  js.configs.recommended,
  ...tseslint.configs.recommended,
  {
    languageOptions: { globals: globals.node },
    plugins: { wardline: { rules: { 'module-boundaries': moduleBoundaries } } },
    rules: {
      '@typescript-eslint/no-unused-vars': [
        'error',
        { argsIgnorePattern: '^_', varsIgnorePattern: '^_', ignoreRestSiblings: true },
      ],
      eqeqeq: ['error', 'smart'],
      'no-console': 'error',
    },
  },
  {
    // Needs no types, so it also covers the unit tests beside the code.
    files: ['apps/api/src/**/*.ts'],
    rules: { 'wardline/module-boundaries': 'error' },
  },
  {
    files: ['apps/api/src/**/*.ts'],
    ignores: ['**/*.spec.ts'],
    languageOptions: { parserOptions: { projectService: true } },
    // A forgotten await on an audit write would let the request succeed without it.
    rules: { '@typescript-eslint/no-floating-promises': 'error' },
  },
  {
    // apps/api/tsconfig.json leaves the unit tests beside the code out, so the project service
    // does not find them. They are part of tsconfig.tests.json, which is named here instead.
    files: ['apps/api/src/**/*.spec.ts'],
    languageOptions: {
      parserOptions: {
        projectService: false,
        project: './tsconfig.tests.json',
        tsconfigRootDir: fileURLToPath(new URL('.', import.meta.url)),
      },
    },
    rules: { '@typescript-eslint/no-floating-promises': 'error' },
  },
  {
    files: ['apps/api/src/**/*.ts'],
    ignores: ['**/*.sql.ts'],
    rules: { 'no-restricted-syntax': ['error', rawSql, unreservedSlot] },
  },
  {
    files: ['apps/api/src/**/*.sql.ts'],
    rules: { 'no-restricted-syntax': ['error', unreservedSlot] },
  },
  {
    files: ['scripts/**', 'packages/db/seed/**', 'e2e/**', '**/*.config.*'],
    rules: { 'no-console': 'off' },
  },
  {
    files: ['apps/*-web/**/*.{ts,tsx}', 'packages/ui/**/*.{ts,tsx}'],
    languageOptions: { globals: globals.browser },
    plugins: { 'react-hooks': reactHooks },
    rules: { 'react-hooks/rules-of-hooks': 'error', 'react-hooks/exhaustive-deps': 'error' },
  },
  {
    files: ['**/*.{js,cjs}'],
    rules: { '@typescript-eslint/no-require-imports': 'off' },
    languageOptions: { globals: { ...globals.node, ...globals.jest } },
  },
);
