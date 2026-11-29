import {
  existsSync,
  readdirSync,
  readFileSync,
  renameSync,
  writeFileSync
} from 'node:fs'
import { join } from 'node:path'

import type { MomentItem, RoleItem } from '../labeling/labels'

/**
 * Paul's gold set: his own answers for the test games, starting from the
 * subagents' labels so most of it is a keypress to agree.
 *
 * Role items are every role frame from a test game; cut items are every dense
 * test moment. `gold.json` records only what Paul has decided, item by item,
 * and is rewritten through a temporary file on every decision, so a reload or
 * a crash loses nothing and the page resumes at the first undecided item.
 */

export interface RoleReview {
  kind: 'role'
  id: string
  batch: string
  image: string
  boxes: Array<{ n: number; cls: string; xyxy: number[] }>
  suggested: Record<number, string>
}

export interface CutReview {
  kind: 'cut'
  id: string
  batch: string
  image: string
  letters: string[]
  slots: string[]
  suggested: string
  rule: string
}

export type Review = RoleReview | CutReview

export interface Gold {
  roles: Record<string, Record<number, string>>
  cuts: Record<string, string>
}

type Labeled = Record<string, Record<string, unknown>>

function labelsOf(labelsDir: string, batch: string): Labeled {
  const file = join(labelsDir, `${batch}.json`)
  if (!existsSync(file)) return {}
  const parsed = JSON.parse(readFileSync(file, 'utf8')) as {
    labels?: Array<Record<string, unknown>>
  }
  return Object.fromEntries(
    (parsed.labels ?? []).map(one => [String(one.id), one])
  )
}

/** The test-game items to review, roles first, in batch order. */
export function reviewItems(batchesDir: string, labelsDir: string): Review[] {
  const roles: Review[] = []
  const cuts: Review[] = []
  for (const batch of readdirSync(batchesDir).sort()) {
    const file = join(batchesDir, batch, 'batch.json')
    if (!existsSync(file)) continue
    const parsed = JSON.parse(readFileSync(file, 'utf8')) as {
      kind: string
      items: Array<
        (RoleItem | MomentItem) & { split?: string; dense?: boolean }
      >
    }
    const labeled = labelsOf(labelsDir, batch)
    for (const item of parsed.items) {
      const label = labeled[item.id] ?? {}
      if (parsed.kind === 'roles' && item.split === 'test') {
        const boxes =
          (label.boxes as Array<{ n: number; label: string }> | undefined) ?? []
        roles.push({
          kind: 'role',
          id: item.id,
          batch,
          image: item.image,
          boxes: (item as RoleItem).boxes.map(box => ({
            n: box.n,
            cls: box.cls,
            xyxy: box.xyxy
          })),
          suggested: Object.fromEntries(boxes.map(box => [box.n, box.label]))
        })
      }
      if (parsed.kind === 'moments' && item.dense === true) {
        const angles = (item as MomentItem).angles
        cuts.push({
          kind: 'cut',
          id: item.id,
          batch,
          image: item.image,
          letters: angles.map(one => one.letter),
          slots: angles.map(one => one.slot),
          suggested: String(label.pick ?? angles[0].letter),
          rule: String(label.rule ?? '')
        })
      }
    }
  }
  return [...roles, ...cuts]
}

export function loadGold(path: string): Gold {
  return existsSync(path)
    ? (JSON.parse(readFileSync(path, 'utf8')) as Gold)
    : { roles: {}, cuts: {} }
}

export function saveGold(path: string, gold: Gold): void {
  writeFileSync(`${path}.tmp`, `${JSON.stringify(gold, null, 1)}\n`)
  renameSync(`${path}.tmp`, path)
}

/** Index of the first item Paul has not decided, or the length when all are. */
export function firstUndecided(items: Review[], gold: Gold): number {
  const at = items.findIndex(item =>
    item.kind === 'role' ? !(item.id in gold.roles) : !(item.id in gold.cuts)
  )
  return at < 0 ? items.length : at
}

/** Records one decision, refusing anything the item could not have. */
export function decide(
  items: Review[],
  gold: Gold,
  id: string,
  value: unknown
): void {
  const item = items.find(one => one.id === id)
  if (item == null) throw new Error(`no review item ${id}`)
  if (item.kind === 'cut') {
    if (typeof value !== 'string' || !item.letters.includes(value)) {
      throw new Error(`${id} has no angle ${JSON.stringify(value)}`)
    }
    gold.cuts[id] = value
    return
  }
  if (typeof value !== 'object' || value == null)
    throw new Error(`${id} needs a role per box`)
  const roles = value as Record<string, unknown>
  const numbers = item.boxes.map(box => String(box.n))
  if (Object.keys(roles).some(n => !numbers.includes(n))) {
    throw new Error(
      `${id} has no box ${Object.keys(roles).find(n => !numbers.includes(n))}`
    )
  }
  gold.roles[id] = Object.fromEntries(
    Object.entries(roles).map(([n, role]) => [Number(n), String(role)])
  )
}
