import { defineConfig } from 'vitest/config';
import { fileURLToPath } from 'node:url';

const r = (p: string) => fileURLToPath(new URL(p, import.meta.url));

export default defineConfig({
  resolve: {
    alias: {
      // Tests run against source, not dist, so the suite does not need a build
      // step and a stale dist cannot make a failing test pass.
      '@qiyas/schema': r('./packages/schema/src/index.ts'),
      '@qiyas/harness': r('./packages/harness/src/index.ts'),
      '@qiyas/api': r('./packages/api/src/index.ts'),
    },
  },
  test: {
    globals: true,
    environment: 'node',
    include: ['packages/*/src/**/*.test.ts', 'packages/*/test/**/*.test.ts'],
    // The harness is the only thing that calls a real model, and it does so
    // only from `pnpm evals`. Unit tests never reach the network.
    env: { QIYAS_NO_NETWORK: '1' },
    coverage: {
      provider: 'v8',
      include: ['packages/*/src/**/*.ts'],
      exclude: ['**/*.test.ts', '**/cli/**'],
    },
  },
});
