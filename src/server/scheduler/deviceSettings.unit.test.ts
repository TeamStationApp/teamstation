import { mock } from 'node:test'

import { expect } from 'chai'
import { afterEach, describe, it } from 'mocha'

import { division } from '../../common/autoScheduler/fixtures.test'
import {
  boundedDivisionWindows,
  type ScheduleSettings
} from '../../common/divisionScheduling'
import { openAllDay } from '../../common/fieldAvailability'
import type { FieldChanges, VenueChanges } from '../../common/venues'
import { weeklyWindow } from '../../common/windowPeriods'
import { migrations } from '../../migrate/migrations'
import { withQueryReplies } from '../../test/queryReplies'
import { fieldFacts } from '../venues/fieldWarnings'
import * as ownership from '../venues/ownership'
import { updateField, updateVenue, type VenueServices } from '../venues/venues'
import {
  divisionScheduleSettings,
  saveDivisionScheduleSettings,
  scheduleSetup
} from './setup'

const hours = [{ weekday: 6, start: '08:00', end: '18:00' }]
/** The demo division's settings as a division saves them, exhibition count kept. */
const savedSettings = (): ScheduleSettings => ({
  ...division().settings,
  exhibitionGames: 1
})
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

describe('device scheduling persistence boundaries', () => {
  afterEach(() => {
    mock.restoreAll()
  })
  it('registers distinct migration steps in dependency order', () => {
    expect(new Set(migrations.map(item => item.name)).size).equals(
      migrations.length
    )
    // In order and together, wherever later migrations put them.
    const names = migrations.map(item => item.name)
    const first = names.indexOf('119deviceScheduling')
    expect(names.slice(first, first + 3)).deep.equals([
      '119deviceScheduling',
      '120devicePreviews',
      '121deviceResultHash'
    ])
  })
  it('retains dated windows in field facts, opens a field with none all day and keeps one that closes every day', async () => {
    for (const own of [null, [], windows, weeklyWindow([])]) {
      await withQueryReplies(
        [
          [
            'from "venue_fields"',
            [
              {
                ...venue,
                field_id: field.id,
                field_name: field.name,
                sizes: field.sizes,
                starts_on: null,
                ends_on: null,
                hours,
                windows: own,
                blackouts: [],
                deleted_at: null
              }
            ]
          ]
        ],
        async db => {
          const facts = (await fieldFacts(db, [field.id])).get(field.id)!
          expect(facts.availability.windows).deep.equals(
            own == null ? windows : own.length === 0 ? openAllDay() : own
          )
        }
      )
    }
  })
  it('writes selected fields, preserves omitted choices, drops stale stored fields and refuses unavailable added ones', async () => {
    const spans = [{ date: '2027-03-06', start: '09:00', end: '12:00' }]
    const open = savedSettings()
    const settings = {
      ...open,
      windows: boundedDivisionWindows(open.windows, open.startsOn, open.endsOn)
    }
    const row = {
      division_id: 'sea_demo',
      field_ids: ['fld_one'],
      field_size: '50/70',
      game_minutes: 90,
      buffer_minutes: 10,
      regular_games: 4,
      exhibition_games: 1,
      doubleheaders: 'ifNecessary',
      starts_on: settings.startsOn,
      ends_on: settings.endsOn,
      blackouts: [],
      windows: settings.windows,
      timed_blackouts: spans,
      max_games_on_weekdays: 2,
      max_games_on_weekend: 2,
      prefer_game_on: 'weekend'
    }
    for (const mode of [
      'chosen',
      'omitted',
      'empty',
      'size',
      'missing',
      'deleted',
      'incompatible',
      'addedMissing',
      'addedDeleted',
      'addedIncompatible',
      'addedPracticeOnly',
      'storedPracticeOnly'
    ]) {
      let wrote = false
      const added = mode.startsWith('added')
      const stored = { ...row, field_ids: added ? [] : row.field_ids }
      const wanted = {
        ...settings,
        ...(mode === 'chosen' ? { timedBlackouts: spans } : {}),
        fieldIds:
          mode === 'omitted' ? undefined : mode === 'empty' ? [] : ['fld_one'],
        fieldSize: mode === 'size' ? ('60/90' as const) : ('50/70' as const)
      }
      await withQueryReplies(
        query => {
          if (
            query.sql.startsWith('insert into "division_schedule_settings"')
          ) {
            wrote = true
            if (mode === 'chosen')
              expect(query.parameters).includes(JSON.stringify(spans))
            else expect(query.sql).not.includes('"timed_blackouts"')
            expect(query.parameters).deep.includes(
              mode === 'chosen' || mode === 'omitted' ? ['fld_one'] : []
            )
            return []
          }
          if (query.sql.includes('pg_advisory_xact_lock')) return []
          if (query.sql.includes('from "division_schedule_settings"'))
            return [stored]
          if (query.sql.includes('from "divisions"'))
            return [
              {
                id: 'sea_demo',
                league_id: 'lea_demo',
                year: 2027,
                starts_on: settings.startsOn,
                ends_on: settings.endsOn
              }
            ]
          if (query.sql.includes('from "venue_fields"'))
            return /missing/i.test(mode)
              ? []
              : [
                  {
                    id: field.id,
                    name: 'Practice area',
                    sizes: mode.endsWith('PracticeOnly')
                      ? []
                      : /incompatible/i.test(mode)
                        ? ['60/90']
                        : ['50/70'],
                    deleted_at: /deleted/i.test(mode) ? new Date() : null
                  }
                ]
          throw new Error(query.sql)
        },
        async db => {
          if (added || mode === 'storedPracticeOnly') {
            const error = await saveDivisionScheduleSettings(
              db,
              'sea_demo',
              wanted
            ).catch((error: unknown) => error)
            expect(error).instanceOf(Error)
            if (mode.endsWith('PracticeOnly'))
              expect(String(error)).includes(
                'Practice area is for practices only'
              )
            expect(wrote).equals(false)
          } else {
            const saved = await saveDivisionScheduleSettings(
              db,
              'sea_demo',
              wanted
            )
            expect(saved.settings.timedBlackouts).deep.equals(spans)
            expect(wrote).equals(true)
          }
        }
      )
    }
  })
  it('dates a division by its windows, and ends and cuts an older client’s open windows to the dates it sends', async () => {
    const settings = {
      ...savedSettings(),
      fieldIds: [],
      startsOn: '2027-01-01',
      endsOn: '2027-12-31',
      windows: [
        { from: '2027-04-01', until: '2027-04-30', hours },
        { from: '2027-06-01', until: '2027-06-15', hours }
      ]
    }
    const writes: unknown[][] = []
    await withQueryReplies(
      query => {
        if (query.sql.includes('pg_advisory_xact_lock')) return []
        if (query.sql.startsWith('insert into "division_schedule_settings"')) {
          writes.push([...query.parameters])
          return []
        }
        if (query.sql.includes('from "division_schedule_settings"')) return []
        if (query.sql.includes('from "league_schedule_setups"')) return []
        if (query.sql.includes('from "divisions"'))
          return [
            {
              id: 'sea_demo',
              league_id: 'lea_demo',
              year: 2027,
              starts_on: settings.startsOn,
              ends_on: settings.endsOn
            }
          ]
        throw new Error(query.sql)
      },
      async db => {
        await saveDivisionScheduleSettings(db, 'sea_demo', settings)
        // An older app's window after the dates it sends would vanish, so it
        // is refused and nothing is written.
        const lost = await saveDivisionScheduleSettings(db, 'sea_demo', {
          ...settings,
          endsOn: '2027-06-15',
          windows: [...settings.windows, { from: '2027-07-01', hours }]
        }).catch((error: unknown) => error)
        expect(String(lost)).includes('end date within the division')
        expect(writes).has.length(1)
        await saveDivisionScheduleSettings(db, 'sea_demo', {
          ...settings,
          startsOn: '2027-03-15',
          endsOn: '2027-05-20',
          windows: [
            { from: '0001-01-01', hours },
            { from: '2027-05-01', hours }
          ]
        })
      }
    )
    expect(writes[0]).includes('2027-04-01')
    expect(writes[0]).includes('2027-06-15')
    expect(writes[0]).not.includes('2027-01-01')
    expect(writes[0]).not.includes('2027-12-31')
    expect(writes[1]).includes('2027-03-15')
    expect(writes[1]).includes('2027-05-20')
    const stored = JSON.parse(
      String(writes[1].find(value => String(value).startsWith('[{')))
    )
    expect(stored).deep.equals([
      { from: '2027-03-15', until: '2027-04-30', hours },
      { from: '2027-05-01', until: '2027-05-20', hours }
    ])
  })
  it('refuses an older app’s change of only the dates its windows set', async () => {
    const windows = [{ from: '2027-04-01', until: '2027-06-30', hours }]
    const stored = {
      division_id: 'sea_demo',
      field_ids: [],
      field_size: '50/70',
      game_minutes: 90,
      buffer_minutes: 10,
      regular_games: 4,
      exhibition_games: 1,
      doubleheaders: 'ifNecessary',
      starts_on: '2027-04-01',
      ends_on: '2027-06-30',
      blackouts: [],
      windows,
      max_games_on_weekdays: 1,
      max_games_on_weekend: 1,
      prefer_game_on: 'weekend'
    }
    let wrote = 0
    await withQueryReplies(
      query => {
        if (query.sql.includes('pg_advisory_xact_lock')) return []
        if (query.sql.startsWith('insert into "division_schedule_settings"')) {
          wrote++
          return []
        }
        if (query.sql.includes('from "division_schedule_settings"'))
          return [stored]
        if (query.sql.includes('from "divisions"'))
          return [
            {
              id: 'sea_demo',
              league_id: null,
              year: 2027,
              starts_on: '2027-03-01',
              ends_on: '2027-08-31'
            }
          ]
        throw new Error(query.sql)
      },
      async db => {
        const settings = {
          ...savedSettings(),
          fieldIds: [],
          startsOn: '2027-04-01',
          endsOn: '2027-06-30',
          windows
        }
        const moved = await saveDivisionScheduleSettings(db, 'sea_demo', {
          ...settings,
          endsOn: '2027-08-31'
        }).catch((error: unknown) => error)
        expect(String(moved)).includes('Update the app to change them')
        expect(wrote).equals(0)
        // Unchanged dates, or new windows, save.
        await saveDivisionScheduleSettings(db, 'sea_demo', settings)
        await saveDivisionScheduleSettings(db, 'sea_demo', {
          ...settings,
          endsOn: '2027-08-31',
          windows: [{ ...windows[0], until: '2027-08-31' }]
        })
        expect(wrote).equals(2)
      }
    )
  })
  it('gives a division never saved the fields its league chose for runs, in its size', async () => {
    await withQueryReplies(
      query => {
        if (query.sql.includes('from "division_schedule_settings"')) return []
        if (query.sql.includes('from "league_schedule_setups"'))
          return [
            { league_id: 'lea_demo', field_ids: ['fld_big', 'fld_small'] }
          ]
        if (query.sql.includes('from "venue_fields"'))
          return [
            { id: 'fld_big', sizes: ['60/90'] },
            { id: 'fld_small', sizes: ['46/60'] }
          ]
        if (query.sql.includes('from "divisions"'))
          return [
            {
              id: 'sea_demo',
              league_id: 'lea_demo',
              year: 2027,
              starts_on: '2027-03-01',
              ends_on: '2027-06-30'
            }
          ]
        throw new Error(query.sql)
      },
      async db => {
        const found = await divisionScheduleSettings(db, 'sea_demo')
        expect(found.saved).equals(false)
        // The default size is 46/60, so only that field.
        expect(found.settings.fieldIds).deep.equals(['fld_small'])
      }
    )
  })
  it('lists the union of division selections and legacy run selections', async () => {
    await withQueryReplies(
      query => {
        if (query.sql.includes('from "league_schedule_setups"'))
          return [
            {
              division_ids: ['sea_demo'],
              field_ids: ['legacy', 'practice'],
              added_field_ids: ['practice']
            }
          ]
        if (query.sql.includes('from "divisions"'))
          return [
            {
              id: 'sea_demo',
              name: 'Demo',
              year: 2027,
              timezone: 'UTC',
              league_id: 'league',
              starts_on: '2027-03-01',
              ends_on: '2027-06-30'
            }
          ]
        if (query.sql.includes('from "division_schedule_sends"'))
          return [
            {
              division_id: 'sea_demo',
              changed_at: new Date('2027-04-15T16:00:00Z'),
              sent_at: new Date('2027-04-10T15:00:00Z')
            }
          ]
        if (query.sql.includes('from "division_schedule_settings"'))
          return [
            {
              division_id: 'sea_demo',
              field_ids: ['fld_one', 'practice'],
              field_size: '50/70',
              windows,
              blackouts: [],
              starts_on: '2027-03-01',
              ends_on: '2027-06-30'
            }
          ]
        if (query.sql.includes('from "venue_fields"')) {
          expect(query.parameters).includes.members(['legacy', 'fld_one'])
          return [
            { ...field, venue_name: venue.name },
            { ...field, id: 'legacy', venue_name: venue.name },
            { ...field, id: 'practice', sizes: [], venue_name: venue.name }
          ]
        }
        return []
      },
      async db => {
        const setup = await scheduleSetup(db, 'league')
        expect(setup.fields.map(item => item.id)).deep.equals([
          'fld_one',
          'legacy',
          'practice'
        ])
        expect(setup.divisions[0]).includes({
          changedAt: '2027-04-15T16:00:00.000Z',
          sentAt: '2027-04-10T15:00:00.000Z'
        })
        expect(setup.fieldIds).deep.equals(['legacy'])
        expect(setup.addedFieldIds).deep.equals([])
        expect(setup.divisions[0].settings.fieldIds).deep.equals(['fld_one'])
        // The division's own dates, which bound windows copied into it.
        expect(setup.divisions[0].divisionDates).deep.equals({
          startsOn: '2027-03-01',
          endsOn: '2027-06-30'
        })
      }
    )
  })
  it('stores dated and legacy venue/field updates and notifies dependent games, including inheritance and closure', async () => {
    mock.method(ownership, 'requireVenueEditor', async () => undefined)
    mock.method(ownership, 'settleClaims', async () => [])
    mock.method(ownership, 'liveClaims', async () => [])
    mock.method(ownership, 'describeClaims', async () => ({
      owners: [],
      claims: []
    }))
    mock.method(ownership, 'venueRights', async () => ({ canEdit: true }))
    for (const [kind, changes] of [
      ['venue', { defaultWindows: windows }],
      ['venue', { defaultHours: hours }],
      ['venue', { defaultWindows: [] }],
      ['field', { windows }],
      ['field', { windows: null }],
      ['field', { windows: [] }],
      ['field', { hours }],
      ['field', { hours: null }]
    ] as const) {
      let notified = false
      let wrote = false
      await withQueryReplies(
        query => {
          if (query.sql.startsWith('update ')) {
            wrote = true
            expect(query.sql).includes(
              kind === 'venue' ? '"default_windows"' : '"windows"'
            )
            // Legacy readers of the hours columns see the hours in use.
            expect(query.sql).includes(
              kind === 'venue' ? '"default_hours"' : '"hours"'
            )
            return []
          }
          if (query.sql.includes('from "venue_fields"')) return [field]
          if (query.sql.includes('from "venues"')) return [venue]
          if (query.sql.includes('pg_advisory_xact_lock')) return []
          // No claim has matured, so none is settled.
          if (query.sql.includes('from "venue_claims"')) return []
          throw new Error(query.sql)
        },
        async db => {
          const notify = async (): Promise<void> => {
            notified = true
          }
          if (kind === 'venue')
            await updateVenue(
              db,
              actor,
              venue.id,
              changes as VenueChanges,
              services,
              notify
            )
          else
            await updateField(
              db,
              actor,
              venue.id,
              field.id,
              changes as FieldChanges,
              services,
              notify
            )
        }
      )
      expect(wrote).equals(true)
      expect(notified).equals(true)
    }
  })
  it('writes the legacy hours of the period in force on the venue’s own date', async () => {
    mock.method(ownership, 'requireVenueEditor', async () => undefined)
    mock.method(ownership, 'settleClaims', async () => [])
    mock.method(ownership, 'liveClaims', async () => [])
    mock.method(ownership, 'describeClaims', async () => ({
      owners: [],
      claims: []
    }))
    mock.method(ownership, 'venueRights', async () => ({ canEdit: true }))
    const june = [{ weekday: 6, start: '10:00', end: '12:00' }]
    const split = [
      { from: '2027-05-01', until: '2027-05-31', hours },
      { from: '2027-06-01', until: '2027-06-30', hours: june }
    ]
    // 1 PM UTC on May 31 is already June 1 in Auckland.
    const late = {
      ...services,
      clock: { now: () => new Date('2027-05-31T13:00:00Z') }
    }
    let stored: unknown
    await withQueryReplies(
      query => {
        if (query.sql.startsWith('update "venues"')) {
          stored = query.parameters.find(
            value =>
              typeof value === 'string' && value.startsWith('[{"weekday"')
          )
          return []
        }
        if (query.sql.includes('from "venue_fields"')) return []
        if (query.sql.includes('from "venues"'))
          return [{ ...venue, timezone: 'Pacific/Auckland' }]
        return []
      },
      async db => {
        await updateVenue(db, actor, venue.id, { defaultWindows: split }, late)
      }
    )
    expect(JSON.parse(String(stored))).deep.equals(june)
  })
  it('refuses a legacy hours write over dated windows instead of losing them', async () => {
    mock.method(ownership, 'requireVenueEditor', async () => undefined)
    const datedWindows = [
      { from: '2027-03-01', until: '2027-05-31', hours },
      { from: '2027-06-01', hours: [] }
    ]
    for (const kind of ['venue', 'field'] as const) {
      let wrote = false
      await withQueryReplies(
        query => {
          if (query.sql.startsWith('update ')) wrote = true
          if (query.sql.includes('from "venue_fields"'))
            return [{ ...field, windows: datedWindows }]
          if (query.sql.includes('from "venues"'))
            return [{ ...venue, default_windows: datedWindows }]
          return []
        },
        async db => {
          const error = await (
            kind === 'venue'
              ? updateVenue(
                  db,
                  actor,
                  venue.id,
                  { defaultHours: hours },
                  services
                )
              : updateField(db, actor, venue.id, field.id, { hours }, services)
          ).catch((caught: unknown) => caught)
          expect(String(error)).includes('dated time windows')
        }
      )
      expect(wrote).equals(false)
    }
  })
})
