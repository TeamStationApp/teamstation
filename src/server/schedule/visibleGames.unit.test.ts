import { mock } from 'node:test'

import { expect } from 'chai'
import { afterEach, describe, it } from 'mocha'

import { withQueryReplies } from '../../test/queryReplies'
import * as access from '../access'
import * as people from '../admin/people'
import { accessibleVideoGames } from '../events/videoCollections'
import { publicGames } from '../groups/publicSummary'
import type { MediaContext } from '../media/mediaContext'
import { scheduleOf } from '../routes/seasons'
import { offlineScoringManifest } from '../scoring/offlineManifest'

describe('schedule readers hide games removed by the scheduler', () => {
  afterEach(() => {
    mock.restoreAll()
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
        await publicGames(db, { kind: 'season', id: 'season' }),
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
