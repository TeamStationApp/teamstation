import { expect } from 'chai'
import { describe, it } from 'mocha'

import type { ScheduleOption } from './autoScheduler/types'
import type { CrossGroup } from './divisionScheduling'
import {
  asPreviewRequest,
  asPreviewResult,
  asPreviewRun,
  asSchedulePreview
} from './schedulePreviews'
import { TEAM_TINTS } from './teamTints'

const row = {
  teamId: 'tem_hawks',
  divisionId: 'sea_west',
  regularGames: 8,
  mornings: 3,
  afternoons: 5,
  evenings: 0,
  weekdays: [0, 0, 0, 0, 0, 0, 8],
  shortestGapDays: 7,
  longestGapDays: 14,
  doubleheaders: 0
}
const game = {
  key: 'one',
  divisionId: 'sea_west',
  homeTeamId: 'tem_hawks',
  awayTeamId: 'tem_rays',
  exhibition: false,
  fieldId: 'fld_one',
  size: '46/60' as const,
  startAt: '2027-03-06T16:00:00.000Z',
  endAt: '2027-03-06T17:30:00.000Z'
}
/** An option of a run with a group: a crossover, and a team short of one. */
const crossed: ScheduleOption = {
  games: [{ ...game, groupId: 'grp_majors' }],
  fairness: [{ ...row, interleague: 2, crossHome: 1, crossAway: 1 }],
  reasons: [],
  unmet: [
    {
      divisionId: 'sea_west',
      groupId: 'grp_majors',
      message: 'Majors: Westside Hawks got 2 of 3 interleague games',
      cause: 'not enough open field time that suits both teams of each game'
    }
  ],
  score: [1]
}
/** One of a run without groups. */
const plain: ScheduleOption = {
  games: [game],
  fairness: [row],
  reasons: ['1 more doubleheader'],
  unmet: [{ divisionId: 'sea_west', message: 'short', cause: 'no time' }],
  score: [2]
}

const stored = (options: ScheduleOption[]): unknown => ({
  id: 'spv_one',
  leagueId: 'lea_west',
  mode: 'full',
  existing: 'workAround',
  status: 'open',
  createdAt: '2027-01-01T00:00:00.000Z',
  options,
  blocking: null,
  edits: { option: 0, rejectedGameKeys: [], addedGames: [] },
  replacing: 0,
  publishedOption: null,
  publishedAt: null,
  teams: [],
  divisions: [],
  fields: []
})

const group: CrossGroup = {
  id: 'grp_majors',
  name: 'Majors',
  tint: TEAM_TINTS[0],
  divisionIds: ['sea_west', 'sea_east'],
  interleagueGames: { sea_west: 3, sea_east: 3 },
  exhibition: false
}
const league = (leagueId: string, seasonId: unknown = 'szn_a'): unknown => ({
  leagueId,
  seasonId,
  divisionIds: [`sea_${leagueId}`]
})

describe('a schedule preview on the wire', function () {
  it('keeps a crossover’s group, the crossover figures and a group’s unmet line', function () {
    expect(
      asPreviewResult({ options: [crossed], blocking: null }).options
    ).deep.equals([crossed])
    expect(asSchedulePreview(stored([crossed])).options).deep.equals([crossed])
  })

  it('reads an option without them as before', function () {
    expect(
      asPreviewResult({ options: [plain], blocking: null }).options
    ).deep.equals([plain])
    expect(asSchedulePreview(stored([plain])).options).deep.equals([plain])
  })

  it('leaves out each optional key that was not sent, and only those', function () {
    const some: ScheduleOption = {
      ...plain,
      fairness: [
        { ...row, interleague: 0 },
        { ...row, crossAway: 0 }
      ]
    }
    const [option] = asPreviewResult({
      options: [some],
      blocking: null
    }).options
    expect(option).deep.equals(some)
    expect(option.games[0]).not.to.have.any.keys('groupId')
    expect(option.fairness[1]).not.to.have.any.keys('interleague', 'crossHome')
  })
})

describe('the run a build asks for', function () {
  it('takes the leagues with their seasons and divisions, and the groups', function () {
    const run = {
      leagues: [league('west'), league('east')],
      groups: [group],
      countInBoth: false
    }
    expect(asPreviewRequest({ mode: 'full', run })).deep.equals({
      mode: 'full',
      run
    })
    expect(asPreviewRequest({ mode: 'full' })).deep.equals({ mode: 'full' })
    // No groups, and both divisions counted, when left out.
    expect(asPreviewRun({ leagues: [league('west')] })).deep.equals({
      leagues: [league('west')],
      groups: [],
      countInBoth: true
    })
  })

  it('refuses a league with no season, a league twice, none and too many', function () {
    for (const [leagues, message] of [
      [
        [league('west'), league('east', null)],
        'Every league in a schedule needs a season'
      ],
      [[league('west', 'none')], 'Every league in a schedule needs a season'],
      [[league('west'), league('west')], 'Choose each league once'],
      [[], 'Schedule 1 to 8 leagues together'],
      [
        Array.from({ length: 9 }, (_, index) => league(`lea_${index}`)),
        'Schedule 1 to 8 leagues together'
      ],
      [[{ seasonId: 'szn_a', divisionIds: [] }], 'Choose the leagues'],
      [
        [
          {
            leagueId: 'west',
            seasonId: 'szn_a',
            divisionIds: Array.from({ length: 21 }, (_, n) => `sea_${n}`)
          }
        ],
        'Choose the divisions'
      ]
    ] as const)
      expect(() => asPreviewRequest({ mode: 'full', run: { leagues } })).throws(
        TypeError,
        message
      )
    expect(() => asPreviewRun('west')).throws(TypeError)
  })
})
