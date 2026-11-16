import js from '@eslint/js';
import tseslint from 'typescript-eslint';
import prettier from 'eslint-config-prettier';

export default tseslint.config(
  {
    ignores: [
      '**/dist/**',
      '**/dist-types/**',
      '**/node_modules/**',
      '**/coverage/**',
      '**/routeTree.gen.ts',
      'packages/harness/corpus/**',
      'packages/harness/holdout/**',
    ],
  },
  js.configs.recommended,
  ...tseslint.configs.recommendedTypeChecked,
  {
    languageOptions: {
      parserOptions: {
        // A single project that includes test files and the root config files.
        // The per-package build configs exclude tests, so the project service
        // would refuse to type-check them.
        project: ['./tsconfig.eslint.json'],
        tsconfigRootDir: import.meta.dirname,
      },
    },
    rules: {
      // The harness records outcomes rather than throwing on them, so an
      // unused catch binding is a real smell here.
      '@typescript-eslint/no-unused-vars': [
        'error',
        { argsIgnorePattern: '^_', varsIgnorePattern: '^_' },
      ],
      // A floating promise in the worker would drop a job silently.
      '@typescript-eslint/no-floating-promises': 'error',
      '@typescript-eslint/no-misused-promises': 'error',
      // `console.log` is banned; the service emits one canonical log line per
      // request through pino, and the harness writes run records to disk.
      'no-console': ['error', { allow: ['error'] }],
      eqeqeq: ['error', 'always'],
      'no-restricted-syntax': [
        'error',
        {
          // Collapsing an empty or blocked response into "" is the exact bug
          // that made a refusal count as a successful empty extraction in a
          // first-party library. Force an explicit branch instead.
          selector: 'LogicalExpression[operator="||"] > Literal[value=""]',
          message:
            'Do not fall back to "" — empty, blocked and truncated are three distinct outcomes and must be branched on explicitly.',
        },
      ],
    },
  },
  {
    // CLI entry points are the one place a process may write to stdout.
    files: ['packages/*/src/cli/**/*.ts', 'packages/*/src/db/migrate.ts'],
    rules: { 'no-console': 'off' },
  },
  {
    files: ['**/*.test.ts'],
    rules: {
      '@typescript-eslint/no-non-null-assertion': 'off',
      '@typescript-eslint/no-unsafe-assignment': 'off',
      '@typescript-eslint/no-unsafe-member-access': 'off',
    },
  },
  {
    files: ['**/*.js'],
    extends: [tseslint.configs.disableTypeChecked],
  },
  prettier,
);
