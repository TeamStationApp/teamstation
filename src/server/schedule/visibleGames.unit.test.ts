import { mock } from 'node:test'

import { expect } from 'chai'
import { afterEach, describe, it } from 'mocha'

import { withQueryReplies } from '../../test/queryReplies'
import * as access from '../access'
import * as people from '../admin/people'
import { accessibleVideoGames } from '../events/videoCollections'
import { publicGames } from '../groups/publicSummary'
import { homeLists } from '../home/homeLists'
import type { MediaContext } from '../media/mediaContext'
import { scheduleOf } from '../routes/divisions'
import { offlineScoringManifest } from '../scoring/offlineManifest'

describe('schedule readers hide games removed by the scheduler', () => {
  afterEach(() => {
    mock.restoreAll()
  })
  it('counts only games visible on a member’s Home division card', async () => {
    mock.method(people, 'onePerson', async () => ({ userIds: ['member'] }))
    mock.method(access, 'guardedRows', async () => [])
    mock.method(access, 'visibleScopes', async () => ({
      teamIds: new Set(),
      divisionIds: new Set(['division']),
      gameIds: new Set()
    }))
    await withQueryReplies(
      q => {
        if (q.sql.includes('from "users"'))
          return [{ disabled_at: null, merged_into: null }]
        if (
          q.sql.startsWith(
            'select "divisions"."id", "divisions"."league_id", "divisions"."name"'
          ) &&
          q.sql.includes('from "divisions"')
        )
          return [
            {
              id: 'division',
              league_id: null,
              name: 'Spring',
              year: 2027,
              logo_path: null,
              endsOn: null,
              seasonId: null,
              seasonName: null
            }
          ]
        if (
          q.sql.includes('left join "videos"') &&
          q.sql.includes('from "games"')
        ) {
          expect(q.sql).includes(
            "games.cancellation_reason not in ('rescheduled','cleared')"
          )
          return [{ divisionId: 'division', gameId: 'visible', videoCount: 2 }]
        }
        return []
      },
      async db => {
        const { divisions } = await homeLists(db, 'member', {
          endpoint: '',
          region: '',
          bucket: '',
          accessKeyId: '',
          secretAccessKey: '',
          pathStyle: false
        })
        expect(
          divisions.map(row => [row.id, row.games, row.videos])
        ).deep.equals([['division', 1, 2]])
      }
    )
  })
  it('compiles the cancelled-game filter in the schedule, both public calendars, offline manifest and video collection', async () => {
    const actor = { userId: 'reader', isAdmin: true, scopes: [] }
    mock.method(people, 'onePerson', async () => ({ userIds: ['reader'] }))
    mock.method(access, 'explicitRoleTeams', async () => new Set(['team']))
    mock.method(access, 'visibleScopes', async () => ({ isAdmin: true }))
    const media: MediaContext = {
      mediaRoot: '/tmp',
      ffmpegPath: '/usr/bin/ffmpeg',
      mediaSecret: 'test',
      publicUrl: 'https://example.test',
      space: {
        endpoint: '',
        region: '',
        bucket: '',
        accessKeyId: '',
        secretAccessKey: '',
        pathStyle: false
      }
    }
    for (const read of [
      async (db: Parameters<typeof scheduleOf>[0]) =>
        await scheduleOf(db, media, {
          gamesOnly: true,
          teamId: 'team'
        }),
      async (db: Parameters<typeof scheduleOf>[0]) =>
        await publicGames(db, { kind: 'team', id: 'team' }),
      async (db: Parameters<typeof scheduleOf>[0]) =>
        await publicGames(db, { kind: 'division', id: 'division' }),
      async (db: Parameters<typeof scheduleOf>[0]) =>
        await offlineScoringManifest(db, actor),
      async (db: Parameters<typeof scheduleOf>[0]) =>
        await accessibleVideoGames(db, actor)
    ]) {
      const queries: string[] = []
      await withQueryReplies(
        q => {
          queries.push(q.sql)
          return []
        },
        async db => {
          await read(db)
        }
      )
      const games = queries.filter(
        q => q.includes('from "games"') || q.includes('join "games"')
      )
      expect(games.length).greaterThan(0)
      for (const q of games) {
        expect(q).includes(
          "games.cancellation_reason is null or games.cancellation_reason not in ('rescheduled','cleared')"
        )
        expect(q).not.includes("'withdrawal'")
      }
    }
  })
})
