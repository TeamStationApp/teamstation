import assert from 'node:assert/strict'
import { mock } from 'node:test'

import { expect } from 'chai'
import { afterEach, describe, it } from 'mocha'

import { forbidden } from '../../common/errors'
import {
  asPracticeSettings,
  type PracticeSettings
} from '../../common/practiceSettings'
import { withQueryReplies } from '../../test/queryReplies'
import * as rights from '../groups/rights'
import {
  practiceSettingsOf,
  practiceSettingsOfAll,
  savePracticeSettings
} from './practiceSettings'
import * as setup from './setup'

const admin = { userId: 'owner', isAdmin: false, scopes: [] }
/** A window as an older app sends it: with no practice values of its own. */
const bare = {
  from: '2027-01-02',
  until: '2027-02-28',
  hours: [],
  weekdayPractices: 1,
  weekendPractices: 0
}
const chosen = asPracticeSettings({
  fieldIds: ['practice-area', 'diamond'],
  blocks: [{ ...bare, practiceMinutes: 120, sameSlot: false, shareTeams: 2 }],
  blackouts: ['2027-01-18', '2027-01-19'],
  timedBlackouts: [{ date: '2027-02-01', start: '16:00', end: '17:30' }],
  teamPreferences: {
    hawks: [{ weekday: 2, on: true, start: '16:30', end: '19:00' }]
  },
  fieldRanks: { diamond: 4.9 }
})
const nothing = asPracticeSettings({ fieldRanks: {} })
const stored = {
  division_id: 'division',
  field_ids: chosen.fieldIds,
  blocks: chosen.blocks,
  // A date column can answer with dates, in any order.
  blackouts: [new Date(2027, 0, 19), '2027-01-18'],
  timed_blackouts: chosen.timedBlackouts,
  team_preferences: chosen.teamPreferences,
  field_ranks: chosen.fieldRanks
}

describe('practice settings storage', () => {
  afterEach(() => {
    mock.restoreAll()
  })
  it('reads defaults without a row and the saved configuration with one', async () => {
    for (const saved of [false, true]) {
      await withQueryReplies(
        query => {
          expect(query.parameters).deep.equals(['division'])
          expect(query.sql).includes('"blackouts", "timed_blackouts"')
          expect(query.sql).includes('"team_preferences", "field_ranks"')
          return saved ? [stored] : []
        },
        async db => {
          expect(await practiceSettingsOf(db, 'division')).deep.equals(
            saved ? chosen : nothing
          )
        }
      )
    }
  })
  it('reads every division’s settings at once, the defaults for one that saved none, and nothing for none', async () => {
    let reads = 0
    await withQueryReplies(
      query => {
        reads++
        expect(query.parameters).deep.equals(['division', 'other'])
        return [stored]
      },
      async db => {
        expect(await practiceSettingsOfAll(db, [])).deep.equals(new Map())
        expect([
          ...(await practiceSettingsOfAll(db, ['division', 'other']))
        ]).deep.equals([
          ['division', chosen],
          ['other', nothing]
        ])
      }
    )
    expect(reads).equals(1)
  })
  it('locks the league, checks live fields including practice-only fields, and upserts one whole configuration', async () => {
    const check = mock.method(
      rights,
      'requireGroupAdmin',
      async () => undefined
    )
    for (const selected of [chosen, nothing]) {
      const steps: string[] = []
      await withQueryReplies(
        query => {
          if (query.sql.includes('from "divisions"'))
            return [{ id: 'division', league_id: 'league' }]
          if (query.sql.includes('pg_advisory_xact_lock')) {
            expect(query.parameters).deep.includes(['schedule-setup:league'])
            steps.push('lock')
            return []
          }
          if (query.sql.includes('from "division_teams"')) {
            expect(query.parameters).deep.equals(['division', true, 'division'])
            steps.push('teams')
            return [{ team_id: 'hawks' }, { team_id: 'owls' }]
          }
          if (query.sql.includes('from "venue_fields"')) {
            expect(query.sql).includes('"deleted_at" is null')
            expect(query.sql).includes('for share')
            expect(query.sql).includes('"venue_id"')
            expect(query.sql).not.includes('sizes')
            steps.push('fields')
            return selected.fieldIds.map(id => ({ id, venue_id: 'ven_park' }))
          }
          if (query.sql.includes('from "venue_claims"')) {
            steps.push('claims')
            return []
          }
          if (query.sql.includes('from "league_schedule_setups"')) {
            steps.push('setup')
            return [{ added_field_ids: ['diamond'] }]
          }
          if (query.sql.startsWith('insert into "league_schedule_setups"')) {
            steps.push('join')
            return []
          }
          if (
            query.sql.startsWith('insert into "division_practice_settings"')
          ) {
            expect(query.sql).includes('on conflict ("division_id") do update')
            expect(query.parameters).includes(JSON.stringify(selected.blocks))
            // Both blackout lists, the preferred times and the field
            // priorities are written whole,
            // empty ones too, in a new row and over a stored one alike.
            const lists = {
              team_preferences: JSON.stringify(selected.teamPreferences),
              field_ranks: JSON.stringify(selected.fieldRanks),
              blackouts: selected.blackouts,
              timed_blackouts: JSON.stringify(selected.timedBlackouts)
            }
            const [inserted, updated] = query.sql.split('do update set')
            const columns = /\(([^)]+)\) values/.exec(inserted)![1]
            expect(
              Object.fromEntries(
                columns
                  .split(', ')
                  .map((name, i) => [
                    name.replaceAll('"', ''),
                    query.parameters[i]
                  ])
              )
            ).deep.includes(lists)
            expect(
              Object.fromEntries(
                [...updated.matchAll(/"(\w+)" = \$(\d+)/g)].map(
                  ([, name, at]) => [name, query.parameters[Number(at) - 1]]
                )
              )
            ).deep.includes(lists)
            steps.push('write')
            return []
          }
          throw new Error(query.sql)
        },
        async db => {
          expect(
            await savePracticeSettings(db, admin, 'division', selected)
          ).deep.equals(selected)
          expect(check.mock.calls.at(-1)?.arguments.slice(1)).deep.equals([
            admin,
            { kind: 'league', id: 'league' }
          ])
        }
      )
      expect(steps).deep.equals(
        selected === chosen
          ? ['lock', 'teams', 'fields', 'claims', 'setup', 'join', 'write']
          : ['lock', 'write']
      )
    }
  })
  it('fills what an older app leaves out from the stored window with the same first day, else from its division-wide values, and keeps the stored preferred times', async () => {
    mock.method(rights, 'requireGroupAdmin', async () => undefined)
    const later = { ...bare, from: '2027-03-01', until: '2027-03-31' }
    // As it was answered: the first window's values, for the division.
    const old = {
      fieldIds: [],
      practiceMinutes: 120,
      sameSlot: false,
      shareTeams: 2,
      blocks: [bare, later]
    }
    /** The last save's write. */
    let written = ''
    /** What a save answers, over the stored settings, and its settings reads. */
    const save = async (raw: unknown): Promise<[PracticeSettings, number]> => {
      let reads = 0
      let answer: PracticeSettings | undefined
      await withQueryReplies(
        query => {
          if (query.sql.includes('from "divisions"'))
            return [{ id: 'division', league_id: 'league' }]
          if (query.sql.includes('from "division_practice_settings"')) {
            reads++
            return [stored]
          }
          if (query.sql.startsWith('insert into "division_practice_settings"'))
            written = query.sql
          if (query.sql.includes('from "division_teams"'))
            return [{ team_id: 'hawks' }]
          return []
        },
        async db => {
          answer = await savePracticeSettings(db, admin, 'division', raw)
        }
      )
      return [answer!, reads]
    }
    const [filled, reads] = await save(old)
    expect(reads).equals(1)
    expect(filled.blocks).deep.equals([
      chosen.blocks[0],
      { ...later, practiceMinutes: 120, sameSlot: false, shareTeams: 2 }
    ])
    expect(filled.teamPreferences).deep.equals(chosen.teamPreferences)
    // It sends no field priorities: the stored ones are answered, unwritten.
    expect(filled.fieldRanks).deep.equals(chosen.fieldRanks)
    expect(written)
      .includes('"team_preferences"')
      .and.not.includes('field_ranks')
    // A change of one would be lost on the stored window, so it is refused.
    written = ''
    for (const change of [
      { practiceMinutes: 60 },
      { sameSlot: true },
      { shareTeams: 0 },
      { shareTeams: 0, blocks: [] }
    ])
      await assert.rejects(save({ ...old, ...change }), (error: Error) => {
        expect(error).includes({ status: 410 })
        expect(error.message).includes('Update the app')
        return true
      })
    expect(written).equals('')
    // For windows that are all new it is used.
    const [renewed] = await save({
      ...old,
      practiceMinutes: 60,
      blocks: [later]
    })
    expect(renewed.blocks[0].practiceMinutes).equals(60)
    // With nothing sent for the division either, a new window has the defaults.
    const [fresh] = await save({ blocks: [later] })
    expect(fresh.blocks).deep.equals([
      { ...later, practiceMinutes: 90, sameSlot: true, shareTeams: 0 }
    ])
    // This app sends every value: nothing stored is read, or kept.
    const wednesday = [{ weekday: 3, on: false, start: '00:00', end: '24:00' }]
    const [whole, none] = await save({
      ...chosen,
      fieldIds: [],
      blocks: [{ ...chosen.blocks[0], shareTeams: 0 }],
      teamPreferences: { hawks: wednesday, strangers: wednesday }
    })
    expect(none).equals(0)
    expect(written).includes('"field_ranks"')
    expect(whole.blocks[0].shareTeams).equals(0)
    expect(whole.teamPreferences).deep.equals({ hawks: wednesday })
  })
  it('refuses non-admins, deleted or missing fields and invalid input without writing', async () => {
    const check = mock.method(
      rights,
      'requireGroupAdmin',
      async () => undefined
    )
    for (const reason of ['permission', 'missing', 'invalid']) {
      if (reason === 'permission')
        check.mock.mockImplementationOnce(async () => {
          throw forbidden('League admin required')
        })
      await withQueryReplies(
        query => {
          if (query.sql.includes('from "divisions"'))
            return [{ id: 'division', league_id: 'league' }]
          if (
            query.sql.includes('pg_advisory_xact_lock') ||
            query.sql.includes('from "division_teams"') ||
            query.sql.includes('from "venue_fields"')
          )
            return []
          throw new Error(query.sql)
        },
        async db => {
          await assert.rejects(
            savePracticeSettings(
              db,
              admin,
              'division',
              reason === 'invalid' ? { practiceMinutes: 25 } : chosen
            ),
            reason === 'permission'
              ? /League admin required/
              : reason === 'missing'
                ? /available fields/
                : /practice length/
          )
        }
      )
    }
  })

  it('lists a chosen field of a venue the league does not own, by key, whatever the league’s history', async () => {
    mock.method(rights, 'requireGroupAdmin', async () => undefined)
    const saveSetup = mock.method(setup, 'saveScheduleSetup')
    const readSetup = mock.method(setup, 'scheduleSetup')
    const now = new Date('2027-01-01T00:00:00Z')
    const clock = { now: () => now }
    // Harbor's field is nobody's; the park is the league's, by a claim that
    // counts; Bayside's is listed already.
    const fields = [
      { id: 'fld_harbor', venue_id: 'ven_harbor' },
      { id: 'fld_park', venue_id: 'ven_park' },
      { id: 'fld_bay', venue_id: 'ven_bay' }
    ]
    const save = async (
      fieldIds: string[],
      divisions: number
    ): Promise<{ statements: string[]; joined?: unknown[] }> => {
      const statements: string[] = []
      let joined: unknown[] | undefined
      await withQueryReplies(
        query => {
          statements.push(query.sql.split(' where ')[0])
          if (query.sql.includes('from "divisions"')) {
            // The league's divisions, of which the save reads its own alone.
            const all = Array.from({ length: divisions }, (_, i) => ({
              id: i === 0 ? 'division' : `division_${i}`,
              league_id: 'league'
            }))
            return query.sql.includes('"id" = $1') ? all.slice(0, 1) : all
          }
          if (query.sql.includes('from "venue_fields"'))
            return fields.filter(field => fieldIds.includes(field.id))
          if (query.sql.includes('from "venue_claims"')) {
            expect(query.parameters).includes('league')
            return [
              {
                venue_id: 'ven_park',
                league_id: 'league',
                status: 'pending',
                approves_at: new Date('2026-12-25T00:00:00Z')
              }
            ]
          }
          if (query.sql.startsWith('select "added_field_ids"')) {
            expect(query.sql).includes('where "league_id" = $1')
            return [{ added_field_ids: ['fld_other', 'fld_bay'] }]
          }
          if (query.sql.startsWith('insert into "league_schedule_setups"')) {
            expect(query.sql).includes('on conflict ("league_id") do update')
            joined = query.parameters[1] as unknown[]
            return []
          }
          return []
        },
        async db => {
          await savePracticeSettings(
            db,
            admin,
            'division',
            { ...chosen, fieldIds },
            clock
          )
        }
      )
      return { statements, joined }
    }
    const one = await save(['fld_harbor', 'fld_park', 'fld_bay'], 1)
    expect(one.joined).deep.equals(['fld_other', 'fld_bay', 'fld_harbor'])
    const ten = await save(['fld_harbor', 'fld_park', 'fld_bay'], 10)
    expect(ten.statements).deep.equals(one.statements)
    expect(one.statements.filter(sql => sql.includes('"divisions"'))).length(1)
    // A field already listed, or one of the league's own venues, leaves the
    // row as it was: nothing more is written.
    const listed = await save(['fld_bay', 'fld_park'], 1)
    expect(listed.joined).equals(undefined)
    expect(listed.statements).length(one.statements.length - 1)
    expect(saveSetup.mock.callCount()).equals(0)
    expect(readSetup.mock.callCount()).equals(0)
  })

  it('leaves out a field turned off since the screen read, and lists the fields the screen added', async () => {
    mock.method(rights, 'requireGroupAdmin', async () => undefined)
    const clock = { now: () => new Date('2027-01-01T00:00:00Z') }
    // The screen read before Harbor's field was turned off, and its Add
    // field chose Bayside's since. The league's run chose the cove's; the
    // division practises on the lake's already; the park is the league's.
    const fields = [
      { id: 'fld_bay', venue_id: 'ven_bay' },
      { id: 'fld_cove', venue_id: 'ven_cove' },
      { id: 'fld_harbor', venue_id: 'ven_harbor' },
      { id: 'fld_lake', venue_id: 'ven_lake' },
      { id: 'fld_park', venue_id: 'ven_park' }
    ]
    const save = async (
      fieldIds: string[],
      body: Record<string, unknown>
    ): Promise<{
      answer: unknown
      joined?: unknown
      stored?: unknown
      divisionReads: number
    }> => {
      let joined: unknown
      let stored: unknown
      let divisionReads = 0
      let answer: unknown
      await withQueryReplies(
        query => {
          const { sql } = query
          if (sql.includes('from "divisions"'))
            return [{ id: 'division', league_id: 'league' }]
          if (sql.includes('from "venue_fields"'))
            return fields.filter(field => query.parameters.includes(field.id))
          if (sql.includes('from "venue_claims"'))
            return [
              {
                venue_id: 'ven_park',
                league_id: 'league',
                status: 'approved',
                approves_at: new Date('2026-12-01T00:00:00Z')
              }
            ]
          if (sql.includes('from "division_teams"'))
            return [{ team_id: 'hawks' }]
          if (sql.startsWith('select "added_field_ids", "field_ids"'))
            return [{ added_field_ids: [], field_ids: ['fld_cove'] }]
          if (
            sql.startsWith(
              'select "field_ids" from "division_practice_settings"'
            )
          ) {
            expect(query.parameters).deep.equals(['division'])
            divisionReads++
            return [{ field_ids: ['fld_lake'] }]
          }
          if (sql.startsWith('insert into "league_schedule_setups"'))
            joined = query.parameters[1]
          if (sql.startsWith('insert into "division_practice_settings"'))
            stored = query.parameters[1]
          return []
        },
        async db => {
          answer = await savePracticeSettings(
            db,
            admin,
            'division',
            { ...chosen, fieldIds, ...body },
            clock
          )
        }
      )
      return { answer, joined, stored, divisionReads }
    }
    const all = ['fld_harbor', 'fld_park', 'fld_bay', 'fld_cove', 'fld_lake']
    const kept = ['fld_park', 'fld_bay', 'fld_cove', 'fld_lake']
    const named = await save(all, { addedFieldIds: ['fld_bay'] })
    expect(named.answer).deep.equals({ ...chosen, fieldIds: kept })
    expect(named.stored).deep.equals(kept)
    expect(named.joined).deep.equals(['fld_bay', 'fld_cove', 'fld_lake'])
    expect(named.divisionReads).equals(1)
    // Each field named, listed or chosen: the division is not read.
    const listed = await save(['fld_bay', 'fld_cove', 'fld_park'], {
      addedFieldIds: ['fld_bay']
    })
    expect(listed.stored).deep.equals(['fld_bay', 'fld_cove', 'fld_park'])
    expect(listed.divisionReads).equals(0)
    // A direct caller that names nothing lists every chosen field, as before.
    for (const body of [{}, { addedFieldIds: null }]) {
      const direct = await save(all, body)
      expect(direct.answer).deep.equals({ ...chosen, fieldIds: all })
      expect(direct.joined).deep.equals([
        'fld_bay',
        'fld_cove',
        'fld_harbor',
        'fld_lake'
      ])
      expect(direct.divisionReads).equals(0)
    }
    for (const addedFieldIds of ['all', [''], [3]])
      await assert.rejects(
        save(all, { addedFieldIds }),
        /Choose added practice fields/
      )
  })
})
