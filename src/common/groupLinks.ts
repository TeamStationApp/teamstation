import { asGroupRef, type GroupRef, isRecord } from './groupCreation'
import { isId } from './idPrefixes'

export interface ParentAction {
  operation: 'attach' | 'detach'
  child: GroupRef
  parent: GroupRef
  /**
   * Only on an `attach` of a division to a league: the league's season it
   * joins. Without it the division reports to the league with no season. Left out, never
   * null, so a request stored before seasons still equals its fresh preview.
   */
  seasonId?: string
}
export interface ParentEffect {
  child: GroupRef
  parent: GroupRef
  operation: 'attach' | 'detach'
}
export interface ParentPreview {
  actions: ParentAction[]
  effects: ParentEffect[]
  expected: Record<string, string>
  explanation: string[]
}

export function asParentActions(raw: unknown): ParentAction[] {
  if (!Array.isArray(raw) || raw.length === 0 || raw.length > 50)
    throw new TypeError('Choose one to fifty parent changes')
  return raw.map(value => {
    if (
      !isRecord(value) ||
      (value.operation !== 'attach' && value.operation !== 'detach')
    )
      throw new TypeError('Choose attach or detach')
    const child = asGroupRef(value.child)
    const parent = asGroupRef(value.parent)
    if (
      child.kind === 'league' ||
      parent.kind === 'team' ||
      (child.kind === 'division' && parent.kind !== 'league')
    )
      throw new TypeError('That parent relationship is not supported')
    const action: ParentAction = { operation: value.operation, child, parent }
    if (value.seasonId != null) {
      if (
        value.operation !== 'attach' ||
        child.kind !== 'division' ||
        parent.kind !== 'league'
      )
        throw new TypeError(
          'A season applies only to a division joining a league'
        )
      if (
        typeof value.seasonId !== 'string' ||
        value.seasonId.length > 100 ||
        !isId('season', value.seasonId)
      )
        throw new TypeError('Choose a season of this league')
      action.seasonId = value.seasonId
    }
    return action
  })
}
export function groupKey(group: GroupRef): string {
  return `${group.kind}:${group.id}`
}

export function asParentPreview(raw: unknown): ParentPreview {
  if (
    !isRecord(raw) ||
    !isRecord(raw.expected) ||
    !Array.isArray(raw.explanation) ||
    !Array.isArray(raw.effects) ||
    raw.explanation.some(row => typeof row !== 'string')
  )
    throw new TypeError('Invalid parent preview')
  const expected: Record<string, string> = {}
  for (const [key, value] of Object.entries(raw.expected)) {
    if (typeof value !== 'string')
      throw new TypeError('Invalid expected parent state')
    expected[key] = value
  }
  return {
    actions: asParentActions(raw.actions),
    effects: raw.effects.map(effect => asParentActions([effect])[0]),
    expected,
    explanation: raw.explanation as string[]
  }
}

/** What a preview says of a team that starts playing in a division. */
export function startsPlaying(team: string, division: string): string {
  return `${team} also plays in ${division}.`
}

/**
 * What a saved batch that changed no parent did: the teams that now play in a
 * division that managed them already, in the words of its preview, or that
 * nothing changed.
 */
export function noticeWithoutEffects(explanation: readonly string[]): string {
  const plays = explanation.filter(line => line.includes(' also plays in '))
  return plays.length === 0
    ? 'No management connections changed'
    : plays.join(' ')
}
