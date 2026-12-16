import assert from 'node:assert/strict'
import { mock } from 'node:test'

import { expect } from 'chai'
import { afterEach, beforeEach, describe, it } from 'mocha'

import { forbidden } from '../../common/errors'
import type { PracticeResult } from '../../common/practicePreviews'
import { withQueryReplies } from '../../test/queryReplies'
import * as rights from '../groups/rights'
import * as sync from '../socket/syncRevision'
import * as warnings from '../venues/fieldWarnings'
import * as calendars from './practiceInput'
import {
  completePracticePreview,
  discardPracticePreparation,
  discardPracticePreview,
  practicePreviewFor,
  preparePracticePreview,
  publishPracticePreview
} from './practices'

const actor = { userId: 'admin', scopes: [], isAdmin: false }
const clock = { now: () => new Date('2027-03-01T14:00:00Z') }
const hours = [{ weekday: 1, start: '16:00', end: '19:00' }]
const block = {
  from: '2027-03-01',
  until: '2027-03-07',
  hours,
  weekdayPractices: 1,
  weekendPractices: 0
}
const p = {
  key: 'one',
  seasonId: 's',
  teamId: 't',
  fieldId: 'f',
  startAt: '2027-03-01T16:00:00.000Z',
  endAt: '2027-03-01T17:30:00.000Z'
}
const result: PracticeResult = { practices: [p], shortfalls: [] }
const snapshot: calendars.PracticeSnapshot = {
  teamNames: { t: 'Hawks' },
  seasonNames: { s: 'Spring' },
  input: {
    seasons: [
      {
        id: 's',
        teamIds: ['t'],
        timezone: 'UTC',
        settings: {
          fieldIds: ['f'],
          sameSlot: true,
          shareTeams: 0,
          practiceMinutes: 90,
          blocks: [block],
          blackouts: [],
          timedBlackouts: []
        }
      }
    ],
    fields: [
      {
        id: 'f',
        name: 'Field',
        availability: {
          startsOn: null,
          endsOn: null,
          timezone: 'UTC',
          hours,
          blackouts: []
        }
      }
    ],
    headCoaches: { t: 'coach', outside: 'coach' },
    fieldBusy: [],
    teamBusy: [],
    gameDays: {},
    notBefore: +clock.now()
  }
}
const building = {
  id: 'p',
  league_id: 'l',
  season_ids: ['s'],
  created_at: clock.now(),
  status: 'building',
  input: snapshot,
  result: null
}
const open = { ...building, status: 'open', result }
const published = { ...open, status: 'published' }
const hidden = { ...open, status: 'discarded' }
describe('practice previews and publication', () => {
  beforeEach(() => {
    mock.method(
      rights,
      'requireGroupAdmin',
      async (_db: unknown, candidate: { userId: string }) => {
        if (candidate.userId !== actor.userId) throw forbidden()
      }
    )
  })
  afterEach(() => {
    mock.restoreAll()
  })
  it('stores a building row and returns a device input without outside team or coach identifiers', async () => {
    mock.method(calendars, 'practiceInput', async () => snapshot)
    const used: string[] = []
    await withQueryReplies(
      q => {
        if (q.sql.includes('pg_advisory_xact_lock')) return []
        if (q.sql.startsWith('delete from "practice_previews"')) {
          expect(q.parameters).includes('building')
          used.push('sweep')
          return []
        }
        if (q.sql.startsWith('insert into "practice_previews"')) {
          expect(q.parameters).includes('building')
          const stored = q.parameters.find(
            x => typeof x === 'string' && x.startsWith('{"teamNames"')
          )
          const value = JSON.parse(String(stored)) as calendars.PracticeSnapshot
          expect(value.input.headCoaches.t).equals(
            value.input.headCoaches['team:1']
          )
          expect(value.input.headCoaches).not.have.property('outside')
          used.push('prepare')
          return []
        }
        throw new Error(q.sql)
      },
      async db => {
        const prepared = await preparePracticePreview(
          db,
          actor,
          'l',
          ['s'],
          clock
        )
        expect(prepared.id).matches(/^ppv_/)
        expect(prepared.input.teamBusy).deep.equals([])
        expect(prepared.input.headCoaches.t).equals('coach:1')
      }
    )
    expect(used).deep.equals(['sweep', 'prepare'])
  })
  it('validates completed placements, discards the previous open result, and recognizes a retry', async () => {
    let stage: typeof open | typeof building = building
    const writes: string[] = []
    await withQueryReplies(
      q => {
        if (q.sql.includes('pg_advisory_xact_lock')) return []
        if (q.sql.startsWith('select')) return [stage]
        if (q.sql.startsWith('update') && q.sql.includes('returning *')) {
          writes.push('save')
          stage = open
          return [open]
        }
        if (q.sql.startsWith('update') && q.parameters.includes('discarded')) {
          writes.push('replace')
          return []
        }
        throw new Error(q.sql)
      },
      async db => {
        for (const bad of [
          null,
          { practices: [p] },
          { practices: [{ ...p, key: '' }], shortfalls: [] },
          { practices: [{ ...p, teamId: 'outside' }], shortfalls: [] },
          { practices: [{ ...p, fieldId: 'other' }], shortfalls: [] },
          {
            practices: [{ ...p, startAt: '2027-03-01T12:30:00Z' }],
            shortfalls: []
          },
          {
            practices: [],
            shortfalls: [
              {
                seasonId: 'x',
                teamId: 'outside',
                weekOf: '2027-03-01',
                wanted: 1,
                placed: 0,
                part: 'weekdays',
                cause: 'teamBusy'
              }
            ]
          }
        ])
          await assert.rejects(
            completePracticePreview(db, actor, 'p', bad, clock),
            { code: 'badRequest' }
          )
        const done = await completePracticePreview(
          db,
          actor,
          'p',
          result,
          clock
        )
        expect(done).deep.includes({ id: 'p', leagueId: 'l', status: 'open' })
        expect(done.fieldNames).deep.equals({ f: 'Field' })
        expect(done.timezones).deep.equals({ s: 'UTC' })
        expect(
          await completePracticePreview(db, actor, 'p', result, clock)
        ).deep.equals(done)
        await assert.rejects(
          completePracticePreview(
            db,
            actor,
            'p',
            { practices: [], shortfalls: [] },
            clock
          ),
          { code: 'conflict' }
        )
        expect(await practicePreviewFor(db, actor, 'p')).deep.equals(done)
      }
    )
    expect(writes).deep.equals(['replace', 'save'])
  })
  it('names the teams of the published practices of its season that a placed practice joins, and never answers the field holds', async () => {
    const start = Date.parse(p.startAt)
    const second = {
      ...p,
      key: 'two',
      teamId: 'u',
      startAt: '2027-03-01T17:30:00.000Z',
      endAt: '2027-03-01T19:00:00.000Z'
    }
    const shared = (
      fieldBusy: calendars.PracticeSnapshot['input']['fieldBusy']
    ): typeof open => ({
      ...open,
      result: { practices: [p, second], shortfalls: [] },
      input: {
        ...snapshot,
        input: {
          ...snapshot.input,
          seasons: [
            {
              ...snapshot.input.seasons[0],
              teamIds: ['t', 'u'],
              settings: { ...snapshot.input.seasons[0].settings, shareTeams: 2 }
            }
          ],
          fieldBusy
        }
      }
    })
    let row: unknown
    await withQueryReplies(
      q => {
        if (q.sql.startsWith('select')) return [row]
        throw new Error(q.sql)
      },
      async db => {
        // The first practice joins two published practices of its season in
        // its slot, once each, and not the one of another season there.
        row = shared([
          {
            fieldId: 'f',
            start,
            end: start + 5_400_000,
            seasonId: 's',
            teamId: 'v'
          },
          {
            fieldId: 'f',
            start,
            end: start + 5_400_000,
            seasonId: 's',
            teamId: 'w'
          },
          {
            fieldId: 'f',
            start,
            end: start + 5_400_000,
            seasonId: 's',
            teamId: 'v'
          },
          {
            fieldId: 'f',
            start,
            end: start + 5_400_000,
            seasonId: 'x',
            teamId: 'y'
          },
          {
            fieldId: 'g',
            start,
            end: start + 5_400_000,
            seasonId: 's',
            teamId: 'z'
          }
        ])
        const joined = await practicePreviewFor(db, actor, 'p')
        expect(joined.joinedTeamIds).deep.equals({ one: ['v', 'w'] })
        expect(joined).not.have.property('fieldBusy')
        expect(JSON.stringify(joined)).not.includes('"y"')
        // Games and other seasons' practices hold the field whole: nothing
        // is joined.
        row = shared([
          { fieldId: 'f', start, end: start + 5_400_000 },
          {
            fieldId: 'f',
            start,
            end: start + 5_400_000,
            seasonId: 'x',
            teamId: 'y'
          }
        ])
        expect(
          (await practicePreviewFor(db, actor, 'p')).joinedTeamIds
        ).deep.equals({})
      }
    )
  })
  it('checks states and authorization before changing a preview', async () => {
    let row: unknown
    const writes: string[] = []
    await withQueryReplies(
      q => {
        if (q.sql.includes('pg_advisory_xact_lock')) return []
        if (q.sql.startsWith('select')) return row === undefined ? [] : [row]
        writes.push(q.sql)
        return []
      },
      async db => {
        await assert.rejects(practicePreviewFor(db, actor, 'missing'), {
          code: 'notFound'
        })
        row = building
        await assert.rejects(practicePreviewFor(db, actor, 'p'), {
          code: 'conflict'
        })
        await assert.rejects(discardPracticePreview(db, actor, 'p'), {
          code: 'conflict'
        })
        await assert.rejects(publishPracticePreview(db, actor, 'p', clock), {
          code: 'conflict'
        })
        await discardPracticePreparation(db, actor, 'p')
        expect(writes[0]).matches(/^delete from "practice_previews"/)
        row = { ...building, created_at: new Date('2027-02-01') }
        await assert.rejects(
          completePracticePreview(db, actor, 'p', result, clock),
          { code: 'conflict' }
        )
        row = open
        await assert.rejects(discardPracticePreparation(db, actor, 'p'), {
          code: 'conflict'
        })
        await discardPracticePreview(db, actor, 'p')
        expect(writes[1]).matches(/^update "practice_previews"/)
        row = hidden
        await discardPracticePreview(db, actor, 'p')
        await assert.rejects(
          completePracticePreview(db, actor, 'p', result, clock),
          { code: 'conflict' }
        )
        const other = { ...actor, userId: 'other' }
        await assert.rejects(practicePreviewFor(db, other, 'p'), {
          code: 'forbidden'
        })
      }
    )
  })
  it('rechecks fresh game days, writes attributed team practices once, refreshes fields and avoids notices', async () => {
    let fieldRowsLocked = false
    const fresh = mock.method(calendars, 'practiceInput', async () => {
      expect(fieldRowsLocked).equals(true)
      return {
        ...snapshot,
        input: { ...snapshot.input, gameDays: { t: ['2027-03-01'] } }
      }
    })
    const fields = mock.method(
      warnings,
      'refreshFieldWarnings',
      async () => undefined
    )
    const update = mock.method(sync, 'noteScopeChange', () => undefined)
    let changed = 0
    let row = open
    let location = false
    let inserted: readonly unknown[] = []
    const writes: string[] = []
    await withQueryReplies(
      q => {
        if (q.sql.startsWith('insert into "season_schedule_sends"')) {
          expect(q.parameters).to.have.deep.members([
            clock.now(),
            's',
            clock.now()
          ])
          expect(q.sql).includes('do update set "changed_at"')
          changed++
          return []
        }
        if (q.sql.includes('pg_advisory_xact_lock')) return []
        if (q.sql.includes('from "practice_previews"')) return [row]
        if (q.sql.includes('from "venue_fields"')) {
          expect(q.sql).includes('for share')
          fieldRowsLocked = true
          return location
            ? [
                {
                  id: 'f',
                  name: 'Park',
                  address: '1 Ball Lane',
                  timezone: 'UTC',
                  latitude: 40,
                  longitude: -73,
                  field_lat: null,
                  field_lng: null
                }
              ]
            : []
        }
        if (q.sql.startsWith('insert into "team_events"')) {
          writes.push(q.sql)
          inserted = q.parameters
          return []
        }
        if (q.sql.startsWith('update "practice_previews"')) {
          row = published
          return [row]
        }
        throw new Error(q.sql)
      },
      async db => {
        await assert.rejects(
          publishPracticePreview(db, actor, 'p', clock),
          e =>
            e instanceof Error &&
            'details' in e &&
            JSON.stringify(e.details).includes(p.key)
        )
        fresh.mock.mockImplementation(async () => snapshot)
        await assert.rejects(publishPracticePreview(db, actor, 'p', clock), {
          code: 'conflict'
        })
        location = true
        expect(changed).equals(0)
        const done = await publishPracticePreview(db, actor, 'p', clock)
        expect(done.status).equals('published')
        expect(writes).length(1)
        expect(writes[0]).includes('"practice_preview_id"')
        expect(writes[0]).includes('"season_id"')
        expect(writes[0]).includes('"field_id"')
        expect(inserted).includes.members([
          'f',
          's',
          'p',
          't',
          'practice',
          'Practice',
          'Park',
          '1 Ball Lane'
        ])
        expect(update.mock.calls[0].arguments[1]).deep.equals({ teamId: 't' })
        expect(fields.mock.calls[0].arguments[1]).deep.equals(['f'])
        expect(await publishPracticePreview(db, actor, 'p', clock)).deep.equals(
          done
        )
        expect(changed).equals(1)
        expect(writes).length(1)
      }
    )
  })
})
