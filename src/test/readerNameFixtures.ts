import type { NamedPerson } from '../common/names'
import { recordOf } from '../common/scoring/gumbo'
import { asLegacyGameSetup, type GameSetup } from '../common/scoring/state'
import type { SideTeams } from '../common/scoring/teamRecord'

/**
 * What the tests of a reader's names on shared boxes have in common: every
 * kind of name an account can have, and records as version 1 kept them.
 */

export type Account = Omit<NamedPerson, 'id'>

export const account = (
  firstName: string | null,
  lastName: string | null,
  displayName = 'Babe Ruth'
): Account => ({ firstName, lastName, displayName })

/** Every kind of name an account can have. */
export const NAME_KINDS: Account[] = [
  account('Jordan', 'Pujols'),
  account('Mary Jane', 'S'),
  account(null, 'De La Cruz'),
  account('Ichiro', null),
  account('Mary Jane', ''),
  account('', 'Pujols'),
  account('Jordan', 'P'),
  account('J', 'P'),
  account('J', 'Pujols'),
  account('Elly', 'De La Cruz'),
  account(null, null, 'Ichiro'),
  account(null, null, 'Juan Carlos Q'),
  account(null, null, '  Al   B '),
  account('Mary  Jane', 'S'),
  account(null, null, 'Deleted user'),
  account('Kai', '😀'),
  account('Mary-Jane', "O'Neil Jr.")
]

/**
 * A play with its record as version 1 kept it, players by session id. With
 * `refused` an id is left out of its map, so the upgrade refuses it and it
 * stays as it is. A play with no record is given back.
 */
export function withVersion1Record<T>(
  play: T,
  teams: SideTeams,
  refused = false
): T {
  const record = recordOf(play, teams)
  if (record == null) return play
  const legacy = (held: GameSetup): unknown => {
    const { tagOrder: _tags, ...setup } = structuredClone(held)
    const ids = Object.keys(setup.players).map(Number)
    const sessionToSource: Record<string, number> = {}
    const sourceToSession: Record<string, number> = {}
    for (const [index, id] of ids.entries()) {
      if (!refused || index > 0) sessionToSource[id] = id
      sourceToSession[`number:${id}`] = id
      Object.assign(setup.players[id], { userId: id })
    }
    return asLegacyGameSetup({
      ...setup,
      identities: {
        sessionToSource,
        sourceToSession,
        nextId: Math.max(...ids) + 1
      }
    })
  }
  return {
    ...play,
    teamStation: {
      ...record,
      version: 1,
      setupBefore: legacy(record.setupBefore),
      actions: record.actions.map(action =>
        'setup' in action && action.setup != null
          ? { ...action, setup: legacy(action.setup) }
          : action
      )
    }
  }
}
