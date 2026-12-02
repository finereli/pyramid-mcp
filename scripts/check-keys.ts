/**
 * Prove a sealed pyramid can be opened by each of its two secrets, offline:
 * the login service's master secret (KEY_SECRET_2, via the person's key) and
 * the offline recovery key. Nothing secret leaves this machine.
 *
 * 1. Get the pyramid's vault record (the wrapped DEK, useless on its own):
 *      curl -s -X POST https://pyramid.finereli.com/admin/sealed \
 *        -H "x-admin-token: $ADMIN_TOKEN" -d '{"userId":"<google sub>"}' > sealed.json
 * 2. Check:
 *      KEY_SECRET_2=... npx tsx scripts/check-keys.ts sealed.json <google sub>
 *    It also asks for the recovery key (press Enter to skip it).
 *
 * --print-dek prints the data key once a secret opens it: the input to
 * /admin/rekey, for the day the master secret is lost and replaced.
 */
import { readFileSync } from 'node:fs';
import { createInterface } from 'node:readline/promises';
import { appKeyFrom, dekOpensCheck, fromB64u, openSealed, recoveryUnwrap, toB64u, type RecoveryWrap } from '../src/recovery.js';

const [file, sub] = process.argv.slice(2).filter(a => !a.startsWith('--'));
const printDek = process.argv.includes('--print-dek');
const origin = process.env.PUBLIC_ORIGIN || 'https://pyramid.finereli.com';
if (!file || !sub) { console.error('usage: KEY_SECRET_2=... npx tsx scripts/check-keys.ts sealed.json <google sub> [--print-dek]'); process.exit(2); }

const sealed = JSON.parse(readFileSync(file, 'utf8')) as { vault?: { wrapped: string; check?: string; recovery?: RecoveryWrap } };
const vault = sealed.vault;
if (!vault?.check) { console.error('No vault record with a check value in that file. Is the pyramid sealed, and opened once since the recovery key was added?'); process.exit(2); }

let failed = false;
const report = async (label: string, dek: Uint8Array | null) => {
  const ok = !!dek && (await dekOpensCheck(dek, vault.check!));
  console.log(`${ok ? 'OPENS ' : 'FAILS '} ${label}`);
  if (!ok) failed = true;
  if (ok && printDek) console.log(`        dek: ${toB64u(dek!)}`);
};

if (process.env.KEY_SECRET_2) {
  const key = await appKeyFrom(process.env.KEY_SECRET_2, origin, sub, 2);
  await report('with KEY_SECRET_2 (the login service master secret)', await openSealed(fromB64u(key), vault.wrapped, 'pyramid-dek'));
} else console.log('skip   KEY_SECRET_2 not set');

if (!vault.recovery) console.log('skip   no recovery wrap on this pyramid yet (set RECOVERY_PUBLIC_KEY, then open the pyramid once)');
else {
  const rl = createInterface({ input: process.stdin, output: process.stdout });
  const typed = (await rl.question('Recovery key (Enter to skip): ')).trim();
  rl.close();
  if (typed) await report(`with the recovery key (${vault.recovery.id})`, await recoveryUnwrap(vault.recovery, typed));
}
process.exit(failed ? 1 : 0);
