import { expect } from 'chai'
import type { CompiledQuery } from 'kysely'
import { describe, it } from 'mocha'

import {
  asScheduleSetupChoice,
  type ScheduleSetupChoice
} from '../../common/divisionScheduling'
import { withQueryReplies } from '../../test/queryReplies'
import { saveScheduleSetup, setupFields } from './setup'

/** A choice of divisions, fields or the constraint, as a save's body reads. */
function choiceOf(body: unknown): ScheduleSetupChoice {
  const choice = asScheduleSetupChoice(body)
  if ('crossSchedule' in choice) throw new Error('Expected a choice')
  return choice
}

describe('separate scheduler constraint writes', () => {
  it('refuses a practice-only field in the run’s game choice', async () => {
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
          choiceOf({ divisionIds: [], fieldIds: ['field'] })
        ).catch((caught: unknown) => caught)
        expect(String(error)).includes('Practice area is for practices only')
      }
    )
  })
  for (const withSelections of [true, false]) {
    it(`updates only the submitted columns (selections=${withSelections})`, async () => {
      const request = choiceOf(
        withSelections
          ? { divisionIds: ['division'], fieldIds: ['field'] }
          : { avoidHeadCoachConflicts: false }
      )
      let written = false
      await withQueryReplies(
        ({ sql }) => {
          if (sql.startsWith('insert into "league_schedule_setups"')) {
            const updates = sql.split('do update set ')[1]
            expect(updates.includes('"division_ids"')).equals(withSelections)
            expect(updates.includes('"field_ids"')).equals(withSelections)
            expect(updates.includes('"avoid_head_coach_conflicts"')).equals(
              !withSelections
            )
            written = true
          }
          if (sql.startsWith('select "id" from "divisions"'))
            return [{ id: 'division' }]
          if (
            sql.startsWith(
              'select "id", "name", "sizes", "venue_id" from "venue_fields"'
            )
          )
            return [
              {
                id: 'field',
                name: 'Diamond',
                sizes: ['50/70'],
                venue_id: 'venue'
              }
            ]
          if (sql.includes('from "league_schedule_setups"'))
            return [
              {
                division_ids: [],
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

/** A field of the setup's world: its venue, and no sizes for practices only. */
interface WorldField {
  id: string
  name: string
  venue_id: string
  sizes: string[]
}
const practiceArea: WorldField = {
  id: 'fld_practice',
  name: 'Practice area',
  venue_id: 'ven_bay',
  sizes: []
}
const diamond: WorldField = {
  id: 'fld_diamond',
  name: 'Diamond',
  venue_id: 'ven_harbor',
  sizes: ['50/70']
}
const ownDiamond: WorldField = {
  id: 'fld_own',
  name: 'Field 1',
  venue_id: 'ven_own',
  sizes: ['50/70']
}

/**
 * What a setup save wrote: the row's columns, and each division list it cut;
 * and how often it read the league's claims before writing.
 */
interface Written {
  row?: Record<string, unknown>
  cuts: Array<{ table: string; dropped: unknown; league: unknown }>
  claimReads: number
}

/** The columns an insert sets, by name. */
function inserted(query: CompiledQuery): Record<string, unknown> {
  const columns = /\(([^)]+)\) values/.exec(query.sql)![1]
  return Object.fromEntries(
    columns
      .split(', ')
      .map((name, i) => [name.replaceAll('"', ''), query.parameters[i]])
  )
}

/**
 * Saves a choice over a league whose added list held `before`, and whose run
 * chose `run`, or that has no setup yet (`before` null), among these fields,
 * owning `ven_own`, and answers what the save wrote.
 */
async function saveOver(
  before: string[] | null,
  choice: Record<string, unknown>,
  run: string[] = []
): Promise<Written> {
  const fields = [practiceArea, diamond, ownDiamond]
  const named = (query: CompiledQuery): WorldField[] =>
    fields.filter(field => query.parameters.includes(field.id))
  const written: Written = { cuts: [], claimReads: 0 }
  await withQueryReplies(
    query => {
      const { sql } = query
      if (sql.startsWith('insert into "league_schedule_setups"')) {
        written.row = inserted(query)
        return []
      }
      if (sql.startsWith('update ')) {
        expect(sql).includes(
          '"division_id" in (select "id" from "divisions" where "league_id" = $'
        )
        // Only the divisions whose choices hold a field taken off.
        expect(sql).matches(/ and field_ids && \$3::text\[\]$/)
        expect(query.parameters[2]).deep.equals(query.parameters[0])
        written.cuts.push({
          table: /^update "(\w+)"/.exec(sql)![1],
          dropped: query.parameters[0],
          league: query.parameters[1]
        })
        return []
      }
      if (
        sql.startsWith(
          'select "added_field_ids", "field_ids" from "league_schedule_setups"'
        )
      )
        return before == null
          ? []
          : [{ added_field_ids: before, field_ids: run }]
      if (
        sql.startsWith(
          'select "id", "name", "sizes", "venue_id" from "venue_fields"'
        )
      )
        return named(query)
      if (sql.startsWith('select "id", "venue_id" from "venue_fields"'))
        return named(query).map(field => ({
          id: field.id,
          venue_id: field.venue_id
        }))
      if (sql.startsWith('select * from "venue_claims"')) {
        // The save's own reads, before its write; the answer reads its own.
        if (written.row == null) written.claimReads++
        return [
          {
            venue_id: 'ven_own',
            league_id: 'league',
            status: 'approved',
            approves_at: new Date('2026-01-01')
          }
        ]
      }
      if (sql.startsWith('select "id" from "divisions"'))
        return [{ id: 'division' }]
      return []
    },
    async db => {
      await saveScheduleSetup(db, 'league', choiceOf(choice))
    }
  )
  return written
}

describe('practice-only fields in the league’s list', () => {
  it('keeps one already listed on a save that names its removals', async () => {
    const written = await saveOver([practiceArea.id, diamond.id], {
      divisionIds: ['division'],
      fieldIds: [diamond.id],
      addedFieldIds: [],
      removedFieldIds: []
    })
    expect(written.row?.added_field_ids).deep.equals([
      practiceArea.id,
      diamond.id
    ])
    expect(written.cuts).deep.equals([])
  })

  it('keeps one already listed on an older client’s whole list, which never held it', async () => {
    const written = await saveOver([practiceArea.id, diamond.id], {
      divisionIds: ['division'],
      fieldIds: [diamond.id],
      addedFieldIds: [diamond.id]
    })
    expect(written.row?.added_field_ids).deep.equals([
      diamond.id,
      practiceArea.id
    ])
    // A sized field the whole list leaves out is taken off it, as before.
    const dropped = await saveOver([practiceArea.id, diamond.id], {
      divisionIds: ['division'],
      fieldIds: [],
      addedFieldIds: []
    })
    expect(dropped.row?.added_field_ids).deep.equals([practiceArea.id])
  })

  it('takes one in addedFieldIds, for practices', async () => {
    const written = await saveOver([], {
      divisionIds: [],
      fieldIds: [],
      addedFieldIds: [practiceArea.id],
      removedFieldIds: []
    })
    expect(written.row?.added_field_ids).deep.equals([practiceArea.id])
  })
})

describe('a field taken off the league’s list by name', () => {
  it('leaves every division’s game and practice fields, one statement each, and an owned field stays', async () => {
    const written = await saveOver([diamond.id, practiceArea.id], {
      divisionIds: ['division'],
      fieldIds: [],
      addedFieldIds: [],
      removedFieldIds: [diamond.id, ownDiamond.id]
    })
    expect(written.row?.added_field_ids).deep.equals([practiceArea.id])
    expect(written.cuts).deep.equals([
      {
        table: 'division_schedule_settings',
        dropped: [diamond.id],
        league: 'league'
      },
      {
        table: 'division_practice_settings',
        dropped: [diamond.id],
        league: 'league'
      }
    ])
    const owned = await saveOver([], {
      divisionIds: ['division'],
      fieldIds: [],
      addedFieldIds: [],
      removedFieldIds: [ownDiamond.id]
    })
    expect(owned.cuts).deep.equals([])
  })
})

describe('a run choice read before a field was turned off', () => {
  /** A division's checkbox, resending the run as its screen last read it. */
  const toggle = {
    divisionIds: ['division'],
    fieldIds: [diamond.id, ownDiamond.id],
    addedFieldIds: [],
    removedFieldIds: []
  }

  it('does not put another venue’s field back, and keeps the league’s own', async () => {
    // Turned off: neither the list nor the run holds the diamond any more.
    const written = await saveOver([], toggle)
    expect(written.row?.field_ids).deep.equals([ownDiamond.id])
    expect(written.row?.added_field_ids).deep.equals([])
    expect(written.cuts).deep.equals([])
    expect(written.claimReads).equals(1)
    // A league with no setup yet lists nothing and has chosen nothing.
    const first = await saveOver(null, toggle)
    expect(first.row?.field_ids).deep.equals([ownDiamond.id])
  })

  it('keeps a field the list holds, the run chose, or the save adds', async () => {
    for (const [before, run, added] of [
      [[diamond.id], [], []],
      [[], [diamond.id], []],
      [[], [], [diamond.id]]
    ]) {
      const written = await saveOver(
        before,
        { ...toggle, addedFieldIds: added },
        run
      )
      expect(written.row?.field_ids, JSON.stringify([before, run])).deep.equals(
        [diamond.id, ownDiamond.id]
      )
      // The league's own field, in neither list, reads its claims once.
      expect(written.claimReads).equals(1)
    }
  })

  it('reads the league’s claims once when it also takes a field off', async () => {
    const written = await saveOver([practiceArea.id], {
      ...toggle,
      removedFieldIds: [practiceArea.id]
    })
    expect(written.row?.field_ids).deep.equals([ownDiamond.id])
    expect(written.cuts.map(cut => cut.dropped)).deep.equals([
      [practiceArea.id],
      [practiceArea.id]
    ])
    expect(written.claimReads).equals(1)
  })

  it('reads no claims when every chosen field is listed or chosen already', async () => {
    const written = await saveOver([diamond.id], {
      ...toggle,
      fieldIds: [diamond.id]
    })
    expect(written.row?.field_ids).deep.equals([diamond.id])
    expect(written.claimReads).equals(0)
  })

  it('takes an older client’s whole list as it is', async () => {
    const written = await saveOver([], {
      divisionIds: ['division'],
      fieldIds: [diamond.id],
      addedFieldIds: []
    })
    expect(written.row?.field_ids).deep.equals([diamond.id])
    expect(written.claimReads).equals(0)
  })
})
