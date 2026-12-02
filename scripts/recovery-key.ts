// pwa-kit: vault/scripts/recovery-key.ts v1
/**
 * Make the offline recovery key pair (functions/recovery.ts). One pair serves
 * every app: make it once, ever. Run it on your own machine, never in a cloud
 * session or a chat: the private key printed here must exist nowhere but
 * where you copy it.
 *
 *   npx tsx scripts/recovery-key.ts
 *
 * Copy the private key by hand onto paper (and into a password manager if you
 * like). The public key goes in each app's wrangler config as the var
 * RECOVERY_PUBLIC_KEY; it is safe to publish. Then prove a sealed record opens
 * with it: scripts/check-keys.ts.
 */
import { generateRecoveryKey, decodeRecoveryKey } from '../src/recovery'

const { privateKey, publicKey } = await generateRecoveryKey()
if (!(await decodeRecoveryKey(privateKey))) throw new Error('self-check failed')
const groups = privateKey.split('-')
console.log(`
RECOVERY PRIVATE KEY (copy by hand, keep offline; letters and digits, dashes optional, case doesn't matter):

    ${groups.slice(0, 7).join('-')}
    ${groups.slice(7).join('-')}

The last group is a checksum, so a mistyped key is caught rather than silently wrong.

RECOVERY_PUBLIC_KEY (goes in every app's wrangler vars; safe to publish):

    ${publicKey}
`)
