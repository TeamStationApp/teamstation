import { mock } from 'node:test'

import { expect } from 'chai'
import { afterEach, describe, it } from 'mocha'

import { input } from '../../common/autoScheduler/fixtures.test'
import type { SchedulePreview } from '../../common/schedulePreviews'
import { withQueryReplies } from '../../test/queryReplies'
import { accountReadOnce, readOnce, withRolesRead } from '../db/readOnce'
import * as approvals from '../schedule/gameApprovals'
import * as notices from '../venues/venueNotices'
import * as cancel from './cancel'
import type { PreviewRow } from './previews'
import * as previews from './previews'
import * as propose from './propose'
import { publishPreview } from './publish'
import * as reschedule from './reschedule'
import * as changes from './scheduleChanges'
import * as snapshot from './snapshot'

const actor = { userId: 'admin', scopes: [], isAdmin: true }
const clock = { now: () => new Date('2027-01-01') }
const row: PreviewRow = {
  id: 'preview',
  league_id: 'league',
  mode: 'full',
  created_by: actor.userId,
  created_at: clock.now(),
  input: {
    engine: input(),
    existing: 'workAround',
    teamIds: null,
    knownGameIds: [],
    replaceGameIds: [],
    reschedules: [],
    teams: [],
    divisions: [
      { id: 'practice-division', name: 'Practice division', timezone: 'UTC' }
    ],
    fields: [],
    preparation: {}
  },
  run_league_ids: null,
  options: [{ games: [], fairness: [], reasons: [], unmet: [], score: [] }],
  blocking: null,
  edits: { option: 0, rejectedGameKeys: [], addedGames: [] },
  status: 'open',
  published_option: null,
  published_at: null,
  removed_games: null,
  result_hash: null,
  proven_optimal: true,
  practices: null,
  removed_practices: null
}

describe('a publication’s rights', () => {
  afterEach(() => {
    mock.restoreAll()
  })

  it('reuses authorization during publishing, marks the division changed and defers notices until send', async () => {
    mock.method(previews, 'previewFor', async () => row)
    mock.method(previews, 'lockLeaguesForWrite', async () => undefined)
    mock.method(previews, 'currentHoldings', async () => ({
      holdings: [],
      headCoaches: {}
    }))
    mock.method(
      previews,
      'previewView',
      async () =>
        ({
          published: []
        }) as unknown as SchedulePreview
    )
    mock.method(snapshot, 'runGames', async () => [])
    mock.method(snapshot, 'pendingSchedulerProposals', async () => [])
    mock.method(cancel, 'cancelAsRescheduled', async () => [])
    mock.method(reschedule, 'gamesToReschedule', async () => [])
    const reads: string[] = []
    const twice = async (db: unknown, step: string): Promise<void> => {
      for (let i = 0; i < 2; i++)
        await accountReadOnce(
          db as Parameters<typeof accountReadOnce>[0],
          'coach',
          async () => {
            reads.push(step)
            return step
          }
        )
    }
    const proposed = mock.method(
      propose,
      'proposePlanned',
      async (
        db: unknown,
        _actor: unknown,
        _id: unknown,
        _snap: unknown,
        _games: unknown,
        _clock: unknown,
        tallies: cancel.Tallies
      ) => {
        cancel.tally(tallies, 'home', 'practice-division').scheduled++
        await twice(db, 'propose')
      }
    )
    const changed = mock.method(
      changes,
      'markSchedulesChanged',
      async () => undefined
    )
    const noticed = mock.method(notices, 'recordNotices', async () => undefined)
    await withQueryReplies(
      query => (query.sql.includes('from "schedule_previews"') ? [row] : []),
      async db => {
        const published = await publishPreview(db, actor, row.id, 0, clock)
        expect(published).deep.equals({
          preview: { published: [] },
          scheduled: 0,
          awaiting: 0,
          removed: 0
        })
      }
    )
    expect(proposed.mock.callCount()).equals(1)
    expect(noticed.mock.callCount()).equals(0)
    expect(changed.mock.calls[0]?.arguments.slice(1)).deep.equals([
      ['practice-division'],
      clock.now()
    ])
    // Once for the publication, not once per check: neither changes roles.
    expect(reads).deep.equals(['propose'])
  })

  it('marks the rejected game’s division and records no schedule notification', async () => {
    const gameRow = {
      preview_id: 'preview',
      game_key: 'game-key',
      game_id: 'g',
      request_id: null,
      division_id: 'first',
      home_team_id: 'home',
      away_team_id: 'away',
      resolved_at: null,
      rejected_at: null
    }
    const waitingRow = {
      ...gameRow,
      game_key: 'waiting-key',
      game_id: null,
      request_id: 'waiting'
    }
    const waiting = {
      id: 'waiting',
      status: 'pending',
      held: true,
      expires_at: new Date('9999-12-31')
    }
    const withdraw = mock.method(
      approvals,
      'withdrawGameRequest',
      async () => waiting
    )
    const cancelled = mock.method(cancel, 'cancelAsRescheduled', async () => [
      'g'
    ])
    const notified = mock.method(
      notices,
      'recordNotices',
      async () => undefined
    )
    await withQueryReplies(
      [
        ['from "schedule_preview_games"', [gameRow, waitingRow]],
        ['from "group_requests"', [waiting]],
        [
          'from "games"',
          [{ id: 'g', status: 'scheduled', cancellation_reason: null }]
        ],
        ['update "schedule_preview_games"', [gameRow, waitingRow]],
        ['from "group_requests"', [waiting]],
        [
          'insert into "division_schedule_sends"',
          [],
          q => {
            expect(q.parameters).to.have.deep.members([
              'first',
              clock.now(),
              clock.now()
            ])
            expect(q.sql).includes('do update set "changed_at"')
          }
        ]
      ],
      async db => {
        await reschedule.rejectPublished(
          db,
          actor,
          { id: 'preview', league_id: 'league' },
          ['game-key', 'waiting-key'],
          clock
        )
      }
    )
    expect(withdraw.mock.calls[0]?.arguments.slice(1)).deep.equals([
      actor,
      'waiting',
      clock,
      { rejectingPreviewGame: true }
    ])
    expect(cancelled.mock.calls[0]?.arguments[1]).deep.equals(['g'])
    expect(notified.mock.callCount()).equals(0)
  })
  it('resolves the listed games a full build placed again, one statement for each preview', async () => {
    const listed = [
      { previewId: 'p1', gameKey: 'k1' },
      { previewId: 'p1', gameKey: 'k2' },
      { previewId: 'p2', gameKey: 'k3' }
    ]
    const built: PreviewRow = {
      ...row,
      input: {
        ...(row.input as object),
        divisions: [{ id: 'division', name: 'Spring', timezone: 'UTC' }],
        reschedules: listed
      }
    }
    mock.method(previews, 'previewFor', async () => built)
    mock.method(previews, 'lockLeaguesForWrite', async () => undefined)
    mock.method(previews, 'currentHoldings', async () => ({
      holdings: [],
      headCoaches: {}
    }))
    mock.method(
      previews,
      'previewView',
      async () => ({ published: [] }) as unknown as SchedulePreview
    )
    mock.method(snapshot, 'runGames', async () => [])
    mock.method(snapshot, 'pendingSchedulerProposals', async () => [])
    mock.method(cancel, 'cancelAsRescheduled', async () => [])
    mock.method(changes, 'markSchedulesChanged', async () => undefined)
    mock.method(propose, 'proposePlanned', async () => undefined)
    mock.method(reschedule, 'gamesToReschedule', async () => [
      ...listed.map(ref => ({ ...ref, divisionId: 'division' })),
      // Listed since the build, so it stays listed.
      { previewId: 'p2', gameKey: 'k4', divisionId: 'division' }
    ])
    const resolved: unknown[][] = []
    await withQueryReplies(
      query => {
        if (query.sql.startsWith('update "schedule_preview_games"'))
          resolved.push(query.parameters.slice(1))
        return query.sql.includes('from "schedule_previews"') ? [built] : []
      },
      async db => {
        await publishPreview(db, actor, row.id, 0, clock)
      }
    )
    expect(resolved).deep.equals([
      ['p1', 'k1', 'k2'],
      ['p2', 'k3']
    ])
  })

  it('refuses a build whose games to replace were played, started, moved to another division or gone', async () => {
    const replaceGameIds = ['still', 'played', 'begun', 'moved', 'gone']
    const built: PreviewRow = {
      ...row,
      input: {
        ...(row.input as object),
        divisions: ['west', 'east'].map(id => ({
          id,
          name: `Demo ${id}`,
          timezone: 'UTC'
        })),
        replaceGameIds
      }
    }
    mock.method(previews, 'previewFor', async () => built)
    mock.method(previews, 'lockLeaguesForWrite', async () => undefined)
    mock.method(previews, 'currentHoldings', async () => ({
      holdings: [],
      headCoaches: {}
    }))
    mock.method(snapshot, 'runGames', async () => [])
    mock.method(snapshot, 'pendingSchedulerProposals', async () => [])
    mock.method(reschedule, 'gamesToReschedule', async () => [])
    const later = new Date('2027-04-01')
    const standing = {
      id: 'still',
      status: 'scheduled',
      start_at: later,
      // Either division of the run: its games count in both.
      division_id: 'east'
    }
    await withQueryReplies(
      query => {
        if (query.sql.includes('from "schedule_previews"')) return [built]
        if (!query.sql.includes('from "games"')) return []
        expect(query.sql).includes(
          'select "id", "status", "start_at", "division_id" from "games"'
        )
        expect(query.parameters).deep.equals(replaceGameIds)
        return [
          standing,
          { ...standing, id: 'played', status: 'final' },
          { ...standing, id: 'begun', start_at: new Date('2026-12-31') },
          { ...standing, id: 'moved', division_id: 'north' }
        ]
      },
      async db => {
        const refused = await publishPreview(db, actor, row.id, 0, clock).then(
          () => undefined,
          (error: unknown) => error
        )
        const text = JSON.stringify([(refused as Error).message, refused])
        for (const id of replaceGameIds)
          expect(text.includes(`"${id}"`), id).equals(id !== 'still')
        expect(text).includes(
          'A game this preview replaces was played, canceled or moved since it was built.'
        )
      }
    )
  })

  it('reads each fact once per key inside withRolesRead, and every time outside it', async () => {
    const reads: string[] = []
    const fact = async (db: unknown, key: string): Promise<string> =>
      await readOnce(db as Parameters<typeof readOnce>[0], key, async () => {
        reads.push(key)
        return `${key} read`
      })
    const transaction: object = {}
    const db = transaction as Parameters<typeof withRolesRead>[0]
    expect(await fact(db, 'teams:a:name')).equals('teams:a:name read')
    expect(await fact(db, 'teams:a:name')).equals('teams:a:name read')
    expect(reads).deep.equals(['teams:a:name', 'teams:a:name'])
    reads.length = 0
    await withRolesRead(db, async () => {
      expect(await fact(db, 'teams:a:name')).equals('teams:a:name read')
      expect(await fact(db, 'teams:a:name')).equals('teams:a:name read')
      expect(await fact(db, 'divisions:s:name')).equals('divisions:s:name read')
      // Another transaction reads for itself.
      await fact({}, 'teams:a:name')
    })
    expect(reads).deep.equals([
      'teams:a:name',
      'divisions:s:name',
      'teams:a:name'
    ])
    reads.length = 0
    // Nothing is kept once the work ends.
    await fact(db, 'teams:a:name')
    expect(reads).deep.equals(['teams:a:name'])
  })

  it('keeps what an outer withRolesRead read through an inner one, and after it', async () => {
    const reads: string[] = []
    const transaction: object = {}
    const db = transaction as Parameters<typeof withRolesRead>[0]
    const fact = async (key: string): Promise<string> =>
      await readOnce(db, key, async () => {
        reads.push(key)
        return key
      })
    await withRolesRead(db, async () => {
      await fact('teams:a:facts')
      expect(
        await withRolesRead(db, async () => {
          await fact('teams:a:facts')
          await fact('teams:b:facts')
          return 'inner'
        })
      ).equals('inner')
      await fact('teams:b:facts')
    })
    expect(reads).deep.equals(['teams:a:facts', 'teams:b:facts'])
  })
})
