import { builtinModules } from 'node:module';
import eslint from '@eslint/js';
import tseslint from 'typescript-eslint';
import reactHooks from 'eslint-plugin-react-hooks';
import jsxA11y from 'eslint-plugin-jsx-a11y';
import globals from 'globals';

export default tseslint.config(
  eslint.configs.recommended,
  ...tseslint.configs.recommendedTypeChecked,
  jsxA11y.flatConfigs.recommended,
  {
    languageOptions: {
      globals: {
        ...globals.browser,
        ...globals.node,
      },
      parserOptions: {
        projectService: true,
        tsconfigRootDir: import.meta.dirname,
        ecmaFeatures: {
          jsx: true,
        },
      },
    },
    plugins: {
      'react-hooks': reactHooks,
    },
    rules: {
      ...reactHooks.configs.recommended.rules,
      '@typescript-eslint/no-unused-vars': ['error', { argsIgnorePattern: '^_', varsIgnorePattern: '^_', caughtErrorsIgnorePattern: '^_' }],
      '@typescript-eslint/no-explicit-any': 'error',
      '@typescript-eslint/no-floating-promises': 'error',
      '@typescript-eslint/no-misused-promises': [
        'error',
        {
          checksVoidReturn: {
            attributes: false, // Allow async event handlers in JSX
          },
        },
      ],
      'react-hooks/rules-of-hooks': 'error',
      'react-hooks/exhaustive-deps': 'error',
      'react-hooks/set-state-in-effect': 'error',
      'react-hooks/purity': 'error',
      'no-console': 'error',
      // The recommended options, plus a td's own role. The rule takes a td for a gridcell, but
      // workspace.css lays rows out as grids, and a browser may then drop the table roles unless they are explicit.
      'jsx-a11y/no-interactive-element-to-noninteractive-role': [
        'error',
        { tr: ['none', 'presentation'], canvas: ['img'], td: ['cell'] },
      ],
    },
    settings: {
      react: {
        version: '19.2',
      },
    },
  },
  {
    files: ['src/server/**/*.{ts,tsx}'],
    ignores: [
      '**/*.{test,spec,d}.{ts,tsx}',
      'src/server/db/migrate.ts', // Standalone Node CLI, outside the React server environment.
      'src/server/dal/index.ts', // Only re-exports modules that carry the marker.
    ],
    rules: {
      'no-restricted-syntax': ['error', {
        selector: "Program:not(:has(ImportDeclaration[source.value='server-only'][specifiers.length=0][importKind!='type']))",
        message: "Add import 'server-only' to prevent client imports of server code.",
      }],
    },
  },
  {
    files: ['src/lib/**/*.{ts,tsx}'],
    ignores: ['**/*.{test,spec}.{ts,tsx}'],
    rules: {
      'no-restricted-imports': ['error', {
        patterns: [{
          regex: `(^|/)server(/|$)|^next/headers$|^server-only$|^pg(/|$)|^node:|^(${builtinModules.join('|')})$`,
          allowTypeImports: true,
          message: 'Shared library code must run in the browser. Keep server dependencies in src/server.',
        }],
      }],
    },
  },
  {
    files: ['src/{actions,app,components,hooks}/**/*.{ts,tsx}'],
    ignores: ['src/{app,components,hooks}/**/*.{test,spec}.{ts,tsx}'],
    rules: {
      'no-restricted-imports': ['error', {
        patterns: [
          {
            regex: '^pg(/|$)|(^|/)server/db(/(index(\\.[jt]s)?)?)?$',
            allowTypeImports: true,
            message: 'Call a service or the DAL. Run transactions in a service with withTransaction.',
          },
          {
            regex: '(^|/)server/db/transaction(\\.[jt]s)?$',
            importNames: ['withTransaction'],
            allowTypeImports: true,
            message: 'Run transactions in a service. Other layers only map a TransactionAbort to its code.',
          },
        ],
      }],
    },
  },
  {
    files: ['**/*.test.ts', '**/*.test.tsx', '**/*.spec.ts', '**/*.spec.tsx', 'src/test/**/*.ts'],
    rules: {
      '@typescript-eslint/unbound-method': 'off',
      '@typescript-eslint/no-unsafe-assignment': 'off',
      '@typescript-eslint/no-unsafe-member-access': 'off',
    },
  },
  {
    ignores: ['.next/**', 'node_modules/**'],
  }
);
