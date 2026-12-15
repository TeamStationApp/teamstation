import { expect } from 'chai'

import type {
  Lineup,
  RosterEntry,
  TeamStationClient
} from '../../../../src/common/api'
import { BASEBALL_GAME_RULES } from '../../../../src/common/gameRules/forGame'
import type { ScoringAction } from '../../../../src/common/scoring/actions'
import type { ScoringSession as StoredSession } from '../../../../src/common/scoring/session'
import type { GameState } from '../../../../src/common/scoring/state'

export async function openStoredSession(
  client: TeamStationClient,
  gameId: string
): Promise<StoredSession> {
  const { ScoringSession } =
    await import('../../../../src/common/scoring/session')
  const { teamsOf, startingSetup } =
    await import('../../../../src/common/scoring/startingSetup')
  const game = await client.game(gameId)
  // An outside opponent has no roster or default to read: none, as the
  // scoring screen takes it.
  const roster = async (teamId: string): Promise<RosterEntry[]> =>
    await client.roster(teamId).catch(() => [])
  const lineup = async (teamId: string): Promise<Lineup | null> =>
    await client
      .defaultLineup(teamId)
      .then(found => found.lineup)
      .catch(() => null)
  const [away, home, awayDefault, homeDefault] = await Promise.all([
    roster(game.awayTeamId),
    roster(game.homeTeamId),
    lineup(game.awayTeamId),
    lineup(game.homeTeamId)
  ])
  return await ScoringSession.open(
    {
      load: async id => await client.gameEvents(id),
      save: async (id, change) => await client.saveGameEvents(id, change)
    },
    game.id,
    {
      gamePk: game.id,
      teams: teamsOf(game),
      setup: startingSetup(
        game,
        away,
        home,
        { away: awayDefault, home: homeDefault },
        false
      ),
      fenceDistanceFt: game.fenceDistanceFt,
      rules: BASEBALL_GAME_RULES
    },
    { requireCurrentSetup: true }
  )
}

export async function scoreWith(
  client: TeamStationClient,
  gameId: string,
  actions: ScoringAction[] | ((game: GameState) => ScoringAction[])
): Promise<void> {
  const session = await openStoredSession(client, gameId)
  const list = typeof actions === 'function' ? actions(session.state) : actions
  for (const action of list)
    expect(session.apply(action).problems, JSON.stringify(action)).deep.equals(
      []
    )
  await session.flush()
}
