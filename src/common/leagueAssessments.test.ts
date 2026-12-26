import { expect } from 'chai'
import { describe, it } from 'mocha'

import type { RatingDefinition } from './assessmentRubric'
import type {
  AssessmentDetail,
  AssessmentResult,
  AssessmentResults,
  ResultQuery
} from './leagueAssessments'
import { selectAssessmentResults } from './leagueAssessments'

const ratings: RatingDefinition[] = [
  {
    id: 'speed',
    name: 'Speed',
    letter: 'A',
    type: 'integer',
    description: '',
    minimum: 0,
    maximum: 5
  },
  {
    id: 'throw',
    name: 'Throw',
    letter: 'B',
    type: 'decimal',
    description: '',
    minimum: 0,
    maximum: 5
  },
  {
    id: 'comp',
    name: 'Composite',
    letter: 'C',
    type: 'formula',
    description: '',
    formula: '=(A+B)/2'
  },
  { id: 'note', name: 'Note', letter: 'D', type: 'text', description: '' }
]
const header: AssessmentDetail = {
  id: 'assessment',
  name: 'Tryouts',
  leagueId: 'league',
  season: { id: 'season', name: 'Spring' },
  state: 'open',
  version: 1,
  createdAt: '2026-01-01',
  closedAt: null,
  closedBy: null,
  playerCount: 3,
  assessorCount: 1,
  canAdmin: false,
  assigned: true,
  started: true,
  lastPlayerId: null,
  lastRatingId: null,
  players: [],
  assessors: [],
  rubricLocked: true,
  rubric: ratings
}
function player(
  userId: string,
  firstName: string,
  lastName: string,
  number: number | null,
  value: number | null,
  observed: number
): AssessmentResult {
  return {
    userId,
    firstName,
    lastName,
    name: firstName + ' ' + lastName,
    number,
    observed,
    combined: {
      speed: { value, contributors: value === null ? 0 : 2 },
      comp: { value, contributors: value === null ? 0 : 1 }
    },
    observations: [
      {
        assessorId: 'observer',
        included: false,
        inclusionVersion: 1,
        versions: {},
        note: 'note',
        scores: {
          speed: { value: 0 },
          throw: { value: null },
          comp: { value: null }
        }
      }
    ]
  }
}
const results: AssessmentResults = {
  assessment: header,
  players: [
    player('c', 'Babe', 'Ruth', null, null, 0),
    player('b', 'Hank', 'Aaron', 10, 4, 1),
    player('a', 'Ichiro', 'Suzuki', 2, 4, 2)
  ]
}
const order = (opts: ResultQuery): string[] =>
  selectAssessmentResults(results, opts).map(p => p.userId)
describe('assessment result filters, sorting and ranks', () => {
  it('sorts names independently and uses numeric number order, missing last in both directions', () => {
    expect(order({})).deep.eq(['a', 'b', 'c'])
    expect(order({ descending: true })).deep.eq(['b', 'a', 'c'])
    expect(order({ sort: 'firstName' })).deep.eq(['c', 'b', 'a'])
    expect(order({ sort: 'lastName' })).deep.eq(['b', 'c', 'a'])
    expect(order({ sort: 'lastName', descending: true })).deep.eq([
      'a',
      'c',
      'b'
    ])
  })
  it('ties included scores on stable identity, and gives missing scores no rank', () => {
    for (const sort of ['speed', 'comp'])
      for (const descending of [true, false]) {
        const rows = selectAssessmentResults(results, { sort, descending })
        expect(rows.map(p => p.userId)).deep.eq(['a', 'b', 'c'])
        expect(rows.map(p => p.rank)).deep.eq([1, 1, null])
      }
    expect(order({ sort: 'count/speed' })).deep.eq(['c', 'a', 'b'])
    expect(order({ sort: 'observed', descending: true })).deep.eq([
      'a',
      'b',
      'c'
    ])
  })
  it('filters by the visible identity or number and recorded skill coverage', () => {
    expect(order({ coverage: 'complete' })).deep.eq(['a'])
    expect(order({ coverage: 'partial' })).deep.eq(['b'])
    expect(order({ coverage: 'unrated' })).deep.eq(['c'])
    for (const search of ['10', 'Hank', ' aAROn '])
      expect(order({ search })).deep.eq(['b'])
    expect(order({ search: 'nobody' })).deep.eq([])
  })
  it('personal results include an excluded assessor’s original zero and their missing formulas', () => {
    const mine = selectAssessmentResults(results, {
      mine: 'observer',
      coverage: 'partial',
      sort: 'speed'
    })
    expect(mine).length(3)
    expect(mine[0].combined.speed).deep.eq({ value: 0, contributors: 1 })
    expect(mine[0].combined.comp).deep.eq({ value: null, contributors: 0 })
    expect(
      selectAssessmentResults(results, {
        mine: 'someone else',
        coverage: 'unrated'
      })
    ).length(3)
  })
})
