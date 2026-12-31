import { expect } from 'chai'
import type { Kysely } from 'kysely'
import { after, before, describe, it } from 'mocha'

import { scratchDatabase } from '../../../test/scoreboardKit'
import { canScore, roleScopes } from '../../access'
import type { Database } from '../../db/database'
import { type FixtureManifest, makeNonce } from './accounts'
import { WORLDS } from './cli'

describe('the replay-games world', function () {
  this.timeout(120000)
  let db: Kysely<Database>
  let drop: () => Promise<void>
  let world: FixtureManifest

  before(async function () {
    ;({ db, drop } = await scratchDatabase('replay_games'))
    world = await WORLDS['replay-games']({
      db,
      mailbox: 'testmailbox@example.test',
      nonce: makeNonce()
    })
  })
  after(async function () {
    await drop?.()
  })

  it('stores one game finished and one under way, with the finished one’s lines', async function () {
    const { finalGame, inProgressGame, homeTeam, awayTeam } = world.ids
    const games = await db
      .selectFrom('games')
      .select(['id', 'status', 'home_team_id', 'away_team_id'])
      .where('division_id', '=', world.ids.division)
      .execute()
    const sides = { home_team_id: homeTeam, away_team_id: awayTeam }
    expect(games).to.have.deep.members([
      { id: finalGame, status: 'final', ...sides },
      { id: inProgressGame, status: 'inProgress', ...sides }
    ])
    const lines = await db
      .selectFrom('game_player_stats')
      .select('team_id')
      .distinct()
      .where('game_id', '=', finalGame)
      .execute()
    expect(lines.map(line => line.team_id)).to.have.members([
      homeTeam,
      awayTeam
    ])
  })

  it('gives the scorer, and not the member, the home team’s score', async function () {
    for (const [who, may] of [
      ['scorer', true],
      ['team', false]
    ] as const)
      expect(
        canScore(
          await roleScopes(db, world.accounts[who].userId, false),
          world.ids.homeTeam
        ),
        who
      ).equals(may)
  })
})
