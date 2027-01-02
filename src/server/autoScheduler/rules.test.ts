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
import {
  type Holding,
  limitsOf,
  type RuleContext,
  ruleProblem,
  type TeamLimits
} from './rules'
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
    // Its dates are the field's local ones too, and it is named where it can be.
    division.blackouts = new Set()
    division.name = 'Majors'
    division.endsOn = '2027-03-05'
    expect(ruleProblem(candidate, ctx)).equals(null)
    division.endsOn = '2027-03-04'
    expect(ruleProblem(candidate, ctx)).equals('Majors is closed on this date.')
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
    ).includes('maximum of 1 games on weekend')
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

    it('holds the field for a league of the run of a build with practices, whoever owns the venue', () => {
      const inRun = (leagueId: string, holding: Holding): string | null =>
        ruleProblem(checked, {
          ...context([holding]),
          leagueId,
          owners: new Map([['fld_one', ['lea_own']]]),
          runLeagues: new Set(['lea_own', 'lea_x'])
        })
      expect(inRun('lea_own', other('lea_x'))).equals(busy)
      expect(inRun('lea_x', other('lea_own'))).equals(busy)
      expect(inRun('lea_own', other('lea_y'))).equals(null)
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

describe('the hard rules of a run of several divisions', () => {
  /**
   * A crossover of Westside's (`sea_a`) and its visitors' own limits: any
   * number of games a day in Westside's, one in Eastside's (`sea_b`).
   */
  const run = (others: Holding[]): RuleContext => {
    const west = {
      doubleheaders: 'allowed' as const,
      maxGamesOnWeekend: 3
    }
    const east = { doubleheaders: 'never' as const, maxGamesOnWeekend: 2 }
    const base = context(others)
    const settings = { fieldIds: ['fld_one'], bufferMinutes: 0 }
    return {
      ...base,
      divisions: new Map([
        ['sea_a', { ...settings, ...west, leagueId: 'lea_west', league: 0 }],
        ['sea_b', { ...settings, ...east, leagueId: 'lea_east', league: 1 }]
      ]),
      limits: new Map<string, TeamLimits>([
        ['hawks', limitsOf('sea_a', west)],
        ['jays', limitsOf('sea_a', west)],
        ['rays', limitsOf('sea_b', east)],
        ['gulls', limitsOf('sea_b', east)]
      ])
    }
  }
  const crossover = game('crossover', 'sea_a', '14:00', '15:00', [
    'hawks',
    'rays'
  ])

  it('keeps a crossover to both divisions’ dates and open days, and names the one that is closed', () => {
    const theirs = { ...crossover, crossDivisionIds: ['sea_b'] }
    const day = '2027-03-06'
    for (const closed of [
      { blackouts: new Set([day]) },
      { startsOn: '2027-03-07' },
      { endsOn: '2027-03-05' },
      // Between two of its date windows, and with none at all.
      {
        windows: [
          { from: '2027-03-01', until: '2027-03-05', hours: [] },
          { from: '2027-03-07', until: '2027-03-31', hours: [] }
        ]
      },
      { windows: [] }
    ]) {
      const problems = (id: string, name: string): Array<string | null> => {
        const rules = run([])
        Object.assign(rules.divisions.get(id)!, { name, ...closed })
        // The crossover, and a game of the home team's division's own.
        return [ruleProblem(theirs, rules), ruleProblem(crossover, rules)]
      }
      expect(problems('sea_b', 'Eastside Majors')).deep.equals([
        'Eastside Majors, the visiting team’s division, is closed on this date.',
        null
      ])
      const home = 'Westside Majors is closed on this date.'
      expect(problems('sea_a', 'Westside Majors')).deep.equals([home, home])
    }
    const rules = run([])
    for (const division of rules.divisions.values())
      Object.assign(division, {
        startsOn: day,
        endsOn: day,
        // Its days alone count: a game added by hand may be outside its hours.
        windows: [{ from: day, until: day, hours: [] }]
      })
    expect(ruleProblem(theirs, rules)).equals(null)
  })

  it('keeps a crossover to the days of each visitors’ division, one filed out of the run too, whose games stay out of the limits', () => {
    const day = '2027-03-06'
    const filed = { ...crossover, crossDivisionIds: ['sea_b', 'sea_out'] }
    const other = game('theirs', 'sea_out', '08:00', '09:00', ['hawks', 'rays'])
    const rules = {
      ...run([other]),
      filedDivisions: new Map([
        ['sea_out', { name: 'Northside Majors', blackouts: new Set([day]) }]
      ])
    }
    expect(ruleProblem(filed, rules)).equals(
      'Northside Majors, the visiting team’s division, is closed on this date.'
    )
    // Without the filing the day is open, and their game that morning counts
    // toward no limit of the run's.
    expect(
      ruleProblem({ ...crossover, crossDivisionIds: ['sea_b'] }, rules)
    ).equals(null)
    // A division nothing is known of closes no day.
    expect(
      ruleProblem({ ...crossover, crossDivisionIds: ['sea_gone'] }, rules)
    ).equals(null)
  })

  it('counts each team’s day by its own division’s doubleheaders, whichever division has the other game', () => {
    // The Hawks may play twice, in either division.
    for (const division of ['sea_a', 'sea_b'])
      expect(
        ruleProblem(
          crossover,
          run([game('early', division, '08:00', '09:00', ['hawks', 'gulls'])])
        )
      ).equals(null)
    // The Rays may not, though the game is in the Hawks' division.
    for (const division of ['sea_a', 'sea_b'])
      expect(
        ruleProblem(
          crossover,
          run([game('early', division, '08:00', '09:00', ['rays', 'jays'])])
        )
      ).equals(
        'A team’s own division has no doubleheaders, and it already plays that day.'
      )
    // A game of no division of the run is no doubleheader.
    expect(
      ruleProblem(
        crossover,
        run([game('early', 'sea_elsewhere', '08:00', '09:00', ['rays', 'x'])])
      )
    ).equals(null)
  })

  it('counts each team’s week over the run’s divisions, to its own division’s maximum', () => {
    const played = (count: number, team: string): Holding[] =>
      Array.from({ length: count }, (_, n) =>
        // Alternating divisions, a day before the crossover.
        ({
          ...game(
            `prior_${n}`,
            n % 2 === 0 ? 'sea_a' : 'sea_b',
            '08:00',
            '09:00',
            [team, `other_${n}`]
          ),
          fieldId: null
        })
      )
    const week = (weeklyOthers: Holding[]): string | null =>
      ruleProblem(crossover, { ...run([]), weeklyOthers })
    expect(week(played(1, 'rays'))).equals(null)
    expect(week(played(2, 'rays'))).equals(
      'A team has reached its division’s maximum of 2 games on weekend in this week.'
    )
    expect(week(played(2, 'hawks'))).equals(null)
    expect(week(played(3, 'hawks'))).equals(
      'A team has reached this division’s maximum of 3 games on weekend in this week.'
    )
  })

  it('reads a game against its own league’s times on the field', () => {
    const rules = run([])
    const one = rules.fields.get('fld_one')!
    const times = (start: string, end: string): typeof one.availability => ({
      ...one.availability,
      hours: hoursOn([6], start, end)
    })
    rules.fields.set('fld_one', {
      ...one,
      availability: times('08:00', '12:00'),
      availabilityByLeague: [times('08:00', '12:00'), times('12:00', '18:00')]
    })
    const inEast = { ...crossover, divisionId: 'sea_b' }
    // The same afternoon, closed to Westside and open to Eastside.
    expect(ruleProblem(crossover, rules)).equals(
      'Field 1 at Demo Park is not open for all of this game.'
    )
    expect(ruleProblem(inEast, rules)).equals(null)
    // A league with no times on the field does not use it.
    rules.fields.set('fld_one', {
      ...one,
      availabilityByLeague: [times('08:00', '18:00'), null]
    })
    expect(ruleProblem(crossover, rules)).equals(null)
    expect(ruleProblem(inEast, rules)).equals(
      'Choose one of this division’s selected fields.'
    )
  })

  it('holds a field for every game of the run, whichever league has it', () => {
    const near = game('near', 'sea_b', '14:30', '15:30', ['gulls', 'terns'])
    expect(
      ruleProblem(crossover, {
        ...run([{ ...near, leagueId: 'lea_east' }]),
        leagueId: 'lea_west',
        // Westside owns the venue, so another league's booking would give way.
        owners: new Map([['fld_one', ['lea_west']]])
      })
    ).equals('Another game on Field 1 at Demo Park is too close to this one.')
  })

  describe('the holdings a check looks at', () => {
    const LEAGUES = 8
    /** Eight leagues' games, each on a field of its own, `times` over. */
    const busyRun = (times: number): RuleContext => {
      const settings = { fieldIds: ['fld_one'], bufferMinutes: 0 }
      const others: Holding[] = []
      for (let league = 0; league < LEAGUES; league++)
        for (let n = 0; n < 40; n++)
          for (let copy = 0; copy < (league === 0 ? 1 : times); copy++)
            others.push({
              ...game(
                `l${league}_${n}_${copy}`,
                `sea_${league}`,
                '08:00',
                '09:00',
                // Each league's ten teams, four games each.
                [
                  `l${league}_t${n % 10}`,
                  `l${league}_t${(n + 1 + (n % 3)) % 10}`
                ]
              ),
              fieldId: league === 0 ? 'fld_one' : `fld_${league}`,
              // Two hours apart from 05:00 back, well before the crossover.
              start: at('08:00') - (n + 1) * 2 * 60 * MINUTE,
              end: at('08:00') - (n + 1) * 2 * 60 * MINUTE + 60 * MINUTE
            })
      return {
        ...context(others),
        divisions: new Map(
          Array.from({ length: LEAGUES }, (_, league) => [
            `sea_${league}`,
            {
              ...settings,
              doubleheaders: 'allowed' as const,
              maxGamesOnWeekdays: 200,
              maxGamesOnWeekend: 200,
              league
            }
          ])
        ),
        // One coach has a team in each of the first two leagues.
        headCoaches: { l0_t0: 'coach', l1_t9: 'coach' },
        looked: { holdings: 0 }
      }
    }
    const checked = game('checked', 'sea_0', '14:00', '15:00', [
      'l0_t0',
      'l1_t0'
    ])
    /** How many holdings are on the field, or of its teams or their coaches. */
    const touching = ({ others }: RuleContext): number =>
      others.filter(
        ({ fieldId, teamIds }) =>
          fieldId === 'fld_one' ||
          teamIds.some(team => ['l0_t0', 'l1_t0', 'l1_t9'].includes(team))
      ).length

    it('visits only the holdings of its field, teams and coaches, and no more when unrelated ones double', () => {
      const rules = busyRun(1)
      expect(ruleProblem(checked, rules)).equals(null)
      const visited = rules.looked!.holdings
      expect(visited).equals(touching(rules))
      expect(visited).lessThan(rules.others.length / 4)
      // Twice as many games in the six leagues it has nothing to do with.
      const doubled = busyRun(2)
      doubled.others = [
        ...rules.others,
        ...doubled.others.filter(
          ({ key }) => key.endsWith('_1') && !key.startsWith('l1_')
        )
      ]
      expect(doubled.others.length).equals(rules.others.length + 6 * 40)
      expect(ruleProblem(checked, doubled)).equals(null)
      expect(doubled.looked!.holdings).equals(visited)
      console.log(
        `      visits ${visited} of ${rules.others.length} holdings, and ${doubled.looked!.holdings} of ${doubled.others.length}`
      )
    })

    it('answers what a walk over every holding would', () => {
      const teams = ['hawks', 'jays', 'rays', 'gulls', 'terns']
      const limits = run([]).limits!
      let seed = 11
      const next = (below: number): number => {
        seed = (seed * 1103515245 + 12345) % 2147483648
        return Math.floor(seed / 65536) % below
      }
      const answers = new Set<string | null>()
      for (let round = 0; round < 300; round++) {
        const holdings = Array.from({ length: next(5) }, (_, n): Holding => {
          const home = next(teams.length)
          const start = at('08:00') + next(12) * 60 * MINUTE
          return {
            key: `held_${n}`,
            fieldId: ['fld_one', 'fld_two', null][next(3)],
            size: '50/70',
            teamIds: [teams[home], teams[(home + 1 + next(4)) % teams.length]],
            divisionId: ['sea_a', 'sea_b', null][next(3)],
            start,
            end: start + 90 * MINUTE
          }
        })
        const rules = {
          ...run([]),
          headCoaches: { jays: 'coach', rays: 'coach' }
        }
        // One holding at a time, then a count of every one, by hand.
        const walk = (): string | null => {
          for (const other of holdings) {
            const problem = ruleProblem(crossover, {
              ...rules,
              others: [other],
              weeklyOthers: []
            })
            if (problem != null) return problem
          }
          for (const team of crossover.teamIds) {
            const own = limits.get(team)!
            const played = holdings.filter(
              each => each.divisionId != null && each.teamIds.includes(team)
            ).length
            if (played >= own.weekend)
              return `A team has reached ${own.divisionId === 'sea_a' ? 'this' : 'its'} division’s maximum of ${own.weekend} games on weekend in this week.`
          }
          return null
        }
        const problem = ruleProblem(crossover, { ...rules, others: holdings })
        expect(problem, JSON.stringify(holdings)).equals(walk())
        answers.add(problem)
      }
      // The rounds met no problem, and each of the kinds there are.
      expect(answers.size).greaterThan(4)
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
