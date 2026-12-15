import { expect } from 'chai'
import { describe, it } from 'mocha'

import { asScheduleSetupChoice } from '../../common/seasonScheduling'
import { withQueryReplies } from '../../test/queryReplies'
import { saveScheduleSetup, setupFields } from './setup'

describe('separate scheduler constraint writes', () => {
  for (const request of [
    { seasonIds: [], fieldIds: ['field'] },
    { seasonIds: [], fieldIds: [], addedFieldIds: ['field'] }
  ]) {
    it(
      'refuses practice-only fields in ' + Object.keys(request).join(', '),
      async () => {
        await withQueryReplies(
          query => {
            if (query.sql.includes('from "venue_fields"'))
              return [{ id: 'field', name: 'Practice area', sizes: [] }]
            if (query.sql.startsWith('insert into'))
              throw new Error('Unexpected write')
            return []
          },
          async db => {
            const error = await saveScheduleSetup(
              db,
              'league',
              asScheduleSetupChoice(request)
            ).catch((caught: unknown) => caught)
            expect(String(error)).includes(
              'Practice area is for practices only'
            )
          }
        )
      }
    )
  }
  for (const withSelections of [true, false]) {
    it(`updates only the submitted columns (selections=${withSelections})`, async () => {
      const request = asScheduleSetupChoice(
        withSelections
          ? { seasonIds: ['season'], fieldIds: ['field'] }
          : { avoidHeadCoachConflicts: false }
      )
      let written = false
      await withQueryReplies(
        ({ sql }) => {
          if (sql.startsWith('insert into "league_schedule_setups"')) {
            const updates = sql.split('do update set ')[1]
            expect(updates.includes('"season_ids"')).equals(withSelections)
            expect(updates.includes('"field_ids"')).equals(withSelections)
            expect(updates.includes('"avoid_head_coach_conflicts"')).equals(
              !withSelections
            )
            written = true
          }
          if (sql.startsWith('select "id" from "seasons"'))
            return [{ id: 'season' }]
          if (
            sql.startsWith('select "id", "name", "sizes" from "venue_fields"')
          )
            return [{ id: 'field', name: 'Diamond', sizes: ['50/70'] }]
          if (sql.includes('from "league_schedule_setups"'))
            return [
              {
                season_ids: [],
                field_ids: [],
                avoid_head_coach_conflicts: false
              }
            ]
          return []
        },
        async db => {
          const result = await saveScheduleSetup(db, 'league', request)
          expect(result.avoidHeadCoachConflicts).equals(false)
          expect(written).equals(true)
        }
      )
    })
  }
})

describe('a run’s fields', () => {
  it('answers whether its venue alone names each field', async () => {
    const field = {
      venue_id: 'ven_one',
      venue_name: 'Example Park',
      sizes: [],
      starts_on: null,
      ends_on: null,
      deleted_at: null
    }
    await withQueryReplies(
      query => {
        if (query.sql.includes('from "venue_fields"')) {
          expect(query.sql).includes(
            `("venue_fields"."deleted_at" is null and "venue_fields"."name" = 'Main field' and not exists`
          )
          return [
            { ...field, id: 'fld_main', name: 'Main field', by_venue: true },
            {
              ...field,
              id: 'fld_north',
              name: 'North diamond',
              by_venue: false
            },
            // A row read without the column is named with its venue.
            { ...field, id: 'fld_south', name: 'South diamond' }
          ]
        }
        return []
      },
      async db => {
        const fields = await setupFields(
          db,
          'league',
          { venueIds: ['ven_one'], fieldIds: [], addedFieldIds: [] },
          { now: () => new Date('2027-01-01') }
        )
        expect(fields.map(each => [each.id, each.byVenue])).deep.equals([
          ['fld_main', true],
          ['fld_north', false],
          ['fld_south', false]
        ])
      }
    )
  })
  it('names the leagues whose claims count on a venue in order', async () => {
    const claim = {
      venue_id: 'ven_one',
      status: 'approved',
      approves_at: new Date('2026-12-01')
    }
    await withQueryReplies(
      query => {
        if (query.sql.includes('from "venue_fields"'))
          return [
            {
              id: 'fld_one',
              name: 'Field 1',
              venue_id: 'ven_one',
              venue_name: 'Example Park',
              sizes: ['50/70'],
              starts_on: null,
              ends_on: null,
              deleted_at: null,
              by_venue: false
            }
          ]
        if (query.sql.includes('from "venue_claims"'))
          return [
            { ...claim, league_id: 'lea_b', league_name: 'Demo League B' },
            { ...claim, league_id: 'lea_a', league_name: 'Demo League A' },
            // A pending claim still waiting does not count.
            {
              ...claim,
              status: 'pending',
              approves_at: new Date('2027-02-01'),
              league_id: 'lea_c',
              league_name: 'Demo League C'
            }
          ]
        return []
      },
      async db => {
        const [field] = await setupFields(
          db,
          'lea_a',
          { venueIds: ['ven_one'], fieldIds: [], addedFieldIds: [] },
          { now: () => new Date('2027-01-01') }
        )
        expect(field.ours).equals(true)
        expect(field.ownerNames).deep.equals(['Demo League A', 'Demo League B'])
      }
    )
  })
})
