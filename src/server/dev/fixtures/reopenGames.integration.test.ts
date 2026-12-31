import { expect } from 'chai'
import type { Kysely } from 'kysely'
import { after, before, describe, it } from 'mocha'

import type { GumboPlay } from '../../../common/gumboPlay'
import { storedRecordOf } from '../../../common/scoring/gumbo'
import { scratchDatabase } from '../../../test/scoreboardKit'
import { canScore, roleScopes } from '../../access'
import type { Database } from '../../db/database'
import { readPlays } from '../../events/postPlays'
import { type FixtureManifest, makeNonce } from './accounts'
import { WORLDS } from './cli'
import { TOTALS_ONLY } from './reopenGames'

const HOUR_MS = 3_600_000

describe('the reopen-games world', function () {
  this.timeout(120000)
  let db: Kysely<Database>
  let drop: () => Promise<void>
  let world: FixtureManifest

  before(async function () {
    ;({ db, drop } = await scratchDatabase('reopen_games'))
    const seed = async (): Promise<FixtureManifest> =>
      await WORLDS['reopen-games']({
        db,
        mailbox: 'testmailbox@example.test',
        nonce: makeNonce()
      })
    world = await seed()
    // Twice on one stack, as the scenarios seed it.
    await seed()
  })
  after(async function () {
    await drop?.()
  })

  const game = async (
    name: string
  ): Promise<{
    status: string
    start: number
    end: number
    away_score: number | null
    home_score: number | null
    linescore: unknown
    pregame: unknown
    plays: GumboPlay[]
  }> => {
    const id = world.ids[name]
    const row = await db
      .selectFrom('games')
      .selectAll()
      .where('id', '=', id)
      .executeTakeFirstOrThrow()
    expect(row.division_id).equals(world.ids.division)
    expect(row.field_id).equals(world.ids.field)
    return {
      ...row,
      start: row.start_at.getTime(),
      end: row.end_at!.getTime(),
      plays: (await readPlays(db, id)).map(play => play.gumbo as GumboPlay)
    }
  }

  it('gives each account the roles its name says', async function () {
    const { homeTeam, awayTeam, rival } = world.ids
    const may = async (
      who: string,
      can: typeof canScore,
      team: string
    ): Promise<boolean> =>
      can(await roleScopes(db, world.accounts[who].userId, false), team)
    for (const [who, scores] of Object.entries({
      scorer: true,
      all: true,
      admin: true,
      coach: false,
      member: false
    })) {
      expect(await may(who, canScore, homeTeam), who).equals(scores)
      expect(await may(who, canScore, awayTeam), who).equals(who === 'admin')
      expect(await may(who, canScore, rival), who).equals(false)
    }
    const divisions = await db
      .selectFrom('division_teams')
      .select('team_id')
      .where('division_id', '=', world.ids.division)
      .execute()
    expect(divisions.map(row => row.team_id)).has.members([homeTeam, awayTeam])
  })

  it('holds a final game of every kind a reopen meets', async function () {
    const now = Date.now()
    const recorded = await game('recordedFinal')
    expect(recorded.status).equals('final')
    expect(recorded.plays.every(play => storedRecordOf(play) != null)).equals(
      true
    )
    expect(now - recorded.end).greaterThan(24 * HOUR_MS)

    const scoreOnly = await game('scoreOnlyFinal')
    expect(scoreOnly).includes({
      status: 'final',
      away_score: 4,
      home_score: 9
    })
    expect(scoreOnly.plays).deep.equals([])

    const totals = await game('totalsOnlyFinal')
    expect(totals).includes({
      status: 'final',
      away_score: TOTALS_ONLY.away,
      home_score: TOTALS_ONLY.home,
      linescore: null
    })
    expect(totals.plays).deep.equals([])
    expect(storedRecordOf({ teamStation: totals.pregame })).not.equals(null)

    const imported = await game('importedFinal')
    expect(imported.status).equals('final')
    expect(imported.plays.some(play => storedRecordOf(play) != null)).equals(
      false
    )
    // Pitches, without which it would have no Plays section.
    expect(JSON.stringify(imported.plays)).includes('"isPitch":true')
    const converted = await game('convertedFinal')
    expect(converted.status).equals('final')
    expect(converted.plays).has.length(imported.plays.length)
    expect(converted.plays.every(play => storedRecordOf(play) != null)).equals(
      true
    )
    expect(storedRecordOf(converted.plays.at(-1))?.actions.at(-1)).deep.equals({
      type: 'gameFlow',
      kind: 'endGame'
    })

    const unpitched = await game('unpitchedFinal')
    expect(unpitched.status).equals('final')
    // LIVE once reopened, the score alone started last.
    expect(now - unpitched.start).lessThan(HOUR_MS)
    expect(unpitched.end).greaterThan(now)
    expect(unpitched.start).lessThan(converted.start)
    expect(converted.start).lessThan(scoreOnly.start)
    expect(scoreOnly.start).lessThan(now)
    expect((await game('inProgressGame')).status).equals('inProgress')
    const scheduled = await game('scheduledGame')
    expect(scheduled.status).equals('scheduled')
    expect(scheduled.start).greaterThan(now)
  })
})
