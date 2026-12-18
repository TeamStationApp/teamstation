import { expect } from 'chai'
import { sql } from 'kysely'
import { describe, it } from 'mocha'

import { fieldWindows, wallInstant } from '../../common/fieldAvailability'
import { migration119DeviceScheduling } from '../../migrate/migrations/119deviceScheduling'
import { migration142OpenByDefault } from '../../migrate/migrations/142openByDefault'
import { withSeasonNames } from '../../migrate/testDatabase'
import {
  api,
  autoSchedulerFixture,
  seedThrough
} from '../../test/autoSchedulerFixture'
import { googlePlacesStub } from '../../test/googlePlacesStub'
import { googlePlaces } from '../location/googlePlaces'
import { divisionScheduleSettings } from '../scheduler/setup'
import { fieldFacts } from '../venues/fieldWarnings'

// Uses isolated fixture databases; no production data.
describe('device scheduler constraints persistence', function () {
  this.timeout(60000)
  it('round-trips field choices and dated inheritance, rejecting incompatible choices', async () => {
    const places = await googlePlacesStub()
    const fx = await autoSchedulerFixture(undefined, {
      cityLookup: googlePlaces({ apiKey: 'test', baseUrl: places.baseUrl })
    })
    try {
      const { venueId, fieldId } = await seedThrough(fx, 'E7')
      const settings = await divisionScheduleSettings(fx.f.h.db, fx.f.divisionA)
      expect(settings.settings.fieldIds).deep.equals([fieldId])
      await api(fx, 101, 'PUT', `/venues/${venueId}`, {
        defaultWindows: [
          {
            from: '2027-03-01',
            until: '2027-03-06',
            hours: [{ weekday: 6, start: '08:00', end: '12:00' }]
          },
          {
            from: '2027-03-20',
            hours: [{ weekday: 6, start: '18:00', end: '22:00' }]
          }
        ]
      })
      await api(fx, 101, 'PUT', `/venues/${venueId}/fields/${fieldId}`, {
        windows: null
      })
      let availability = (await fieldFacts(fx.f.h.db, [fieldId!])).get(
        fieldId!
      )!.availability
      expect(fieldWindows(availability, '2027-03-06')).length(1)
      expect(fieldWindows(availability, '2027-03-13')).length(0)
      expect(fieldWindows(availability, '2027-03-20')).length(1)
      // No date windows of its own: open all day, whatever the venue's.
      await api(fx, 101, 'PUT', `/venues/${venueId}/fields/${fieldId}`, {
        windows: []
      })
      availability = (await fieldFacts(fx.f.h.db, [fieldId!])).get(
        fieldId!
      )!.availability
      for (const date of ['2027-03-13', '2027-03-20'])
        expect(fieldWindows(availability, date), date).deep.equals([
          {
            start: wallInstant(date, '00:00', availability.timezone),
            end: wallInstant(date, '24:00', availability.timezone)
          }
        ])
      // A window with every day off still closes its dates.
      await api(fx, 101, 'PUT', `/venues/${venueId}/fields/${fieldId}`, {
        windows: [{ from: '2027-03-01', hours: [] }]
      })
      availability = (await fieldFacts(fx.f.h.db, [fieldId!])).get(
        fieldId!
      )!.availability
      expect(fieldWindows(availability, '2027-03-20')).length(0)
      await api(
        fx,
        101,
        'PUT',
        `/divisions/${fx.f.divisionA}/schedule-settings`,
        {
          ...settings.settings,
          fieldSize: '60/90'
        }
      )
      const changed = await divisionScheduleSettings(fx.f.h.db, fx.f.divisionA)
      expect(changed.settings.fieldIds).deep.equals([])
      const response = await fx.f.h.request(
        'PUT',
        `/divisions/${fx.f.divisionA}/schedule-settings`,
        { ...changed.settings, fieldIds: [fieldId] },
        101
      )
      expect(response.status).equals(400)
    } finally {
      await fx.f.h.close()
      await places.close()
    }
  })

  it('backfills weekly hours and historical preview JSON without changing options', async () => {
    const places = await googlePlacesStub()
    const fx = await autoSchedulerFixture(undefined, {
      cityLookup: googlePlaces({ apiKey: 'test', baseUrl: places.baseUrl })
    })
    try {
      const { fieldId } = await seedThrough(fx, 'E7')
      const db = fx.f.h.db
      const hours = [{ weekday: 6, start: '08:00', end: '12:00' }]
      // 119's and 142's SQL read the tables and preview JSON as they were before 143:
      // the preview is stored as it was then, and 143 renames it after.
      await withSeasonNames(
        async text => await sql.raw(text).execute(db),
        async () => {
          // The park, made with no hours, holds no windows, which 119's rollback
          // cannot say as weekly hours until 142's puts its window back.
          await sql.raw(migration142OpenByDefault.down).execute(db)
          await sql.raw(migration119DeviceScheduling.down).execute(db)
          const oldInput = {
            engine: {
              seasons: [
                { id: fx.f.divisionA, settings: { fieldSize: '50/70' } }
              ],
              fields: [
                {
                  id: fieldId,
                  sizes: ['50/70'],
                  availability: { hours }
                }
              ]
            }
          }
          await db
            .insertInto('schedule_previews')
            .values({
              id: 'spv_legacy',
              league_id: fx.f.leagueA,
              created_by: (
                await db
                  .selectFrom('users')
                  .select('id')
                  .executeTakeFirstOrThrow()
              ).id,
              mode: 'full',
              input: JSON.stringify(oldInput),
              options: '[]',
              blocking: null,
              status: 'published',
              published_at: new Date(),
              published_option: 0,
              removed_games: 0
            })
            .execute()
          await sql.raw(migration119DeviceScheduling.up).execute(db)
          await sql.raw(migration142OpenByDefault.up).execute(db)
        }
      )
      const row = await db
        .selectFrom('schedule_previews')
        .selectAll()
        .where('id', '=', 'spv_legacy')
        .executeTakeFirstOrThrow()
      const snap = row.input as {
        engine: {
          divisions: Array<{ settings: { fieldIds: string[] } }>
          fields: Array<{ availability: { windows: unknown[] } }>
        }
      }
      expect(snap.engine.divisions[0].settings.fieldIds).deep.equals([fieldId])
      expect(snap.engine.fields[0].availability.windows).deep.equals([
        { from: '0001-01-01', hours }
      ])
      expect(row.status).equals('published')
      expect(row.options).deep.equals([])
      expect(
        (await divisionScheduleSettings(db, fx.f.divisionA)).settings.fieldIds
      ).deep.equals([fieldId])
    } finally {
      await fx.f.h.close()
      await places.close()
    }
  })
})
