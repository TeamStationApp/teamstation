import { expect } from 'chai'
import { describe, it } from 'mocha'

import { buildContext } from '../../common/autoScheduler/context'
import { Occupancy } from '../../common/autoScheduler/feasibility'
import {
  DIVISION,
  division as engineDivision,
  FIELD,
  field as engineField,
  fixedGame,
  hoursOn,
  input,
  PARTICIPANTS,
  present
} from '../../common/autoScheduler/fixtures.test'
import type { PlannedGame } from '../../common/autoScheduler/types'
import type { FieldSize } from '../../common/venues'
import { requireKeepsRules } from './placementChecks'
import { type Holding, type RuleContext, ruleProblem } from './rules'
import type { Snapshot } from './snapshot'

const MINUTE = 60 * 1000
const at = (time: string): number => Date.parse(`2027-03-06T${time}:00Z`)

const context = (others: Holding[]): RuleContext => ({
  fields: new Map([
    [
      'fld_one',
      {
        name: 'Field 1',
        venueName: 'Demo Park',
        byVenue: false,
        sizes: ['50/70'],
        availability: {
          startsOn: null,
          endsOn: null,
          // 2027-03-06 is a Saturday, open all day.
          hours: [{ weekday: 6, start: '00:00', end: '24:00' }],
          blackouts: [],
          timezone: 'UTC'
        },
        switchMs: 0
      }
    ]
  ]),
  divisions: new Map([
    [
      'sea_a',
      { fieldIds: ['fld_one'], bufferMinutes: 30, doubleheaders: 'allowed' }
    ],
    [
      'sea_b',
      { fieldIds: ['fld_one'], bufferMinutes: 0, doubleheaders: 'allowed' }
    ]
  ]),
  others
})

const game = (
  key: string,
  divisionId: string,
  start: string,
  end: string,
  teamIds: string[]
): Holding & { fieldId: string; size: FieldSize; divisionId: string } => ({
  key,
  fieldId: 'fld_one',
  size: '50/70',
  teamIds,
  divisionId,
  start: at(start),
  end: at(end)
})

/** The rule's answer on field spacing alone, open hours aside. */
const tooClose = (
  checked: ReturnType<typeof game>,
  other: Holding
): boolean => {
  const problem = ruleProblem(checked, context([other]))
  return problem?.startsWith('Another game on') === true
}

describe('the scheduler’s hard rules', () => {
  it('names a field with its venue, or by the venue alone for its only Main field', () => {
    const checked = {
      ...game('candidate', 'sea_a', '14:00', '15:00', ['home', 'away']),
      size: '60/90' as const
    }
    const ctx = context([])
    expect(ruleProblem(checked, ctx)).equals(
      'Field 1 at Demo Park can’t be set up as 60/90.'
    )
    const field = ctx.fields.get('fld_one')!
    ctx.fields.set('fld_one', { ...field, name: 'Main field', byVenue: true })
    expect(ruleProblem(checked, ctx)).equals(
      'Demo Park can’t be set up as 60/90.'
    )
    const closed = game('closed', 'sea_a', '14:00', '15:00', ['home', 'away'])
    ctx.fields.get('fld_one')!.availability.hours = []
    expect(ruleProblem(closed, ctx)).equals(
      'Demo Park is not open for all of this game.'
    )
    const other = game('other', 'sea_b', '14:30', '15:30', ['a', 'b'])
    expect(
      ruleProblem(
        game('near', 'sea_a', '14:00', '15:00', ['c', 'd']),
        context([other])
      )
    ).equals('Another game on Field 1 at Demo Park is too close to this one.')
  })
  it('applies a division blackout to the game’s field-local date and only its own division', () => {
    const ctx = context([])
    const availability = ctx.fields.get('fld_one')!.availability
    availability.timezone = 'America/Los_Angeles'
    availability.hours = [{ weekday: 5, start: '00:00', end: '24:00' }]
    const candidate = game('candidate', 'sea_a', '02:00', '03:00', [
      'home',
      'away'
    ])
    const division = ctx.divisions.get('sea_a')!
    division.blackouts = new Set(['2027-03-06'])
    expect(ruleProblem(candidate, ctx)).equals(null)
    division.blackouts = new Set(['2027-03-05'])
    expect(ruleProblem(candidate, ctx)).equals(
      'The division is closed on this date.'
    )
    expect(ruleProblem({ ...candidate, divisionId: 'sea_b' }, ctx)).equals(null)
  })

  it('uses the selected division field zone for unlocated fixed games and weekly caps', () => {
    const checked = game('candidate', 'sea_a', '18:00', '19:00', [
      'home',
      'away'
    ])
    checked.fieldId = 'west'
    const held = {
      ...game('fixed', 'sea_a', '05:30', '06:30', ['home', 'other']),
      fieldId: null
    }
    const ctx = context([held])
    const original = ctx.fields.get('fld_one')!
    ctx.fields.set('fld_one', {
      ...original,
      availability: { ...original.availability, timezone: 'America/New_York' }
    })
    ctx.fields.set('west', {
      ...original,
      availability: {
        ...original.availability,
        timezone: 'America/Los_Angeles'
      }
    })
    ctx.divisions.set('sea_a', {
      fieldIds: ['west'],
      bufferMinutes: 0,
      doubleheaders: 'never',
      maxGamesOnWeekend: 1
    })
    expect(ruleProblem(checked, ctx)).equals(null)
    // On the selected field's Saturday it must count for both daily and weekly rules.
    held.start = at('08:30')
    held.end = at('09:30')
    expect(ruleProblem(checked, ctx)).includes('doubleheaders')
    ctx.divisions.get('sea_a')!.doubleheaders = 'allowed'
    expect(ruleProblem(checked, ctx)).includes('maximum of 1 games on weekend')
  })
  it('enforces one shared weekly portion cap per team with live holdings and self exclusion', () => {
    const checked = game('candidate', 'sea_a', '14:00', '15:00', [
      'home',
      'away'
    ])
    const prior = game('prior', 'sea_a', '08:00', '09:00', ['home', 'visitor'])
    expect(ruleProblem(checked, context([prior]))).includes(
      'maximum of 1 games on weekend'
    )
    expect(
      ruleProblem(checked, context([{ ...prior, divisionId: 'sea_b' }]))
    ).equals(null)
    expect(
      ruleProblem(checked, context([{ ...prior, managerOnly: true }]))
    ).equals(null)
    expect(
      ruleProblem(checked, context([{ ...prior, key: checked.key }]))
    ).equals(null)
    expect(
      ruleProblem(checked, { ...context([prior]), weeklyOthers: [] })
    ).equals(null)
    const rules = context([])
    rules.divisions.set('sea_a', {
      fieldIds: ['fld_one'],
      bufferMinutes: 0,
      doubleheaders: 'allowed',
      maxGamesOnWeekend: 0
    })
    expect(ruleProblem(checked, rules)).includes('maximum of 0')
    rules.divisions.set('sea_a', {
      fieldIds: ['fld_one'],
      bufferMinutes: 0,
      doubleheaders: 'allowed',
      maxGamesOnWeekend: 2
    })
    expect(ruleProblem(checked, { ...rules, others: [prior] })).equals(null)
  })

  it('a manager-only interval holds the coach but leaves the field and other teams free', () => {
    const outside = {
      ...game('outside', 'sea_b', '10:00', '11:00', ['external', 'visitor']),
      managerOnly: true
    }
    const rules = {
      ...context([outside]),
      headCoaches: { external: 'coach', home: 'coach' }
    }
    const overlap = game('home-game', 'sea_a', '10:30', '11:30', [
      'visitor',
      'home'
    ])
    expect(
      ruleProblem(overlap, {
        ...rules,
        others: [{ ...outside, holdsManager: false }]
      })
    ).equals(null)
    expect(ruleProblem({ ...overlap, holdsManager: false }, rules)).equals(null)
    expect(ruleProblem(overlap, rules)).equals(
      'A Manager/Head Coach already has a game at this time.'
    )
    expect(
      ruleProblem({ ...overlap, teamIds: ['visitor', 'other'] }, rules)
    ).equals(null)
    expect(ruleProblem({ ...overlap, start: outside.end }, rules)).equals(null)
  })

  it('spaces games of two divisions on one field by the later game’s buffer, as the engine does', () => {
    // Division A asks 30 minutes between games, division B none.
    const a = game('a', 'sea_a', '10:30', '12:00', ['tem_one', 'tem_two'])
    const bRightAfter = game('b', 'sea_b', '12:00', '13:30', [
      'tem_three',
      'tem_four'
    ])
    // B comes later and asks nothing: both checks agree it fits.
    expect(tooClose(a, bRightAfter)).equals(false)
    expect(tooClose(bRightAfter, a)).equals(false)
    // A comes later, 10 minutes after B: its 30 minutes are not kept.
    const bBefore = game('b', 'sea_b', '08:30', '10:20', [
      'tem_three',
      'tem_four'
    ])
    expect(tooClose(a, bBefore)).equals(true)
    expect(tooClose(bBefore, a)).equals(true)
    // 30 minutes after B, it fits either way round.
    const bEarlier = { ...bBefore, end: a.start - 30 * MINUTE }
    expect(tooClose(a, bEarlier)).equals(false)
    expect(tooClose(bEarlier, a)).equals(false)
  })

  it('takes the checked game’s buffer for a booking outside the run', () => {
    const a = game('a', 'sea_a', '10:30', '12:00', ['tem_one', 'tem_two'])
    const outside: Holding = {
      key: 'bkg_outside',
      fieldId: 'fld_one',
      size: '50/70',
      teamIds: [],
      divisionId: null,
      start: at('12:20'),
      end: at('13:30')
    }
    expect(tooClose(a, outside)).equals(true)
    expect(tooClose(a, { ...outside, start: at('12:30') })).equals(false)
  })

  it('reads a division’s no-doubleheaders day as the field’s local day', () => {
    // Field 1 in New York, open all of Friday and Saturday.
    const local = (): RuleContext => {
      const base = context([])
      const one = base.fields.get('fld_one')!
      return {
        ...base,
        fields: new Map([
          [
            'fld_one',
            {
              ...one,
              availability: {
                ...one.availability,
                hours: [5, 6].map(weekday => ({
                  weekday,
                  start: '00:00',
                  end: '24:00'
                })),
                timezone: 'America/New_York'
              }
            }
          ]
        ]),
        divisions: new Map([
          [
            'sea_a',
            { fieldIds: ['fld_one'], bufferMinutes: 0, doubleheaders: 'never' }
          ]
        ])
      }
    }
    // 01:00Z on Saturday is Friday evening in New York, a day apart from a
    // Saturday afternoon game there, though both are Saturday in UTC.
    const friday = game('a', 'sea_a', '01:00', '02:30', ['tem_one', 'tem_two'])
    const saturday = game('b', 'sea_a', '18:00', '19:30', [
      'tem_one',
      'tem_three'
    ])
    expect(ruleProblem(saturday, { ...local(), others: [friday] })).equals(null)
    const later = game('c', 'sea_a', '21:00', '22:30', ['tem_one', 'tem_four'])
    expect(ruleProblem(later, { ...local(), others: [saturday] })).equals(
      'This division has no doubleheaders, and a team already plays that day.'
    )
  })

  it('reads each game’s no-doubleheaders day in its own field’s zone, as the engine does', () => {
    // A Los Angeles field and a New York field, both open all of Friday and
    // Saturday, in a division with no doubleheaders.
    const allDay = hoursOn([5, 6], '00:00', '24:00')
    const fieldIn = (
      id: string,
      name: string,
      timezone: string
    ): ReturnType<typeof engineField> =>
      engineField({
        id,
        name,
        availability: {
          ...engineField().availability,
          hours: allDay,
          timezone
        }
      })
    const fields = [
      fieldIn('fld_la', 'LA Field', 'America/Los_Angeles'),
      fieldIn('fld_ny', 'NY Field', 'America/New_York')
    ]
    const settings = {
      doubleheaders: 'never' as const,
      bufferMinutes: 0,
      windows: [{ from: '2027-03-01', hours: allDay }]
    }
    // 9:30 PM Friday in Los Angeles, and 9 AM Saturday in New York: different
    // days where each is played, though the first is 00:30 Saturday in New
    // York.
    const lateInLa = fixedGame(
      'gam_la',
      'tem_hawks',
      'tem_owls',
      '2027-03-06T05:30:00Z',
      90,
      { fieldId: 'fld_la' }
    )
    const morningInNy = Date.parse('2027-03-06T14:00:00Z')

    // The engine counts them on different days, so the New York slot fits.
    const engine = buildContext(
      input({
        divisions: [
          engineDivision({
            ...settings,
            fieldIds: fields.map(field => field.id)
          })
        ],
        fields,
        fixed: [lateInLa]
      })
    )
    const [first] = engine.divisions
    const slot = present(
      first.slots.find(
        each => each.fieldId === 'fld_ny' && each.start === morningInNy
      )
    )
    expect(
      new Occupancy(engine).fits(first, 'tem_hawks', 'tem_foxes', slot)
    ).equals(true)

    // The hard rules agree.
    const rules: RuleContext = {
      fields: new Map(
        fields.map(each => [
          each.id,
          {
            name: each.name,
            venueName: each.venueName,
            byVenue: each.byVenue,
            sizes: each.sizes,
            availability: each.availability,
            switchMs: 0
          }
        ])
      ),
      divisions: new Map([
        [
          first.division.id,
          {
            fieldIds: fields.map(field => field.id),
            bufferMinutes: 0,
            doubleheaders: 'never'
          }
        ]
      ]),
      others: [
        {
          key: lateInLa.key,
          fieldId: lateInLa.fieldId,
          size: lateInLa.size,
          teamIds: [lateInLa.homeTeamId, lateInLa.awayTeamId],
          divisionId: lateInLa.divisionId,
          start: lateInLa.start,
          end: lateInLa.end
        }
      ]
    }
    const checked = {
      key: 'gam_ny',
      fieldId: 'fld_ny',
      size: '50/70' as const,
      teamIds: ['tem_hawks', 'tem_foxes'],
      divisionId: first.division.id,
      start: morningInNy,
      end: morningInNy + 90 * MINUTE
    }
    expect(ruleProblem(checked, rules)).equals(null)

    // A game on a field outside the run is read in the zone of the run's
    // first field of the division's size, as the engine reads it: Los Angeles
    // here, so the same instant off the run's fields is Friday too.
    const offRun = { ...rules.others[0], fieldId: 'fld_elsewhere' }
    expect(first.zoneOf('fld_elsewhere')).equals('America/Los_Angeles')
    expect(ruleProblem(checked, { ...rules, others: [offRun] })).equals(null)
    // A Saturday morning game in Los Angeles is the same day as New York's.
    const saturdayInLa = {
      ...rules.others[0],
      start: Date.parse('2027-03-06T16:00:00Z'),
      end: Date.parse('2027-03-06T17:30:00Z')
    }
    expect(ruleProblem(checked, { ...rules, others: [saturdayInLa] })).equals(
      'This division has no doubleheaders, and a team already plays that day.'
    )
  })

  describe('another league’s holding on the field', () => {
    const checked = game('candidate', 'sea_a', '14:00', '15:00', [
      'home',
      'away'
    ])
    const other = (leagueId: string | null, teamIds = ['a', 'b']): Holding => ({
      ...game('other', 'sea_b', '14:00', '15:00', teamIds),
      divisionId: null,
      leagueId
    })
    const asRun = (
      leagueId: string,
      owners: string[],
      holding: Holding
    ): string | null =>
      ruleProblem(checked, {
        ...context([holding]),
        leagueId,
        owners: new Map([['fld_one', owners]])
      })
    const busy =
      'Another game on Field 1 at Demo Park is too close to this one.'

    it('passes over a holding of a league that does not own the venue for an owner, and refuses a co-owner’s', () => {
      expect(asRun('lea_own', ['lea_own', 'lea_co'], other('lea_x'))).equals(
        null
      )
      expect(asRun('lea_own', ['lea_own', 'lea_co'], other('lea_co'))).equals(
        busy
      )
      expect(asRun('lea_own', ['lea_own'], other(null))).equals(busy)
    })

    it('lets a league that does not own the venue book over another league’s holding, never its own league’s or one of no league', () => {
      for (const league of ['lea_own', 'lea_y'])
        expect(asRun('lea_x', ['lea_own'], other(league))).equals(null)
      expect(asRun('lea_x', ['lea_own'], other('lea_x'))).equals(busy)
      expect(asRun('lea_x', ['lea_own'], other(null))).equals(busy)
      // With no role read, every holding holds the field, as before.
      expect(ruleProblem(checked, context([other('lea_y')]))).equals(busy)
    })

    it('keeps a team or head coach in both leagues held either way', () => {
      const team = 'A team already plays at this time.'
      expect(asRun('lea_own', ['lea_own'], other('lea_x', ['home']))).equals(
        team
      )
      expect(asRun('lea_x', ['lea_own'], other('lea_own', ['away']))).equals(
        team
      )
      const coached = {
        ...context([other('lea_own')]),
        leagueId: 'lea_x',
        owners: new Map([['fld_one', ['lea_own']]]),
        headCoaches: { home: 'usr_coach', a: 'usr_coach' }
      }
      expect(ruleProblem(checked, coached)).equals(
        'A Manager/Head Coach already has a game at this time.'
      )
    })
  })
})

describe('an added game’s hard rules', () => {
  /** A run of the demo division with the Otters, once flagged, among its teams. */
  const run = (): Snapshot => ({
    engine: input({
      divisions: [
        engineDivision({}, { participants: [...PARTICIPANTS, 'tem_otters'] })
      ],
      fields: [engineField()]
    }),
    existing: 'workAround',
    teamIds: null,
    replaceGameIds: [],
    knownGameIds: [],
    reschedules: [],
    divisions: [],
    fields: [],
    teams: []
  })
  const added = (awayTeamId: string): PlannedGame => ({
    key: 'added',
    divisionId: DIVISION,
    homeTeamId: 'tem_hawks',
    awayTeamId,
    exhibition: false,
    fieldId: FIELD,
    size: '50/70',
    // A Saturday morning in the division's window, on the field's hours.
    startAt: '2027-03-06T16:00:00.000Z',
    endAt: '2027-03-06T17:30:00.000Z'
  })
  const now = new Date('2027-01-01T00:00:00Z')

  it('accepts a game of a team once flagged for exhibition, a participant like any other', () => {
    expect(() => {
      requireKeepsRules(run(), added('tem_otters'), [], now)
    }).not.to.throw()
  })

  it('refuses a team outside the division', () => {
    expect(() => {
      requireKeepsRules(run(), added('tem_strangers'), [], now)
    })
      .to.throw()
      .with.property('message', 'Choose two of Demo Spring’s teams')
  })
})
