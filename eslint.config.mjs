import js from '@eslint/js';
import globals from 'globals';
import eslintConfigPrettier from 'eslint-config-prettier';

const restrictedFunctionNames = /^(?:handle|process|prepare)[A-Z_]/;
const restrictedFunctionMessage =
  'Prefer a specific domain verb over handle/process/prepare unless unavoidable.';

export default [
  {
    ignores: ['node_modules/**', 'dist/**', 'coverage/**', '**/*.min.js'],
  },
  {
    files: ['**/*.js', '**/*.mjs', '**/*.cjs'],
    ...js.configs.recommended,
    languageOptions: {
      ecmaVersion: 'latest',
      sourceType: 'module',
      globals: globals.node,
    },
    rules: {
      'max-lines-per-function': [
        'warn',
        { max: 35, skipBlankLines: true, skipComments: true },
      ],
      'max-depth': ['warn', 3],
      complexity: ['warn', 10],
      'max-params': ['warn', 4],
      'no-var': 'error',
      'prefer-const': 'error',
      eqeqeq: ['error', 'always'],
      curly: ['error', 'all'],
      'no-unused-vars': [
        'error',
        { argsIgnorePattern: '^_', varsIgnorePattern: '^_' },
      ],
      'no-console': ['warn', { allow: ['warn', 'error'] }],
      'no-shadow': 'warn',
      'no-async-promise-executor': 'error',
      'no-await-in-loop': 'warn',
      'require-atomic-updates': 'error',
      'no-restricted-syntax': [
        'warn',
        {
          selector: `FunctionDeclaration[id.name=/${restrictedFunctionNames.source}/]`,
          message: restrictedFunctionMessage,
        },
        {
          selector: `VariableDeclarator[id.name=/${restrictedFunctionNames.source}/][init.type='ArrowFunctionExpression']`,
          message: restrictedFunctionMessage,
        },
        {
          selector: `VariableDeclarator[id.name=/${restrictedFunctionNames.source}/][init.type='FunctionExpression']`,
          message: restrictedFunctionMessage,
        },
      ],
    },
  },
  {
    files: ['**/*.test.js', '**/*.spec.js', 'test/**/*.js', 'scripts/**/*.js'],
    rules: {
      'max-lines-per-function': 'off',
      'no-console': 'off',
    },
  },
  eslintConfigPrettier,
];
