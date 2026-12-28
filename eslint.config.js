/**
 * Root ESLint flat configuration for Entry (#808).
 *
 * Enforces Node.js ESM security, process-lifecycle, and package-boundary
 * guardrails across `src/`, `packages/`, and `apps/` while preserving
 * intentional `node:sqlite` `DatabaseSync` usage and avoiding unrelated
 * historical formatting churn (#670).
 */

export default [
  {
    ignores: [
      'node_modules/**',
      '**/public/**',
      'data/**',
      'coverage/**',
      'playwright-report/**',
      'test-results/**',
    ],
  },
  {
    files: ['src/**/*.js', 'packages/**/*.js', 'apps/**/*.js'],
    languageOptions: {
      ecmaVersion: 'latest',
      sourceType: 'module',
    },
    rules: {
      // Security & code-execution guardrails
      'no-eval': 'error',
      'no-implied-eval': 'error',
      'no-new-func': 'error',
      'no-script-url': 'error',

      // Disallow shell-interpolated child_process helpers; require execFile/spawnSync with argv arrays
      'no-restricted-imports': [
        'error',
        {
          paths: [
            {
              name: 'child_process',
              importNames: ['exec', 'execSync'],
              message: 'Use execFile or spawnSync with an explicit argv array instead of shell-interpolated exec/execSync (#808).',
            },
            {
              name: 'node:child_process',
              importNames: ['exec', 'execSync'],
              message: 'Use execFile or spawnSync with an explicit argv array instead of shell-interpolated exec/execSync (#808).',
            },
          ],
        },
      ],

      // Disallow abrupt process termination outside dedicated process entrypoints
      'no-restricted-syntax': [
        'error',
        {
          selector: "CallExpression[callee.object.name='process'][callee.property.name='exit']",
          message: 'Do not call process.exit() outside process entrypoints (src/index.js, apps/leasing/server.js) (#808).',
        },
      ],
    },
  },
  {
    // #918 + #808: Shared packages must never import application or satellite internals
    files: ['packages/**/*.js'],
    rules: {
      'no-restricted-imports': [
        'error',
        {
          paths: [
            {
              name: 'child_process',
              importNames: ['exec', 'execSync'],
              message: 'Use execFile or spawnSync with an explicit argv array instead of shell-interpolated exec/execSync (#808).',
            },
            {
              name: 'node:child_process',
              importNames: ['exec', 'execSync'],
              message: 'Use execFile or spawnSync with an explicit argv array instead of shell-interpolated exec/execSync (#808).',
            },
          ],
          patterns: [
            {
              group: ['**/src/**', '../src/**', '../../src/**', '../../../src/**'],
              message: 'Shared packages under packages/ must not import Books/application internals from src/ (#918, #808).',
            },
            {
              group: ['**/apps/**', '../apps/**', '../../apps/**', '../../../apps/**'],
              message: 'Shared packages under packages/ must not import satellite internals from apps/ (#918, #808).',
            },
          ],
        },
      ],
    },
  },
  {
    // Narrow documented exception: process entrypoints own SIGINT/SIGTERM exit codes
    files: ['src/index.js', 'apps/leasing/server.js'],
    rules: {
      'no-restricted-syntax': 'off',
    },
  },
];
