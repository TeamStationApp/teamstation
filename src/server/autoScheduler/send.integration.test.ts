import { expect } from 'chai'
import type { Kysely } from 'kysely'
import { after, before, describe, it } from 'mocha'
import { Pool } from 'pg'

import type { GameRequestTerms } from '../../common/gameApprovals'
import {
  dropScratchDatabase,
  testDatabaseUrl
} from '../../migrate/testDatabase'
import {
  type LeagueRunWorld,
  leagueRunWorld,
  openRun
} from '../../test/leagueRunWorld'
import type { Database } from '../db/database'
import { grantRole } from '../dev/fixtures/runLeagues'
import { insertUser } from '../users/insertUser'
import { completePreview } from './previews'
import { publishPreview } from './publish'
import { sendSchedules } from './send'

describe('sending a run of two leagues', function () {
  this.timeout(300000)
  const name = `teamstation_send_run_${process.pid}_${Date.now()}`
  let admin: Pool | undefined
  let db: Kysely<Database>
  let w: LeagueRunWorld
  /** The Eastside Hawks' coach, who hears of their schedule. */
  let coach: string

  before(async function () {
    admin = new Pool({ connectionString: testDatabaseUrl })
    w = await leagueRunWorld(admin, name, { leagues: ['Westside', 'Eastside'] })
    db = openRun(name)
    coach = await insertUser(db, {
      display_name: 'Shohei Ohtani',
      first_name: 'Shohei',
      last_name: 'Ohtani'
    })
    await grantRole(
      db,
      coach,
      'team',
      w.ids.eastsideTeamHawks,
      w.clock.now(),
      'coach'
    )
    await completePreview(db, w.actor, w.previewId, w.result, w.clock)
    await publishPreview(db, w.actor, w.previewId, 0, w.clock)
  })
  after(async function () {
    await db?.destroy()
    if (admin != null) {
      await dropScratchDatabase(admin, name)
      await admin.end()
    }
  })

  /** What the coach was last told. */
  const told = async (): Promise<string> => {
    const rows = await db
      .selectFrom('notification_events')
      .selectAll()
      .execute()
    const last = rows
      .map(row => JSON.stringify(row))
      .filter(
        row =>
          row.includes('schedulePublished') && row.includes('Eastside Hawks')
      )
      .at(-1)
    if (last == null) throw new Error('The coach was told nothing')
    return last
  }

  it('summarises an Eastside team under its own division, with its games at Westside counted there', async () => {
    const team = w.ids.eastsideTeamHawks
    const games = await db
      .selectFrom('games')
      .select(['division_id', 'cross_division_id', 'away_team_id'])
      .where('schedule_preview_id', '=', w.previewId)
      .where(eb =>
        eb.or([eb('home_team_id', '=', team), eb('away_team_id', '=', team)])
      )
      .execute()
    // Beside the two its division had already, for four in all.
    expect(games).length(2)
    // The run needs one of its crossovers away for the case to say anything.
    const away = games.filter(
      game => game.division_id === w.ids.westsideCurrentMajors
    )
    expect(away.length).greaterThan(0)
    for (const game of away)
      expect(game).includes({
        cross_division_id: w.ids.eastsideCurrentMajors,
        away_team_id: team
      })

    // Publishing marks every division of both leagues to be sent.
    const changed = async (): Promise<string[]> =>
      (
        await db
          .selectFrom('division_schedule_sends')
          .select(['division_id', 'changed_at', 'sent_at'])
          .execute()
      )
        .filter(
          row =>
            row.changed_at != null &&
            (row.sent_at == null || row.sent_at < row.changed_at)
        )
        .map(row => row.division_id)
        .sort()
    const divisions = [
      w.ids.westsideCurrentMajors,
      w.ids.westsideCurrentMinors,
      w.ids.eastsideCurrentMajors,
      w.ids.eastsideCurrentMinors
    ]
    expect(await changed()).deep.equals([...divisions].sort())
    const sent = await sendSchedules(
      db,
      w.actor,
      w.ids.westsideLeague,
      divisions,
      w.clock,
      [w.ids.eastsideLeague]
    )
    expect(sent.teams).greaterThan(0)
    expect(await changed()).deep.equals([])
    const both = await told()
    expect(both).includes('Majors: 4 games, 0 practices')
    // One line, of its own division alone.
    expect(both.match(/Majors: /g)).length(1)
    expect(both).includes(w.ids.eastsideCurrentMajors)
    expect(both).not.includes(w.ids.westsideCurrentMajors)

    // Eastside's own send counts the same games.
    await sendSchedules(
      db,
      w.actor,
      w.ids.eastsideLeague,
      [w.ids.eastsideCurrentMajors],
      w.clock
    )
    expect(await told()).includes('Majors: 4 games, 0 practices')
  })

  it('leaves a held game at Westside out of Eastside’s summary until Westside is sent', async () => {
    const team = w.ids.eastsideTeamHawks
    const game = await db
      .selectFrom('games')
      .selectAll()
      .where('schedule_preview_id', '=', w.previewId)
      .where('division_id', '=', w.ids.westsideCurrentMajors)
      .where('away_team_id', '=', team)
      .orderBy('id')
      // The Auto-Scheduler names both sides of its games.
      .$narrowType<{ home_team_id: string }>()
      .executeTakeFirstOrThrow()
    // One more of the kind, which waits for a team's approval.
    const terms: GameRequestTerms = {
      kind: 'game',
      gameId: null,
      proposedGameId: 'gam_held_crossover',
      replacesGameId: null,
      expected: null,
      previous: null,
      consentTeamIds: [game.home_team_id, team],
      affectedTeamIds: [game.home_team_id, team].sort(),
      hostDivisionIds: [w.ids.westsideCurrentMajors],
      schedulePreviewId: w.previewId,
      crossDivisionId: w.ids.eastsideCurrentMajors,
      countsInBoth: true,
      game: {
        divisionId: w.ids.westsideCurrentMajors,
        homeTeamId: game.home_team_id,
        awayTeamId: team,
        startAt: game.start_at.toISOString(),
        endAt: game.end_at?.toISOString() ?? null,
        venue: game.venue,
        outsideTournament: null,
        timezone: 'UTC',
        status: 'scheduled'
      }
    }
    await db
      .insertInto('group_requests')
      .values({
        id: 'grq_held_crossover',
        kind: 'game',
        status: 'pending',
        held: true,
        sender_id: w.actor.userId,
        sender_scope_type: 'division',
        sender_scope_id: w.ids.westsideCurrentMajors,
        sent_at: w.clock.now(),
        expires_at: new Date(w.clock.now().getTime() + 7 * 86400000),
        terms: JSON.stringify(terms)
      })
      .execute()
    const eastside = async (): Promise<{ released: number }> =>
      await sendSchedules(
        db,
        w.actor,
        w.ids.eastsideLeague,
        [w.ids.eastsideCurrentMajors],
        w.clock
      )
    /** Whether Eastside's division has a change to send. */
    const toSend = async (): Promise<boolean> => {
      const row = await db
        .selectFrom('division_schedule_sends')
        .select(['changed_at', 'sent_at'])
        .where('division_id', '=', w.ids.eastsideCurrentMajors)
        .executeTakeFirstOrThrow()
      return (
        row.changed_at != null &&
        (row.sent_at == null || row.sent_at < row.changed_at)
      )
    }
    expect(await eastside()).includes({ released: 0 })
    expect(await told()).includes('Majors: 4 games, 0 practices')
    expect(await toSend()).equals(false)
    await sendSchedules(
      db,
      w.actor,
      w.ids.westsideLeague,
      [w.ids.westsideCurrentMajors],
      { now: () => new Date(w.clock.now().getTime() + 60_000) }
    )
    // Its teams were told a total without the game now let go.
    expect(await toSend()).equals(true)
    await eastside()
    expect(await told()).includes('Majors: 5 games (1 awaiting approval)')
  })
})
