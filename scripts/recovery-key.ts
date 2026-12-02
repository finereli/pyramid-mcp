/**
 * Make the offline recovery key pair (src/recovery.ts). Run it on your own
 * machine, never in a cloud session or a chat: the private key printed here
 * must exist nowhere but where you copy it.
 *
 *   npx tsx scripts/recovery-key.ts
 *
 * Copy the private key by hand onto paper (and into a password manager if you
 * like), then set the public key on the Worker:
 *
 *   "vars": { "RECOVERY_PUBLIC_KEY": "<public key>" }   in wrangler.jsonc
 *
 * Every vault made or opened after that deploy is also wrapped to it. Check a
 * pyramid opens with it using scripts/check-keys.ts.
 */
import { generateRecoveryKey, decodeRecoveryKey } from '../src/recovery.js';

const { privateKey, publicKey } = await generateRecoveryKey();
if (!(await decodeRecoveryKey(privateKey))) throw new Error('self-check failed');
console.log(`
RECOVERY PRIVATE KEY (copy by hand, keep offline; letters and digits, dashes optional, case doesn't matter):

    ${privateKey.split('-').slice(0, 7).join('-')}
    ${privateKey.split('-').slice(7).join('-')}

The last group is a checksum, so a mistyped key is caught rather than silently wrong.

RECOVERY_PUBLIC_KEY (goes in wrangler.jsonc vars; safe to publish):

    ${publicKey}
`);
