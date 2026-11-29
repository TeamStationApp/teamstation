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

export type BatchKind = 'roles' | 'moments' | 'plays'

export interface Batch {
  batch: string
  kind: BatchKind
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

function checkRole(
  item: RoleItem,
  label: Json,
  where: string,
  errors: string[]
): void {
  exactKeys(label, ['id', 'boxes', 'ballUnboxed', 'ballPoint'], where, errors)
  const boxes = Array.isArray(label.boxes) ? label.boxes : []
  if (!Array.isArray(label.boxes)) errors.push(`${where}: boxes is not a list`)
  const seen = new Set<number>()
  for (const [index, box] of boxes.entries()) {
    const at = `${where} box ${index + 1}`
    if (!isObject(box)) {
      errors.push(`${at}: not an object`)
      continue
    }
    exactKeys(box, ['n', 'label'], at, errors)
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
  }
  const unlabeled = item.boxes.filter(one => !seen.has(one.n)).map(one => one.n)
  if (unlabeled.length > 0)
    errors.push(`${where}: boxes ${unlabeled.join(', ')} have no label`)
  if (typeof label.ballUnboxed !== 'boolean') {
    errors.push(`${where}: ballUnboxed must be true or false`)
  } else if (label.ballUnboxed) {
    const point = label.ballPoint
    if (
      !Array.isArray(point) ||
      point.length !== 2 ||
      !point.every(v => typeof v === 'number')
    ) {
      errors.push(`${where}: ballPoint must be [x, y] when ballUnboxed is true`)
    }
  } else if (label.ballPoint !== null) {
    errors.push(`${where}: ballPoint must be null when ballUnboxed is false`)
  }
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

/** Every reason the labels do not answer the batch; empty when they do. */
export function validate(batch: Batch, labels: unknown): string[] {
  const errors: string[] = []
  if (!isObject(labels)) return ['the file is not a JSON object']
  exactKeys(labels, ['batch', 'kind', 'labels'], 'file', errors)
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
    if (batch.kind === 'roles')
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
