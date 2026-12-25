import { expect } from 'chai'
import { describe, it } from 'mocha'

import type { AssessmentResults } from '../../common/leagueAssessments'
import { assessmentCsv } from './export'
import { assessmentPaths } from './openApi'

const rubric = [
  {
    id: 'a',
    letter: 'A',
    type: 'integer' as const,
    name: 'Infield',
    description: '',
    minimum: 0,
    maximum: 5
  },
  {
    id: 'b',
    letter: 'B',
    type: 'formula' as const,
    name: 'Ratio',
    description: '',
    formula: '=A/A'
  },
  {
    id: 'c',
    letter: 'C',
    type: 'text' as const,
    name: '=Field note',
    description: ''
  }
]
const results: AssessmentResults = {
  assessment: {
    id: 'assessment',
    leagueId: 'league',
    season: { id: 'szn_spring', name: 'Spring' },
    name: 'Tryouts',
    state: 'open',
    version: 1,
    createdAt: '2026-01-01',
    closedAt: null,
    closedBy: null,
    playerCount: 2,
    assessorCount: 2,
    rubric,
    rubricLocked: true,
    canAdmin: true,
    assigned: true,
    started: true,
    lastPlayerId: null,
    lastRatingId: null,
    players: [],
    assessors: [{ userId: 'assessor', name: 'Lee Smith' }]
  },
  players: [
    {
      userId: 'one',
      name: 'Player One',
      firstName: ' +Name',
      lastName: 'One',
      number: 2,
      observed: 1,
      combined: {
        a: { value: 0, contributors: 1 },
        b: { value: null, contributors: 0 }
      },
      observations: [
        {
          assessorId: 'assessor',
          included: true,
          inclusionVersion: 0,
          versions: { a: 1 },
          scores: { a: { value: 0 }, b: { value: null, reason: 'zero' } },
          note: 'Line one, "quoted"\nLine two'
        },
        {
          assessorId: 'other',
          included: false,
          inclusionVersion: 1,
          versions: {},
          scores: {},
          note: 'Still shared'
        }
      ]
    },
    {
      userId: 'two',
      name: 'Player Two',
      firstName: 'Player',
      lastName: 'Two',
      number: null,
      observed: 0,
      combined: {},
      observations: []
    }
  ]
}

describe('assessment exports', function () {
  it('separates player number, a rating named number, and its rank', function () {
    const sameId = {
      assessment: {
        ...results.assessment,
        rubric: [{ ...rubric[0], id: 'number' }]
      },
      players: results.players.map((p, i) => ({
        ...p,
        combined: { number: { value: i + 1, contributors: 1 } }
      }))
    }
    expect(
      assessmentCsv(sameId, { sort: 'rating/number', descending: true }, [
        'rank',
        'rating/number'
      ])
    ).eq('"Rank","Infield"\r\n1,2\r\n2,1\r\n')
    expect(assessmentCsv(sameId, { sort: 'number' }, ['number'])).eq(
      '"Player #"\r\n2\r\nN/A\r\n'
    )
  })
  it('uses the same filters, columns and ranks as the results sheet', function () {
    const csv = assessmentCsv(
      results,
      { sort: 'a', descending: true, coverage: 'complete', search: '2' },
      ['rank', 'a', 'count/a', 'observed']
    )
    expect(csv).equals(
      '"Rank","Infield","Infield contributors","Skills observed"\r\n1,0,1,1\r\n'
    )
  })
  it('keeps all authored notes, neutralizes spreadsheet formulas and preserves quotes and newlines', function () {
    const csv = assessmentCsv(results, {})
    expect(csv).includes('"\'=Field note"')
    expect(csv).includes('"\' +Name"')
    expect(csv).includes(
      '"Lee Smith: Line one, ""quoted""\nLine two\nAssessor: Still shared"'
    )
    expect(csv).includes('N/A,N/A,"Player","Two",N/A,0,N/A,0,N/A,0')
  })
  it('exports just the caller’s personal readings and their division error', function () {
    const csv = assessmentCsv(results, { mine: 'assessor' }, ['b', 'c'])
    expect(csv).includes('N/A · divisor is zero')
    expect(csv).not.includes('Still shared')
    expect(csv.endsWith('N/A,N/A\r\n')).equals(true)
  })
  it('exports a combined division error only when an included reading explains a missing value', function () {
    const [player] = results.players
    const [zero, other] = player.observations
    const ratio = (
      players: AssessmentResults['players'],
      mine?: string
    ): string =>
      assessmentCsv({ ...results, players }, { mine }, ['b', 'count/b'])
    const header = '"Ratio","Ratio contributors"\r\n'
    expect(ratio([player])).equals(header + '"N/A · divisor is zero",0\r\n')

    const excluded = {
      ...player,
      observations: [{ ...zero, included: false }, other]
    }
    expect(ratio([excluded])).equals(header + 'N/A,0\r\n')
    expect(ratio([excluded], zero.assessorId)).equals(
      header + '"N/A · divisor is zero",0\r\n'
    )
    expect(ratio([excluded], other.assessorId)).equals(header + 'N/A,0\r\n')

    const rated = {
      ...player,
      combined: { ...player.combined, b: { value: 1, contributors: 1 } },
      observations: [
        zero,
        { ...other, included: true, scores: { b: { value: 1 } } }
      ]
    }
    expect(ratio([rated])).equals(header + '1,1\r\n')
  })
  it('documents each resource path and CSV filter for API clients and Tess', function () {
    const paths = assessmentPaths({})
    const root = '/leagues/{leagueId}/assessments'
    expect(paths[root]).has.keys(['get', 'post'])
    const endpoint = paths[root + '/{assessmentId}/results'] as {
      get: {
        parameters: Array<{ name: string }>
        responses: Record<string, { content: object }>
      }
    }
    expect(endpoint.get.parameters.map(p => p.name)).deep.equals([
      'leagueId',
      'assessmentId',
      'format',
      'search',
      'coverage',
      'sort',
      'descending',
      'mine',
      'column',
      'player',
      'assessor',
      'since'
    ])
    expect(endpoint.get.responses['200'].content).has.property('text/csv')
  })
})
