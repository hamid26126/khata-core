import { defineConfig } from 'vitest/config';

// Unit tests are `*.test.ts`; tests that need a real PostgreSQL are `*.integration.test.ts`.
// `npm test` runs the unit project only, `npm run test:integration` runs the database project.
export default defineConfig({
  test: {
    projects: [
      {
        test: {
          name: 'unit',
          include: ['apps/*/src/**/*.test.ts', 'packages/*/src/**/*.test.ts'],
          exclude: ['**/node_modules/**', '**/*.integration.test.ts'],
          environment: 'node',
        },
      },
      {
        test: {
          name: 'integration',
          include: [
            'apps/*/src/**/*.integration.test.ts',
            'packages/*/src/**/*.integration.test.ts',
          ],
          exclude: ['**/node_modules/**'],
          environment: 'node',
          testTimeout: 30_000,
          hookTimeout: 180_000,
          // Each file gets its own database, so files can run in parallel.
        },
      },
    ],
  },
});
