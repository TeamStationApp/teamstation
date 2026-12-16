import { rejects } from 'node:assert/strict'
import { mock } from 'node:test'

import { expect } from 'chai'
import { afterEach, describe, it } from 'mocha'

import type { HttpError } from '../../common/errors'
import { weeklyWindow } from '../../common/windowPeriods'
import { withQueryReplies } from '../../test/queryReplies'
import * as rights from '../groups/rights'
import * as lookups from '../location/googleLookupLimits'
import type { GooglePlaces } from '../location/googlePlaces'
import * as ownership from './ownership'
import * as notices from './venueNotices'
import {
  claimPlace,
  createField,
  deleteField,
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

describe('a week of hours saved on a venue or field', () => {
  afterEach(() => {
    mock.restoreAll()
  })
  /** The value an update sets `column` to. */
  const assigned = (
    query: { sql: string; parameters: readonly unknown[] },
    column: string
  ): unknown => {
    const found = new RegExp(`"${column}" = \\$(\\d+)`).exec(query.sql)
    if (found == null) throw new Error(`${column} is not set: ${query.sql}`)
    return query.parameters[Number(found[1]) - 1]
  }

  it('stores no date windows for an empty week, which is open, and a week with hours as its one window', async () => {
    mock.method(ownership, 'requireVenueEditor', async () => undefined)
    mock.method(ownership, 'settleClaims', async () => [])
    mock.method(ownership, 'liveClaims', async () => [])
    mock.method(ownership, 'describeClaims', async () => ({
      owners: [],
      claims: []
    }))
    mock.method(ownership, 'venueRights', async () => ({ canEdit: true }))
    for (const week of [[], hours]) {
      const written: Record<string, unknown[]> = {}
      await withQueryReplies(
        query => {
          if (query.sql.includes('pg_advisory_xact_lock')) return []
          if (query.sql.startsWith('update "venues"')) {
            written.venue = [
              assigned(query, 'default_hours'),
              assigned(query, 'default_windows')
            ]
            return []
          }
          if (query.sql.startsWith('update "venue_fields"')) {
            written.field = [
              assigned(query, 'hours'),
              assigned(query, 'windows')
            ]
            return []
          }
          if (query.sql.includes('from "venues"')) return [venue]
          if (query.sql.includes('from "venue_fields"')) return [field]
          throw new Error(query.sql)
        },
        async db => {
          await updateVenue(
            db,
            actor,
            venue.id,
            { defaultHours: week },
            services
          )
          await updateField(
            db,
            actor,
            venue.id,
            field.id,
            { hours: week },
            services
          )
        }
      )
      const label = JSON.stringify(week)
      const stored =
        week.length === 0
          ? '[]'
          : JSON.stringify([{ from: '0001-01-01', hours: week }])
      expect(written.venue, label).deep.equals([JSON.stringify(week), stored])
      expect(written.field, label).deep.equals([JSON.stringify(week), stored])
    }
  })
})

describe('a venue’s Main field', () => {
  const main = { ...field, id: 'fld_main', name: 'Main field', sizes: [] }
  const now = new Date('2027-03-01T12:00:00Z')
  const clock = { now: () => now }
  /** What the venue's detail reads besides its rows. */
  const detailReads = (): void => {
    mock.method(ownership, 'settleClaims', async () => [])
    mock.method(ownership, 'liveClaims', async () => [])
    mock.method(ownership, 'describeClaims', async () => ({
      owners: [],
      claims: []
    }))
    mock.method(ownership, 'venueRights', async () => ({ canEdit: true }))
  }
  afterEach(() => {
    mock.restoreAll()
  })

  it('makes a new venue its Main field in the transaction that inserts it, and a claim on a venue makes one too', async () => {
    detailReads()
    mock.method(rights, 'currentActor', async () => actor)
    mock.method(lookups, 'limitGoogleLookup', async () => undefined)
    mock.method(notices, 'noticeClaimFiled', async () => undefined)
    const steps: string[] = []
    mock.method(ownership, 'fileClaim', async () => {
      steps.push('claim')
      return {} as unknown as ownership.ClaimRow
    })
    const places = {
      venueDetails: async (placeId: string) => ({
        placeId,
        name: venue.name,
        address: venue.address,
        latitude: venue.latitude,
        longitude: venue.longitude,
        timezone: venue.timezone
      })
    } as unknown as GooglePlaces
    let created = ''
    await withQueryReplies(
      query => {
        if (query.sql.includes('pg_advisory_xact_lock')) {
          steps.push(`lock ${(query.parameters[0] as string[]).join()}`)
          return []
        }
        if (query.sql.startsWith('insert into "venues"')) {
          created = query.parameters[0] as string
          steps.push('venue')
          return []
        }
        if (query.sql.startsWith('insert into venue_fields')) {
          // Sizeless, and only while the venue has no live field.
          expect(query.sql).includes(`'Main field', '{}'::text[]`)
          expect(query.sql).includes(
            'where not exists (\n      select 1 from venue_fields where venue_id = $3 and deleted_at is null'
          )
          expect(query.parameters[0]).matches(/^fld_/)
          expect(query.parameters.slice(1)).deep.equals([created, created])
          steps.push('main field')
          return []
        }
        if (query.sql.startsWith('select "id" from "venues"')) return []
        if (query.sql.includes('from "venues"'))
          return [{ ...venue, id: created }]
        if (query.sql.includes('from "venue_fields"')) return [main]
        throw new Error(query.sql)
      },
      async db => {
        const detail = await claimPlace(db, actor, 'demo', 'lea_one', {
          ...services,
          places,
          clock
        })
        expect(detail.fields.map(each => [each.name, each.sizes])).deep.equals([
          ['Main field', []]
        ])
      }
    )
    expect(steps).deep.equals([
      'lock venue-place:demo',
      'venue',
      `lock venue:${created}`,
      'main field',
      'claim',
      `lock venue:${created}`,
      'main field'
    ])
  })

  it('refuses to delete a venue’s last live field, and deletes one beside another', async () => {
    detailReads()
    mock.method(ownership, 'requireVenueEditor', async () => undefined)
    for (const sibling of [false, true]) {
      let deleted = false
      const run = withQueryReplies(
        query => {
          if (query.sql.includes('pg_advisory_xact_lock')) return []
          if (query.sql.startsWith('update "venue_fields"')) {
            deleted = true
            return []
          }
          if (query.sql.includes('"id" <> $')) {
            expect(query.sql).includes('"deleted_at" is null')
            expect(query.parameters).deep.equals([venue.id, field.id, 1])
            return sibling ? [{ id: 'fld_two' }] : []
          }
          if (query.sql.includes('from "venue_fields"')) return [field]
          if (query.sql.includes('from "venues"')) return [venue]
          throw new Error(query.sql)
        },
        async db => {
          await deleteField(db, actor, venue.id, field.id, services)
        }
      )
      if (sibling) await run
      else
        await rejects(run, {
          code: 'conflict',
          message:
            'A venue needs at least one field. Add another field before deleting this one.'
        } satisfies Partial<HttpError>)
      expect(deleted, `beside another: ${String(sibling)}`).equals(sibling)
    }
  })

  it('renames Main field only once a claim on its venue counts, keeping its id, and sets its sizes before then', async () => {
    detailReads()
    mock.method(ownership, 'requireVenueEditor', async () => undefined)
    const claim = (approvesAt: number): Record<string, unknown> => ({
      id: 'vcl_one',
      venue_id: venue.id,
      league_id: 'lea_one',
      kind: 'claim',
      requested_by: 'usr_one',
      status: 'pending',
      requested_at: new Date(approvesAt - ownership.CLAIM_WAIT_MS),
      approves_at: new Date(approvesAt),
      decided_by: null,
      decided_at: null
    })
    const pending = claim(now.getTime() + 60 * 60 * 1000)
    const matured = claim(now.getTime() - 1000)
    const leagueAdmin = { userId: 'usr_one', scopes: [], isAdmin: false }
    const cases = [
      // The first pending claim's league, and a site administrator, wait.
      { who: leagueAdmin, claims: [pending], changes: { name: 'North' } },
      { who: actor, claims: [pending], changes: { name: 'North' } },
      { who: actor, claims: [], changes: { name: 'North' } },
      // Its sizes, or its own name again, are no rename.
      {
        who: leagueAdmin,
        claims: [pending],
        changes: { name: 'Main field', sizes: ['50/70' as const] }
      },
      { who: leagueAdmin, claims: [matured], changes: { name: 'North' } }
    ]
    for (const { who, claims, changes } of cases) {
      const renames = changes.name !== 'Main field'
      const allowed = !renames || claims === cases[4].claims
      let written: readonly unknown[] | undefined
      let claimsRead = false
      const run = withQueryReplies(
        query => {
          if (query.sql.includes('pg_advisory_xact_lock')) return []
          if (query.sql.startsWith('update "venue_fields"')) {
            written = query.parameters
            return []
          }
          if (query.sql.includes('from "venue_claims"')) {
            claimsRead = true
            return claims
          }
          if (query.sql.includes('from "venue_fields"')) return [main]
          if (query.sql.includes('from "venues"')) return [venue]
          throw new Error(query.sql)
        },
        async db => {
          await updateField(db, who, venue.id, main.id, changes, {
            ...services,
            clock
          })
        }
      )
      const label = JSON.stringify({ who: who.userId, claims, changes })
      if (allowed) await run
      else
        await rejects(run, {
          code: 'conflict',
          message: 'Main field can be renamed once this venue is claimed.'
        } satisfies Partial<HttpError>)
      expect(claimsRead, label).equals(renames)
      if (!allowed) expect(written, label).equals(undefined)
      else {
        // The same row, under its new name or with its sizes.
        expect(written, label).includes(main.id)
        expect(written, label).includes(changes.name)
      }
    }
  })
})
