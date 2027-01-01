import type { GameDetail, RosterEntry } from '../../common/api'
import { BASEBALL_GAME_RULES } from '../../common/scoring/gameRules'
import { ScoringSession } from '../../common/scoring/session'
import { startingSetup, teamsOf } from '../../common/scoring/startingSetup'
import type { GameSetup } from '../../common/scoring/state'
import { DevelopmentScoringSource, memoryStore } from '../scoring/scoringSource'
import { POSITIONS } from '../../common/scoring/state'

/**
 * Where a practice game is kept: in memory, for as long as its screen is
 * open. Each game takes a new one, so nothing of one reaches the next.
 */
export class PracticeScoringSource extends DevelopmentScoringSource {
  override readonly store = memoryStore(undefined, undefined, false)

  override async open(
    game: GameDetail,
    away: RosterEntry[],
    home: RosterEntry[]
  ): Promise<ScoringSession> {
    return await ScoringSession.open(
      this.store,
      game.id,
      {
        gamePk: game.id,
        teams: teamsOf(game),
        setup: practiceSetup(startingSetup(game, away, home)),
        fenceDistanceFt: game.fenceDistanceFt,
        rules: BASEBALL_GAME_RULES
      },
      { requireCurrentSetup: true }
    )
  }
}

/**
 * `setup` with everybody on the bench: nobody bats and nobody fields until
 * the scorer sets the lineups. Each player belongs to this game alone
 * (`local`), so his name, jersey and hands may be changed here, and the
 * roster he was copied from is not.
 */
function practiceSetup(setup: GameSetup): GameSetup {
  for (const side of [setup.sides.away, setup.sides.home]) {
    side.battingOrder = []
    side.battingIndex = 0
    for (const position of POSITIONS) side.defense[position] = null
  }
  for (const player of Object.values(setup.players)) player.local = true
  return setup
}
