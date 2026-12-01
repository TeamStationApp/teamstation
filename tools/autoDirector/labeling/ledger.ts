import {
  existsSync,
  readdirSync,
  readFileSync,
  renameSync,
  writeFileSync
} from 'node:fs'
import { join } from 'node:path'

import {
  type BatchKind,
  normalizeRejections,
  parseLabels,
  readBatch,
  validate
} from './labels'

/**
 * Which batches are labeled, so a stopped run resumes without labeling
 * anything twice.
 *
 * A batch is `pending` until it is handed out, `out` while a subagent has it,
 * `done` once its labels validate, and `invalid` after one failed check, when
 * it goes out once more with the reasons in its prompt. A second failure sets
 * it `aside` for Paul rather than spending a third run on it. The ledger is
 * rewritten whole through a temporary file, so a crash mid-write leaves the
 * last good copy.
 */

export type Status = 'pending' | 'out' | 'done' | 'invalid' | 'aside'

export interface Entry {
  kind: BatchKind
  status: Status
  attempts: number
  errors: string[]
}

export interface Ledger {
  batches: Record<string, Entry>
}

export const LEDGER_NAME = 'ledger.json'
export const RETRIES = 1

export function ledgerPath(labelsDir: string): string {
  return join(labelsDir, LEDGER_NAME)
}

export function loadLedger(labelsDir: string): Ledger {
  const path = ledgerPath(labelsDir)
  return existsSync(path)
    ? (JSON.parse(readFileSync(path, 'utf8')) as Ledger)
    : { batches: {} }
}

export function saveLedger(labelsDir: string, ledger: Ledger): void {
  const path = ledgerPath(labelsDir)
  writeFileSync(`${path}.tmp`, `${JSON.stringify(ledger, null, 1)}\n`)
  renameSync(`${path}.tmp`, path)
}

/** Adds every batch folder not yet in the ledger; keeps what it already knows. */
export function initLedger(ledger: Ledger, batchesDir: string): number {
  let added = 0
  for (const name of readdirSync(batchesDir).sort()) {
    if (
      !existsSync(join(batchesDir, name, 'batch.json')) ||
      name in ledger.batches
    )
      continue
    ledger.batches[name] = {
      kind: readBatch(join(batchesDir, name)).kind,
      status: 'pending',
      attempts: 0,
      errors: []
    }
    added++
  }
  return added
}

/**
 * The next batches to hand out: retries first (they carry their reasons), then
 * pending, roles before moments. A batch left `out` by a run that died is
 * handed out again when `reclaim` is set.
 */
export function nextBatches(
  ledger: Ledger,
  count: number,
  reclaim = false
): string[] {
  const names = Object.keys(ledger.batches).sort()
  const want = (status: Status) =>
    names.filter(name => ledger.batches[name].status === status)
  const order = [
    ...want('invalid'),
    ...(reclaim ? want('out') : []),
    ...want('pending')
  ]
  const taken = order.slice(0, count)
  for (const name of taken) ledger.batches[name].status = 'out'
  return taken
}

/** Checks a batch's labels file and records the result. */
export function check(
  ledger: Ledger,
  name: string,
  batchesDir: string,
  labelsDir: string
): Entry {
  const entry = ledger.batches[name]
  if (entry == null) throw new Error(`${name} is not in the ledger`)
  entry.attempts++
  const file = join(labelsDir, `${name}.json`)
  let errors = ['no labels file was written']
  if (existsSync(file)) {
    const batch = readBatch(join(batchesDir, name))
    const labels = parseLabels(readFileSync(file, 'utf8'))
    if (normalizeRejections(batch, labels) > 0)
      writeFileSync(file, `${JSON.stringify(labels, null, 1)}\n`)
    errors = validate(batch, labels)
  }
  entry.errors = errors
  if (errors.length === 0) entry.status = 'done'
  else entry.status = entry.attempts > RETRIES ? 'aside' : 'invalid'
  return entry
}

export function summary(
  ledger: Ledger
): Record<string, Record<Status, number>> {
  const out: Record<string, Record<Status, number>> = {}
  for (const entry of Object.values(ledger.batches)) {
    const row = (out[entry.kind] ??= {
      pending: 0,
      out: 0,
      done: 0,
      invalid: 0,
      aside: 0
    })
    row[entry.status]++
  }
  return out
}

/** The prompt for one batch: its kind's template with the paths and any reasons. */
export function renderPrompt(
  template: string,
  name: string,
  batchesDir: string,
  labelsDir: string,
  entry: Entry,
  sceneContext = ''
): string {
  const retry =
    entry.errors.length === 0
      ? ''
      : [
          '',
          '## Your earlier answer for this batch was rejected',
          '',
          'Write the whole file again, fixing every one of these:',
          '',
          ...entry.errors.slice(0, 40).map(error => `- ${error}`)
        ].join('\n')
  return template
    .replaceAll('{{sceneContext}}', sceneContext.trim())
    .replaceAll('{{batchDir}}', join(batchesDir, name))
    .replaceAll('{{labelsFile}}', join(labelsDir, `${name}.json`))
    .replaceAll('{{batch}}', name)
    .replaceAll('{{retry}}', retry)
}
