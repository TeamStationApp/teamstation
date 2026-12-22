import { rejects } from 'node:assert/strict'
import { mock } from 'node:test'

import { expect } from 'chai'
import { afterEach, describe, it } from 'mocha'

import type { HttpError } from '../../common/errors'
import { weeklyWindow } from '../../common/windowPeriods'
import { type QueryStep, withQueryReplies } from '../../test/queryReplies'
import * as access from '../access'
import * as rights from '../groups/rights'
import * as lookups from '../location/googleLookupLimits'
import type { GooglePlaces } from '../location/googlePlaces'
import * as ownership from './ownership'
import * as notices from './venueNotices'
import {
  claimPlace,
  createField,
  deleteField,
  placeDetail,
  searchVenues,
  updateField,
  updateVenue,
  usePlace,
  venueDetail,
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
    mock.method(ownership, 'hasMaturedClaim', async () => false)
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
    mock.method(ownership, 'hasMaturedClaim', async () => false)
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
    mock.method(ownership, 'hasMaturedClaim', async () => false)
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

describe('the leagues that use a venue they do not own', () => {
  const now = new Date('2027-03-01T12:00:00Z')
  const clock = { now: () => now }
  const claim = (
    leagueId: string,
    status: string,
    approvesAt: Date
  ): Record<string, unknown> => ({
    id: `vcl_${leagueId}`,
    venue_id: venue.id,
    league_id: leagueId,
    kind: leagueId === 'lea_own' ? 'claim' : 'coOwner',
    requested_by: 'usr_one',
    status,
    requested_at: new Date(approvesAt.getTime() - ownership.CLAIM_WAIT_MS),
    approves_at: approvesAt,
    decided_by: null,
    decided_at: null
  })
  const names: Record<string, string> = {
    lea_own: 'Demo League Own',
    lea_a: 'Demo League A',
    lea_b: 'Demo League B',
    lea_c: 'Demo League C',
    lea_site: 'Demo League Site'
  }
  afterEach(() => {
    mock.restoreAll()
  })
  /** The venue read by someone who runs `leagueIds`, and its setup reads. */
  const read = async (
    who: { userId: string; scopes: never[]; isAdmin: boolean },
    leagueIds: string[]
  ): Promise<{ uses: unknown; setupReads: string[] }> => {
    // Each read stands in for these afresh, so none wraps an earlier one.
    mock.restoreAll()
    mock.method(ownership, 'settleClaims', async () => [])
    mock.method(ownership, 'hasMaturedClaim', async () => false)
    mock.method(rights, 'currentActor', async () => who)
    mock.method(access, 'adminScopes', async () => ({
      leagueIds: new Set(leagueIds),
      divisionIds: new Set(),
      teamIds: new Set(),
      isAdmin: who.isAdmin
    }))
    const setupReads: string[] = []
    let uses: unknown
    await withQueryReplies(
      query => {
        if (query.sql.includes('from "league_schedule_setups"')) {
          setupReads.push(query.sql)
          return [
            // A, by an added field; B, by its run's choice alone; C has no
            // setup; the owner's lists are not read.
            {
              league_id: 'lea_a',
              added_field_ids: ['fld_one', 'fld_gone'],
              field_ids: []
            },
            {
              league_id: 'lea_b',
              added_field_ids: ['fld_other_venue'],
              field_ids: ['fld_two']
            }
          ].filter(row => query.parameters.includes(row.league_id))
        }
        if (query.sql.includes('from "venue_claims"'))
          return [
            claim('lea_own', 'approved', new Date('2027-01-01')),
            // A request still waiting does not make its league an owner.
            claim('lea_b', 'pending', new Date('2027-03-05'))
          ]
        if (query.sql.includes('from "leagues"'))
          return Object.entries(names)
            .filter(([id]) => query.parameters.includes(id))
            .map(([id, name]) => ({ id, name }))
        if (query.sql.includes('from "venue_fields"'))
          return [
            field,
            { ...field, id: 'fld_two', name: 'Field 2', sizes: [] }
          ]
        if (query.sql.includes('from "venues"')) return [venue]
        throw new Error(query.sql)
      },
      async db => {
        uses = (await venueDetail(db, who, venue.id, { ...services, clock }))
          .uses
      }
    )
    return { uses, setupReads }
  }

  it('answers each league the viewer runs that does not own it, by name, with its listed fields, from one read', async () => {
    const leagueAdmin = { userId: 'usr_one', scopes: [], isAdmin: false }
    const { uses, setupReads } = await read(leagueAdmin, [
      'lea_c',
      'lea_own',
      'lea_b',
      'lea_a'
    ])
    expect(uses).deep.equals([
      { leagueId: 'lea_a', leagueName: 'Demo League A', fieldIds: ['fld_one'] },
      { leagueId: 'lea_b', leagueName: 'Demo League B', fieldIds: ['fld_two'] },
      { leagueId: 'lea_c', leagueName: 'Demo League C', fieldIds: [] }
    ])
    expect(setupReads).length(1)
    expect(setupReads[0]).equals(
      'select "league_id", "added_field_ids", "field_ids" from "league_schedule_setups" where "league_id" in ($1, $2, $3)'
    )
  })

  it('answers a site administrator for their own leagues alone, and an owner nothing', async () => {
    const site = await read({ userId: 'usr_site', scopes: [], isAdmin: true }, [
      'lea_site'
    ])
    expect(site.uses).deep.equals([
      { leagueId: 'lea_site', leagueName: 'Demo League Site', fieldIds: [] }
    ])
    const owner = await read(
      { userId: 'usr_own', scopes: [], isAdmin: false },
      ['lea_own']
    )
    expect(owner.uses).deep.equals([])
    expect(owner.setupReads).deep.equals([])
  })

  it('answers each league the viewer runs, by name and with no field, for a place not yet in the registry', async () => {
    mock.method(rights, 'currentActor', async () => actor)
    mock.method(lookups, 'limitGoogleLookup', async () => undefined)
    mock.method(access, 'adminScopes', async () => ({
      leagueIds: new Set(['lea_c', 'lea_a']),
      divisionIds: new Set(),
      teamIds: new Set(),
      isAdmin: false
    }))
    await withQueryReplies(
      query => {
        if (query.sql.startsWith('select "id" from "venues"')) return []
        if (query.sql.includes('from "leagues"'))
          return Object.entries(names)
            .filter(([id]) => query.parameters.includes(id))
            .map(([id, name]) => ({ id, name }))
        // Neither league has a setup; nothing asks for the claims of no venue.
        if (query.sql.includes('from "league_schedule_setups"')) return []
        throw new Error(query.sql)
      },
      async db => {
        const detail = await placeDetail(db, actor, 'google:demo', {
          ...services,
          places: demoPlaces(),
          clock
        })
        expect(detail).deep.include({
          id: null,
          placeId: 'demo',
          fields: [],
          uses: [
            { leagueId: 'lea_a', leagueName: 'Demo League A', fieldIds: [] },
            { leagueId: 'lea_c', leagueName: 'Demo League C', fieldIds: [] }
          ]
        })
      }
    )
  })
})

/** Google's answer for any place: Demo Park, each lookup told to `asked`. */
function demoPlaces(
  asked: (placeId: string) => void = () => undefined
): GooglePlaces {
  return {
    venueDetails: async (placeId: string) => {
      asked(placeId)
      return {
        placeId,
        name: venue.name,
        address: venue.address,
        latitude: venue.latitude,
        longitude: venue.longitude,
        timezone: venue.timezone
      }
    }
  } as unknown as GooglePlaces
}

describe('a league’s use of a Google place', () => {
  const clock = { now: () => new Date('2027-03-01T12:00:00Z') }
  afterEach(() => {
    mock.restoreAll()
  })

  /**
   * `usePlace` over a registry that holds the place as `known`, or not, with
   * these live fields, the league listing `added` already: what happened in
   * order, how many statements ran, what the league's setup was given, and
   * the answer or the failure.
   */
  const run = async (
    placeId: string,
    world: {
      known?: string
      /** Someone else registered it after the first look. */
      raced?: string
      fields?: Array<{ id: string; name: string }>
      added?: string[]
      places?: GooglePlaces | null
    }
  ): Promise<{
    steps: string[]
    statements: number
    listed?: unknown
    answer?: { venueId: string; fieldId: string }
    failure?: unknown
    created: string
  }> => {
    mock.restoreAll()
    const steps: string[] = []
    mock.method(rights, 'currentActor', async () => actor)
    mock.method(lookups, 'limitGoogleLookup', async () => {
      steps.push('limit')
    })
    let created = ''
    let statements = 0
    let listed: unknown
    let answer: { venueId: string; fieldId: string } | undefined
    let failure: unknown
    let live = [...(world.fields ?? [])]
    await withQueryReplies(
      query => {
        const { sql, parameters } = query
        statements++
        if (sql.includes('pg_advisory_xact_lock')) {
          steps.push(`lock ${(parameters[0] as string[]).join()}`)
          return []
        }
        if (sql.startsWith('select "id" from "venues"')) {
          expect(parameters).deep.equals(['demo'])
          const found =
            world.known ??
            (steps.includes('lock venue-place:demo') ? world.raced : undefined)
          return found == null ? [] : [{ id: found }]
        }
        if (sql.startsWith('insert into "venues"')) {
          created = parameters[0] as string
          expect(parameters).includes('demo')
          steps.push('venue')
          return []
        }
        if (sql.startsWith('insert into venue_fields')) {
          steps.push('main field')
          if (live.length === 0)
            live = [{ id: parameters[0] as string, name: 'Main field' }]
          return []
        }
        if (sql.startsWith('select "id" from "venue_fields"')) {
          // One row, by the database: Main field first, then by name.
          expect(sql).matches(
            /"deleted_at" is null order by "name" = \$\d+ desc, "name", "id" limit \$\d+$/
          )
          expect(parameters).includes('Main field')
          return [...live]
            .sort(
              (a, b) =>
                Number(a.name !== 'Main field') -
                Number(b.name !== 'Main field') +
                a.name.localeCompare(b.name) / 2
            )
            .slice(0, 1)
            .map(({ id }) => ({ id }))
        }
        if (sql.startsWith('select * from "venue_claims"')) return []
        if (sql.includes('from "venues" left join "venue_fields"'))
          return live.map(each => ({ field_id: each.id }))
        if (sql.startsWith('select "added_field_ids", "field_ids"'))
          return [{ added_field_ids: world.added ?? [], field_ids: [] }]
        if (sql.startsWith('insert into "league_schedule_setups"')) {
          steps.push('setup')
          listed = parameters.find(each => Array.isArray(each))
          return []
        }
        if (sql.includes('from "leagues"'))
          return [{ id: 'lea_one', name: 'Demo League' }]
        // A claim, above all, is never written.
        throw new Error(sql)
      },
      async db => {
        await usePlace(db, actor, placeId, 'lea_one', {
          places:
            world.places === null
              ? undefined
              : (world.places ??
                demoPlaces(asked => {
                  steps.push(`lookup ${asked}`)
                })),
          clock
        }).then(
          result => {
            answer = result
          },
          (error: unknown) => {
            failure = error
          }
        )
      }
    )
    return { steps, statements, listed, answer, failure, created }
  }

  it('registers a new place after its lookup, with one Main field and no claim, and lists that field for the league', async () => {
    const { steps, listed, answer, created } = await run('google:demo', {
      added: ['fld_elsewhere']
    })
    expect(steps).deep.equals([
      'limit',
      'lookup demo',
      'lock venue-place:demo',
      'venue',
      `lock venue:${created}`,
      'main field',
      'lock schedule-setup:lea_one',
      'setup'
    ])
    expect(created).matches(/^ven_/)
    expect(answer?.venueId).equals(created)
    expect(answer?.fieldId).matches(/^fld_/)
    expect(listed).deep.equals(['fld_elsewhere', answer!.fieldId])
  })

  it('takes the venue another person registered while it asked Google', async () => {
    const { steps, answer } = await run('demo', {
      raced: 'ven_first',
      fields: [{ id: 'fld_main', name: 'Main field' }]
    })
    expect(steps).not.includes('venue')
    expect(answer).deep.equals({ venueId: 'ven_first', fieldId: 'fld_main' })
  })

  it('uses a registered place with no lookup and none of the lookup limit, giving one with no field its Main field', async () => {
    const { steps, answer, listed } = await run('demo', { known: 'ven_known' })
    expect(steps).deep.equals([
      'lock venue:ven_known',
      'main field',
      'lock schedule-setup:lea_one',
      'setup'
    ])
    expect(answer?.venueId).equals('ven_known')
    expect(listed).deep.equals([answer!.fieldId])
  })

  it('lists a venue’s Main field when it has several, otherwise its first by name, once', async () => {
    const north = { id: 'fld_north', name: 'North Diamond' }
    const south = { id: 'fld_south', name: 'South Diamond' }
    const main = { id: 'fld_main', name: 'Main field' }
    for (const [fields, chosen] of [
      [[north, main, south], 'fld_main'],
      [[south, north], 'fld_north']
    ] as const) {
      const { answer, listed } = await run('demo', {
        known: 'ven_known',
        fields: [...fields],
        added: [chosen]
      })
      expect(answer).deep.equals({ venueId: 'ven_known', fieldId: chosen })
      expect(listed).deep.equals([chosen])
    }
  })

  it('makes as many statements for a venue of twenty fields as for one', async () => {
    const fields = Array.from({ length: 20 }, (unused, i) => ({
      id: `fld_${i}`,
      name: `Field ${String(i).padStart(2, '0')}`
    }))
    const one = await run('demo', {
      known: 'ven_known',
      fields: fields.slice(0, 1)
    })
    const twenty = await run('demo', { known: 'ven_known', fields })
    expect(twenty.statements).equals(one.statements)
  })

  it('answers 503 with no place provider, writing nothing', async () => {
    const { failure, steps, statements } = await run('demo', { places: null })
    expect(failure).deep.include({
      code: 'unavailable',
      message: 'Place lookup is not configured'
    })
    expect(steps).deep.equals([])
    // The one read that found no such venue.
    expect(statements).equals(1)
  })
})

describe('a search of the registry and of Google', () => {
  const clock = { now: () => new Date('2027-03-01T12:00:00Z') }
  const park = (
    id: string,
    name: string,
    latitude = 40
  ): Record<string, unknown> => ({
    ...venue,
    id: `ven_${id}`,
    google_place_id: id,
    name,
    latitude
  })
  const claim = (
    id: string,
    leagueId: string,
    status = 'approved'
  ): Record<string, unknown> => ({
    id: `vcl_${id}_${leagueId}`,
    venue_id: `ven_${id}`,
    league_id: leagueId,
    kind: 'claim',
    requested_by: 'usr_one',
    status,
    requested_at: new Date('2027-02-28T12:00:00Z'),
    approves_at: new Date('2027-03-07T12:00:00Z'),
    decided_by: null,
    decided_at: null
  })
  const leagues = [
    { id: 'lea_mine', name: 'Demo League Mine' },
    { id: 'lea_other', name: 'Demo League Other' }
  ]
  afterEach(() => {
    mock.restoreAll()
  })

  /** What someone who runs `lea_mine` is listed, and what Google was asked. */
  const run = async (
    search: Parameters<typeof searchVenues>[2],
    steps: QueryStep[],
    /** Google's answer: the ids it finds, or its failure. */
    google: string[] | Error = [],
    limited?: Error
  ): Promise<{
    items: Awaited<ReturnType<typeof searchVenues>>
    asked: unknown[][]
  }> => {
    mock.restoreAll()
    mock.method(rights, 'currentActor', async () => actor)
    mock.method(access, 'adminScopes', async () => ({
      leagueIds: new Set(['lea_mine']),
      divisionIds: new Set(),
      teamIds: new Set(),
      isAdmin: false
    }))
    mock.method(lookups, 'limitGoogleLookup', async () => {
      if (limited != null) throw limited
    })
    const asked: unknown[][] = []
    const places: GooglePlaces = {
      ...demoPlaces(),
      eventPlaces: async (...request) => {
        asked.push(request)
        if (google instanceof Error) throw google
        return google.map(id => ({
          id: `google:${id}`,
          name: id === 'nameless' ? null : `Google ${id}`,
          address: `${id} Example Way`
        }))
      }
    }
    let items: Awaited<ReturnType<typeof searchVenues>> = []
    await withQueryReplies(steps, async db => {
      items = await searchVenues(db, actor, search, {
        ...services,
        places,
        clock
      })
    })
    return { items, asked }
  }
  const ids = (items: Awaited<ReturnType<typeof searchVenues>>): string[] =>
    items.map(item => item.id ?? item.placeId)

  it('lists a registered place that Google alone matched as the registry’s venue, once, in three reads', async () => {
    const { items, asked } = await run(
      { query: ' 50%_park ' },
      [
        [
          'ilike',
          [],
          query => {
            // The words stand for themselves, not for a pattern.
            expect(query.parameters).includes('%50\\%\\_park%')
          }
        ],
        [
          '"google_place_id" in',
          [park('demo', 'Demo Park')],
          query => {
            expect(query.parameters).deep.equals(['demo', 'nameless'])
          }
        ],
        ['from "venue_claims"', []]
      ],
      ['demo', 'nameless']
    )
    expect(asked).deep.equals([
      ['50%_park', 'venue', { limit: 20, near: undefined }]
    ])
    expect(items).deep.equals([
      {
        id: 'ven_demo',
        placeId: 'demo',
        name: 'Demo Park',
        address: venue.address,
        owners: [],
        pendingClaim: false,
        claimed: false,
        group: 'unclaimed',
        league: false,
        distanceKm: null
      },
      {
        id: null,
        placeId: 'nameless',
        name: 'nameless Example Way',
        address: 'nameless Example Way',
        owners: [],
        pendingClaim: false,
        claimed: false,
        group: 'unclaimed',
        league: false,
        distanceKm: null
      }
    ])
  })

  it('sorts it among the venues the words match: the person’s own, then claimed, then unclaimed, nearest first', async () => {
    const { items } = await run(
      { query: 'park', near: { latitude: 40, longitude: -75 } },
      [
        [
          'ilike',
          [
            park('far', 'Park Far', 42),
            park('near', 'Park Near', 41),
            park('other', 'Park Other')
          ]
        ],
        [
          '"google_place_id" in',
          [park('mine', 'Demo Mine', 44)],
          query => {
            // One the words matched already is not read again.
            expect(query.parameters).deep.equals(['mine', 'new'])
          }
        ],
        [
          'from "venue_claims"',
          [
            claim('other', 'lea_other'),
            claim('mine', 'lea_mine'),
            claim('far', 'lea_other', 'pending')
          ]
        ],
        ['from "leagues"', leagues]
      ],
      ['mine', 'near', 'new']
    )
    expect(ids(items)).deep.equals([
      'ven_mine',
      'ven_other',
      'ven_near',
      'ven_far',
      'new'
    ])
    expect(items.map(item => item.group)).deep.equals([
      'yours',
      'claimed',
      'unclaimed',
      'unclaimed',
      'unclaimed'
    ])
    expect(items[0].owners.map(owner => owner.name)).deep.equals([
      'Demo League Mine'
    ])
    // A first claim still waiting leaves its venue unclaimed.
    expect(items[3]).include({ claimed: false, pendingClaim: true })
    expect(items[1].distanceKm).equals(0)
    expect(items[2].distanceKm).within(111, 112)
  })

  it('lists a registered place that Google alone matched in a search of some leagues’ venues, first when it is theirs', async () => {
    const { items } = await run(
      { query: 'park', leagueIds: ['lea_mine'] },
      [
        ['ilike', [{ ...park('mine', 'Demo Mine'), of_leagues: true }]],
        [
          '"google_place_id" in',
          [
            { ...park('other', 'Park Other'), of_leagues: false },
            { ...park('used', 'Park Used'), of_leagues: true }
          ],
          query => {
            expect(query.sql).includes('as "of_leagues"')
          }
        ],
        ['from "venue_claims"', [claim('mine', 'lea_mine')]],
        ['from "leagues"', leagues]
      ],
      ['other', 'used', 'new']
    )
    expect(items.map(item => [item.id, item.league])).deep.equals([
      ['ven_mine', true],
      ['ven_used', true],
      ['ven_other', false],
      [null, false]
    ])
  })

  it('answers the words’ own matches when Google fails or its limit is reached', async () => {
    for (const [google, limited] of [
      [new Error('no answer'), undefined],
      [['demo'], new Error('Too many lookups')]
    ] as const) {
      const { items, asked } = await run(
        { query: 'park' },
        [
          ['ilike', [park('text', 'Park Text')]],
          ['from "venue_claims"', []]
        ],
        google instanceof Error ? google : [...google],
        limited
      )
      expect(ids(items)).deep.equals(['ven_text'])
      expect(asked.length).equals(limited == null ? 1 : 0)
    }
  })

  it('with no words lists the claimed venues alone and does not ask Google', async () => {
    const { items, asked } = await run({}, [
      [
        'from "venues"',
        [
          park('waiting', 'Park Waiting'),
          park('b', 'Park B'),
          park('a', 'Park A')
        ]
      ],
      [
        'from "venue_claims"',
        [
          claim('waiting', 'lea_other', 'pending'),
          claim('b', 'lea_other'),
          claim('a', 'lea_other')
        ]
      ],
      ['from "leagues"', leagues]
    ])
    expect(ids(items)).deep.equals(['ven_a', 'ven_b'])
    expect(asked).deep.equals([])
  })
})

describe('the list of venues for one league', () => {
  afterEach(() => {
    mock.restoreAll()
  })

  const listed = async (
    query: string | undefined,
    scopes: { leagueIds: string[]; isAdmin?: boolean }
  ): Promise<{
    sql: string
    parameters: readonly unknown[]
    items: Array<[string | null, boolean, string]>
  }> => {
    mock.method(rights, 'currentActor', async () => actor)
    mock.method(access, 'adminScopes', async () => ({
      leagueIds: new Set(scopes.leagueIds),
      isAdmin: scopes.isAdmin === true
    }))
    mock.method(ownership, 'liveClaims', async () => [])
    mock.method(ownership, 'describeClaims', async () => ({
      owners: [],
      claims: []
    }))
    const read = { sql: '', parameters: [] as readonly unknown[] }
    let items: Array<[string | null, boolean, string]> = []
    await withQueryReplies(
      q => {
        read.sql = q.sql
        read.parameters = q.parameters
        return [
          { ...venue, id: 'ven_a', name: 'A Park' },
          { ...venue, id: 'ven_used', name: 'Used Park', of_leagues: true }
        ]
      },
      async db => {
        items = (
          await searchVenues(
            db,
            actor,
            { query, leagueIds: ['lea_e'] },
            services
          )
        ).map(item => [item.id, item.league, item.group])
      }
    )
    // Mocked again by the next call, a mock would outlive `restoreAll`.
    mock.restoreAll()
    return { ...read, items }
  }

  it('is what it claims or uses, alone, with no search', async () => {
    const { sql, parameters, items } = await listed('', {
      leagueIds: ['lea_e']
    })
    expect(sql).includes('from venue_claims')
    expect(sql).includes('added_field_ids || field_ids')
    expect(sql).not.includes('ilike')
    expect(parameters).deep.equals([['lea_e'], ['lea_e']])
    expect(items.map(([, league]) => league)).deep.equals([true, true])
  })

  it('leads the matches of a search, whoever claimed the others', async () => {
    const { sql, items } = await listed('park', { leagueIds: ['lea_e'] })
    expect(sql).includes('ilike')
    expect(sql).includes('order by "of_leagues" desc')
    expect(sql).includes('limit')
    expect(items).deep.equals([
      ['ven_used', true, 'unclaimed'],
      ['ven_a', false, 'unclaimed']
    ])
  })

  it('shows what a league uses only to its administrators', async () => {
    expect(
      (await listed('', { leagueIds: ['lea_other'] })).parameters
    ).deep.equals([['lea_e'], []])
    expect(
      (await listed('', { leagueIds: [], isAdmin: true })).parameters
    ).deep.equals([['lea_e'], ['lea_e']])
  })
})
