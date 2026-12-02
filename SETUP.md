# Deploy & connect

Pyramid signs people in through a finereli-login service (login.finereli.com
for the hosted copy). The login service says who someone is and hands Pyramid's
server their key, which encrypts their memory at rest (`src/vault.ts`). Local
development uses the dev-auth bypass and doesn't need any of this.

## Local dev (no sign-in)

`.dev.vars` (gitignored):
```
DEV_AUTH=true
# WORKERS_AI_TOKEN=...   # only for `build-seed --embed`; CLOUDFLARE_API_TOKEN works too
```
Then `npm run dev`, `tsx scripts/load-seed.ts --user eli`, and connect Claude
Code with `--header "x-user-id: eli"`. Embeddings + synthesis run on Workers AI
(`env.AI`) — no key to pass. Add `--header "x-pyramid-key: <32 bytes, base64url>"`
to try it encrypted.

## Production deploy

1. **A login service.** Running your own copy for yourself? Swapping `oauth.ts` for your own Google, PIN or password sign-in is a few minutes of agent work: whatever signs someone in must put a stable `userId` and a 32-byte `key` (base64url, the same every time for that person, e.g. derived from a password) in the grant's props, and the rest works as is. The hosted copy uses finereli-login, and so can yours: it needs a finereli-login deployment on the same
   Cloudflare account that allows Pyramid's origin (`ALLOWED_ORIGINS`), has
   `KEY_SECRET_2` set (Pyramid asks for version 2 keys), and pairs any app that
   reaches Pyramid through the API in `KEY_SHARES` (`https://read.finereli.com>https://pyramid.finereli.com`).
   Deploy it first: `wrangler.jsonc` binds `LOGIN` to its `KeyApi` entrypoint,
   and a deploy fails if that Worker or entrypoint doesn't exist. Another
   login service: set the `LOGIN_URL` var, and `PUBLIC_ORIGIN` if Pyramid isn't
   at https://pyramid.finereli.com (it salts the key, so it must match the
   origin the login service sees).

2. **A recovery key**, so losing the login service's master secret doesn't lose every pyramid (`src/recovery.ts`). On your own machine, never in a cloud session or chat:
   ```bash
   npx tsx scripts/recovery-key.ts
   ```
   Copy the private key by hand (14 groups of 4; the last is a checksum) and keep it offline. Put the public key in `wrangler.jsonc` vars as `RECOVERY_PUBLIC_KEY`. Then, after a pyramid has been opened once, prove both secrets open it:
   ```bash
   curl -s -X POST https://<domain>/admin/sealed -H "x-admin-token: $ADMIN_TOKEN" -d '{"userId":"<sub>"}' > sealed.json
   KEY_SECRET_2=... npx tsx scripts/check-keys.ts sealed.json https://pyramid.finereli.com <sub>
   ```

3. **KV namespace** for the OAuth provider's tokens/grants:
   ```bash
   wrangler kv namespace create OAUTH_KV
   ```
   Paste the returned id into `wrangler.jsonc` → `kv_namespaces[0].id`.

4. **Secrets** (do NOT set DEV_AUTH in prod — its absence enables sign-in):
   `ADMIN_TOKEN` only, for `/admin`. Sign-in needs no secret here.

5. **Deploy:**
   ```bash
   wrangler deploy
   ```

6. **Connect a client** (Claude, ChatGPT) to `https://<your-worker-domain>/mcp`.
   The client runs the OAuth flow → you sign in with Google at the login
   service → done.

## Auth flow (what oauth.ts does)

```
MCP client → /authorize → park the OAuth request in KV (10 min), set a cookie,
        → redirect to <login>/start?return=<origin>/callback?p=<id>
login service → /callback?p=<id>&finereli_code=<code>   (cookie must match)
        → POST <login>/exchange {code, key: true, keyVersion: 2} → sub + key
        → MemoryDO.unlock(key): first time, seal the pyramid in place
        → completeAuthorization(props: {userId: sub, agent, key})
MCP client calls /mcp with a bearer token; props.userId picks the DO, props.key
rides along in x-pyramid-key. A grant without a key gets a 401 → sign in again.
```

## Backups and restoring

Ask your agent for a backup: `export_memory` answers with a one-use link, good for 15 minutes, to a plain SQL dump of everything (notes, summaries, models, portraits, embeddings). Save it with `curl -o`. It opens with `sqlite3 pyramid.db < backup.sql`. To restore into an empty pyramid (a fresh or self-hosted server):

```bash
jq -n --rawfile sql backup.sql --arg u "<sub>" '{userId:$u, sql:$sql}' \
  | curl -s -X POST https://<domain>/admin/import -H "x-admin-token: $ADMIN_TOKEN" --data-binary @-
```

The owner's next sign-in seals it.

**If the login service's master secret is lost:** set a new one, then for each pyramid recover its data key with the recovery key and rewrap it under the key the new secret gives:

```bash
npx tsx scripts/check-keys.ts sealed.json https://pyramid.finereli.com <sub> --print-dek        # type the recovery key
curl -s -X POST https://<domain>/admin/rekey -H "x-admin-token: $ADMIN_TOKEN" -d '{"userId":"<sub>","dek":"<dek>","key":"<new person key>"}'
```

## Moving the hosted copy to encryption (Dec 2026)

Every existing grant lacks a key, so every client signs in once more after the
deploy, and each pyramid is sealed at its owner's first sign-in. Check one
with `/admin/sealed {userId}`: `{encrypted: true, plainValues: 0}`. From then
on `/admin` can't read it; backfills run as the owner.
