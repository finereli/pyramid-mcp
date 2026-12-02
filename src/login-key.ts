// pwa-kit: vault/functions/login-key.ts v1
/**
 * Getting the person's key from finereli-login, the input to vault.ts. Two
 * ways, depending on who redeems the sign-in code (finereli-login README):
 *
 *   - The server redeems it (an OAuth server, a redirect handled server side):
 *     `redeemWithKey(code)` returns who it is and their key in one call.
 *   - The browser redeems it (the kit's login/ popup flow): the server only
 *     ever sees the person's token. It trades that for the key through the
 *     login service's KeyApi, over a service binding:
 *
 *       "services": [{ "binding": "LOGIN", "service": "finereli-login", "entrypoint": "KeyApi" }]
 *
 *     A binding reaches only Workers on the same Cloudflare account, which is
 *     what keeps a token stolen from a browser from being worth a key.
 *
 * Always ask for version 2 keys: version 1's master secret leaked (Nov 2026).
 * The key is per person AND per app origin: an app reachable at two origins
 * must pick one, or it gets two different keys for the same person.
 */

/** finereli-login's KeyApi entrypoint, as an app's service binding sees it. */
export interface LoginKeyApi {
  key(token: string, app?: string, version?: number): Promise<
    | { ok: true; sub: string; app: string; key: string; keyVersion: number }
    | { ok: false; error: string }
  >
}

/**
 * The person's key for this app (or for `app`, when KEY_SHARES pairs the
 * token's app with it), from their finereli-login token. Null if the login
 * service refuses, or the token isn't the expected person's.
 */
export async function keyFromLogin(login: LoginKeyApi, token: string, opts: { app?: string; sub?: string } = {}): Promise<{ sub: string; key: string } | null> {
  const r = await login.key(token, opts.app, 2)
  if (!r.ok) return null
  if (opts.sub && r.sub !== opts.sub) return null
  return { sub: r.sub, key: r.key }
}

/**
 * Trade a one-time sign-in code for who it is and their key, server to server
 * (no Origin header, which is how the login service knows it's a server).
 */
export async function redeemWithKey(code: string, loginOrigin = 'https://login.finereli.com'): Promise<{ sub: string; email?: string; name?: string; key: string } | null> {
  const res = await fetch(`${loginOrigin.replace(/\/+$/, '')}/exchange`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ code, key: true, keyVersion: 2 }),
  })
  if (!res.ok) return null
  const body = (await res.json()) as { key?: string; user?: { sub?: string; email?: string; name?: string } }
  return body.key && body.user?.sub ? { sub: body.user.sub, email: body.user.email, name: body.user.name, key: body.key } : null
}
