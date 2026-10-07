const source = { '^@wardline/(.*)$': '<rootDir>/packages/$1/src' };

const typescript = {
  '^.+\\.ts$': [
    '@swc/jest',
    {
      jsc: {
        target: 'es2023',
        parser: { syntax: 'typescript', decorators: true },
        transform: { legacyDecorator: true, decoratorMetadata: true },
      },
      module: { type: 'commonjs' },
    },
  ],
};

const react = {
  '^.+\\.tsx?$': [
    '@swc/jest',
    {
      jsc: {
        target: 'es2023',
        parser: { syntax: 'typescript', tsx: true },
        transform: { react: { runtime: 'automatic' } },
      },
      module: { type: 'commonjs' },
    },
  ],
};

/** @type {import('jest').Config} */
module.exports = {
  projects: [
    {
      displayName: 'unit',
      testMatch: [
        '<rootDir>/packages/*/src/**/*.spec.ts',
        '<rootDir>/packages/db/seed/*.spec.ts',
        '<rootDir>/apps/*/src/**/*.spec.ts',
        '<rootDir>/eslint-rules/*.spec.js',
      ],
      moduleNameMapper: source,
      transform: typescript,
    },
    {
      displayName: 'integration',
      testMatch: [
        '<rootDir>/apps/api/test/**/*.spec.ts',
        '<rootDir>/packages/db/seed/test/*.spec.ts',
      ],
      moduleNameMapper: source,
      transform: typescript,
      globalSetup: '<rootDir>/packages/testing/global-setup.js',
      setupFiles: ['<rootDir>/packages/testing/env.js'],
      setupFilesAfterEnv: ['<rootDir>/packages/testing/after-env.js'],
    },
    {
      displayName: 'web',
      testEnvironment: '<rootDir>/scripts/jest/jsdom-environment.js',
      testMatch: [
        '<rootDir>/apps/*-web/src/**/*.spec.tsx',
        '<rootDir>/packages/ui/src/**/*.spec.tsx',
      ],
      moduleNameMapper: source,
      transform: react,
      setupFilesAfterEnv: ['<rootDir>/scripts/jest/web-setup.ts'],
    },
  ],
};
