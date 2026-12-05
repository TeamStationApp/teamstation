import { rejects } from 'node:assert/strict'
import { mock } from 'node:test'

import { expect } from 'chai'
import { afterEach, describe, it } from 'mocha'

import { weeklyWindow } from '../../common/windowPeriods'
import { withQueryReplies } from '../../test/queryReplies'
import * as ownership from './ownership'
import {
  createField,
  updateField,
  updateVenue,
  type VenueServices
} from './venues'

const hours = [{ weekday: 6, start: '08:00', end: '18:00' }]
const windows = weeklyWindow(hours)
const venue = {
  id: 'ven_demo',
  google_place_id: 'demo',
  name: 'Demo Park',
  address: '1 Example Way',
  timezone: 'UTC',
  latitude: 40,
  longitude: -75,
  size_switch_minutes: 0,
  default_hours: hours,
  default_windows: windows,
  default_blackouts: [],
  photo_path: null
}
const field = {
  id: 'fld_one',
  venue_id: venue.id,
  name: 'Field 1',
  sizes: ['50/70'],
  starts_on: null,
  ends_on: null,
  hours,
  windows,
  blackouts: [],
  pin_latitude: null,
  pin_longitude: null,
  photo_path: null,
  deleted_at: null
}
const actor = { userId: 'admin', scopes: [], isAdmin: true }
const services: VenueServices = {
  media: {
    mediaRoot: '',
    ffmpegPath: '',
    mediaSecret: '',
    publicUrl: '',
    space: {
      endpoint: '',
      region: '',
      bucket: '',
      accessKeyId: '',
      secretAccessKey: ''
    }
  },
  map: { tileUrl: '' }
}

describe('timed blackouts on venue and field writes', () => {
  afterEach(() => {
    mock.restoreAll()
  })
  it('reads, creates, updates and clears dated spans independently of whole-day dates', async () => {
    const spans = [{ date: '2027-03-06', start: '09:00', end: '12:00' }]
    mock.method(ownership, 'requireVenueEditor', async () => undefined)
    mock.method(ownership, 'settleClaims', async () => [])
    mock.method(ownership, 'liveClaims', async () => [])
    mock.method(ownership, 'describeClaims', async () => ({
      owners: [],
      claims: []
    }))
    mock.method(ownership, 'venueRights', async () => ({ canEdit: true }))
    for (const mode of ['venue', 'field', 'create']) {
      const values = mode === 'field' ? [] : spans
      let wrote = false
      let notified = false
      const notify = async (): Promise<void> => {
        notified = true
      }
      await withQueryReplies(
        q => {
          if (q.sql.startsWith('update ') || q.sql.startsWith('insert ')) {
            expect(q.sql).includes(
              mode === 'venue' ? 'default_timed_blackouts' : 'timed_blackouts'
            )
            expect(q.parameters).includes(JSON.stringify(values))
            wrote = true
            return []
          }
          if (q.sql.includes('from "venues"'))
            return [{ ...venue, default_timed_blackouts: spans }]
          if (q.sql.includes('from "venue_fields"'))
            return [{ ...field, timed_blackouts: values }]
          if (q.sql.includes('pg_advisory_xact_lock')) return []
          throw new Error(q.sql)
        },
        async db => {
          const detail =
            mode === 'venue'
              ? await updateVenue(
                  db,
                  actor,
                  venue.id,
                  { defaultTimedBlackouts: values },
                  services,
                  notify
                )
              : mode === 'field'
                ? await updateField(
                    db,
                    actor,
                    venue.id,
                    field.id,
                    { timedBlackouts: values },
                    services,
                    notify
                  )
                : await createField(
                    db,
                    actor,
                    venue.id,
                    {
                      name: field.name,
                      sizes: ['50/70'],
                      timedBlackouts: values
                    },
                    services
                  )
          expect(detail.defaultTimedBlackouts).deep.equals(spans)
          expect(detail.fields[0].timedBlackouts).deep.equals(values)
        }
      )
      expect(wrote).equals(true)
      expect(notified).equals(mode !== 'create')
    }
  })
  for (const reservation of ['scheduled game', 'pending proposal']) {
    it(
      'preserves game sizes while a ' + reservation + ' reserves the field',
      async () => {
        mock.method(ownership, 'requireVenueEditor', async () => undefined)
        const now = new Date('2027-03-01T12:00:00Z')
        const clock = { now: () => now }
        let lockedField = false
        await withQueryReplies(
          q => {
            if (q.sql.includes('pg_advisory_xact_lock')) return []
            if (q.sql.includes('from "venue_fields"')) {
              if (q.sql.includes('for update')) lockedField = true
              return [field]
            }
            if (q.sql.includes('from "games"')) {
              expect(lockedField).equals(true)
              if (q.sql.includes('limit')) {
                expect(q.parameters).includes.members([
                  field.id,
                  'scheduled',
                  now
                ])
                return reservation === 'scheduled game' ? [{ id: 'game' }] : []
              }
              return []
            }
            if (q.sql.includes('from "group_requests"')) {
              expect(q.parameters).includes.members(['pending', field.id])
              return [
                {
                  terms: {
                    proposedGameId: 'proposed',
                    game: {
                      fieldId: field.id,
                      fieldSize: '50/70',
                      homeTeamId: 'home',
                      awayTeamId: 'away',
                      startAt: '2027-03-02T14:00:00Z',
                      endAt: '2027-03-02T15:00:00Z'
                    }
                  }
                }
              ]
            }
            throw new Error(q.sql)
          },
          async db => {
            await rejects(
              updateField(
                db,
                actor,
                venue.id,
                field.id,
                { sizes: [] },
                { ...services, clock }
              ),
              /Move the upcoming games/
            )
          }
        )
        expect(lockedField).equals(true)
      }
    )
  }
})
