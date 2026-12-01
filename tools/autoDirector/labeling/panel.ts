import {
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  symlinkSync,
  writeFileSync
} from 'node:fs'
import { join } from 'node:path'

import {
  type Batch,
  METHODS,
  type Method,
  readBatch,
  type RoleItem,
  WHY_BELOW
} from './labels'
import { type SceneGame, type SceneLabel, sceneCheck } from './sceneCheck'

/**
 * The three-method Opus panel for role boxes the first pass was unsure of.
 *
 * `panelBatches` picks the boxes: under the cutoff (0.7 unless `below` sets
 * another), in a frame the scene check
 * flags, named in `labels/flags.json`, or on a test frame (every test box is
 * voted, so the test labels are the Opus gold). Each panel batch of 20 frames
 * is written once per method, `panel-<method>-NNNN`, and each copy goes out
 * to its own subagent through the ledger.
 *
 * `vote` settles each box: the label two of the three methods give wins. A
 * three-way split takes the answer with the highest confidence and is written
 * to `labels/flags.json` with all three answers; the run never stops for it.
 */

export const PANEL_SIZE = 20
export const FLAGS_NAME = 'flags.json'
export const VOTES_NAME = 'votes.json'

export type Flags = Record<string, Record<string, string>>

interface RoleAnswer extends SceneLabel {
  id: string
  boxes: Array<{
    n: number
    label: string
    confidence: number
    gameBall?: boolean
    why?: string
  }>
  ballsUnboxed: unknown[]
}

export interface Vote {
  label: string
  gameBall?: boolean
  confidence: number
  /** How many methods gave the winning label (3, 2, or 1 for a split). */
  agree: number
  answers: Partial<Record<Method, string>>
}

export interface FrameVote {
  boxes: Record<string, Vote>
  /** Whether two or more methods saw a real ball with no box. */
  ballsUnboxed: boolean
}

export type Votes = Record<string, FrameVote>

type Item = RoleItem & { game?: SceneGame | null }

function readJson<T>(path: string, fallback: T): T {
  return existsSync(path) ? (JSON.parse(readFileSync(path, 'utf8')) as T) : fallback
}

export function readFlags(labelsDir: string): Flags {
  return readJson<Flags>(join(labelsDir, FLAGS_NAME), {})
}

function answers(labelsDir: string, name: string): Map<string, RoleAnswer> {
  const file = readJson<{ labels?: RoleAnswer[] }>(
    join(labelsDir, `${name}.json`),
    {}
  )
  return new Map((file.labels ?? []).map(label => [label.id, label]))
}

/** A label with each box's detector coordinates, so the scene check can merge doubles. */
function withXyxy(item: Item, label: RoleAnswer): RoleAnswer {
  const at = new Map(item.boxes.map(box => [box.n, box.xyxy]))
  return { ...label, boxes: label.boxes.map(box => ({ ...box, xyxy: at.get(box.n) })) }
}

/** The boxes of one first-pass frame the panel should settle, and why. */
export function chooseBoxes(
  item: Item,
  label: RoleAnswer,
  flags: Flags,
  below = WHY_BELOW
): Map<number, string> {
  const chosen = new Map<number, string>()
  const pick = (n: number, why: string): void => {
    if (!chosen.has(n)) chosen.set(n, why)
  }
  for (const box of label.boxes) {
    if (box.confidence < below) pick(box.n, 'lowConfidence')
  }
  for (const broken of sceneCheck(withXyxy(item, label), item.game)) {
    for (const n of broken.boxes) pick(n, 'sceneCheck')
  }
  for (const n of Object.keys(flags[item.id] ?? {})) pick(Number(n), 'agentFlag')
  if (item.split === 'test') for (const box of item.boxes) pick(box.n, 'testGold')
  return chosen
}

function link(from: string, to: string): void {
  if (!existsSync(to)) symlinkSync(from, to)
}

/** Writes the panel batches; refuses to write them twice. */
export function panelBatches(
  batchesDir: string,
  labelsDir: string,
  below = WHY_BELOW
): { frames: number; boxes: Record<string, number>; batches: number } {
  const names = readdirSync(batchesDir).sort()
  if (names.some(name => name.startsWith('panel-')))
    throw new Error(`panel batches already exist in ${batchesDir}`)
  const flags = readFlags(labelsDir)
  const boxes: Record<string, number> = {}
  const picked: Array<{ item: Item; flagged: number[]; from: string }> = []
  for (const name of names.filter(one => one.startsWith('roles-'))) {
    const batch = readBatch(join(batchesDir, name))
    const labeled = answers(labelsDir, name)
    for (const item of batch.items as Item[]) {
      const label = labeled.get(item.id)
      if (label == null) continue
      const chosen = chooseBoxes(item, label, flags, below)
      if (chosen.size === 0) continue
      for (const why of chosen.values()) boxes[why] = (boxes[why] ?? 0) + 1
      picked.push({
        item,
        flagged: [...chosen.keys()].sort((a, b) => a - b),
        from: name
      })
    }
  }
  let count = 0
  for (let start = 0; start < picked.length; start += PANEL_SIZE) {
    count++
    const group = picked.slice(start, start + PANEL_SIZE)
    for (const method of METHODS) {
      const name = `panel-${method}-${String(count).padStart(4, '0')}`
      const folder = join(batchesDir, name)
      mkdirSync(folder, { recursive: true })
      for (const { item, from } of group) {
        link(join('..', from, item.image), join(folder, item.image))
      }
      const batch: Batch = {
        batch: name,
        kind: 'rolesPanel',
        method,
        items: group.map(({ item, flagged }) => ({ ...item, flagged }))
      }
      writeFileSync(
        join(folder, 'batch.json'),
        batchJson(batch)
      )
    }
  }
  return { frames: picked.length, boxes, batches: count }
}

/**
 * A batch file with one item per line, so a labeler's file reader (2,000
 * lines a read) gets the whole batch at once and never skips an item at a
 * page boundary.
 */
export function batchJson(batch: Batch): string {
  const { items, ...head } = batch
  const lines = items.map(item => JSON.stringify(item)).join(',\n')
  return `${JSON.stringify(head).slice(0, -1)}, "items": [\n${lines}\n]}\n`
}

/** The label a vote counts: `coach` is `otherPerson`, `notBall` is `wrong`. */
export function voteKey(label: string): string {
  if (label === 'coach') return 'otherPerson'
  if (label === 'notBall') return 'wrong'
  return label
}

type Answer = {
  method: Method
  label: string
  confidence: number
  gameBall?: boolean
}

/** One box's vote from its panel answers. */
export function settle(given: Answer[]): Vote {
  const groups = new Map<string, Answer[]>()
  for (const answer of given) {
    const key = voteKey(answer.label)
    groups.set(key, [...(groups.get(key) ?? []), answer])
  }
  const sum = (list: Answer[]): number =>
    list.reduce((total, one) => total + one.confidence, 0)
  const ranked = [...groups.values()].sort(
    (a, b) => b.length - a.length || sum(b) - sum(a)
  )
  const won = ranked[0]
  const agree = won.length >= 2 ? won.length : 1
  const best = (agree === 1 ? [...given] : won).sort(
    (a, b) => b.confidence - a.confidence
  )[0]
  // Within the winning group, the raw label with the most confidence behind it.
  const raw = new Map<string, number>()
  for (const one of agree === 1 ? [best] : won)
    raw.set(one.label, (raw.get(one.label) ?? 0) + one.confidence)
  const label = [...raw.entries()].sort((a, b) => b[1] - a[1])[0][0]
  const vote: Vote = {
    label,
    confidence:
      agree === 1 ? best.confidence : Math.round((sum(won) / won.length) * 100) / 100,
    agree,
    answers: Object.fromEntries(given.map(one => [one.method, one.label]))
  }
  if (label === 'ball') {
    const balls = (agree === 1 ? [best] : won).filter(one => one.label === 'ball')
    const yes = balls.filter(one => one.gameBall === true).length
    vote.gameBall = yes * 2 > balls.length || (yes * 2 === balls.length && best.gameBall === true)
  }
  return vote
}

/** Settles every panel box, writes `votes.json`, and flags splits. */
export function vote(
  batchesDir: string,
  labelsDir: string
): { boxes: number; unanimous: number; majority: number; split: number; missingAnswers: number } {
  const counts = { boxes: 0, unanimous: 0, majority: 0, split: 0, missingAnswers: 0 }
  const votes: Votes = {}
  const flags = readFlags(labelsDir)
  const numbers = readdirSync(batchesDir)
    .filter(name => name.startsWith('panel-census-'))
    .map(name => name.slice('panel-census-'.length))
    .sort()
  for (const number of numbers) {
    const batch = readBatch(join(batchesDir, `panel-census-${number}`))
    const byMethod = new Map(
      METHODS.map(method => [method, answers(labelsDir, `panel-${method}-${number}`)])
    )
    for (const item of batch.items as Item[]) {
      const frame: FrameVote = { boxes: {}, ballsUnboxed: false }
      let unboxed = 0
      for (const method of METHODS) {
        const answer = byMethod.get(method)?.get(item.id)
        if (answer != null && Array.isArray(answer.ballsUnboxed) && answer.ballsUnboxed.length > 0)
          unboxed++
      }
      frame.ballsUnboxed = unboxed >= 2
      for (const n of item.flagged ?? []) {
        const given: Answer[] = []
        for (const method of METHODS) {
          const box = byMethod
            .get(method)
            ?.get(item.id)
            ?.boxes.find(one => one.n === n)
          if (box != null)
            given.push({ method, label: box.label, confidence: box.confidence, gameBall: box.gameBall })
        }
        counts.boxes++
        if (given.length === 0) {
          counts.missingAnswers++
          continue
        }
        const settled = settle(given)
        frame.boxes[String(n)] = settled
        if (given.length < METHODS.length) counts.missingAnswers++
        if (settled.agree === 3) counts.unanimous++
        else if (settled.agree === 2) counts.majority++
        else {
          counts.split++
          const said = given.map(one => `${one.method} ${one.label} ${one.confidence}`).join(', ')
          ;(flags[item.id] ??= {})[String(n)] =
            `panel split (${said}); set ${settled.label}, the most confident answer`
        }
      }
      votes[item.id] = frame
    }
  }
  writeFileSync(join(labelsDir, VOTES_NAME), `${JSON.stringify(votes, null, 1)}\n`)
  writeFileSync(join(labelsDir, FLAGS_NAME), `${JSON.stringify(flags, null, 1)}\n`)
  return counts
}

/**
 * Frames whose labels, after the vote, still break a scene rule: the share
 * E12 holds under 5%.
 */
export function sceneReport(
  batchesDir: string,
  labelsDir: string
): { frames: number; flagged: number; rules: Record<string, number> } {
  const votes = readJson<Votes>(join(labelsDir, VOTES_NAME), {})
  const out = { frames: 0, flagged: 0, rules: {} as Record<string, number> }
  for (const name of readdirSync(batchesDir).sort().filter(one => one.startsWith('roles-'))) {
    const batch = readBatch(join(batchesDir, name))
    const labeled = answers(labelsDir, name)
    for (const item of batch.items as Item[]) {
      const label = labeled.get(item.id)
      if (label == null) continue
      const settled = votes[item.id]?.boxes ?? {}
      const boxes = label.boxes.map(box => {
        const won = settled[String(box.n)]
        return won == null ? box : { ...box, label: won.label, gameBall: won.gameBall }
      })
      const broken = sceneCheck(withXyxy(item, { ...label, boxes }), item.game)
      out.frames++
      if (broken.length > 0) out.flagged++
      for (const one of broken) {
        const rule = one.rule.replace(/^\d+ defenders$/, 'too many defenders')
        out.rules[rule] = (out.rules[rule] ?? 0) + 1
      }
    }
  }
  return out
}
