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
 * Role items are the role frames from a test game; cut items are the dense
 * test moments. A subset file narrows both to what Paul can review in an hour.
 * Each role box carries the lower of the two subagent passes' confidence and
 * the second pass's label, so the page can flag the boxes worth his look.
 * `labels/flags.json` names boxes an agent settled itself rather than stop the
 * run (a label that failed its check twice, say); they are always flagged, and
 * their frames are reviewed even when the subset leaves them out.
 * `gold.json` records only what Paul has decided, item by item,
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
  /** The second, independent pass: its label and the lower confidence of the two, per box. */
  second: Record<number, string>
  confidence: Record<number, number>
  /** Boxes an agent decided on Paul's behalf, each with why; always flagged. */
  flags: Record<number, string>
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
  state: string
  confidence: number | null
}

export type Review = RoleReview | CutReview

export interface Gold {
  roles: Record<string, Record<number, string>>
  cuts: Record<string, string>
}

type Labeled = Record<string, Record<string, unknown>>

export interface Subset {
  roles: string[]
  cuts: string[]
}

interface SecondBox {
  n: number
  label: string
  confidence: number
}

/** The second pass's boxes per frame, from every `second-*.json` under `labels/second`. */
export function secondOpinions(labelsDir: string): Record<string, SecondBox[]> {
  const dir = join(labelsDir, 'second')
  if (!existsSync(dir)) return {}
  const out: Record<string, SecondBox[]> = {}
  for (const name of readdirSync(dir).sort()) {
    if (!/^second-.*\.json$/.test(name)) continue
    const parsed = JSON.parse(readFileSync(join(dir, name), 'utf8')) as {
      labels?: Array<{ id: string; boxes?: SecondBox[] }>
    }
    for (const one of parsed.labels ?? []) out[one.id] = one.boxes ?? []
  }
  return out
}

/** Boxes an agent decided for Paul to check: `{ [frame id]: { [box]: why } }` in `labels/flags.json`. */
export function agentFlags(
  labelsDir: string
): Record<string, Record<number, string>> {
  const file = join(labelsDir, 'flags.json')
  return existsSync(file)
    ? (JSON.parse(readFileSync(file, 'utf8')) as Record<
        string,
        Record<number, string>
      >)
    : {}
}

function confidenceOf(value: unknown): number | null {
  return typeof value === 'number' && value >= 0 && value <= 1 ? value : null
}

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
export function reviewItems(
  batchesDir: string,
  labelsDir: string,
  subset?: Subset
): Review[] {
  const roles: Review[] = []
  const cuts: Review[] = []
  const seconds = secondOpinions(labelsDir)
  const flags = agentFlags(labelsDir)
  const keepRole = new Set([...(subset?.roles ?? []), ...Object.keys(flags)])
  const keepCut = new Set(subset?.cuts)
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
      if (
        parsed.kind === 'roles' &&
        item.split === 'test' &&
        (subset == null || keepRole.has(item.id))
      ) {
        const boxes =
          (label.boxes as
            | Array<{ n: number; label: string; confidence?: unknown }>
            | undefined) ?? []
        const second = seconds[item.id] ?? []
        const confidence: Record<number, number> = {}
        for (const box of [...boxes, ...second]) {
          const value = confidenceOf(box.confidence)
          if (value != null)
            confidence[box.n] = Math.min(confidence[box.n] ?? 1, value)
        }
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
          suggested: Object.fromEntries(boxes.map(box => [box.n, box.label])),
          second: Object.fromEntries(second.map(box => [box.n, box.label])),
          confidence,
          flags: flags[item.id] ?? {}
        })
      }
      if (
        parsed.kind === 'moments' &&
        item.dense === true &&
        (subset == null || keepCut.has(item.id))
      ) {
        const angles = (item as MomentItem).angles
        cuts.push({
          kind: 'cut',
          id: item.id,
          batch,
          image: item.image,
          letters: angles.map(one => one.letter),
          slots: angles.map(one => one.slot),
          suggested: String(label.pick ?? angles[0].letter),
          rule: String(label.rule ?? ''),
          state: String(label.state ?? ''),
          confidence: confidenceOf(label.confidence)
        })
      }
    }
  }
  return [...roles, ...cuts]
}

/** `count` items spread evenly through `items`, in their order. */
function evenly<T>(items: T[], count: number): T[] {
  if (count >= items.length) return items
  if (count <= 0) return []
  return Array.from(
    { length: count },
    (_, index) => items[Math.floor(((index + 0.5) * items.length) / count)]
  )
}

/** States the director must get right, kept whole before the rest are sampled. */
const PLAY_STATES = ['inPlay', 'playAtBase', 'dead']

/**
 * The review Paul can finish: every frame and moment he already decided, then
 * role frames spread evenly through the test games, and cut moments with every
 * play kept and the quiet states (pitch, set, between and unlabeled) sampled
 * evenly for the rest.
 */
export function pickSubset(
  items: Review[],
  gold: Gold,
  roles = 100,
  cuts = 600
): Subset {
  const roleItems = items.filter(item => item.kind === 'role')
  const decidedRoles = roleItems.filter(item => item.id in gold.roles)
  const pickedRoles = [
    ...decidedRoles,
    ...evenly(
      roleItems.filter(item => !(item.id in gold.roles)),
      roles - decidedRoles.length
    )
  ]
  const cutItems = items.filter(
    (item): item is CutReview => item.kind === 'cut'
  )
  const decidedCuts = cutItems.filter(item => item.id in gold.cuts)
  const plays = cutItems.filter(
    item => !(item.id in gold.cuts) && PLAY_STATES.includes(item.state)
  )
  const kept = [
    ...decidedCuts,
    ...plays.slice(0, Math.max(cuts - decidedCuts.length, 0))
  ]
  const quiet = cutItems.filter(
    item => !(item.id in gold.cuts) && !PLAY_STATES.includes(item.state)
  )
  const groups = [...new Set(quiet.map(item => item.state))]
  const room = Math.max(cuts - kept.length, 0)
  const pickedQuiet = groups.flatMap((state, index) =>
    evenly(
      quiet.filter(item => item.state === state),
      Math.floor(room / groups.length) + (index < room % groups.length ? 1 : 0)
    )
  )
  const order = new Map(items.map((item, index) => [item.id, index]))
  const byOrder = (a: { id: string }, b: { id: string }): number =>
    (order.get(a.id) ?? 0) - (order.get(b.id) ?? 0)
  return {
    roles: pickedRoles.sort(byOrder).map(item => item.id),
    cuts: [...kept, ...pickedQuiet].sort(byOrder).map(item => item.id)
  }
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
