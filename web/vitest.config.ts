import { defineConfig } from 'vitest/config';
import { resolve } from 'path';

const serverTests = 'src/server/**/*.test.{ts,tsx}';
const excluded = ['tests/e2e/**', '.next/', 'node_modules/'];

export default defineConfig({
  resolve: {
    alias: {
      '@': resolve(__dirname, 'src'),
    },
  },
  test: {
    projects: [
      {
        extends: true,
        test: { name: 'server', environment: 'node', include: [serverTests], exclude: excluded },
      },
      {
        extends: true,
        test: {
          name: 'app',
          environment: 'jsdom',
          include: ['src/**/*.test.{ts,tsx}'],
          exclude: [...excluded, serverTests],
          // Not at the root: every project would inherit it and lock itself out.
          globalSetup: ['src/test/db-run-lock.ts'],
        },
      },
    ],
    setupFiles: ['src/test/setup.ts'],
    // Isolation by default: per-file clearAllMocks kept mockResolvedValue
    // implementations alive across tests, so one test's arrangement could
    // satisfy another's assertion. vi.fn(impl) still resets to impl.
    mockReset: true,
    restoreMocks: true,
    unstubEnvs: true,
    unstubGlobals: true,
    // Tests that assert on logging mock the logger; real output only buries
    // test failures under JSON lines.
    env: { LOG_LEVEL: 'silent' },

    coverage: {
      provider: 'v8',
      reporter: [
        ...(process.env.CI || process.env.npm_lifecycle_event !== 'test:coverage' ? ['text' as const] : []),
        'text-summary', 'html', 'lcov', 'json-summary',
      ],
      reportsDirectory: './coverage',
      include: [
        'src/lib/**', 'src/components/**', 'src/server/**',
        'src/actions/**', 'src/hooks/**', 'src/proxy.ts',
      ],
      exclude: [
        'src/**/*.test.{ts,tsx}',
        'src/test/**',
        'src/server/db/migrations/**/*.sql', // Exercised by PostgreSQL integration tests
        'src/app/**',         // Next.js routes - E2E tested
        'src/lib/types/**',   // Pure type definitions, no runtime code
        'src/server/types.ts', // Pure type definitions + enum (tested via consumers)
        'src/server/db/migrate.ts', // CLI script, not unit-testable
        'src/components/auth/index.ts',
        'src/components/notes/index.ts',
        'src/components/patients/index.ts',
        'src/components/ui/index.ts',
        'src/lib/schemas/index.ts',
        'src/lib/types/index.ts',
        'src/server/dal/index.ts',
        'src/server/services/llm/index.ts', // Barrel re-export files
      ],
      thresholds: {
        lines: 95,
        functions: 95,
        branches: 95,
        statements: 95,
      },
    },

    testTimeout: 10000,
  },
});
