import { defineWorkersConfig } from '@cloudflare/vitest-pool-workers/config';

export default defineWorkersConfig({
  test: {
    // Many tests make a dozen or more calls, each embedding through Workers AI:
    // 5 s (the default) timed out at random under load.
    testTimeout: 20_000,
    poolOptions: {
      workers: {
        // Each test uses a unique DO name, so per-test isolation isn't needed —
        // and isolatedStorage trips a known SQLite-DO storage-stack bug.
        isolatedStorage: false,
        // Tests exercise the dev-auth (header) path, not the OAuth flow.
        miniflare: { bindings: { DEV_AUTH: 'true' } },
        wrangler: { configPath: './wrangler.jsonc' },
      },
    },
  },
});
