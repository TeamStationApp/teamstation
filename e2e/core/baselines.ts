/**
 * The pinned older builds a scenario compares against (`e2e/baselines.json`):
 * a name, the full develop commit it is, and why that commit. A stack builds
 * one with `ctx.stack.builds.build(name, { ref: baseline(name) })`; the end-to-end
 * runner reads the same file for the native baseline apps.
 */
import { readFileSync } from 'node:fs'
import { join } from 'node:path'

import { ROOT } from './manifest'

export interface Baseline {
  sha: string
  reason: string
}

const FULL_SHA = /^[0-9a-f]{40}$/

/** Every baseline in the file, each checked: a full commit and a reason. */
export function readBaselines(
  text: string = readFileSync(join(ROOT, 'e2e', 'baselines.json'), 'utf8')
): Record<string, Baseline> {
  const parsed = JSON.parse(text) as Record<string, Partial<Baseline>>
  const baselines: Record<string, Baseline> = {}
  for (const [name, entry] of Object.entries(parsed)) {
    if (typeof entry?.sha !== 'string' || !FULL_SHA.test(entry.sha)) {
      throw new Error(
        `e2e/baselines.json: ${name}'s sha must be a full 40-character commit, not ${JSON.stringify(entry?.sha)}`
      )
    }
    if (typeof entry.reason !== 'string' || entry.reason === '') {
      throw new Error(`e2e/baselines.json: ${name} gives no reason`)
    }
    baselines[name] = { sha: entry.sha, reason: entry.reason }
  }
  return baselines
}

/** The full commit of the baseline `name`; an unknown name throws. */
export function baseline(
  name: string,
  baselines: Record<string, Baseline> = readBaselines()
): string {
  const found = baselines[name]
  if (found == null) {
    throw new Error(
      `no baseline ${name} in e2e/baselines.json (it has ${Object.keys(baselines).join(', ')})`
    )
  }
  return found.sha
}
