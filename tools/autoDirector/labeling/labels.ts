import { readFileSync } from 'node:fs'
import { join } from 'node:path'

/**
 * The labels a subagent writes for one batch, checked against that batch.
 *
 * A label is only worth training on if it answers the batch it claims to:
 * every item once and in order, every box number the detector drew, only the
 * angle letters the moment really had. Anything else is rejected whole, with
 * every reason at once, so the retry prompt can name them all.
 */

export const PERSON_ROLES = [
  'pitcher',
  'catcher',
  'batter',
  'fielder',
  'runner',
  'umpire',
  'coach',
  'otherPerson',
  'notAPerson'
] as const
export const STATES = [
  'between',
  'set',
  'pitch',
  'inPlay',
  'playAtBase',
  'dead'
] as const
export const ZONES = [
  'infieldL',
  'infieldC',
  'infieldR',
  'outfieldL',
  'outfieldC',
  'outfieldR',
  'foulL',
  'foulR',
  'home',
  'unknown'
] as const
export const PHASES = [
  'set',
  'pitch',
  'inPlay',
  'playAtBase',
  'dead',
  'warmup',
  'notInGame'
] as const
export const METHODS = ['census', 'story', 'skeptic'] as const
export type Method = (typeof METHODS)[number]
/** A box under this confidence goes to the panel; the first pass is asked to say why. */
export const WHY_BELOW = 0.7
export const RULES = [
  'pitcherCatcher',
  'ballZone',
  'runnerAtBase',
  'hold'
] as const

const BOX_LABELS: Record<string, readonly string[]> = {
  person: PERSON_ROLES,
  'sports ball': ['ball', 'notBall'],
  'baseball bat': ['bat', 'wrong'],
  'baseball glove': ['glove', 'wrong']
}

export interface RoleItem {
  id: string
  image: string
  boxes: Array<{ n: number; cls: string; xyxy: number[] }>
  gameId?: string
  split?: string
  /** On a panel batch: the box numbers in question. */
  flagged?: number[]
}

export interface MomentItem {
  id: string
  image: string
  angles: Array<{ letter: string; videoId: string; slot: string }>
}

/** A moment shown as its path picture: each angle's candidate ball paths, numbered from 1. */
export interface PlayItem {
  id: string
  image: string
  angles: Array<{
    letter: string
    videoId: string
    slot: string
    paths: number
  }>
}

export type BatchKind = 'roles' | 'rolesPanel' | 'moments' | 'plays'

export interface Batch {
  batch: string
  kind: BatchKind
  /** A panel batch's method, which picks its prompt. */
  method?: Method
  items: Array<RoleItem | MomentItem | PlayItem>
}

export function readBatch(batchDir: string): Batch {
  return JSON.parse(readFileSync(join(batchDir, 'batch.json'), 'utf8')) as Batch
}

type Json = Record<string, unknown>

function isObject(value: unknown): value is Json {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function exactKeys(
  value: Json,
  keys: string[],
  where: string,
  errors: string[]
): void {
  const extra = Object.keys(value).filter(key => !keys.includes(key))
  const missing = keys.filter(key => !(key in value))
  if (extra.length > 0) errors.push(`${where}: unexpected ${extra.join(', ')}`)
  if (missing.length > 0) errors.push(`${where}: missing ${missing.join(', ')}`)
}

function checkConfidence(
  value: unknown,
  where: string,
  errors: string[]
): void {
  if (typeof value !== 'number' || value < 0 || value > 1) {
    errors.push(`${where}: confidence must be a number from 0 to 1`)
  }
}

function checkScene(scene: unknown, where: string, errors: string[]): void {
  if (!isObject(scene)) {
    errors.push(`${where}: scene must be an object`)
    return
  }
  exactKeys(
    scene,
    ['phase', 'infield', 'defenders', 'runners', 'note'],
    `${where} scene`,
    errors
  )
  if (!(PHASES as readonly string[]).includes(String(scene.phase))) {
    errors.push(
      `${where}: scene.phase ${JSON.stringify(scene.phase)} is not one of ${PHASES.join(', ')}`
    )
  }
  for (const count of ['infield', 'defenders', 'runners']) {
    const value = scene[count]
    if (!Number.isInteger(value) || Number(value) < 0)
      errors.push(`${where}: scene.${count} must be a whole number`)
  }
  if (typeof scene.note !== 'string')
    errors.push(`${where}: scene.note must be a sentence`)
}

function checkUnboxed(value: unknown, where: string, errors: string[]): void {
  if (!Array.isArray(value)) {
    errors.push(`${where}: ballsUnboxed must be a list, [] when there are none`)
    return
  }
  for (const [index, ball] of value.entries()) {
    const at = `${where} ballsUnboxed ${index + 1}`
    if (!isObject(ball)) {
      errors.push(`${at}: not an object`)
      continue
    }
    exactKeys(ball, ['point', 'gameBall'], at, errors)
    const point = ball.point
    if (
      !Array.isArray(point) ||
      point.length !== 2 ||
      !point.every(v => typeof v === 'number')
    )
      errors.push(`${at}: point must be [x, y]`)
    if (typeof ball.gameBall !== 'boolean')
      errors.push(`${at}: gameBall must be true or false`)
  }
}

/**
 * A scene-first role answer: the scene, then every box with a label and a
 * confidence, a `why` on every box the panel was asked about (optional
 * elsewhere), and `gameBall` on exactly the `ball` boxes.
 */
function checkRole(
  item: RoleItem,
  label: Json,
  where: string,
  errors: string[]
): void {
  exactKeys(label, ['id', 'scene', 'boxes', 'ballsUnboxed'], where, errors)
  checkScene(label.scene, where, errors)
  const flagged = new Set(item.flagged ?? [])
  const boxes = Array.isArray(label.boxes) ? label.boxes : []
  if (!Array.isArray(label.boxes)) errors.push(`${where}: boxes is not a list`)
  const seen = new Set<number>()
  for (const [index, box] of boxes.entries()) {
    const at = `${where} box ${index + 1}`
    if (!isObject(box)) {
      errors.push(`${at}: not an object`)
      continue
    }
    const confidence = box.confidence
    // The panel's answers say why for every box it was asked about. On the
    // first pass a why under 0.7 is asked for but not required: the panel
    // never sees it, so a missing one is not worth a relabel.
    const needsWhy = flagged.has(Number(box.n))
    const keys = ['n', 'label', 'confidence']
    if (box.label === 'ball') keys.push('gameBall')
    if (needsWhy || 'why' in box) keys.push('why')
    exactKeys(box, keys, at, errors)
    const prior = item.boxes.find(one => one.n === box.n)
    if (prior == null) {
      errors.push(`${at}: box ${String(box.n)} is not in the batch`)
      continue
    }
    if (seen.has(prior.n)) errors.push(`${at}: box ${prior.n} labeled twice`)
    seen.add(prior.n)
    const allowed = BOX_LABELS[prior.cls] ?? []
    if (!allowed.includes(String(box.label))) {
      errors.push(
        `${at}: ${JSON.stringify(box.label)} is not one of ${allowed.join(', ')}`
      )
    }
    checkConfidence(confidence, at, errors)
    if (box.label === 'ball' && typeof box.gameBall !== 'boolean')
      errors.push(`${at}: gameBall must be true or false`)
    if ('why' in box && typeof box.why !== 'string')
      errors.push(`${at}: why must be a sentence`)
  }
  const unlabeled = item.boxes.filter(one => !seen.has(one.n)).map(one => one.n)
  if (unlabeled.length > 0)
    errors.push(`${where}: boxes ${unlabeled.join(', ')} have no label`)
  checkUnboxed(label.ballsUnboxed, where, errors)
}

function checkMoment(
  item: MomentItem,
  label: Json,
  where: string,
  errors: string[]
): void {
  exactKeys(
    label,
    ['id', 'state', 'ballZone', 'actionAngles', 'pick', 'rule', 'confidence'],
    where,
    errors
  )
  const letters = item.angles.map(one => one.letter)
  const oneOf = (field: string, allowed: readonly string[]): void => {
    if (!allowed.includes(String(label[field]))) {
      errors.push(
        `${where}: ${field} ${JSON.stringify(label[field])} is not one of ${allowed.join(', ')}`
      )
    }
  }
  oneOf('state', STATES)
  oneOf('ballZone', ZONES)
  oneOf('rule', RULES)
  oneOf('pick', letters)
  const action = label.actionAngles
  if (
    !Array.isArray(action) ||
    action.some(one => !letters.includes(String(one)))
  ) {
    errors.push(`${where}: actionAngles must list only ${letters.join(', ')}`)
  } else if (new Set(action).size !== action.length) {
    errors.push(`${where}: actionAngles repeats a letter`)
  }
  const confidence = label.confidence
  if (typeof confidence !== 'number' || confidence < 0 || confidence > 1) {
    errors.push(`${where}: confidence must be a number from 0 to 1`)
  }
}

function checkPlay(
  item: PlayItem,
  label: Json,
  where: string,
  errors: string[]
): void {
  exactKeys(
    label,
    ['id', 'state', 'ballZone', 'ballPath', 'pick', 'rule', 'confidence'],
    where,
    errors
  )
  const letters = item.angles.map(one => one.letter)
  const oneOf = (field: string, allowed: readonly string[]): void => {
    if (!allowed.includes(String(label[field]))) {
      errors.push(
        `${where}: ${field} ${JSON.stringify(label[field])} is not one of ${allowed.join(', ')}`
      )
    }
  }
  oneOf('state', STATES)
  oneOf('ballZone', ZONES)
  oneOf('rule', RULES)
  oneOf('pick', letters)
  const ballPath = label.ballPath
  if (!isObject(ballPath)) {
    errors.push(
      `${where}: ballPath must give each letter a path number or null`
    )
  } else {
    exactKeys(ballPath, letters, `${where} ballPath`, errors)
    for (const angle of item.angles) {
      const value = ballPath[angle.letter]
      if (
        value !== null &&
        value !== undefined &&
        !(
          Number.isInteger(value) &&
          Number(value) >= 1 &&
          Number(value) <= angle.paths
        )
      ) {
        errors.push(
          `${where}: ballPath ${angle.letter} must be null or a path from 1 to ${angle.paths}`
        )
      }
    }
  }
  const confidence = label.confidence
  if (typeof confidence !== 'number' || confidence < 0 || confidence > 1) {
    errors.push(`${where}: confidence must be a number from 0 to 1`)
  }
}

/** Each detector class's word for "this box is not one". */
const REJECTION: Record<string, string> = {
  person: 'notAPerson',
  'sports ball': 'notBall',
  'baseball bat': 'wrong',
  'baseball glove': 'wrong'
}
const REJECTIONS = new Set(Object.values(REJECTION))

/**
 * Role labels with a rejection word from another class (`wrong` on a person,
 * `notAPerson` on a bat) turned into the box's own class's word. They mean the
 * same, and a relabel for the word alone is not worth a run. Returns how many
 * boxes it changed.
 */
export function normalizeRejections(batch: Batch, labels: unknown): number {
  if (batch.kind !== 'roles' && batch.kind !== 'rolesPanel') return 0
  if (!isObject(labels) || !Array.isArray(labels.labels)) return 0
  const items = new Map(batch.items.map(item => [item.id, item as RoleItem]))
  let changed = 0
  for (const label of labels.labels) {
    if (!isObject(label) || !Array.isArray(label.boxes)) continue
    const item = items.get(String(label.id))
    if (item == null) continue
    for (const box of label.boxes) {
      if (!isObject(box)) continue
      const cls = item.boxes.find(one => one.n === box.n)?.cls
      const own = cls == null ? undefined : REJECTION[cls]
      if (own == null || box.label === own || !REJECTIONS.has(String(box.label))) continue
      box.label = own
      delete box.gameBall
      changed++
    }
  }
  return changed
}

/** Every reason the labels do not answer the batch; empty when they do. */
export function validate(batch: Batch, labels: unknown): string[] {
  const errors: string[] = []
  if (!isObject(labels)) return ['the file is not a JSON object']
  exactKeys(
    labels,
    batch.kind === 'rolesPanel'
      ? ['batch', 'kind', 'method', 'labels']
      : ['batch', 'kind', 'labels'],
    'file',
    errors
  )
  if (batch.kind === 'rolesPanel' && labels.method !== batch.method)
    errors.push(`file: method must be ${String(batch.method)}`)
  if (labels.batch !== batch.batch)
    errors.push(`file: batch must be ${batch.batch}`)
  if (labels.kind !== batch.kind)
    errors.push(`file: kind must be ${batch.kind}`)
  const list = Array.isArray(labels.labels) ? labels.labels : []
  if (!Array.isArray(labels.labels)) errors.push('file: labels is not a list')
  if (list.length !== batch.items.length) {
    errors.push(`file: ${list.length} labels for ${batch.items.length} items`)
  }
  for (const [index, item] of batch.items.entries()) {
    const label = list[index]
    const where = `item ${index + 1} (${item.id})`
    if (!isObject(label)) {
      errors.push(`${where}: missing`)
      continue
    }
    if (label.id !== item.id) {
      errors.push(`${where}: id is ${JSON.stringify(label.id)}`)
      continue
    }
    if (batch.kind === 'roles' || batch.kind === 'rolesPanel')
      checkRole(item as RoleItem, label, where, errors)
    else if (batch.kind === 'plays')
      checkPlay(item as PlayItem, label, where, errors)
    else checkMoment(item as MomentItem, label, where, errors)
  }
  return errors
}

export function parseLabels(text: string): unknown {
  try {
    return JSON.parse(text)
  } catch (error) {
    return { notJson: (error as Error).message }
  }
}
