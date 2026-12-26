import assert from 'node:assert/strict'
import { mock } from 'node:test'

import { expect } from 'chai'
import { afterEach, describe, it } from 'mocha'

import { withQueryReplies } from '../../test/queryReplies'
import * as access from '../access'
import * as locks from '../db/advisoryLocks'
import * as rights from '../groups/rights'
import * as information from '../notifications/requestInformation'
import * as approvals from '../schedule/gameApprovals'
import * as setup from '../scheduler/setup'
import * as sync from '../socket/syncRevision'
import * as notices from '../venues/venueNotices'
import * as previews from './previews'
import { markSchedulesChanged } from './scheduleChanges'
import { sendSchedules } from './send'

const actor = { userId: 'admin', isAdmin: false, scopes: [] }
const now = new Date('2027-03-01T16:00:00Z')
const clock = { now: () => now }
describe('sending schedule changes', () => {
  afterEach(() => {
    mock.restoreAll()
  })
  it('marks divisions with or without game settings and leaves the most recent send in place', async () => {
    await withQueryReplies(
      [
        [
          'insert into "division_schedule_sends"',
          [],
          q => {
            expect(q.parameters).to.have.deep.members([
              now,
              'playoffs',
              now,
              'regular',
              now
            ])
            expect(
              q.parameters.filter(value => typeof value === 'string')
            ).deep.equals(['playoffs', 'regular'])
            expect(q.sql).includes(
              'on conflict ("division_id") do update set "changed_at"'
            )
            expect(q.sql).not.includes('sent_at')
          }
        ]
      ],
      async db => {
        await markSchedulesChanged(db, [], now)
        await markSchedulesChanged(db, ['regular', 'playoffs', 'regular'], now)
      }
    )
  })
  it('releases each held request once, with a fresh expiry, and repeats the current team summaries on every send', async () => {
    mock.method(previews, 'lockLeaguesForWrite', async () => undefined)
    mock.method(setup, 'divisionRows', async () => [
      { id: 'regular', league_id: 'league' },
      { id: 'playoffs', league_id: 'league' }
    ])
    mock.method(approvals, 'senderName', async () => 'Spring')
    const note = mock.method(sync, 'noteScopeChange', () => undefined)
    const frozen = mock.method(information, 'frozenNamesOf', async () => ({}))
    mock.method(
      rights,
      'schedulingRecipients',
      async (_db: unknown, refs: Array<{ id: string }>) =>
        refs[0].id === 'no-staff' ? [] : ['staff-' + refs[0].id]
    )
    const messages: notices.Notice[][] = []
    mock.method(
      notices,
      'recordNotices',
      async (_db: unknown, sent: notices.Notice[]) => {
        messages.push(sent)
      }
    )
    let awaiting = true
    let stamped = 0
    await withQueryReplies(
      q => {
        if (q.sql.startsWith('update "group_requests"')) {
          expect(q.sql).includes('"held" =')
          expect(q.parameters).includes.members([
            'pending',
            'game',
            'division',
            'regular',
            'playoffs'
          ])
          expect(q.sql).includes('"sender_scope_id" in')
          expect(q.parameters).deep.includes(new Date(+now + 7 * 86400000))
          const rows = awaiting
            ? [
                {
                  id: 'request',
                  sender_id: 'original',
                  sender_scope_type: 'division',
                  sender_scope_id: 'regular',
                  terms: {
                    game: {
                      divisionId: 'regular',
                      homeTeamId: 'a',
                      awayTeamId: 'b'
                    }
                  }
                }
              ]
            : []
          awaiting = false
          return rows
        }
        if (q.sql.startsWith('insert into "notification_events"')) {
          expect(q.parameters).includes.members([
            'groupRequest',
            'request',
            'original'
          ])
          return []
        }
        if (q.sql.includes('calendar as')) {
          expect(q.sql).includes('from pending_schedule_summary_teams')
          expect(q.sql).includes("status <> 'cancelled'")
          expect(q.sql).includes("e.event_type = 'practice'")
          expect(q.sql).includes('from group_requests')
          // Another division's held proposals are not told of yet.
          expect(q.sql).includes("r.status = 'pending' and not r.held")
          // Shared practice slots come from the same query: the division's
          // practices joined to each other on field and start.
          expect(q.sql).includes('shared as')
          expect(q.sql).includes(
            'o.field_id = e.field_id and o.start_at = e.start_at'
          )
          expect(q.sql).includes('o.division_id = e.division_id')
          return [
            {
              team_id: 'a',
              team_name: 'Owls',
              division_id: 'regular',
              division_name: 'Spring',
              games: 3,
              awaiting: 1,
              practices: 2,
              first_day: '2027-03-07',
              last_day: '2027-05-14',
              shared_with: ['Hawks', 'Terns']
            },
            {
              team_id: 'a',
              team_name: 'Owls',
              division_id: 'playoffs',
              division_name: 'Playoffs',
              games: 1,
              awaiting: 0,
              practices: 1,
              first_day: '2027-05-15',
              last_day: '2027-05-15',
              shared_with: null
            },
            {
              team_id: 'b',
              team_name: 'Bears',
              division_id: 'regular',
              division_name: 'Spring',
              games: 0,
              awaiting: 0,
              practices: 0,
              first_day: null,
              last_day: null
            },
            {
              team_id: 'no-staff',
              team_name: 'New team',
              division_id: 'regular',
              division_name: 'Spring',
              games: 0,
              awaiting: 0,
              practices: 0,
              first_day: null,
              last_day: null
            }
          ]
        }
        if (q.sql.startsWith('delete from "pending_schedule_summary_teams"')) {
          expect(q.parameters).deep.equals(['playoffs', 'regular'])
          return []
        }
        if (q.sql.startsWith('insert into "division_schedule_sends"')) {
          expect(q.sql).includes('do update set "sent_at"')
          expect(q.sql).not.includes('changed_at')
          stamped++
          return []
        }
        throw new Error(q.sql)
      },
      async db => {
        expect(
          await sendSchedules(
            db,
            actor,
            'league',
            ['regular', 'playoffs'],
            clock
          )
        ).deep.equals({ teams: 2, released: 1 })
        expect(
          await sendSchedules(
            db,
            actor,
            'league',
            ['regular', 'playoffs'],
            clock
          )
        ).deep.equals({ teams: 2, released: 0 })
      }
    )
    expect(note.mock.calls.map(c => c.arguments[1])).deep.equals([
      { teamId: 'a' },
      { teamId: 'b' },
      { divisionId: 'regular', ofGames: true }
    ])
    expect(frozen.mock.callCount()).equals(1)
    expect(stamped).equals(2)
    expect(messages).length(2)
    expect(messages[0]).length(2)
    expect(messages[0]).deep.equals(messages[1])
    expect(messages[0][0]).deep.includes({
      type: 'schedulePublished',
      recipients: ['staff-a'],
      metadata: { teamId: 'a' }
    })
    // The team's divisions by name, in whatever order they are read.
    expect(messages[0][0].description).equals(
      'Playoffs: 1 game, 1 practice, May 15\nSpring: 3 games (1 awaiting approval), 2 practices (shared with Hawks, Terns), Mar 7 – May 14'
    )
    expect(messages[0][1]).deep.includes({
      description: 'Spring: 0 games, 0 practices',
      metadata: { teamId: 'b', divisionId: 'regular' }
    })
  })
  it('checks that every division belongs to the administered league before releasing anything', async () => {
    mock.method(previews, 'lockLeaguesForWrite', async () => undefined)
    mock.method(setup, 'divisionRows', async () => [
      { id: 'wrong', league_id: 'neighbour' }
    ])
    await withQueryReplies([], async db => {
      for (const divisions of [[], ['wrong'], ['missing', 'wrong']])
        await assert.rejects(
          sendSchedules(db, actor, 'league', divisions, clock),
          { code: 'badRequest', message: 'Choose divisions of this league' }
        )
    })
  })

  describe('of a run of several leagues', () => {
    /** Westside, Eastside and Northside, each with one division. */
    const LEAGUES: Record<string, string> = {
      'west majors': 'west',
      'east majors': 'east',
      'north majors': 'north'
    }
    /** What the person administers, and the locks and reads a send takes. */
    const setUp = (
      administered: string[]
    ): { locked: () => unknown[]; reads: () => number } => {
      const lock = mock.method(locks, 'lockKeys', async () => undefined)
      const read = mock.method(access, 'adminScopes', async () => ({
        isAdmin: false,
        leagueIds: new Set(administered),
        divisionIds: new Set<string>(),
        teamIds: new Set<string>()
      }))
      mock.method(setup, 'divisionRows', async (_db: unknown, ids: string[]) =>
        ids.map(id => ({ id, league_id: LEAGUES[id] ?? 'south' }))
      )
      return {
        locked: () => lock.mock.calls.map(call => call.arguments[1]),
        reads: () => read.mock.callCount()
      }
    }
    /** The divisions stamped as sent; every other statement answers nothing. */
    const stamps =
      (stamped: unknown[][]) =>
      (q: { sql: string; parameters: readonly unknown[] }): unknown[] => {
        if (q.sql.startsWith('insert into "division_schedule_sends"'))
          stamped.push(q.parameters.filter(value => typeof value === 'string'))
        if (q.sql.includes('from "leagues"')) return [{ name: 'Eastside' }]
        return []
      }

    it('sends every league’s divisions under one read of the person’s leagues and one set of locks', async () => {
      const { locked, reads } = setUp(['west', 'east', 'north'])
      const stamped: unknown[][] = []
      await withQueryReplies(stamps(stamped), async db => {
        await sendSchedules(
          db,
          actor,
          'west',
          ['west majors', 'east majors'],
          clock,
          ['east', 'north']
        )
      })
      // Northside is in the run, but none of its divisions are sent.
      expect(locked()).deep.equals([
        [
          'creation:parent-graph',
          'schedule-league:west',
          'schedule-league:east'
        ]
      ])
      expect(reads()).equals(1)
      expect(stamped).deep.equals([['east majors', 'west majors']])
    })

    it('has the visitors’ division sent again once a crossover held until now is let go, unless it is sent too', async () => {
      setUp(['west', 'east'])
      // Asked for Westside alone, when its division is the only one sent.
      mock.method(rights, 'requireGroupAdmin', async () => undefined)
      mock.method(sync, 'noteScopeChange', () => undefined)
      mock.method(approvals, 'senderName', async () => 'Westside')
      mock.method(information, 'frozenNamesOf', async () => ({}))
      const held = (id: string, crossDivisionId?: string): object => ({
        id,
        sender_id: 'original',
        sender_scope_type: 'division',
        sender_scope_id: 'west majors',
        terms: {
          game: {
            divisionId: 'west majors',
            homeTeamId: 'hawks',
            awayTeamId: id
          },
          crossDivisionId
        }
      })
      const send = async (ids: string[]): Promise<unknown[]> => {
        const changed: unknown[] = []
        await withQueryReplies(
          q => {
            if (q.sql.startsWith('update "group_requests"'))
              return [
                held('one', 'east majors'),
                held('two', 'east majors'),
                held('own')
              ]
            if (q.sql.includes('do update set "changed_at"'))
              changed.push(...q.parameters)
            return []
          },
          async db => {
            await sendSchedules(db, actor, 'west', ids, clock, ['east'])
          }
        )
        return changed
      }
      expect(await send(['west majors'])).deep.equals(['east majors', now, now])
      expect(await send(['west majors', 'east majors'])).deep.equals([])
    })

    it('refuses a division of a league outside the run, and a league the person does not administer', async () => {
      setUp(['west', 'east'])
      // Westside alone, once no other league's division is sent.
      mock.method(rights, 'requireGroupAdmin', async () => undefined)
      const stamped: unknown[][] = []
      await withQueryReplies(stamps(stamped), async db => {
        for (const outside of ['north majors', 'south majors'])
          await assert.rejects(
            sendSchedules(db, actor, 'west', ['west majors', outside], clock, [
              'east'
            ]),
            { code: 'badRequest', message: 'Choose divisions of this run.' }
          )
        mock.restoreAll()
        setUp(['west'])
        await assert.rejects(
          sendSchedules(
            db,
            actor,
            'west',
            ['west majors', 'east majors'],
            clock,
            ['east']
          ),
          { status: 403 }
        )
      })
      expect(stamped).deep.equals([])
    })
  })
})
