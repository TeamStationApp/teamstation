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
  weekendPractices: 0,
  practiceMinutes: 90,
  sameSlot: true,
  shareTeams: 0
}
const p = {
  key: 'one',
  divisionId: 's',
  teamId: 't',
  fieldId: 'f',
  startAt: '2027-03-01T16:00:00.000Z',
  endAt: '2027-03-01T17:30:00.000Z'
}
const result: PracticeResult = { practices: [p], shortfalls: [] }
const snapshot: calendars.PracticeSnapshot = {
  teamNames: { t: 'Hawks' },
  divisionNames: { s: 'Spring' },
  input: {
    divisions: [
      {
        id: 's',
        teamIds: ['t'],
        timezone: 'UTC',
        settings: {
          fieldIds: ['f'],
          blocks: [block],
          blackouts: [],
          timedBlackouts: [],
          teamPreferences: {}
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
  division_ids: ['s'],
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
  it('stores the server’s snapshot in a building row and returns a device input without outside team or coach identifiers', async () => {
    // A published practice of the division's Owls, which the build does not
    // schedule, holds the field.
    const joining: calendars.PracticeSnapshot = {
      ...snapshot,
      input: {
        ...snapshot.input,
        fieldBusy: [
          { fieldId: 'f', start: 1, end: 2, divisionId: 's', teamId: 'owls' }
        ]
      }
    }
    mock.method(calendars, 'practiceInput', async () => joining)
    const used: string[] = []
    await withQueryReplies(
      q => {
        if (q.sql.includes('pg_advisory_xact_lock')) return []
        if (q.sql.includes('from "seasons"')) return [{ id: 'szn' }]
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
          // The row keeps every real id: the preview names a joined
          // practice's team from it.
          expect(JSON.parse(String(stored))).deep.equals(joining)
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
        expect(prepared.input.headCoaches).deep.equals({
          t: 'coach:1',
          'team:1': 'coach:1'
        })
        expect(prepared.input.fieldBusy).deep.equals([
          { fieldId: 'f', start: 1, end: 2, divisionId: 's', teamId: 'team:2' }
        ])
        const sent = JSON.stringify(prepared.input)
        for (const id of ['outside', 'owls', '"coach"'])
          expect(sent).not.includes(id)
      }
    )
    expect(used).deep.equals(['sweep', 'prepare'])
  })
  it('refuses a league with no season before it reads its calendars', async () => {
    const read = mock.method(calendars, 'practiceInput', async () => snapshot)
    await withQueryReplies(
      q => {
        expect(q.sql).includes('from "seasons"')
        expect(q.parameters[0]).equals('l')
        return []
      },
      async db => {
        await assert.rejects(
          preparePracticePreview(db, actor, 'l', ['s'], clock),
          {
            status: 400,
            message: 'Every league in a schedule needs a season of its own'
          }
        )
      }
    )
    expect(read.mock.callCount()).equals(0)
  })
  it('gives the device a time limit sized to its practices, or a test server the league’s own', async () => {
    // Forty teams wanting two weekday practices a week over five weeks: 400.
    const [division] = snapshot.input.divisions
    const busy: calendars.PracticeSnapshot = {
      ...snapshot,
      input: {
        ...snapshot.input,
        divisions: [
          {
            ...division,
            teamIds: Array.from({ length: 40 }, (_, n) => `t${n}`),
            practiceDates: {},
            settings: {
              ...division.settings,
              blocks: [
                {
                  ...division.settings.blocks[0],
                  from: '2027-03-01',
                  until: '2027-04-04',
                  weekdayPractices: 2,
                  weekendPractices: 0
                }
              ]
            }
          }
        ]
      }
    }
    mock.method(calendars, 'practiceInput', async () => busy)
    let own: number | null = 3000
    const limit = async (testSettings?: boolean): Promise<unknown> => {
      let prepared: number | undefined
      await withQueryReplies(
        q => {
          if (q.sql.includes('from "seasons"')) return [{ id: 'szn' }]
          if (!q.sql.includes('"league_schedule_setups"')) return []
          // Only a test server reads it.
          expect(testSettings).equals(true)
          expect(q.parameters).deep.equals(['l'])
          return [{ solver_limit_ms: own }]
        },
        async db => {
          const { input } = await preparePracticePreview(
            db,
            actor,
            'l',
            ['s'],
            clock,
            testSettings == null ? undefined : { testSettings }
          )
          prepared = input.solverLimitMs
        }
      )
      return prepared
    }
    expect(await limit()).equals(130_000)
    expect(await limit(false)).equals(130_000)
    expect(await limit(true)).equals(3000)
    own = null
    expect(await limit(true)).equals(130_000)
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
                divisionId: 'x',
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
  it('names the teams of the published practices of its division that a placed practice joins, and never answers the field holds', async () => {
    const start = Date.parse(p.startAt)
    const second = {
      ...p,
      key: 'two',
      teamId: 'u',
      startAt: '2027-03-01T17:30:00.000Z',
      endAt: '2027-03-01T19:00:00.000Z'
    }
    // The next week's window shares a slot with more teams, and has no say
    // over this week's.
    const windows = {
      blocks: [
        { ...block, shareTeams: 2 },
        { ...block, from: '2027-03-08', until: '2027-03-14', shareTeams: 4 }
      ]
    }
    const shared = (
      fieldBusy: calendars.PracticeSnapshot['input']['fieldBusy'],
      settings: object = windows
    ): typeof open => ({
      ...open,
      result: { practices: [p, second], shortfalls: [] },
      input: {
        ...snapshot,
        input: {
          ...snapshot.input,
          divisions: [
            {
              ...snapshot.input.divisions[0],
              teamIds: ['t', 'u'],
              settings: {
                ...snapshot.input.divisions[0].settings,
                ...settings
              }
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
        // The first practice joins two published practices of its division in
        // its slot, once each, and not the one of another division there.
        const holds = [
          {
            fieldId: 'f',
            start,
            end: start + 5_400_000,
            divisionId: 's',
            teamId: 'v'
          },
          {
            fieldId: 'f',
            start,
            end: start + 5_400_000,
            divisionId: 's',
            teamId: 'w'
          },
          {
            fieldId: 'f',
            start,
            end: start + 5_400_000,
            divisionId: 's',
            teamId: 'v'
          },
          {
            fieldId: 'f',
            start,
            end: start + 5_400_000,
            divisionId: 'x',
            teamId: 'y'
          },
          {
            fieldId: 'g',
            start,
            end: start + 5_400_000,
            divisionId: 's',
            teamId: 'z'
          }
        ]
        row = shared(holds)
        const joined = await practicePreviewFor(db, actor, 'p')
        expect(joined.joinedTeamIds).deep.equals({ one: ['v', 'w'] })
        // A preview prepared before windows had their own share holds one for
        // the division.
        const { from, until, weekdayPractices, weekendPractices } = block
        row = shared(holds, {
          shareTeams: 1,
          blocks: [{ from, until, hours, weekdayPractices, weekendPractices }]
        })
        expect(
          (await practicePreviewFor(db, actor, 'p')).joinedTeamIds
        ).deep.equals({ one: ['v'] })
        expect(joined).not.have.property('fieldBusy')
        expect(JSON.stringify(joined)).not.includes('"y"')
        // Games and other divisions' practices hold the field whole: nothing
        // is joined.
        row = shared([
          { fieldId: 'f', start, end: start + 5_400_000 },
          {
            fieldId: 'f',
            start,
            end: start + 5_400_000,
            divisionId: 'x',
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
        if (q.sql.startsWith('insert into "division_schedule_sends"')) {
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
        expect(writes[0]).includes('"division_id"')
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

  // Another league's game over the whole of the first practice, as the
  // build passed it: a token, its league's name kept beside the input.
  const over = Date.parse(p.startAt)
  const softSnapshot: calendars.PracticeSnapshot = {
    ...snapshot,
    input: {
      ...snapshot.input,
      softFieldBusy: [
        { fieldId: 'f', start: over, end: over + 5_400_000, ref: 'soft:1' }
      ]
    },
    softBookings: { 'soft:1': { league: 'Demo League A', kind: 'game' } }
  }
  it('stores a practice placed over another league’s booking as the device sent it, names that league for it alone, and publishes it', async () => {
    let stage: unknown = { ...building, input: softSnapshot }
    let saved: unknown
    mock.method(calendars, 'practiceInput', async () => softSnapshot)
    const fields = mock.method(
      warnings,
      'refreshFieldWarnings',
      async () => undefined
    )
    mock.method(sync, 'noteScopeChange', () => undefined)
    await withQueryReplies(
      q => {
        if (q.sql.includes('pg_advisory_xact_lock')) return []
        if (q.sql.startsWith('update "practice_previews"')) {
          if (q.parameters.includes('discarded')) return []
          saved = q.parameters[0]
          stage = {
            ...(stage as object),
            status: q.parameters.includes('open') ? 'open' : 'published',
            result
          }
          return [stage]
        }
        if (q.sql.includes('from "practice_previews"')) return [stage]
        if (q.sql.includes('from "venue_fields"'))
          return [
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
        if (
          q.sql.startsWith('insert into "team_events"') ||
          q.sql.startsWith('insert into "division_schedule_sends"')
        )
          return []
        throw new Error(q.sql)
      },
      async db => {
        const done = await completePracticePreview(
          db,
          actor,
          'p',
          result,
          clock
        )
        expect(JSON.parse(saved as string)).deep.equals(result)
        expect(done.bookedOver).deep.equals({
          one: { league: 'Demo League A', kind: 'game' }
        })
        // Its league's name is the preview's, never the input's.
        expect(JSON.stringify(done)).not.includes('soft:1')
        const published = await publishPracticePreview(db, actor, 'p', clock)
        expect(published.status).equals('published')
        // Its own league's practices are recorded; other leagues are told.
        expect(fields.mock.calls[0].arguments.slice(4)).deep.equals([
          'record',
          ['l']
        ])
      }
    )
  })

  it('names each practice over another league’s booking, as overlapping bookings on one field leave it', async () => {
    const at = (time: string): number => Date.parse(`2027-03-01T${time}:00Z`)
    const placed = (
      key: string,
      fieldId: string,
      from: string,
      to: string
    ): typeof p => ({
      ...p,
      key,
      fieldId,
      startAt: new Date(at(from)).toISOString(),
      endAt: new Date(at(to)).toISOString()
    })
    const row = {
      ...open,
      result: {
        practices: [
          placed('late', 'f', '11:00', '12:00'),
          placed('after', 'f', '12:00', '13:00'),
          placed('elsewhere', 'g', '11:00', '12:00'),
          placed('inside', 'f', '09:45', '10:15')
        ],
        shortfalls: []
      },
      input: {
        ...snapshot,
        input: {
          ...snapshot.input,
          softFieldBusy: [
            { fieldId: 'f', start: at('09:30'), end: at('10:30'), ref: 's2' },
            { fieldId: 'f', start: at('09:00'), end: at('12:00'), ref: 's1' }
          ]
        },
        softBookings: {
          s1: { league: 'Demo League A', kind: 'game' },
          s2: { league: 'Demo League B', kind: 'practice' }
        }
      }
    }
    await withQueryReplies(
      () => [row],
      async db => {
        // The later, shorter booking does not hide the longer one before it.
        expect(
          (await practicePreviewFor(db, actor, 'p')).bookedOver
        ).deep.equals({
          late: { league: 'Demo League A', kind: 'game' },
          inside: { league: 'Demo League A', kind: 'game' }
        })
      }
    )
    // A preview from before other leagues' bookings names none.
    await withQueryReplies(
      () => [open],
      async db => {
        expect(
          (await practicePreviewFor(db, actor, 'p')).bookedOver
        ).deep.equals({})
      }
    )
  })
})
