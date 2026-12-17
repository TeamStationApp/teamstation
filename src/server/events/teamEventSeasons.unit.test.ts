import { mock } from 'node:test'

import { expect } from 'chai'
import { afterEach, describe, it } from 'mocha'

import { withQueryReplies } from '../../test/queryReplies'
import * as access from '../access'
import * as rights from '../groups/rights'
import type { MediaContext } from '../media/mediaContext'
import { scheduleOf } from '../routes/seasons'
import * as warnings from '../venues/fieldWarnings'
import { resolveEvent, teamEventDetail, updateEventInfo } from './eventInfo'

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

  it('retains the reserved field for a time change and releases it for a changed location or event kind', async () => {
    mock.method(rights, 'currentActor', async () => actor)
    mock.method(rights, 'canScheduleFor', async () => true)
    mock.method(access, 'visibleScopes', async () => ({ isAdmin: true }))
    const refresh = mock.method(
      warnings,
      'refreshFieldWarnings',
      async () => undefined
    )
    const start = new Date('2027-03-02T18:00:00Z')
    const event = {
      id: 'practice',
      team_id: 'team',
      season_id: 'regular',
      event_type: 'practice',
      field_id: 'field',
      title: 'Batting',
      start_at: start,
      end_at: new Date(+start + 3600000),
      timezone: 'UTC',
      venue: 'Park',
      address: '1 Elm St',
      latitude: 1,
      longitude: 2,
      status: 'scheduled'
    }
    let updateSql = ''
    await withQueryReplies(
      query => {
        if (query.sql.startsWith('update "team_events"')) updateSql = query.sql
        if (query.sql.includes('from "team_events"')) return [event]
        if (query.sql.includes('from "teams"')) return [{ name: 'Team' }]
        return []
      },
      async db => {
        await updateEventInfo(db, actor, event.id, {
          venue: 'Park',
          notes: 'Bring gloves'
        })
        expect(refresh.mock.callCount()).equals(0)
        await updateEventInfo(db, actor, event.id, { status: 'cancelled' })
        expect(updateSql).not.includes('"field_id" =')
        expect(refresh.mock.callCount()).equals(1)
        await updateEventInfo(db, actor, event.id, {
          startAt: '2027-03-02T18:30:00Z'
        })
        await updateEventInfo(db, actor, event.id, {
          endAt: '2027-03-02T19:30:00Z'
        })
        expect(refresh.mock.callCount()).equals(3)
        for (const change of [
          { venue: 'Other park' },
          { address: '2 Elm St' },
          { latitude: 4, longitude: 5 },
          { eventType: 'other' }
        ]) {
          await updateEventInfo(db, actor, event.id, change)
          expect(updateSql).includes('"field_id" =')
        }
        expect(refresh.mock.callCount()).equals(7)
      }
    )
  })

  it('keeps an explicit season on schedules and details and leaves a manual practice unassigned', async () => {
    mock.method(rights, 'currentActor', async () => actor)
    mock.method(rights, 'canScheduleFor', async () => true)
    mock.method(access, 'visibleScopes', async () => ({ isAdmin: true }))
    // On North diamond the place is the venue and field; on a venue's only
    // Main field, and with no field, it is the venue alone.
    const cases = [
      {
        season: 'regular',
        field: { id: 'north', name: 'North diamond', listed: 'North diamond' },
        place: 'Example Park/North diamond',
        practiceFieldName: 'North diamond'
      },
      {
        season: 'regular',
        field: { id: 'main', name: 'Main field', listed: null, by_venue: true },
        place: 'Example Park',
        practiceFieldName: undefined
      },
      {
        season: null,
        field: null,
        place: 'Example Park',
        practiceFieldName: undefined
      }
    ]
    for (const { season, field, place, practiceFieldName } of cases) {
      const event = {
        id: 'practice',
        team_id: 'team',
        teamName: 'Hawks',
        logoPath: null,
        field_id: field?.id ?? null,
        fieldName: field?.listed ?? null,
        season_id: season,
        event_type: 'practice',
        title: 'Practice',
        notes: null,
        arrival_time_delta: null,
        start_at: new Date('2027-04-10T14:00:00Z'),
        end_at: null,
        timezone: 'UTC',
        venue: 'Example Park',
        address: null,
        latitude: null,
        longitude: null,
        status: 'scheduled'
      }
      let listed = false
      await withQueryReplies(
        query => {
          if (query.sql.includes('from "team_events"')) {
            if (query.sql.includes('left join "venue_fields"')) {
              listed = true
              expect(query.sql).includes(
                `case when ("venue_fields"."deleted_at" is null and "venue_fields"."name" = 'Main field' and not exists`
              )
            }
            return [event]
          }
          if (query.sql.includes('from "teams"')) return [{ name: 'Hawks' }]
          if (query.sql.includes('from "venue_fields"')) {
            expect(query.sql).includes('main_sibling')
            return field == null ? [] : [field]
          }
          return []
        },
        async db => {
          const rows = await scheduleOf(db, media, { seasonIds: ['regular'] })
          expect(rows.map(row => row.seasonId)).deep.equals([season])
          expect(rows[0].venue).equals(place)
          const info = await resolveEvent(db, actor, event.id, {
            withField: true
          })
          expect(info.venue).equals('Example Park')
          expect(info.practiceFieldName).equals(practiceFieldName)
          expect('practiceFieldName' in info).equals(practiceFieldName != null)
          const detail = await teamEventDetail(db, actor, event.id)
          expect(detail?.seasonId).equals(season)
          expect(listed).equals(true)
        }
      )
    }
  })
})
