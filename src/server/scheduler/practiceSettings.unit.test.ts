import assert from 'node:assert/strict'
import { mock } from 'node:test'

import { expect } from 'chai'
import { afterEach, describe, it } from 'mocha'

import { forbidden } from '../../common/errors'
import { asPracticeSettings } from '../../common/practiceSettings'
import { withQueryReplies } from '../../test/queryReplies'
import * as rights from '../groups/rights'
import { practiceSettingsOf, savePracticeSettings } from './practiceSettings'

const admin = { userId: 'owner', isAdmin: false, scopes: [] }
const chosen = asPracticeSettings({
  fieldIds: ['practice-area', 'diamond'],
  practiceMinutes: 120,
  sameSlot: false,
  shareTeams: 2,
  blocks: [
    {
      from: '2027-01-02',
      until: '2027-02-28',
      hours: [],
      weekdayPractices: 1,
      weekendPractices: 0
    }
  ],
  blackouts: ['2027-01-18', '2027-01-19'],
  timedBlackouts: [{ date: '2027-02-01', start: '16:00', end: '17:30' }]
})

describe('practice settings storage', () => {
  afterEach(() => {
    mock.restoreAll()
  })
  it('reads defaults without a row and the saved configuration with one', async () => {
    for (const saved of [false, true]) {
      await withQueryReplies(
        query => {
          expect(query.parameters).deep.equals(['season'])
          expect(query.sql).includes('"blackouts", "timed_blackouts"')
          expect(query.sql).includes('"same_slot", "share_teams"')
          return saved
            ? [
                {
                  field_ids: chosen.fieldIds,
                  practice_minutes: chosen.practiceMinutes,
                  same_slot: false,
                  share_teams: 2,
                  blocks: chosen.blocks,
                  // A date column can answer with dates, in any order.
                  blackouts: [new Date(2027, 0, 19), '2027-01-18'],
                  timed_blackouts: chosen.timedBlackouts
                }
              ]
            : []
        },
        async db => {
          expect(await practiceSettingsOf(db, 'season')).deep.equals(
            saved ? chosen : asPracticeSettings({})
          )
        }
      )
    }
  })
  it('locks the league, checks live fields including practice-only fields, and upserts one whole configuration', async () => {
    const check = mock.method(
      rights,
      'requireGroupAdmin',
      async () => undefined
    )
    for (const selected of [chosen, asPracticeSettings({})]) {
      const steps: string[] = []
      await withQueryReplies(
        query => {
          if (query.sql.includes('from "seasons"'))
            return [{ id: 'season', league_id: 'league' }]
          if (query.sql.includes('pg_advisory_xact_lock')) {
            expect(query.parameters).deep.includes(['schedule-setup:league'])
            steps.push('lock')
            return []
          }
          if (query.sql.includes('from "venue_fields"')) {
            expect(query.sql).includes('"deleted_at" is null')
            expect(query.sql).includes('for share')
            expect(query.sql).not.includes('sizes')
            steps.push('fields')
            return selected.fieldIds.map(id => ({ id }))
          }
          if (query.sql.startsWith('insert into "season_practice_settings"')) {
            expect(query.sql).includes('on conflict ("season_id") do update')
            expect(query.parameters).includes(JSON.stringify(selected.blocks))
            // Both blackout lists and the share are written whole, an empty
            // list and no share too, in a new row and over a stored one alike.
            const lists = {
              share_teams: selected.shareTeams,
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
            await savePracticeSettings(db, admin, 'season', selected)
          ).deep.equals(selected)
          expect(check.mock.calls.at(-1)?.arguments.slice(1)).deep.equals([
            admin,
            { kind: 'league', id: 'league' }
          ])
        }
      )
      expect(steps).deep.equals(
        selected === chosen ? ['lock', 'fields', 'write'] : ['lock', 'write']
      )
    }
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
          if (query.sql.includes('from "seasons"'))
            return [{ id: 'season', league_id: 'league' }]
          if (
            query.sql.includes('pg_advisory_xact_lock') ||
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
              'season',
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
})
