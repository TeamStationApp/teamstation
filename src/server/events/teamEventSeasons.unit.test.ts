import { mock } from 'node:test'

import { expect } from 'chai'
import { afterEach, describe, it } from 'mocha'

import { withQueryReplies } from '../../test/queryReplies'
import * as access from '../access'
import * as rights from '../groups/rights'
import type { MediaContext } from '../media/mediaContext'
import { scheduleOf } from '../routes/seasons'
import { teamEventDetail } from './eventInfo'

const actor = { userId: 'reader', isAdmin: true, scopes: [] }
const media: MediaContext = {
  mediaRoot: '/tmp',
  ffmpegPath: 'ffmpeg',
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

describe('season attribution on team events', () => {
  afterEach(() => {
    mock.restoreAll()
  })

  it('keeps an explicit season on schedules and details and leaves a manual practice unassigned', async () => {
    mock.method(rights, 'currentActor', async () => actor)
    mock.method(rights, 'canScheduleFor', async () => true)
    mock.method(access, 'visibleScopes', async () => ({ isAdmin: true }))
    for (const season of ['regular', null]) {
      const event = {
        id: 'practice',
        team_id: 'team',
        teamName: 'Hawks',
        logoPath: null,
        season_id: season,
        event_type: 'practice',
        title: 'Practice',
        notes: null,
        arrival_time_delta: null,
        start_at: new Date('2027-04-10T14:00:00Z'),
        end_at: null,
        timezone: 'UTC',
        venue: null,
        address: null,
        latitude: null,
        longitude: null,
        status: 'scheduled'
      }
      await withQueryReplies(
        query => {
          if (query.sql.includes('from "team_events"')) return [event]
          if (query.sql.includes('from "teams"')) return [{ name: 'Hawks' }]
          return []
        },
        async db => {
          const rows = await scheduleOf(db, media, { seasonIds: ['regular'] })
          expect(rows.map(row => row.seasonId)).deep.equals([season])
          const detail = await teamEventDetail(db, actor, event.id)
          expect(detail?.seasonId).equals(season)
        }
      )
    }
  })
})
