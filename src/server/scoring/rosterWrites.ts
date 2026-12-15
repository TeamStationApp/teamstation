import { isDeepStrictEqual } from 'node:util'

import { conflict } from '../../common/errors'
import type { ScoringAction } from '../../common/scoring/actions'
import { applyAction } from '../../common/scoring/apply'
import { recordOf, replayPlays } from '../../common/scoring/gumbo'
import { validateRoster } from '../../common/scoring/lineup'
import type { SessionContext, StoredGame } from '../../common/scoring/session'
import {
  defensesWithin,
  type GameSetup,
  positionsFor
} from '../../common/scoring/state'

/**
 * Replay can preserve duplicate placements created by an account merge.
 * A newly submitted lineup action still cannot create an extra occurrence.
 * A setup's defences are read as the fold reads them, within the game's
 * positions: a key outside them (SF in a nine-fielder game) is dropped, not
 * counted as a placement.
 */
export function assertAuthoredRosters(
  previous: StoredGame,
  next: StoredGame,
  context: SessionContext
): void {
  const positions = positionsFor(context.rules.rules)
  const within = (sides: GameSetup['sides']): GameSetup['sides'] =>
    defensesWithin(sides, positions)
  const oldRecords = [...previous.plays, previous.currentPlay].flatMap(play => {
    const record = recordOf(play, context.teams)
    return record == null ? [] : [record]
  })
  const oldActions = oldRecords.flatMap(record => record.actions)
  const priorSides = oldRecords.map(record => within(record.setupBefore.sides))
  for (const action of oldActions)
    if (action.type === 'lineup' && action.setup != null)
      priorSides.push(within(action.setup.sides))
  for (const play of [...next.plays, next.currentPlay]) {
    const record = recordOf(play, context.teams)
    if (record == null) continue
    const draft = {
      gameData: { teams: context.teams, players: record.setupBefore.players },
      liveData: { boxscore: { teams: within(record.setupBefore.sides) } }
    }
    if (
      validateRoster(draft, true) != null &&
      !priorSides.some(sides => validateRoster(draft, true, sides) == null)
    )
      throw conflict(
        'A saved setup cannot introduce duplicate lineup placements'
      )
  }
  const isNew = (action: ScoringAction): boolean =>
    action.type === 'lineup' &&
    !oldActions.some(old => isDeepStrictEqual(old, action))
  // The replay below is only where a new lineup action is tried. A post with
  // none, as a pitch is, has nothing to try, and in a long game a replay is
  // most of what the post costs.
  if (
    ![...next.plays, next.currentPlay].some(
      play => recordOf(play, context.teams)?.actions.some(isNew) === true
    )
  )
    return
  replayPlays(next, context, undefined, (state, action) => {
    if (!isNew(action)) return
    const problem = applyAction(state, action).problems[0]
    if (problem != null) throw conflict(problem.message)
  })
}
