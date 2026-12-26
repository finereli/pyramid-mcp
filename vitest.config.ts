import { defineWorkersConfig } from '@cloudflare/vitest-pool-workers/config';

// A stand-in for finereli-login's KeyApi (wrangler.jsonc binds LOGIN to it):
// a token "key:<sub>:<app>" yields a fixed key for that person in that app,
// anything else is refused. api.test.ts drives the Slow Reader path with it.
const FAKE_LOGIN = `
import { WorkerEntrypoint } from 'cloudflare:workers';
const b64u = (b) => btoa(String.fromCharCode(...new Uint8Array(b))).replace(/\\+/g, '-').replace(/\\//g, '_').replace(/=+$/, '');
export class KeyApi extends WorkerEntrypoint {
  async key(token, app) {
    const m = /^key:([^:]+):(.+)$/.exec(token);
    if (!m) return { ok: false, error: 'invalid_token' };
    const bits = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(m[1] + '|' + (app ?? m[2])));
    return { ok: true, sub: m[1], app: app ?? m[2], key: b64u(bits), keyVersion: 2 };
  }
}
export default { fetch: () => new Response('fake login') };
`;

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
        miniflare: {
          // RECOVERY_PUBLIC_KEY: a throwaway test pair; its private half is in test/encryption.test.ts.
          bindings: { DEV_AUTH: 'true', SKILLS_ALLOW: Array.from({ length: 20 }, (_, i) => `skill-${i}`).join(', '), RECOVERY_PUBLIC_KEY: 'jZCVC5bizWjlrYr8f7DodeiPy4R3l9pNT-GLyTtIZRw' },
          workers: [{ name: 'finereli-login', modules: true, script: FAKE_LOGIN, compatibilityDate: '2025-05-01' }],
        },
        wrangler: { configPath: './wrangler.jsonc' },
      },
    },
  },
});
