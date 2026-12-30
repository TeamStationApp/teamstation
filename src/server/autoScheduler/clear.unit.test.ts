import assert from 'node:assert/strict'
import { mock } from 'node:test'

import { expect } from 'chai'
import { afterEach, describe, it } from 'mocha'

import { asClearSelection } from '../../common/scheduleClearing'
import { withQueryReplies } from '../../test/queryReplies'
import * as access from '../access'
import * as rights from '../groups/rights'
import * as consent from '../schedule/divisionGameConsent'
import * as setup from '../scheduler/setup'
import * as sync from '../socket/syncRevision'
import * as warnings from '../venues/fieldWarnings'
import * as notices from '../venues/venueNotices'
import * as cancellation from './cancel'
import { clearSchedule } from './clear'
import * as previews from './previews'
import * as publication from './publish'

const actor = { userId: 'admin', scopes: [], isAdmin: false }
const clock = { now: () => new Date('2027-03-01T15:00:00Z') }
const choice = {
  divisionIds: ['regular', 'playoffs', 'untouched'],
  from: '2027-03-01',
  until: '2027-04-30',
  games: true,
  practices: true
}
const expected = { games: { cleared: 1, kept: 4 }, practices: { deleted: 3 } }
describe('clearing a league schedule', () => {
  afterEach(() => {
    mock.restoreAll()
  })
  it('keeps started and played games, releases umpires, resolves proposals and deletes only practices of the selected divisions and teams', async () => {
    mock.method(previews, 'lockLeaguesForWrite', async () => undefined)
    mock.method(setup, 'divisionRows', async () =>
      choice.divisionIds.map(id => ({ id, league_id: 'league' }))
    )
    mock.method(
      rights,
      'canScheduleFor',
      async (_db: unknown, _actor: unknown, team: { id: string }) =>
        team.id === 'away'
    )
    mock.method(consent, 'divisionGameConsent', async () => false)
    const cancel = mock.method(
      cancellation,
      'cancelAsRescheduled',
      async (
        _db: unknown,
        _ids: string[],
        _clock: unknown,
        _actor: string,
        tallies: cancellation.Tallies
      ) => {
        for (const id of ['visitor', 'away'])
          cancellation.tally(tallies, id, 'regular').removed++
        return ['open']
      }
    )
    const resolve = mock.method(
      publication,
      'resolveListed',
      async () => undefined
    )
    const refresh = mock.method(
      warnings,
      'refreshFieldWarnings',
      async () => undefined
    )
    const note = mock.method(sync, 'noteScopeChange', () => undefined)
    const notice = mock.method(notices, 'recordNotices', async () => undefined)
    let proposedMove = 'sent'
    const queries: string[] = []
    const summaryTeams: Array<readonly unknown[]> = []
    const settled: unknown[] = []
    await withQueryReplies(
      q => {
        if (
          q.sql.startsWith(
            'select distinct "division_id" from "division_teams"'
          )
        ) {
          expect(q.parameters).deep.includes(['away'])
          return [{ division_id: 'playoffs' }]
        }
        if (q.sql.startsWith('insert into "division_schedule_sends"')) {
          expect(q.parameters).to.have.deep.members([
            clock.now(),
            'playoffs',
            clock.now(),
            'regular',
            clock.now()
          ])
          expect(q.sql).includes('do update set "changed_at"')
          queries.push(q.sql)
          return []
        }
        queries.push(q.sql)
        if (q.sql.startsWith('select') && q.sql.includes('from "games"')) {
          expect(q.sql).includes('games.start_at at time zone')
          expect(q.parameters).includes.members([
            'regular',
            'playoffs',
            choice.from,
            choice.until
          ])
          return [
            {
              id: 'independent',
              division_id: 'regular',
              home_team_id: 'visitor-one',
              away_team_id: 'visitor-two',
              status: 'scheduled',
              start_at: new Date('2027-03-01T16:00:00Z')
            },
            {
              id: 'open',
              division_id: 'regular',
              home_team_id: 'visitor',
              away_team_id: 'away',
              status: 'scheduled',
              start_at: new Date('2027-03-01T16:00:00Z')
            },
            {
              id: 'already-started',
              status: 'scheduled',
              start_at: clock.now()
            },
            {
              id: 'live',
              status: 'inProgress',
              start_at: new Date('2027-03-01T12:00:00Z')
            },
            {
              id: 'played',
              division_id: 'untouched',
              status: 'final',
              start_at: new Date('2027-03-01T08:00:00Z')
            }
          ]
        }
        if (
          q.sql.startsWith('select') &&
          q.sql.includes('from "group_requests"')
        ) {
          expect(q.sql).includes("terms->'game'->>'divisionId'")
          expect(q.sql).includes("terms->'game'->>'startAt'")
          expect(q.parameters).includes.members([
            'pending',
            'game',
            'regular',
            'playoffs'
          ])
          // Held proposals count whatever their stored expiry; sent ones only until it passes.
          expect(q.sql).match(/\("held" = \$\d+ or "expires_at" > \$\d+\)/)
          expect(q.parameters).deep.includes(clock.now())
          return [
            {
              id: 'held',
              sender_id: actor.userId,
              kind: 'game',
              held: true,
              terms: {
                game: {
                  divisionId: 'regular',
                  homeTeamId: 'hidden-home',
                  awayTeamId: 'hidden-away',
                  status: 'scheduled'
                }
              },
              proposal_division_id: 'regular'
            },
            {
              id: proposedMove,
              sender_scope_type: 'team',
              sender_scope_id: 'visitor-one',
              kind: 'game',
              held: false,
              proposal_division_id: 'regular',
              terms: {
                game: {
                  divisionId: 'regular',
                  status: 'scheduled',
                  homeTeamId: 'a',
                  awayTeamId: 'b',
                  fieldId: 'proposed'
                },
                previous: { fieldId: 'original-field' },
                gameId: 'moving-game',
                affectedTeamIds: ['a', 'b', 'original'],
                hostDivisionIds: ['regular', 'previous']
              }
            },
            {
              id: 'protected',
              game_id: 'independent',
              kind: 'game',
              sender_scope_type: 'team',
              sender_scope_id: 'visitor-one'
            }
          ]
        }
        if (q.sql.includes('from "group_request_sides"')) {
          expect(q.sql).includes('"approved_by" is not null')
          expect(q.parameters).includes('team')
          expect(q.parameters).deep.includes([
            'held',
            proposedMove,
            'protected'
          ])
          return [
            { request_id: proposedMove, scope_id: 'away' },
            { request_id: 'protected', scope_id: 'visitor-one' }
          ]
        }
        if (
          q.sql.startsWith('select') &&
          q.sql.includes('from "team_events"')
        ) {
          expect(q.sql).includes('"division_id" is null')
          expect(q.sql).includes('from "division_teams"')
          expect(q.sql).includes('"active" =')
          expect(q.sql).includes('start_at at time zone timezone')
          expect(q.parameters).includes.members([
            'practice',
            choice.from,
            choice.until,
            'regular',
            'playoffs'
          ])
          return [
            {
              id: 'scheduler',
              team_id: 'home',
              field_id: 'field',
              division_id: 'regular'
            },
            {
              id: 'scheduler-next-week',
              team_id: 'home',
              field_id: 'field',
              division_id: 'regular'
            },
            {
              id: 'manual',
              team_id: 'away',
              field_id: null,
              division_id: null
            },
            {
              id: 'visitor-event',
              team_id: 'visitor',
              field_id: null,
              division_id: null
            }
          ]
        }
        if (
          q.sql.startsWith('select') &&
          q.sql.includes('from "schedule_preview_games"')
        ) {
          expect(q.parameters).deep.includes(['open'])
          expect(q.parameters).deep.includes(['held', 'sent'])
          return [
            { preview_id: 'p', game_key: 'home:open' },
            { preview_id: 'q', game_key: 'away:held' }
          ]
        }
        if (q.sql.startsWith('insert into "pending_schedule_summary_teams"')) {
          summaryTeams.push(q.parameters)
          expect(q.sql).includes(
            'on conflict ("division_id", "team_id") do nothing'
          )
        } else if (q.sql.startsWith('delete from "umpire_assignments"'))
          expect(q.parameters).deep.includes(['open'])
        else if (q.sql.startsWith('update "group_requests"')) {
          expect(q.parameters).includes.members([
            'superseded',
            'admin',
            'pending'
          ])
          expect(q.parameters).deep.includes(['held', 'sent'])
        } else if (q.sql.startsWith('\n    with freed as ('))
          settled.push(q.parameters[0])
        else if (q.sql.startsWith('delete from "team_events"'))
          expect(q.parameters).deep.includes([
            'scheduler',
            'scheduler-next-week',
            'manual'
          ])
        else throw new Error('Unexpected SQL ' + q.sql)
        return []
      },
      async db => {
        const review = await clearSchedule(
          db,
          actor,
          'league',
          choice,
          undefined,
          clock
        )
        expect(review).deep.includes({ ...expected, pendingRequests: 2 })
        proposedMove = 'replacement-move'
        await assert.rejects(
          clearSchedule(db, actor, 'league', choice, review.reviewToken, clock),
          { code: 'conflict' }
        )
        proposedMove = 'sent'
        expect(queries.every(q => q.startsWith('select'))).equals(true)
        for (const method of [cancel, resolve, refresh, note, notice])
          expect(method.mock.callCount()).equals(0)
        expect(
          await clearSchedule(
            db,
            actor,
            'league',
            choice,
            review.reviewToken,
            clock
          )
        ).deep.equals(review)
        expect(cancel.mock.calls[0].arguments.slice(1, 4)).deep.equals([
          ['open'],
          clock,
          'admin'
        ])
        expect(cancel.mock.calls[0].arguments.at(-1)).equals('cleared')
        expect(resolve.mock.calls[0].arguments.slice(1)).deep.equals([
          [
            { previewId: 'p', gameKey: 'home:open' },
            { previewId: 'q', gameKey: 'away:held' }
          ],
          clock
        ])
        expect(refresh.mock.calls[0].arguments.slice(1)).deep.equals([
          ['proposed', 'original-field', 'field'],
          clock,
          ['moving-game'],
          'ignore'
        ])
        expect(note.mock.calls.map(c => c.arguments[1])).deep.equals([
          { teamId: 'a' },
          { teamId: 'b' },
          { teamId: 'original' },
          { divisionId: 'regular', ofGames: true },
          { divisionId: 'previous', ofGames: true },
          { teamId: 'home' },
          { teamId: 'away' }
        ])
        expect(
          queries.filter(sql =>
            sql.startsWith('insert into "division_schedule_sends"')
          )
        ).length(1)
        expect(summaryTeams).deep.equals([
          [
            'regular',
            'visitor',
            'regular',
            'away',
            'regular',
            'a',
            'regular',
            'b'
          ],
          ['regular', 'home']
        ])
        // What the proposals named, once they are closed.
        expect(settled).deep.equals([['hidden-home', 'hidden-away', 'a', 'b']])
        expect(notice.mock.callCount()).equals(0)
      }
    )
  })
  it('validates dates, choices and league membership, and leaves the unchecked kind alone', async () => {
    expect(
      asClearSelection({ ...choice, divisionIds: ['regular', 'regular'] })
    ).deep.equals({ ...choice, divisionIds: ['regular'] })
    for (const bad of [
      null,
      {},
      { ...choice, from: '2027-03-32' },
      { ...choice, until: '2027-02-28' },
      { ...choice, divisionIds: Array(401).fill('a') },
      { ...choice, games: false, practices: false },
      { ...choice, practices: 'yes' }
    ])
      expect(() => asClearSelection(bad)).throws()
    mock.method(previews, 'lockLeaguesForWrite', async () => undefined)
    let league = 'other'
    mock.method(setup, 'divisionRows', async () =>
      choice.divisionIds.map(id => ({ id, league_id: league }))
    )
    const kinds: string[] = []
    await withQueryReplies(
      q => {
        kinds.push(q.sql)
        return []
      },
      async db => {
        await assert.rejects(
          clearSchedule(db, actor, 'league', choice, undefined, clock),
          { code: 'badRequest' }
        )
        expect(kinds).length(0)
        league = 'league'
        for (const games of [false, true]) {
          kinds.length = 0
          const counts = await clearSchedule(
            db,
            actor,
            'league',
            { ...choice, games, practices: !games },
            undefined,
            clock
          )
          expect(counts).deep.includes({
            games: { cleared: 0, kept: 0 },
            practices: { deleted: 0 }
          })
          expect(kinds.some(q => q.includes('from "games"'))).equals(games)
          expect(kinds.some(q => q.includes('from "team_events"'))).equals(
            !games
          )
          expect(
            kinds.some(q => q.startsWith('update') || q.startsWith('delete'))
          ).equals(false)
        }
      }
    )
  })

  describe('of a run’s crossovers', () => {
    const start = new Date('2027-03-06T16:00:00Z')
    const crossover = {
      status: 'scheduled',
      start_at: start,
      other_league_id: 'west',
      other_league_name: 'Westside'
    }
    /** Eastside's games: one of its own, and two with Westside. */
    const GAMES = [
      {
        ...crossover,
        id: 'own',
        division_id: 'east majors',
        cross_division_id: null,
        home_team_id: 'rays',
        away_team_id: 'gulls',
        other_league_id: null,
        other_league_name: null
      },
      {
        ...crossover,
        id: 'at home',
        division_id: 'east majors',
        cross_division_id: 'west majors',
        home_team_id: 'rays',
        away_team_id: 'hawks'
      },
      {
        ...crossover,
        id: 'away',
        division_id: 'west majors',
        cross_division_id: 'east majors',
        home_team_id: 'hawks',
        away_team_id: 'rays'
      }
    ]
    const east = {
      divisionIds: ['east majors'],
      from: '2027-03-01',
      until: '2027-04-30',
      games: true,
      practices: false
    }
    /** A crossover filed in Westside Majors, sent and waiting for approval. */
    const waiting = {
      id: 'waiting',
      sender_id: 'someone',
      sender_scope_type: 'division',
      sender_scope_id: 'west majors',
      kind: 'game',
      held: false,
      game_id: null,
      proposal_division_id: 'west majors',
      terms: {
        game: {
          divisionId: 'west majors',
          homeTeamId: 'hawks',
          awayTeamId: 'gulls',
          status: 'scheduled'
        },
        crossDivisionId: 'east majors'
      }
    }
    /** Clears Eastside's games as an administrator of these leagues. */
    const clearing = async (
      administered: string[],
      isAdmin = false,
      proposals: object[] = [],
      games: object[] = GAMES,
      /** The teams that accepted a waiting crossover, by its id. */
      accepted: Record<string, string[]> = {}
    ): Promise<{
      review: Awaited<ReturnType<typeof clearSchedule>>
      cancelled: unknown
      superseded: unknown[]
      changed: unknown[]
      reads: number
      gameReads: number
      /** The requests whose approvals were read, for each read of them. */
      asked: unknown[]
    }> => {
      mock.restoreAll()
      mock.method(previews, 'lockLeaguesForWrite', async () => undefined)
      mock.method(setup, 'divisionRows', async () => [
        { id: 'east majors', league_id: 'east' }
      ])
      mock.method(warnings, 'refreshFieldWarnings', async () => undefined)
      mock.method(notices, 'recordNotices', async () => undefined)
      mock.method(publication, 'resolveListed', async () => undefined)
      mock.method(consent, 'divisionGameConsent', async () => true)
      mock.method(
        rights,
        'canScheduleFor',
        async (_db: unknown, _actor: unknown, ref: { id: string }) =>
          isAdmin || administered.includes(ref.id.split(' ')[0])
      )
      const superseded: unknown[] = []
      const read = mock.method(access, 'adminScopes', async () => ({
        isAdmin,
        leagueIds: new Set(administered),
        divisionIds: new Set<string>(),
        teamIds: new Set<string>()
      }))
      const cancel = mock.method(
        cancellation,
        'cancelAsRescheduled',
        async (_db: unknown, ids: string[]) => ids
      )
      const changed: unknown[] = []
      let gameReads = 0
      const asked: unknown[] = []
      let answer: Awaited<ReturnType<typeof clearSchedule>> | undefined
      let reads = 0
      await withQueryReplies(
        q => {
          if (q.sql.startsWith('select') && q.sql.includes('from "games"')) {
            gameReads++
            // A crossover is chosen by either of its divisions, and the
            // other one's league comes with it.
            expect(q.sql).includes(
              '("games"."division_id" in ($2) or "games"."cross_division_id" in ($3))'
            )
            expect(q.sql).includes('"other_league"."name"')
            return games
          }
          if (
            q.sql.startsWith('select') &&
            q.sql.includes('from "group_requests"')
          ) {
            // By either of its divisions, as a game is.
            expect(q.sql).includes("terms->>'crossDivisionId' in (")
            return proposals
          }
          if (q.sql.startsWith('select') && q.sql.includes('from "divisions"'))
            return [{ id: 'west majors', league_id: 'west', name: 'Westside' }]
          if (q.sql.includes('from "group_request_sides"')) {
            const ids = q.parameters[0] as string[]
            asked.push(ids)
            return ids.flatMap(id =>
              (accepted[id] ?? []).map(team => ({
                request_id: id,
                scope_id: team
              }))
            )
          }
          if (q.sql.startsWith('update "group_requests"'))
            superseded.push(...q.parameters.filter(Array.isArray).flat())
          if (q.sql.startsWith('insert into "division_schedule_sends"'))
            changed.push(
              ...q.parameters.filter(value => typeof value === 'string')
            )
          return []
        },
        async db => {
          const review = await clearSchedule(
            db,
            actor,
            'east',
            east,
            undefined,
            clock
          )
          expect(cancel.mock.callCount()).equals(0)
          reads = read.mock.callCount()
          answer = await clearSchedule(
            db,
            actor,
            'east',
            east,
            review.reviewToken,
            clock
          )
          expect(answer).deep.equals(review)
        }
      )
      return {
        review: answer!,
        cancelled: cancel.mock.calls[0]?.arguments[1],
        superseded,
        changed,
        reads,
        gameReads: gameReads / 2,
        asked: asked.slice(asked.length / 2)
      }
    }

    it('leaves and counts those with a league the person does not administer', async () => {
      const { review, cancelled, changed, reads, gameReads } = await clearing([
        'east'
      ])
      expect(review.games).deep.equals({ cleared: 1, kept: 0 })
      expect(review.interleagueLeft).deep.equals({
        games: 2,
        leagueNames: ['Westside']
      })
      expect(cancelled).deep.equals(['own'])
      expect(changed).deep.equals(['east majors'])
      // One read of the games and one of the person's leagues, however many
      // crossovers there are.
      expect([reads, gameReads]).deep.equals([1, 1])
    })

    it('clears them for an administrator of both, the away side’s included, and marks both divisions changed', async () => {
      const both = await clearing(['east', 'west'])
      expect(both.review.games).deep.equals({ cleared: 3, kept: 0 })
      expect(both.review.interleagueLeft).deep.equals({
        games: 0,
        leagueNames: []
      })
      expect(both.cancelled).deep.equals(['own', 'at home', 'away'])
      expect([...both.changed]).to.have.members(['east majors', 'west majors'])
      // The two reviews differ, so neither confirms the other.
      expect(both.review.reviewToken).not.equals(
        (await clearing(['east'])).review.reviewToken
      )
      const site = await clearing([], true)
      expect(site.review.games.cleared).equals(3)
    })

    it('clears one still waiting that another division filed, and marks both divisions changed', async () => {
      const both = await clearing(['east', 'west'], false, [waiting], [])
      expect(both.review.pendingRequests).equals(1)
      expect(both.review.interleagueLeft.games).equals(0)
      expect(both.superseded).deep.equals(['waiting'])
      expect([...both.changed]).to.have.members(['east majors', 'west majors'])
      // One it filed itself marks the visitors' division as well.
      const own = {
        ...waiting,
        proposal_division_id: 'east majors',
        sender_scope_id: 'east majors',
        terms: {
          game: { ...waiting.terms.game, divisionId: 'east majors' },
          crossDivisionId: 'west majors'
        }
      }
      const filed = await clearing(['east'], false, [own], [])
      // Its sender is theirs: nobody asks who accepted it.
      expect(filed.asked).deep.equals([])
      expect(filed.superseded).deep.equals(['waiting'])
      expect([...filed.changed]).to.have.members(['east majors', 'west majors'])
    })

    it('leaves and counts one still waiting that a league the person does not administer filed', async () => {
      const { review, superseded, changed, reads } = await clearing(
        ['east'],
        false,
        [waiting],
        []
      )
      expect(review.pendingRequests).equals(0)
      expect(review.games).deep.equals({ cleared: 0, kept: 0 })
      expect(review.interleagueLeft).deep.equals({
        games: 1,
        leagueNames: ['Westside']
      })
      expect(superseded).deep.equals([])
      expect(changed).deep.equals([])
      expect(reads).equals(1)
      // A change waiting on a game that is left is counted with the game.
      const change = { ...waiting, id: 'change', game_id: 'away' }
      const withGame = await clearing(['east'], false, [change])
      expect(withGame.review.pendingRequests).equals(0)
      expect(withGame.review.interleagueLeft.games).equals(2)
      expect(withGame.review.games.kept).equals(0)
    })

    it('withdraws one that such a league filed once the person sent it or their team accepted it, and leaves the rest', async () => {
      const sent = { ...waiting, id: 'sent', sender_id: actor.userId }
      const agreed = { ...waiting, id: 'agreed' }
      const theirs = { ...waiting, id: 'theirs' }
      const { review, superseded, changed, asked } = await clearing(
        ['east'],
        false,
        [sent, agreed, theirs],
        [],
        { agreed: ['west hawks', 'east gulls'], theirs: ['west hawks'] }
      )
      // Who accepted them is read once, however many wait.
      expect(asked).deep.equals([['sent', 'agreed', 'theirs']])
      expect(review.pendingRequests).equals(2)
      expect(superseded).deep.equals(['sent', 'agreed'])
      expect(review.interleagueLeft).deep.equals({
        games: 1,
        leagueNames: ['Westside']
      })
      expect([...changed]).to.have.members(['east majors', 'west majors'])
    })

    it('leaves and counts one the other league sent into a chosen division', async () => {
      const visiting = {
        ...waiting,
        proposal_division_id: 'east majors',
        proposal_cross_division_id: 'west majors'
      }
      const { review, superseded } = await clearing(
        ['east'],
        false,
        [visiting],
        []
      )
      expect(review.pendingRequests).equals(0)
      expect(review.interleagueLeft.games).equals(1)
      expect(superseded).deep.equals([])
    })
  })
})
