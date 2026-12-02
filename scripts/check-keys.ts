// pwa-kit: vault/scripts/check-keys.ts v1
/**
 * Prove, offline, that a sealed vault record opens with each of its two
 * secrets: the login service's master secret (KEY_SECRET_2, through the
 * person's key) and the offline recovery key. Nothing secret leaves this
 * machine. Run it after an app's first records are sealed, and whenever
 * either secret is moved or re-copied.
 *
 *   KEY_SECRET_2=... npx tsx scripts/check-keys.ts record.json <app origin> <google sub> [--print-dek]
 *
 * record.json is the app's VaultRecord as JSON, or any JSON object with it
 * under "vault" (the app decides how an operator gets it; the record alone is
 * useless). It also asks for the recovery key (Enter skips).
 *
 * --print-dek prints the data key once a secret opens it: the input to the
 * app's rekey path, for the day the master secret is lost and replaced.
 */
import { readFileSync } from 'node:fs'
import { createInterface } from 'node:readline/promises'
import { appKeyFrom, dekOpensCheck, fromB64u, openSealed, recoveryUnwrap, toB64u, type RecoveryWrap } from '../src/recovery'

const [file, origin, sub] = process.argv.slice(2).filter(a => !a.startsWith('--'))
const printDek = process.argv.includes('--print-dek')
if (!file || !origin || !sub) {
  console.error('usage: KEY_SECRET_2=... npx tsx scripts/check-keys.ts record.json <app origin> <google sub> [--print-dek]')
  process.exit(2)
}

type Rec = { wrapped: string; check?: string; recovery?: RecoveryWrap }
const json = JSON.parse(readFileSync(file, 'utf8')) as Rec & { vault?: Rec }
const record: Rec = json.vault ?? json
if (!record.check) {
  console.error('No check value in that record. Is it sealed, and opened once since the app took this kit item?')
  process.exit(2)
}

let failed = false
const report = async (label: string, dek: Uint8Array<ArrayBuffer> | null) => {
  const ok = !!dek && (await dekOpensCheck(dek, record.check!))
  console.log(`${ok ? 'OPENS ' : 'FAILS '} ${label}`)
  if (!ok) failed = true
  if (ok && printDek) console.log(`        dek: ${toB64u(dek!)}`)
}

if (process.env.KEY_SECRET_2) {
  const key = await appKeyFrom(process.env.KEY_SECRET_2, origin, sub, 2)
  await report('with KEY_SECRET_2 (the login service master secret)', await openSealed(fromB64u(key), record.wrapped, 'vault-dek'))
} else console.log('skip   KEY_SECRET_2 not set')

if (!record.recovery) console.log('skip   no recovery wrap on this record yet (set RECOVERY_PUBLIC_KEY, then open it once)')
else {
  const rl = createInterface({ input: process.stdin, output: process.stdout })
  const typed = (await rl.question('Recovery key (Enter to skip): ')).trim()
  rl.close()
  if (typed) await report(`with the recovery key (${record.recovery.id})`, await recoveryUnwrap(record.recovery, typed))
}
process.exit(failed ? 1 : 0)
