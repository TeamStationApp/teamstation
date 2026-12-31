import { mock } from 'node:test'

import { expect } from 'chai'
import { describe, it } from 'mocha'

import { buildPractices, solvePracticeWeek } from '../../test/practiceSolver'
import { addDays } from '../calendarDates'
import {
  type Availability,
  effectiveAvailability,
  weekdayOf
} from '../fieldAvailability'
import { gameCalendarDay } from '../gameTime'
import type {
  PracticeBlock,
  TeamPreference,
  WindowPractice
} from '../practiceSettings'
import { type EngineDecision, EngineFailureError } from '../scheduler/wire'
import { wallInstant, type WeekdayHours } from '../weeklyHours'
import {
  type PlannedPractice,
  type PracticeBuildSession,
  practiceConflicts,
  practiceConflictSteps,
  type PracticeInput,
  runPracticeBuild
} from './buildPractices'
import type { PracticeResult } from './types'
import type { PracticeWeekRequest } from './wire'

const monday = '2027-03-01'
const utc = 'UTC'
function hours(
  days = [0, 1, 2, 3, 4, 5, 6],
  start = '16:00',
  end = '19:00'
): WeekdayHours[] {
  return days.map(weekday => ({ weekday, start, end }))
}
function field(
  id: string,
  changes: Partial<Availability> = {}
): PracticeInput['fields'][number] {
  return {
    id,
    name: id,
    availability: {
      timezone: utc,
      startsOn: null,
      endsOn: null,
      hours: hours(),
      blackouts: [],
      ...changes
    }
  }
}
function setup(
  block: Partial<PracticeBlock> = {},
  teamIds = ['A']
): PracticeInput {
  return {
    divisions: [
      {
        id: 'spring',
        timezone: utc,
        teamIds,
        settings: {
          fieldIds: ['east'],
          blocks: [
            {
              from: monday,
              until: addDays(monday, 6),
              hours: hours(),
              weekdayPractices: 1,
              weekendPractices: 0,
              practiceMinutes: 90,
              sameSlot: true,
              shareTeams: 0,
              ...block
            }
          ],
          blackouts: [],
          timedBlackouts: [],
          teamPreferences: {}
        }
      }
    ],
    fields: [field('east')],
    fieldBusy: [],
    gameDays: {},
    teamBusy: [],
    headCoaches: {},
    notBefore: wallInstant(monday, '00:00', utc)
  }
}
const ms = (day: string, time: string): number => wallInstant(day, time, utc)
/** Sets these on every date window of a division. */
function set(
  division: PracticeInput['divisions'][number],
  changes: Partial<WindowPractice>
): void {
  for (const block of division.settings.blocks) Object.assign(block, changes)
}
/** The input with every division letting this many other teams share a slot. */
function share(input: PracticeInput, shareTeams: number): PracticeInput {
  for (const division of input.divisions) set(division, { shareTeams })
  return input
}
/** How many placed practices start at each field and UTC time. */
function slotCounts(input: PracticeInput): Record<string, number> {
  const counts: Record<string, number> = {}
  for (const p of buildPractices(input).practices) {
    const slot = p.fieldId + ' ' + p.startAt.slice(0, 16)
    counts[slot] = (counts[slot] ?? 0) + 1
  }
  return counts
}
/** A 90-minute practice of `team` on `fieldId`, at `time` on `day`. */
function practiceAt(
  team: string,
  time: string,
  divisionId = 'spring',
  fieldId = 'east',
  day = monday
): PlannedPractice {
  return {
    key: [divisionId, team, fieldId, day, time].join(' '),
    divisionId,
    teamId: team,
    fieldId,
    startAt: new Date(ms(day, time)).toISOString(),
    endAt: new Date(ms(day, time) + 5_400_000).toISOString()
  }
}
function spans(input: PracticeInput): string[][] {
  return buildPractices(input).practices.map(p => [
    p.teamId,
    p.fieldId,
    p.startAt.slice(0, 16),
    p.endAt.slice(0, 16)
  ])
}
describe('building weekly team practices', () => {
  it('reports shortfalls only for current or upcoming portions of the division-local week', () => {
    const input = setup({
      until: addDays(monday, 27),
      weekdayPractices: 1,
      weekendPractices: 1
    })
    input.fields = []
    input.divisions[0].timezone = 'America/Los_Angeles'
    // Saturday in UTC is still Friday evening for this division.
    input.notBefore = Date.parse('2027-03-20T02:00:00Z')
    const short = (): string[] =>
      buildPractices(input).shortfalls.map(s => s.weekOf + ' ' + s.part)
    expect(short()).deep.equals([
      '2027-03-15 weekdays',
      '2027-03-15 weekend',
      '2027-03-22 weekdays',
      '2027-03-22 weekend'
    ])
    input.notBefore = Date.parse('2027-03-20T12:00:00Z')
    expect(short()).deep.equals([
      '2027-03-15 weekend',
      '2027-03-22 weekdays',
      '2027-03-22 weekend'
    ])
    input.divisions[0].settings.blocks[0].until = '2027-03-18'
    expect(short()).deep.equals([])
  })

  it('rejects an overlong stored preparation before enumerating weeks', () => {
    const input = setup({ until: addDays(monday, 731) })
    expect(() => buildPractices(input)).to.throw('731 days')
    expect(() => practiceConflicts(input, [])).to.throw('731 days')
  })

  it('fills only the missing weekly practices and rejects placements made stale by another publication', () => {
    const input = setup({ weekdayPractices: 2, weekendPractices: 1 })
    const prior = buildPractices(input).practices
    input.gameDays = { A: [monday] }
    input.divisions[0].practiceDates = {
      A: [monday, '2027-02-26', '2027-03-08']
    }
    const remaining = buildPractices(input)
    expect(remaining.practices).to.have.length(2)
    expect(remaining.shortfalls).to.deep.equal([])
    expect(practiceConflicts(input, remaining.practices)).to.deep.equal([])
    input.divisions[0].practiceDates.A.push('2027-03-04', '2027-03-06')
    expect(buildPractices(input)).to.deep.equal({
      practices: [],
      shortfalls: []
    })
    expect(practiceConflicts(input, remaining.practices)).to.deep.equal(
      remaining.practices.map(p => p.key)
    )
    expect(prior).to.have.length(3)
  })

  it('checks a game against the candidate practice’s venue day on either side of division midnight', () => {
    const tuesday = '2027-03-02'
    const input = setup({
      from: tuesday,
      until: tuesday,
      hours: hours([2], '00:00', '01:30')
    })
    input.divisions[0].timezone = 'America/New_York'
    input.divisions[0].occupiedPracticeDates = {}
    input.fields = [
      field('east', {
        timezone: 'America/Los_Angeles',
        hours: hours([1], '20:00', '24:00')
      })
    ]
    // Midnight Eastern is still Monday 21:00 on this field.
    const practice = buildPractices(input).practices
    expect(practice.map(p => p.startAt)).deep.equals([
      '2027-03-02T05:00:00.000Z'
    ])
    const game = {
      teamIds: ['A'],
      start: Date.parse('2027-03-02T02:00Z'),
      end: Date.parse('2027-03-02T03:00Z'),
      game: true
    }
    input.teamBusy = [game]
    expect(buildPractices(input).practices).deep.equals([])
    expect(practiceConflicts(input, practice)).deep.equals([practice[0].key])
    // A game ending at the start of the field's Monday leaves Monday available.
    game.start = Date.parse('2027-03-01T06:00Z')
    game.end = Date.parse('2027-03-01T08:00Z')
    expect(practiceConflicts(input, practice)).deep.equals([])
    game.end++
    expect(practiceConflicts(input, practice)).deep.equals([practice[0].key])
    // Both events are Tuesday in the division, but the game starts on the field's Tuesday.
    game.start = Date.parse('2027-03-02T09:00Z')
    game.end = Date.parse('2027-03-02T10:00Z')
    input.gameDays = { A: [tuesday] }
    expect(practiceConflicts(input, practice)).deep.equals([])
  })

  it('reserves a shared team’s dates separately in each selected division’s time zone', () => {
    const tuesday = '2027-03-02'
    const input = setup({
      from: tuesday,
      until: tuesday,
      hours: hours([2], '00:00', '20:00')
    })
    const spring = input.divisions[0]
    const west = 'America/New_York'
    const other = { ...spring, id: 'other', timezone: west }
    input.divisions.push(other)
    input.fields[0].availability.hours = hours(undefined, '00:00', '23:59')
    input.gameDaysByTimezone = {
      UTC: { A: [tuesday] },
      [west]: { A: [monday] }
    }
    const built = buildPractices(input)
    expect(built.practices.map(p => p.divisionId)).deep.equals(['other'])
    expect(practiceConflicts(input, built.practices)).deep.equals([])
    // The instants have different New York dates but share Tuesday in UTC.
    delete input.gameDaysByTimezone
    const utcOnly = buildPractices({ ...input, divisions: [spring] }).practices
    const westernOnly = buildPractices({
      ...input,
      divisions: [other]
    }).practices
    expect(utcOnly[0].startAt).equals(tuesday + 'T00:00:00.000Z')
    expect(practiceConflicts(input, [...utcOnly, ...westernOnly])).deep.equals([
      westernOnly[0].key
    ])
    expect(practiceConflicts(input, [...westernOnly, ...utcOnly])).deep.equals([
      utcOnly[0].key
    ])
  })
  it('keeps a Friday fill as the second weekly placement after an existing practice', () => {
    const input = setup({ until: addDays(monday, 13), weekdayPractices: 2 })
    input.divisions[0].practiceDates = { A: [monday] }
    input.notBefore = ms(addDays(monday, 4), '00:00')
    const dates = buildPractices(input).practices.map(p =>
      p.startAt.slice(0, 10)
    )
    expect(dates).deep.equals(['2027-03-05', '2027-03-08', '2027-03-12'])
  })
  it('places practices only inside each real occurrence of the division and field hours', () => {
    const zone = 'America/New_York'
    for (const narrowDivision of [false, true]) {
      const narrow = hours([0], '01:30', '02:00')
      const broad = hours([0], '00:00', '04:00')
      const input = setup(
        {
          from: '2027-11-07',
          until: '2027-11-07',
          hours: narrowDivision ? narrow : broad,
          weekdayPractices: 0,
          weekendPractices: 1
        },
        ['A', 'B', 'C']
      )
      input.divisions[0].timezone = zone
      set(input.divisions[0], { practiceMinutes: 30 })
      input.fields = [
        field('east', {
          timezone: zone,
          hours: narrowDivision ? broad : narrow
        })
      ]
      expect(buildPractices(input).practices.map(p => p.startAt)).deep.equals([
        '2027-11-07T05:30:00.000Z',
        '2027-11-07T06:30:00.000Z'
      ])
    }
  })
  it('is deterministic, keeps its input intact and uses the chosen fields, length and half-hour grid', () => {
    const input = setup({ weekdayPractices: 2, weekendPractices: 1 })
    input.fields.unshift(field('not-selected'))
    const previous = structuredClone(input)
    const built = buildPractices(input)
    expect(buildPractices(input)).deep.equals(built)
    expect(input).deep.equals(previous)
    expect(built.shortfalls).deep.equals([])
    expect(built.practices).length(3)
    expect(new Set(built.practices.map(p => p.key)).size).equals(3)
    for (const p of built.practices) {
      expect(p).deep.includes({
        divisionId: 'spring',
        teamId: 'A',
        fieldId: 'east'
      })
      expect(Date.parse(p.endAt) - Date.parse(p.startAt)).equals(90 * 60_000)
      expect(Date.parse(p.startAt) % 1_800_000).equals(0)
    }
    const dates = built.practices.map(p => p.startAt.slice(0, 10))
    expect(new Set(dates).size).equals(3)
    expect(dates.filter(day => [6, 0].includes(weekdayOf(day)))).length(1)
  })
  it('blocks a new UTC practice on the existing practice’s Monday in New York', () => {
    const late = hours([1], '23:00', '24:00')
    const input = setup({ hours: late })
    input.fields = [field('east', { hours: late })]
    set(input.divisions[0], { practiceMinutes: 60 })
    const original = buildPractices(input)
    expect(original.practices).length(1)
    input.gameDays = { A: ['2027-03-02'] }
    input.practiceDayHolds = [
      {
        teamId: 'A',
        start: Date.parse('2027-03-01T05:00Z'),
        end: Date.parse('2027-03-02T05:00Z')
      }
    ]
    expect(buildPractices(input).practices).length(0)
    expect(practiceConflicts(input, original.practices)).deep.equals([
      original.practices[0].key
    ])
  })
  it('shares a practice day across division zones in either placement order', () => {
    const zone = 'America/New_York'
    for (const first of ['east', 'west']) {
      const easternHours = hours([1], '20:00', '21:00')
      const utcHours = hours([1], '23:00', '24:00')
      const input = setup({ hours: easternHours })
      const eastern = input.divisions[0]
      eastern.id = first === 'east' ? 'a' : 'z'
      eastern.timezone = zone
      set(eastern, { practiceMinutes: 60 })
      const other = setup({ hours: utcHours }).divisions[0]
      other.id = first === 'east' ? 'z' : 'a'
      set(other, { practiceMinutes: 60 })
      other.settings.fieldIds = ['other']
      input.divisions.push(other)
      input.fields = [
        field('east', { timezone: zone, hours: easternHours }),
        field('other', { hours: utcHours })
      ]
      const built = buildPractices(input)
      expect(built.practices).length(1)
      expect(built.shortfalls).length(1)
      expect(practiceConflicts(input, built.practices)).deep.equals([])
    }
  })
  it('keeps the full requested count for a partial week, even when it has just one weekday', () => {
    const result = buildPractices(
      setup({
        from: '2027-03-05',
        until: '2027-03-05',
        weekdayPractices: 3,
        weekendPractices: 2
      })
    )
    expect(result.practices).length(1)
    expect(result.shortfalls).to.have.length(1)
    expect(result.shortfalls[0]).deep.includes({
      weekOf: monday,
      part: 'weekdays',
      wanted: 3,
      placed: 1,
      teamId: 'A',
      divisionId: 'spring'
    })
  })
  it('never puts a practice on its team’s game day and reports why the team could not practice', () => {
    const input = setup({ hours: hours([1, 2]), weekdayPractices: 2 })
    input.gameDays.A = [monday]
    const built = buildPractices(input)
    expect(built.practices.map(p => p.startAt.slice(0, 10))).deep.equals([
      '2027-03-02'
    ])
    expect(built.shortfalls[0]).deep.includes({
      placed: 1,
      wanted: 2,
      cause: 'teamBusy'
    })
  })
  it('fits exactly against a game hold including its pre-game buffer, and may start at game end', () => {
    const input = setup({ hours: hours([1], '14:00', '20:00') }, [
      'A',
      'B',
      'C'
    ])
    input.fields = [field('east', { hours: hours([1], '14:00', '20:00') })]
    input.fieldBusy = [
      { fieldId: 'east', start: ms(monday, '15:30'), end: ms(monday, '18:30') }
    ]
    const placements = spans(input)
    expect(placements.map(p => p.slice(2))).deep.equals([
      [monday + 'T14:00', monday + 'T15:30'],
      [monday + 'T18:30', monday + 'T20:00']
    ])
  })
  it('takes the team with fewer choices first', () => {
    const input = setup({ hours: hours([1, 2], '16:00', '17:30') }, ['A', 'Z'])
    input.gameDays.Z = ['2027-03-02']
    const sorted = spans(input)
      .map(([team, , start]) => [team, start])
      .sort(([left], [right]) => left.localeCompare(right))
    expect(sorted).deep.equals([
      ['A', '2027-03-02T16:00'],
      ['Z', monday + 'T16:00']
    ])
  })
  it('applies the coach’s exact other-team hold, when enabled, and permits touching intervals', () => {
    const input = setup({ hours: hours([1]) })
    input.teamBusy = [
      {
        teamIds: ['outside'],
        start: ms(monday, '16:00'),
        end: ms(monday, '17:30')
      }
    ]
    input.headCoaches = { A: 'coach', outside: 'coach' }
    expect(spans(input)[0][2]).equals(monday + 'T17:30')
    input.headCoaches = {}
    expect(spans(input)[0][2]).equals(monday + 'T16:00')
  })
  it('lets different teams share a start on separate fields only with the coach rule off', () => {
    const input = setup({ hours: hours([1], '16:00', '17:30') }, ['A', 'B'])
    input.fields.push(field('west'))
    input.divisions[0].settings.fieldIds.push('west')
    input.headCoaches = { A: 'coach', B: 'coach' }
    expect(buildPractices(input).practices).length(1)
    input.headCoaches = {}
    const built = buildPractices(input)
    expect(built.practices).length(2)
    expect(new Set(built.practices.map(p => p.fieldId)).size).equals(2)
  })
  it('keeps the first weekly anchor, uses another field while blocked and returns to the original', () => {
    const input = setup({ until: '2027-03-21', hours: hours([1, 2]) })
    input.fields.push(field('west'))
    input.divisions[0].settings.fieldIds.push('west')
    const first = buildPractices(input).practices[0]
    const firstDay = first.startAt.slice(0, 10)
    const secondDay = addDays(firstDay, 7)
    input.fieldBusy.push({
      fieldId: first.fieldId,
      start: ms(secondDay, '00:00'),
      end: ms(secondDay, '24:00')
    })
    const built = buildPractices(input).practices
    expect(built).length(3)
    expect(built[1].fieldId).not.equals(first.fieldId)
    expect(built[2].fieldId).equals(first.fieldId)
    expect(built.map(p => p.startAt.slice(11, 16))).deep.equals(
      Array(3).fill(first.startAt.slice(11, 16))
    )
    expect(built.map(p => p.startAt.slice(0, 10))).deep.equals([
      firstDay,
      secondDay,
      addDays(firstDay, 14)
    ])
  })
  it('extends the published Friday time and field across daylight saving and resets them in a new block', () => {
    const input = setup({ until: '2027-03-21' })
    const division = input.divisions[0]
    division.timezone = 'America/New_York'
    input.fields = ['east', 'west'].map(id =>
      field(id, { timezone: division.timezone })
    )
    division.settings.fieldIds.push('west')
    division.publishedSlots = [
      { teamId: 'A', fieldId: 'west', date: '2027-03-05', minute: 17 * 60 },
      { teamId: 'A', fieldId: 'east', date: '2027-03-12', minute: 17 * 60 }
    ]
    input.notBefore = ms('2027-03-15', '12:00')
    division.settings.blocks.push({
      ...division.settings.blocks[0],
      from: '2027-03-22',
      until: '2027-03-28'
    })
    expect(spans(input).map(([, field, start]) => [field, start])).deep.equals([
      ['west', '2027-03-19T21:00'],
      ['east', '2027-03-22T20:00']
    ])
  })

  it('fills the missing published weekday and weekend slots and returns to a blocked night', () => {
    const input = setup({
      until: '2027-04-04',
      weekdayPractices: 2,
      weekendPractices: 1
    })
    const division = input.divisions[0]
    input.fields.push(field('west'))
    division.settings.fieldIds.push('west')
    division.publishedSlots = [
      {
        teamId: 'A',
        fieldId: 'east',
        date: '2027-03-02',
        minute: 16 * 60 + 30
      },
      { teamId: 'A', fieldId: 'west', date: '2027-03-07', minute: 17 * 60 },
      { teamId: 'A', fieldId: 'west', date: '2027-03-09', minute: 16 * 60 },
      { teamId: 'A', fieldId: 'west', date: '2027-03-12', minute: 17 * 60 },
      { teamId: 'A', fieldId: 'west', date: '2027-03-19', minute: 17 * 60 }
    ]
    input.notBefore = ms('2027-03-15', '00:00')
    division.practiceDates = { A: ['2027-03-19'] }
    division.occupiedPracticeDates = { A: ['2027-03-19', '2027-03-23'] }
    expect(spans(input).map(([, field, start]) => [field, start])).deep.equals([
      ['east', '2027-03-16T16:30'],
      ['west', '2027-03-21T17:00'],
      ['east', '2027-03-22T16:00'],
      ['west', '2027-03-26T17:00'],
      ['west', '2027-03-28T17:00'],
      ['east', '2027-03-30T16:30'],
      ['west', '2027-04-02T17:00'],
      ['west', '2027-04-04T17:00']
    ])
  })

  it('spreads early and late practices and weekdays when the same day is switched off', () => {
    const input = setup({ until: '2027-04-25', hours: hours([1, 2]) })
    set(input.divisions[0], { sameSlot: false })
    const built = buildPractices(input)
    expect(built.shortfalls).deep.equals([])
    const early = built.practices.filter(
      p => p.startAt.slice(11, 16) < '17:00'
    ).length
    expect(early).within(3, 5)
    expect(
      new Set(built.practices.map(p => weekdayOf(p.startAt.slice(0, 10)))).size
    ).equals(2)
  })

  it('continues the weekday and time rotation when a published block is extended each week', () => {
    const input = setup({ hours: hours([1, 4]) })
    const division = input.divisions[0]
    set(division, { sameSlot: false })
    division.publishedSlots = []
    const starts: string[] = []
    for (let week = 0; week < 4; week++) {
      const from = addDays(monday, week * 7)
      input.notBefore = ms(from, '00:00')
      division.settings.blocks[0].until = addDays(from, 6)
      const { practices, shortfalls } = buildPractices(input)
      expect(shortfalls).deep.equals([])
      expect(practices).length(1)
      const { startAt, teamId, fieldId } = practices[0]
      starts.push(startAt.slice(0, 16))
      const date = startAt.slice(0, 10)
      const minute = (Date.parse(startAt) - ms(date, '00:00')) / 60_000
      division.publishedSlots.push({ date, minute, teamId, fieldId })
    }
    expect(starts).deep.equals([
      '2027-03-01T16:00',
      '2027-03-11T17:00',
      '2027-03-15T16:00',
      '2027-03-25T17:00'
    ])
  })

  it('rotates tied teams in the same order for a full block and weekly extensions', () => {
    const input = setup(
      { until: '2027-03-28', hours: hours([1], '16:00', '17:30') },
      ['A', 'B']
    )
    const built = buildPractices(input)
    expect(built.practices).length(4)
    expect(built.practices.filter(p => p.teamId === 'A')).length(2)
    for (let week = 0; week < 4; week++) {
      const from = addDays(monday, week * 7)
      input.notBefore = ms(from, '00:00')
      input.divisions[0].settings.blocks[0].until = addDays(from, 6)
      const extension = buildPractices(input)
      expect(extension.practices).deep.equals([built.practices[week]])
      expect(extension.shortfalls).deep.equals([built.shortfalls[week]])
    }
  })
  it('distinguishes dates closed all day from the absence of a long enough free field interval', () => {
    const block = {
      from: monday,
      until: monday,
      hours: hours([1]),
      weekdayPractices: 1
    }
    const closed = setup(block)
    closed.divisions[0].settings.blackouts = [monday]
    expect(buildPractices(closed).shortfalls[0].cause).equals('blackout')
    const limited = setup(block)
    limited.divisions[0].settings.timedBlackouts = [
      { date: monday, start: '16:30', end: '18:30' }
    ]
    expect(buildPractices(limited).shortfalls[0].cause).equals('noFieldTime')
    const busy = setup(block)
    busy.teamBusy = [
      { teamIds: ['A'], start: ms(monday, '16:00'), end: ms(monday, '19:00') }
    ]
    expect(buildPractices(busy).shortfalls[0].cause).equals('teamBusy')
  })
  it('closes a division’s blackout dates and times in every date window', () => {
    const input = setup({ hours: hours([1], '16:00', '17:30') })
    const division = input.divisions[0]
    const [first] = division.settings.blocks
    // Three windows of one week, a practice possible each Monday alone.
    division.settings.blocks = [0, 7, 14].map(days => ({
      ...first,
      from: addDays(monday, days),
      until: addDays(monday, days + 6)
    }))
    const starts = (): string[] =>
      buildPractices(input).practices.map(p => p.startAt.slice(0, 10))
    expect(starts()).deep.equals([monday, '2027-03-08', '2027-03-15'])
    const open = buildPractices(input).practices
    division.settings.blackouts = [monday, '2027-03-15']
    expect(starts()).deep.equals(['2027-03-08'])
    expect(practiceConflicts(input, open)).deep.equals(
      [open[0], open[2]].map(p => p.key)
    )
    division.settings.blackouts = []
    division.settings.timedBlackouts = [monday, '2027-03-08'].map(date => ({
      date,
      start: '17:00',
      end: '18:00'
    }))
    expect(starts()).deep.equals(['2027-03-15'])
  })
  it('moves a week’s practice off a closed weekday, and is short only when all five are closed', () => {
    const input = setup({ hours: hours([1, 2, 3, 4, 5]) })
    const division = input.divisions[0]
    const [first] = division.settings.blocks
    division.settings.blocks = [0, 14].map(days => ({
      ...first,
      from: addDays(monday, days),
      until: addDays(monday, days + 13)
    }))
    division.settings.blackouts = ['2027-03-22']
    const moved = buildPractices(input)
    expect(moved.shortfalls).deep.equals([])
    expect(moved.practices.map(p => p.startAt.slice(0, 10))).deep.equals([
      monday,
      '2027-03-08',
      '2027-03-15',
      '2027-03-23'
    ])
    division.settings.blackouts = [0, 1, 2, 3, 4].map(day =>
      addDays('2027-03-22', day)
    )
    const short = buildPractices(input)
    expect(short.practices.map(p => p.startAt.slice(0, 10))).deep.equals([
      monday,
      '2027-03-08',
      '2027-03-15'
    ])
    expect(short.shortfalls).deep.equals([
      {
        divisionId: 'spring',
        teamId: 'A',
        weekOf: '2027-03-22',
        part: 'weekdays',
        wanted: 1,
        placed: 0,
        cause: 'blackout'
      }
    ])
  })
  it('intersects the two time zones and local blackout and field windows, including notBefore', () => {
    const input = setup({ until: monday, hours: hours([1], '16:00', '19:00') })
    input.divisions[0].timezone = 'America/New_York'
    input.fields = [
      field('east', {
        timezone: 'America/Chicago',
        hours: hours([1], '15:15', '18:00'),
        timedBlackouts: [{ date: monday, start: '17:00', end: '18:00' }]
      })
    ]
    input.notBefore = ms(monday, '21:15')
    const result = buildPractices(input)
    expect(result.practices).length(1)
    expect(result.practices[0].startAt.slice(0, 16)).equals(monday + 'T21:30')
    expect(result.practices[0].endAt.slice(0, 16)).equals(monday + 'T23:00')
    expect(
      gameCalendarDay(result.practices[0].startAt, input.divisions[0].timezone)
    ).equals(monday)
  })
  it('measures placement for a thirty-team, sixteen-week league against the one-second target', () => {
    const teams = Array.from({ length: 30 }, (_, i) => 'T' + i)
    const input = setup(
      {
        until: addDays(monday, 16 * 7 - 1),
        weekdayPractices: 1,
        weekendPractices: 1,
        hours: hours(undefined, '08:00', '20:00')
      },
      teams
    )
    input.fields = Array.from({ length: 5 }, (_, i) =>
      field('F' + i, { hours: hours(undefined, '08:00', '20:00') })
    )
    input.divisions[0].settings.fieldIds = input.fields.map(f => f.id)
    const start = performance.now()
    const result = buildPractices(input)
    const duration = performance.now() - start
    expect(result.practices).length(30 * 16 * 2)
    expect(result.shortfalls).deep.equals([])
    process.stdout.write(
      JSON.stringify({
        case: 'practice-placement',
        teams: 30,
        weeks: 16,
        milliseconds: Math.round(duration),
        targetMilliseconds: 1000
      }) + '\n'
    )
  })
  it('measures placement with shared slots beside the unshared run, accounting for every demand', () => {
    const teams = Array.from({ length: 30 }, (_, i) => 'T' + i)
    const open = hours(undefined, '14:00', '20:00')
    const input = setup(
      {
        until: addDays(monday, 16 * 7 - 1),
        weekdayPractices: 1,
        weekendPractices: 1,
        hours: open
      },
      teams
    )
    // One field: each week's free slots fill, and the rest of the teams join.
    input.fields = [field('east', { hours: open })]
    share(input, 4)
    const start = performance.now()
    const result = buildPractices(input)
    const duration = performance.now() - start
    const missing = result.shortfalls.reduce(
      (sum, line) => sum + line.wanted - line.placed,
      0
    )
    expect(result.practices.length + missing).equals(30 * 16 * 2)
    const slots = new Map<string, number>()
    for (const p of result.practices) {
      const slot = p.fieldId + ' ' + p.startAt
      slots.set(slot, (slots.get(slot) ?? 0) + 1)
    }
    expect(Math.max(...slots.values()))
      .greaterThan(1)
      .and.at.most(5)
    expect(practiceConflicts(input, result.practices)).deep.equals([])
    process.stdout.write(
      JSON.stringify({
        case: 'practice-placement-shared',
        teams: 30,
        weeks: 16,
        shareTeams: 4,
        milliseconds: Math.round(duration),
        targetMilliseconds: 1000
      }) + '\n'
    )
  })
})

describe('practice windows of their own', () => {
  /** Two windows, a week each, for these teams. */
  function twoWindows(
    first: Partial<PracticeBlock>,
    second: Partial<PracticeBlock>,
    teamIds = ['A']
  ): PracticeInput {
    const input = setup(first, teamIds)
    const [block] = input.divisions[0].settings.blocks
    input.divisions[0].settings.blocks = [
      block,
      {
        ...block,
        ...second,
        from: addDays(monday, 7),
        until: addDays(monday, 13)
      }
    ]
    return input
  }
  const inWeek = (
    practices: PlannedPractice[],
    week: 0 | 1
  ): PlannedPractice[] =>
    practices.filter(
      ({ startAt }) => (startAt >= addDays(monday, 7) ? 1 : 0) === week
    )

  it('places practices as long as their window’s, and rechecks each by it', () => {
    const input = twoWindows({ practiceMinutes: 120 }, { practiceMinutes: 90 })
    const { practices, shortfalls } = buildPractices(input)
    expect(shortfalls).deep.equals([])
    expect(
      practices.map(
        ({ startAt, endAt }) =>
          (Date.parse(endAt) - Date.parse(startAt)) / 60_000
      )
    ).deep.equals([120, 90])
    expect(practiceConflicts(input, practices)).deep.equals([])
    // The first week's practice cut to the second window's length is stale.
    const [long, short] = practices
    const cut = {
      ...long,
      endAt: new Date(Date.parse(long.startAt) + 90 * 60_000).toISOString()
    }
    expect(practiceConflicts(input, [cut, short])).deep.equals([long.key])
  })

  it('shares a slot only in the window that lets teams', () => {
    // One 90-minute slot a week, for two teams.
    const input = twoWindows(
      { hours: hours([1], '16:00', '17:30'), shareTeams: 1 },
      { hours: hours([1], '16:00', '17:30'), shareTeams: 0 },
      ['A', 'B']
    )
    const { practices, shortfalls } = buildPractices(input)
    expect(inWeek(practices, 0)).length(2)
    expect(inWeek(practices, 1)).length(1)
    expect(shortfalls.map(line => line.weekOf)).deep.equals([
      addDays(monday, 7)
    ])
    // Joined in the second week too, the later one is refused.
    const [placed] = inWeek(practices, 1)
    const other = { ...placed, key: 'joined', teamId: shortfalls[0].teamId }
    expect(practiceConflicts(input, [placed, other])).deep.equals(['joined'])
  })

  it('keeps to a day in the window that prefers it, and rotates in one that does not', () => {
    const input = setup({ until: addDays(monday, 27) })
    const [block] = input.divisions[0].settings.blocks
    input.divisions[0].settings.blocks = [
      block,
      {
        ...block,
        from: addDays(monday, 28),
        until: addDays(monday, 55),
        sameSlot: false
      }
    ]
    const days = buildPractices(input).practices.map(({ startAt }) =>
      weekdayOf(startAt.slice(0, 10))
    )
    expect(days).length(8)
    expect(new Set(days.slice(0, 4)).size).equals(1)
    expect(new Set(days.slice(4)).size).greaterThan(1)
  })
})

describe('practice fields with no date windows', () => {
  // A venue and field with no windows and no hours are open all day, every
  // day, so practices go at any of the practice hours, early or late.
  const venue = { defaultHours: [], defaultBlackouts: [], timezone: utc }
  const noWindows = {
    startsOn: null,
    endsOn: null,
    hours: null,
    blackouts: []
  }

  it('places practices at any practice hour on a field with no windows or hours', () => {
    const input = setup({
      hours: hours([1], '05:30', '07:00'),
      weekdayPractices: 1
    })
    input.fields = [
      {
        id: 'east',
        name: 'east',
        availability: effectiveAvailability(venue, noWindows)
      }
    ]
    expect(spans(input)).deep.equals([
      ['A', 'east', '2027-03-01T05:30', '2027-03-01T07:00']
    ])
    input.divisions[0].settings.blocks[0].hours = hours([1], '22:30', '24:00')
    expect(spans(input)).deep.equals([
      ['A', 'east', '2027-03-01T22:30', '2027-03-02T00:00']
    ])
  })

  it('places none on a field whose one window has every day off', () => {
    const input = setup({
      hours: hours([1], '05:30', '07:00'),
      weekdayPractices: 1
    })
    input.fields = [
      {
        id: 'east',
        name: 'east',
        availability: effectiveAvailability(
          { ...venue, defaultWindows: [{ from: '0001-01-01', hours: [] }] },
          noWindows
        )
      }
    ]
    const built = buildPractices(input)
    expect(built.practices).deep.equals([])
    expect(built.shortfalls.map(s => s.weekOf + ' ' + s.part)).deep.equals([
      '2027-03-01 weekdays'
    ])
  })
})

describe('sharing a practice slot among teams of one division', () => {
  /** Monday 4:00 to 7:00 PM: two slots that do not overlap, 4:00 and 5:30. */
  const evening = { hours: hours([1], '16:00', '19:00') }
  const slot = {
    fieldId: 'east',
    start: ms(monday, '16:00'),
    end: ms(monday, '17:30')
  }
  it('joins a slot of the division only once the week has no free slot left, up to its share', () => {
    expect(slotCounts(share(setup(evening, ['A', 'B']), 1))).deep.equals({
      'east 2027-03-01T16:00': 1,
      'east 2027-03-01T17:30': 1
    })
    // The third team joins the earliest slot.
    expect(slotCounts(share(setup(evening, ['A', 'B', 'C']), 1))).deep.equals({
      'east 2027-03-01T16:00': 2,
      'east 2027-03-01T17:30': 1
    })
    const full = share(setup(evening, ['A', 'B', 'C', 'D', 'E']), 1)
    expect(slotCounts(full)).deep.equals({
      'east 2027-03-01T16:00': 2,
      'east 2027-03-01T17:30': 2
    })
    expect(buildPractices(full).shortfalls.map(s => s.cause)).deep.equals([
      'noFieldTime'
    ])
    // With no share, each slot holds one team.
    expect(slotCounts(share(setup(evening, ['A', 'B', 'C']), 0))).deep.equals({
      'east 2027-03-01T16:00': 1,
      'east 2027-03-01T17:30': 1
    })
  })
  it('keeps the slots that overlap a practice closed, so a second team joins its slot only when no free one is left', () => {
    // 4:00 and 4:30 PM: the 4:30 PM slot overlaps a 4:00 PM practice.
    const overlapping = { hours: hours([1], '16:00', '18:00') }
    expect(slotCounts(share(setup(overlapping, ['A', 'B']), 1))).deep.equals({
      'east 2027-03-01T16:00': 2
    })
    // A free slot on Tuesday is taken first.
    const tuesday = setup(
      { hours: [...overlapping.hours, ...hours([2], '16:00', '17:30')] },
      ['A', 'B']
    )
    expect(slotCounts(share(tuesday, 1))).deep.equals({
      'east 2027-03-01T16:00': 1,
      'east 2027-03-02T16:00': 1
    })
  })
  it('never joins a game or another division’s practice, and joins a published practice of its division in a refill', () => {
    const input = share(setup({ hours: hours([1], '16:00', '17:30') }), 1)
    for (const [hold, placed] of [
      [slot, 0],
      [{ ...slot, divisionId: 'autumn', teamId: 'Z' }, 0],
      [{ ...slot, divisionId: 'spring', teamId: 'Z' }, 1]
    ] as const) {
      input.fieldBusy = [hold]
      const result = buildPractices(input)
      expect(result.practices, JSON.stringify(hold)).length(placed)
      expect(result.shortfalls.map(s => s.cause)).deep.equals(
        placed === 0 ? ['noFieldTime'] : []
      )
      expect(practiceConflicts(input, result.practices)).deep.equals([])
      expect(practiceConflicts(input, [practiceAt('A', '16:00')])).deep.equals(
        placed === 0 ? [practiceAt('A', '16:00').key] : []
      )
    }
    // Two of the division's published practices that overlap leave no slot to
    // join: the later one closes the time it holds.
    input.fieldBusy = [
      { ...slot, divisionId: 'spring', teamId: 'Z' },
      {
        ...slot,
        start: slot.start + 1_800_000,
        end: slot.end + 1_800_000,
        divisionId: 'spring',
        teamId: 'Y'
      }
    ]
    expect(buildPractices(input).practices).deep.equals([])
    // With no share, the division's own practice holds the field whole.
    share(input, 0)
    expect(buildPractices(input).practices).deep.equals([])
  })
  it('says a team left out beside a slot it could join is busy, not short of field time', () => {
    const input = share(setup({ hours: hours([1], '16:00', '17:30') }), 1)
    input.fieldBusy = [{ ...slot, divisionId: 'spring', teamId: 'Z' }]
    input.gameDays = { A: [monday] }
    expect(buildPractices(input).shortfalls.map(s => s.cause)).deep.equals([
      'teamBusy'
    ])
    share(input, 0)
    expect(buildPractices(input).shortfalls.map(s => s.cause)).deep.equals([
      'noFieldTime'
    ])
  })
  it('puts no two divisions’ teams in one slot when both share one field', () => {
    const input = share(setup(evening, ['A', 'B', 'C']), 1)
    input.divisions.push({
      ...input.divisions[0],
      id: 'summer',
      teamIds: ['D', 'E', 'F'],
      settings: { ...input.divisions[0].settings }
    })
    const { practices, shortfalls } = buildPractices(input)
    const divisions = new Map<string, Set<string>>()
    for (const p of practices) {
      const key = p.fieldId + ' ' + p.startAt
      divisions.set(key, (divisions.get(key) ?? new Set()).add(p.divisionId))
    }
    expect([...divisions.values()].map(held => held.size)).deep.equals([1, 1])
    expect(practices.length).greaterThan(divisions.size)
    expect(practices.length + shortfalls.length).equals(6)
    expect(practiceConflicts(input, practices)).deep.equals([])
  })
  it('rechecks a practice that joins a slot within the share, and refuses one beyond it, in an overlapping slot or in another division’s slot', () => {
    const input = share(setup(evening, ['A', 'B', 'C']), 1)
    const [a, b, c] = ['A', 'B', 'C'].map(team => practiceAt(team, '16:00'))
    expect(practiceConflicts(input, [a, b])).deep.equals([])
    expect(practiceConflicts(input, [a, b, c])).deep.equals([c.key])
    const later = practiceAt('B', '16:30')
    expect(practiceConflicts(input, [a, later])).deep.equals([later.key])
    input.divisions.push({
      ...input.divisions[0],
      id: 'summer',
      teamIds: ['D'],
      settings: { ...input.divisions[0].settings }
    })
    const other = practiceAt('D', '16:00', 'summer')
    expect(practiceConflicts(input, [a, other])).deep.equals([other.key])
    set(input.divisions[0], { shareTeams: 0 })
    expect(practiceConflicts(input, [a, b])).deep.equals([b.key])
  })
  it('lets two teams with one head coach share a slot, and never hold overlapping slots apart', () => {
    // 4:00 and 4:30 PM on two fields.
    const input = share(
      setup({ hours: hours([1], '16:00', '18:00') }, ['A', 'B']),
      1
    )
    input.fields.push(field('west'))
    input.divisions[0].settings.fieldIds.push('west')
    const places = (): string[] =>
      buildPractices(input)
        .practices.map(p => p.fieldId + ' ' + p.startAt.slice(11, 16))
        .sort()
    expect(places()).deep.equals(['east 16:00', 'west 16:00'])
    // One coach: the other field at 4:00 or 4:30 PM is the coach's time.
    input.headCoaches = { A: 'one', B: 'one' }
    expect(places()).deep.equals(['east 16:00', 'east 16:00'])
    const [first] = buildPractices(input).practices
    const second = (fieldId: string, time: string): PlannedPractice =>
      practiceAt(first.teamId === 'A' ? 'B' : 'A', time, 'spring', fieldId)
    expect(
      practiceConflicts(input, [first, second('east', '16:00')])
    ).deep.equals([])
    for (const [fieldId, time] of [
      ['west', '16:00'],
      ['west', '16:30']
    ]) {
      const apart = second(fieldId, time)
      expect(practiceConflicts(input, [first, apart])).deep.equals([apart.key])
    }
  })
  it('lets a team join its coach’s published practice of the division in a refill, but not one of another division or with no field', () => {
    const input = share(
      setup({ hours: hours([1], '16:00', '17:30') }, ['B']),
      1
    )
    input.headCoaches = { A: 'one', B: 'one' }
    input.fieldBusy = [{ ...slot, divisionId: 'spring', teamId: 'A' }]
    const { start, end } = slot
    const beside = (
      hold: Partial<PracticeInput['teamBusy'][number]>
    ): number => {
      input.teamBusy = [{ teamIds: ['A'], start, end, ...hold }]
      return buildPractices(input).practices.length
    }
    expect(beside({ fieldId: 'east', divisionId: 'spring' })).equals(1)
    expect(practiceConflicts(input, [practiceAt('B', '16:00')])).deep.equals([])
    expect(beside({ fieldId: 'east', divisionId: 'autumn' })).equals(0)
    expect(beside({ fieldId: 'west', divisionId: 'spring' })).equals(0)
    expect(beside({})).equals(0)
    expect(practiceConflicts(input, [practiceAt('B', '16:00')])).deep.equals([
      practiceAt('B', '16:00').key
    ])
  })
  it('keeps a team on its usual weekday and time while free, moves it the week that time is taken, and returns it the week after', () => {
    const input = setup({
      until: addDays(monday, 20),
      hours: hours([1, 2, 3, 4, 5], '16:00', '19:00')
    })
    const taken = addDays(monday, 7)
    input.fieldBusy = [
      { fieldId: 'east', start: ms(taken, '16:00'), end: ms(taken, '17:30') }
    ]
    expect(spans(input).map(([, , start]) => start)).deep.equals([
      '2027-03-01T16:00',
      '2027-03-08T17:30',
      '2027-03-15T16:00'
    ])
  })
})

describe('validating a practice preview on the current calendar', () => {
  it('validates the submitted slots without opening every field in a two-year division', () => {
    const input = setup()
    const practices = buildPractices(input).practices
    const division = input.divisions[0]
    division.settings.blocks[0].until = addDays(monday, 730)
    for (let i = 1; i < 100; i++) {
      const extra = field('unused-' + i)
      Object.defineProperty(extra.availability, 'hours', {
        get() {
          throw new Error('Unsubmitted field hours read')
        }
      })
      input.fields.push(extra)
      division.settings.fieldIds.push(extra.id)
    }
    expect(practiceConflicts(input, [])).deep.equals([])
    expect(practiceConflicts(input, practices)).deep.equals([])
    const bad = { ...practices[0], key: 'invalid', startAt: 'invalid' }
    expect(practiceConflicts(input, [bad])).deep.equals(['invalid'])
  })
  it('accepts another valid choice even when the builder would again prefer the first field', () => {
    const input = setup({ hours: hours([1, 2]) })
    input.fields.push(field('west'))
    input.divisions[0].settings.fieldIds.push('west')
    const original = buildPractices(input).practices[0]
    const alternative = {
      ...original,
      fieldId: 'west',
      startAt: '2027-03-02T17:00:00.000Z',
      endAt: '2027-03-02T18:30:00.000Z'
    }
    expect(practiceConflicts(input, [alternative])).deep.equals([])
    expect(practiceConflicts(input, [original, alternative])).deep.equals([
      alternative.key
    ])
    expect(
      practiceConflicts(input, [
        original,
        { ...alternative, key: 'over-quota' }
      ])
    ).deep.equals(['over-quota'])
    expect(practiceConflicts(input, [])).deep.equals([])
  })
  it('is checked in short steps, so a server answers others between them', () => {
    const input = setup({ until: addDays(monday, 90) }, ['A', 'B'])
    const { practices } = buildPractices(input)
    const steps = practiceConflictSteps(input, practices)
    let turns = 0
    let step = steps.next()
    while (step.done !== true) {
      turns++
      step = steps.next()
    }
    // One for each week, at the least.
    expect(turns).greaterThan(12)
    expect(step.value).deep.equals(practiceConflicts(input, practices))
  })

  it('identifies outdated choices or a team game on the same day', () => {
    const input = setup()
    const valid = buildPractices(input).practices[0]
    for (const changed of [
      { fieldId: 'retired' },
      { divisionId: 'other-division' },
      { teamId: 'outside' },
      { endAt: valid.startAt },
      { startAt: '2027-03-01T16:15:00.000Z' },
      { startAt: 'invalid' }
    ]) {
      expect(practiceConflicts(input, [{ ...valid, ...changed }])).deep.equals([
        valid.key
      ])
    }
    input.gameDays.A = [monday]
    expect(practiceConflicts(input, [valid])).deep.equals([valid.key])
  })
  it('detects newly occupied fields, and simultaneous submitted practices with the same coach', () => {
    const input = setup({ hours: hours([1], '16:00', '17:30') }, ['A', 'B'])
    input.fields.push(field('west'))
    input.divisions[0].settings.fieldIds.push('west')
    const practices = buildPractices(input).practices
    expect(practices).length(2)
    expect(practiceConflicts(input, practices)).deep.equals([])
    input.headCoaches = { A: 'one', B: 'one' }
    expect(practiceConflicts(input, practices)).deep.equals([practices[1].key])
    input.headCoaches = {}
    input.fieldBusy = [
      {
        fieldId: practices[0].fieldId,
        start: ms(monday, '15:00'),
        end: ms(monday, '17:00')
      }
    ]
    expect(practiceConflicts(input, practices)).deep.equals([practices[0].key])
  })
  it('keeps a weekly local anchor through daylight saving and starts a new anchor for the next block', () => {
    const input = setup({
      until: '2027-03-21',
      hours: hours([1], '16:00', '17:30')
    })
    input.divisions[0].timezone = 'America/New_York'
    input.fields = [
      field('east', {
        timezone: 'America/Chicago',
        hours: hours([1, 2], '14:00', '20:00')
      })
    ]
    const first = input.divisions[0].settings.blocks[0]
    input.divisions[0].settings.blocks.push({
      ...first,
      from: '2027-03-22',
      until: '2027-03-28',
      hours: hours([2], '18:00', '19:30')
    })
    const { practices, shortfalls } = buildPractices(input)
    expect(shortfalls).deep.equals([])
    expect(practices.map(p => p.startAt)).deep.equals([
      '2027-03-01T21:00:00.000Z',
      '2027-03-08T21:00:00.000Z',
      '2027-03-15T20:00:00.000Z',
      '2027-03-23T22:00:00.000Z'
    ])
    expect(practiceConflicts(input, practices)).deep.equals([])
  })
})

describe('placing a practice over another league’s booking', () => {
  /** Monday 4:00 to 7:00 PM: two slots that do not overlap, 4:00 and 5:30. */
  const evening = { hours: hours([1], '16:00', '19:00') }
  /** Another league's booking over the 4:00 PM slot. */
  const soft = {
    fieldId: 'east',
    start: ms(monday, '16:00'),
    end: ms(monday, '17:30'),
    ref: 'soft:1'
  }
  it('takes a free slot, then one shared within the division’s share, and only then one on another league’s time', () => {
    const free = share(setup(evening, ['A']), 1)
    free.softFieldBusy = [soft]
    expect(slotCounts(free)).deep.equals({ 'east 2027-03-01T17:30': 1 })
    // The second team joins the free slot before it books over.
    const shared = share(setup(evening, ['A', 'B']), 1)
    shared.softFieldBusy = [soft]
    expect(slotCounts(shared)).deep.equals({ 'east 2027-03-01T17:30': 2 })
    // With the share full, the third books over the other league.
    const full = share(setup(evening, ['A', 'B', 'C']), 1)
    full.softFieldBusy = [soft]
    expect(slotCounts(full)).deep.equals({
      'east 2027-03-01T16:00': 1,
      'east 2027-03-01T17:30': 2
    })
    expect(buildPractices(full).shortfalls).deep.equals([])
    // A booking that holds the field is never booked over.
    const held = share(setup(evening, ['A', 'B', 'C']), 1)
    held.fieldBusy = [soft]
    expect(slotCounts(held)).deep.equals({ 'east 2027-03-01T17:30': 2 })
  })
  it('passes a practice on another league’s time at the recheck, and refuses one on time that holds the field', () => {
    const input = setup({ hours: hours([1], '16:00', '17:30') })
    input.softFieldBusy = [soft]
    const placed = practiceAt('A', '16:00')
    expect(buildPractices(input).practices.map(p => p.startAt)).deep.equals([
      placed.startAt
    ])
    expect(practiceConflicts(input, [placed])).deep.equals([])
    input.fieldBusy = [{ fieldId: 'east', start: soft.start, end: soft.end }]
    expect(practiceConflicts(input, [placed])).deep.equals([placed.key])
  })
})

describe('placing practices by priority and preferred times', () => {
  const day = (
    weekday: number,
    start: string,
    end: string,
    on = true
  ): TeamPreference => ({ weekday, on, start, end })
  it('gives the higher-numbered division the field, but never at the cost of a practice', () => {
    // Majors is second by its id, and first on the east field by its number.
    const input = setup({ hours: hours([1], '16:00', '17:30') }, ['A'])
    const [first] = input.divisions
    first.settings.fieldIds = ['east', 'west']
    first.fieldRanks = { east: 10, west: 10 }
    input.divisions.push({
      ...first,
      id: 'summer',
      teamIds: ['B'],
      fieldRanks: { east: 20, west: 10 }
    })
    input.fields = [field('east'), field('west')]
    const fields = (): Record<string, string> =>
      Object.fromEntries(
        buildPractices(input).practices.map(p => [p.teamId, p.fieldId])
      )
    expect(fields()).deep.equals({ A: 'west', B: 'east' })
    first.settings = { ...first.settings, fieldIds: ['east'] }
    expect(fields()).deep.equals({ A: 'east', B: 'west' })
  })
  it('puts a team on its preferred days and in their hours, and one with no day on anywhere', () => {
    const input = setup({ weekdayPractices: 2, sameSlot: false }, ['A', 'B'])
    input.divisions[0].settings.teamPreferences = {
      A: [day(2, '17:00', '19:00'), day(4, '17:00', '19:00')],
      B: [day(5, '16:00', '19:00', false)]
    }
    const { practices, shortfalls } = buildPractices(input)
    expect(shortfalls).deep.equals([])
    expect(
      practices.filter(p => p.teamId === 'A').map(p => p.startAt.slice(0, 16))
    ).deep.equals(['2027-03-02T17:00', '2027-03-04T17:00'])
    expect(practices.filter(p => p.teamId === 'B')).length(2)
    // Too short for a practice: its day still goes before another.
    input.divisions[0].settings.teamPreferences = {
      A: [day(3, '17:00', '18:00')]
    }
    expect(
      buildPractices(input)
        .practices.filter(p => p.teamId === 'A')
        .some(p => p.startAt.startsWith('2027-03-03'))
    ).equals(true)
  })
  it('puts a priority before a preferred time', () => {
    const input = setup({ hours: hours([1, 2], '16:00', '17:30') })
    const [division] = input.divisions
    division.settings.fieldIds = ['east', 'west']
    division.fieldRanks = { east: 10, west: 20 }
    division.settings.teamPreferences = { A: [day(2, '00:00', '24:00')] }
    input.fields = [
      field('east'),
      field('west', { hours: hours([1], '16:00', '17:30') })
    ]
    // Two divisions compete, so the numbers are levels.
    input.divisions.push({
      ...division,
      id: 'summer',
      teamIds: [],
      fieldRanks: { east: 20, west: 10 }
    })
    expect(spans(input)).deep.equals([
      ['A', 'west', '2027-03-01T16:00', '2027-03-01T17:30']
    ])
  })
})

describe('a practice build on its device', () => {
  const threeWeeks = (): PracticeInput =>
    setup({
      until: addDays(monday, 20),
      hours: hours([1, 2], '16:00', '17:30')
    })
  /** Each week solved, the ones named answered as stopped at their limit. */
  function solver(limitedAsks: number[]): {
    solve: (request: string) => string
    asked: PracticeWeekRequest[]
  } {
    const asked: PracticeWeekRequest[] = []
    return {
      asked,
      solve: request => {
        asked.push(JSON.parse(request))
        const answer = JSON.parse(solvePracticeWeek(request))
        return limitedAsks.includes(asked.length)
          ? JSON.stringify({ ...answer, limited: true, stage: 0, solves: 1 })
          : JSON.stringify(answer)
      }
    }
  }
  /** A clock each look at which is a second later. */
  const ticking = (): (() => number) => {
    let at = 0
    return () => (at += 1000)
  }

  it('solves one week at a time, telling each as it comes to it, on one limit', async () => {
    const { solve, asked } = solver([])
    const events: unknown[] = []
    const solves: number[][] = []
    const built = await runPracticeBuild(
      { ...threeWeeks(), solverLimitMs: 9000 },
      solve,
      {
        onProgress: event => events.push(event),
        onSolved: (...week) => solves.push(week),
        now: ticking()
      }
    )
    expect(built).deep.equals(buildPractices(threeWeeks()))
    expect(events).deep.equals(
      [1, 2, 3].map(week => ({
        kind: 'phase-start',
        phase: 'practices',
        detail: { week, weeks: 3 }
      }))
    )
    expect(solves).deep.equals([
      [1, 0],
      [2, 0],
      [3, 0]
    ])
    expect(asked.map(request => request.limitMs)).deep.equals([
      9000, 8000, 7000
    ])
  })

  it('starts on what earlier runs left of the limit, and at none ends at once with every practice short for want of time', async () => {
    const { solve, asked } = solver([])
    const input = { ...threeWeeks(), solverLimitMs: 9000 }
    await runPracticeBuild({ ...input, solverLeftMs: 2500 }, solve, {
      now: ticking()
    })
    expect(asked.map(request => request.limitMs)).deep.equals([2500, 1500, 500])
    const none = solver([])
    let questions = 0
    const built = await runPracticeBuild(
      { ...input, solverLeftMs: 0 },
      none.solve,
      {
        onLimit: async () => {
          questions++
          return 'continue'
        },
        now: ticking()
      }
    )
    expect(none.asked).deep.equals([])
    expect(questions).equals(0)
    expect(built.practices).deep.equals([])
    expect(built.shortfalls).length.greaterThan(0)
    expect(built.shortfalls.every(line => line.timeLimit === true)).equals(true)
  })

  it('writes each team’s slots by themselves, not a whole week in one turn', async () => {
    const teams = Array.from({ length: 12 }, (_, i) => `team${i}`)
    const { solve, asked } = solver([])
    let longest = 0
    let week = 0
    const written = mock.method(JSON, 'stringify')
    try {
      await runPracticeBuild(setup({}, teams), request => {
        week = request.length
        longest = Math.max(
          ...written.mock.calls.map(call => (call.result ?? '').length)
        )
        return solve(request)
      })
    } finally {
      written.mock.restore()
    }
    expect(asked[0].demands).length(12)
    expect(longest).greaterThan(0)
    expect(longest).lessThan(week / 2)
  })

  it('asks once at the limit; continue goes on from what it had with a new limit', async () => {
    const { solve, asked } = solver([2])
    const limits: unknown[] = []
    const built = await runPracticeBuild(
      { ...threeWeeks(), solverLimitMs: 9000 },
      solve,
      {
        onLimit: async limit => {
          limits.push(limit)
          return 'continue'
        },
        now: ticking()
      }
    )
    expect(built.shortfalls).deep.equals([])
    expect(limits).deep.equals([
      {
        kind: 'limit',
        stage: 'practices',
        placed: 2,
        week: 2,
        weeks: 3,
        solvedMs: 2000
      }
    ])
    expect(asked).length(4)
    expect(asked[1].start).equals(undefined)
    expect(asked[2]).deep.include({ stage: 0, start: [[0]], limitMs: 9000 })
  })

  /**
   * A build on a clock its solver moves: `work` is how long each stage of each
   * week takes, a stage stopped before that starting over. `choose` answers
   * each limit, by how many came before it.
   */
  async function worked(
    work: number[][],
    choose: (asked: number) => EngineDecision = () => 'continue'
  ): Promise<{
    result: PracticeResult
    /** Each solve: its week, the stage it went on with and its time. */
    tries: Array<[week: number, stage: number, limitMs: number]>
    limits: number
  }> {
    let at = 0
    let week = 0
    let limits = 0
    const tries: Array<[number, number, number]> = []
    const result = await runPracticeBuild(
      { ...threeWeeks(), solverLimitMs: 1000 },
      request => {
        const { limitMs, stage: first = 0 } = JSON.parse(
          request
        ) as PracticeWeekRequest
        tries.push([week, first, limitMs])
        const answer = JSON.parse(solvePracticeWeek(request))
        let left = limitMs
        for (let stage = first; stage < work[week - 1].length; stage++) {
          const needs = work[week - 1][stage]
          at += Math.min(left, needs)
          if (needs > left)
            return JSON.stringify({ ...answer, limited: true, stage })
          left -= needs
        }
        return JSON.stringify(answer)
      },
      {
        now: () => at,
        onProgress: event => {
          if (event.kind === 'phase-start' && event.phase === 'practices')
            week = event.detail!.week
        },
        // A build that never gets past a stage ends here.
        onLimit: async () => (limits < 20 ? choose(limits++) : 'cancel')
      }
    )
    return { result, tries, limits }
  }

  it('a stage that needs more than the limit has twice the time at each continue after its first', async () => {
    const { result, tries, limits } = await worked([[3000], [0], [0]])
    expect(tries).deep.equals([
      [1, 0, 1000],
      [1, 0, 1000],
      [1, 0, 2000],
      [1, 0, 4000],
      // The 1000 ms it did not use, and never more than the one limit.
      [2, 0, 1000],
      [3, 0, 1000]
    ])
    expect(limits).equals(3)
    expect(result).deep.equals(buildPractices(threeWeeks()))
  })

  it('a week that began with what was left of the limit goes on with one whole limit', async () => {
    const { tries } = await worked([[900], [800], [0]])
    expect(tries).deep.equals([
      [1, 0, 1000],
      [2, 0, 100],
      [2, 0, 1000],
      [3, 0, 200]
    ])
  })

  it('the next stage and the next week go back to one limit', async () => {
    const { tries } = await worked([[1500, 1500], [1500], [0]])
    expect(tries).deep.equals([
      [1, 0, 1000],
      [1, 0, 1000],
      // Settles the first stage, and stops in the second.
      [1, 0, 2000],
      [1, 1, 1000],
      [1, 1, 2000],
      [2, 0, 500],
      [2, 0, 1000],
      [2, 0, 2000],
      [3, 0, 500]
    ])
  })

  it('what is left of a longer try is not the next week’s', async () => {
    const { tries } = await worked([[1100], [900], [0]])
    expect(tries).deep.equals([
      [1, 0, 1000],
      [1, 0, 1000],
      // Leaves 900 ms, under the limit: the next week has it.
      [1, 0, 2000],
      [2, 0, 900],
      [3, 0, 0]
    ])
    const capped = await worked([[2100], [900], [0]])
    // Leaves 1900 ms, of which the next week has the one limit.
    expect(capped.tries.slice(3)).deep.equals([
      [1, 0, 4000],
      [2, 0, 1000],
      [3, 0, 100]
    ])
  })

  it('use and cancel answer a limit after a longer try as any other', async () => {
    const used = await worked([[9000], [0], [0]], asked =>
      asked < 2 ? 'continue' : 'use'
    )
    expect(used.tries.map(([, , limitMs]) => limitMs)).deep.equals([
      1000, 1000, 2000
    ])
    expect(used.result.practices).length(1)
    expect(used.result.shortfalls.map(line => line.timeLimit)).deep.equals([
      true,
      true
    ])
    let failure: unknown
    await worked([[9000], [0], [0]], asked =>
      asked < 2 ? 'continue' : 'cancel'
    ).catch((error: unknown) => {
      failure = error
    })
    expect((failure as EngineFailureError).failure).equals('canceled')
  })

  it('use keeps what it has and solves no later week, which are short for want of time', async () => {
    const input = threeWeeks()
    // The third week is closed: the limit, not the closing, is its reason.
    input.divisions[0].settings.blackouts = [14, 15].map(days =>
      addDays(monday, days)
    )
    for (const onLimit of [undefined, async () => 'use' as const]) {
      const { solve, asked } = solver([1])
      const built = await runPracticeBuild(input, solve, { onLimit })
      expect(asked).length(1)
      expect(built.practices).length(1)
      expect(built.shortfalls).deep.equals(
        [7, 14].map(days => ({
          divisionId: 'spring',
          teamId: 'A',
          weekOf: addDays(monday, days),
          part: 'weekdays',
          wanted: 1,
          placed: 0,
          cause: 'noFieldTime',
          timeLimit: true
        }))
      )
    }
  })

  it('says the stopped week is short for want of time only while its most practices were unknown', async () => {
    const input = setup({ hours: hours([1], '16:00', '17:30') }, ['A', 'B'])
    const stoppedAt = async (stage: number): Promise<unknown> =>
      (
        await runPracticeBuild(input, request =>
          JSON.stringify({
            ...JSON.parse(solvePracticeWeek(request)),
            limited: true,
            stage
          })
        )
      ).shortfalls[0].timeLimit
    expect(await stoppedAt(0)).equals(true)
    expect(await stoppedAt(1)).equals(undefined)
  })

  it('ends canceled at a cancel answer, an abort or a failed question, and hands on the solver’s failure', async () => {
    const failureOf = async (
      run: Promise<unknown>
    ): Promise<string | undefined> => {
      try {
        await run
      } catch (error) {
        return error instanceof EngineFailureError ? error.failure : undefined
      }
    }
    const run = async (
      session: PracticeBuildSession
    ): Promise<string | undefined> =>
      await failureOf(
        runPracticeBuild(threeWeeks(), solver([1]).solve, session)
      )
    expect(await run({ onLimit: async () => 'cancel' })).equals('canceled')
    expect(
      await run({
        onLimit: async () => {
          throw new Error('closed')
        }
      })
    ).equals('canceled')
    const stop = new AbortController()
    expect(
      await run({
        signal: stop.signal,
        onLimit: async () =>
          await new Promise(() => {
            setTimeout(() => {
              stop.abort()
            }, 0)
          })
      })
    ).equals('canceled')
    expect(await run({ signal: stop.signal })).equals('canceled')
    expect(
      await failureOf(
        runPracticeBuild(
          threeWeeks(),
          () => '{"kind":"failure","failure":"broken","message":"no"}'
        )
      )
    ).equals('broken')
  })
})
