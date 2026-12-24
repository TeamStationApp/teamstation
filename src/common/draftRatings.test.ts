import { expect } from 'chai'
import { describe, it } from 'mocha'

import type { RatingDefinition } from './assessmentRubric'
import type { DraftMetricMapping } from './draftRatings'
import { draftRatings, editableRatingsMessage } from './draftRatings'
import type {
  AssessmentDetail,
  AssessmentResult,
  AssessmentResults,
  CombinedReading
} from './leagueAssessments'

const arm: RatingDefinition = {
  id: 'arm',
  origin: 'original-arm',
  letter: 'A',
  name: 'Arm',
  description: '',
  type: 'integer',
  minimum: 0,
  maximum: 5
}
const formula: RatingDefinition = {
  id: 'scaled',
  origin: 'original-scaled',
  letter: 'B',
  name: 'Scaled',
  description: '',
  type: 'formula',
  formula: '=A/2'
}
const note: RatingDefinition = {
  id: 'note',
  letter: 'C',
  name: 'Note',
  description: '',
  type: 'text'
}
const pool = [
  { userId: 'p', name: 'Ichiro' },
  { userId: 'q', name: 'Willie' },
  { userId: 'r', name: 'Tim' }
]
function source(
  id: string,
  state: AssessmentDetail['state'],
  armRating: RatingDefinition,
  readings: Array<[string, number | null, number]>
): AssessmentResults {
  const players: AssessmentResult[] = readings.map(
    ([userId, value, contributors]) => ({
      userId,
      name: userId,
      firstName: userId,
      lastName: '',
      number: 108,
      observed: contributors > 0 ? 1 : 0,
      combined: {
        [armRating.id]: { value, contributors },
        scaled: { value: value == null ? null : value / 2, contributors }
      },
      observations: [
        {
          assessorId: 'coach',
          included: false,
          inclusionVersion: 1,
          scores: {},
          versions: {},
          note: 'Keep the old note'
        }
      ]
    })
  )
  return {
    assessment: {
      id,
      name: id,
      leagueId: 'league',
      season: { id: 'season', name: 'Spring' },
      state,
      version: 1,
      closedAt: null,
      closedBy: null,
      createdAt: '',
      playerCount: players.length,
      assessorCount: 1,
      rubric: [armRating, formula, note],
      rubricLocked: true,
      canAdmin: false,
      assigned: false,
      started: false,
      lastPlayerId: null,
      lastRatingId: null,
      players,
      assessors: [{ userId: 'coach', name: 'Babe Ruth' }]
    },
    players
  }
}
describe('draft ratings across imported player identities and assessment days', () => {
  it('weights distinct observations, keeps zero, shares equivalent formulas, and leaves manual players unrated', () => {
    const a = source('Saturday', 'open', arm, [
      ['p', 3, 2],
      ['q', 0, 1]
    ])
    const b = source('Sunday', 'closed', arm, [
      ['p', 0, 1],
      ['ignored', 5, 1]
    ])
    const unrelated = source('Other', 'open', arm, [['absent', 4, 1]])
    const result = draftRatings(pool, [a, b, a, unrelated])
    const [skill, calc] = result.metrics
    expect(result.metrics).length(2)
    expect(result.players.map(row => row.userId)).deep.eq(['p', 'q', 'r'])
    expect(result.players[0].combined[skill.id]).deep.eq({
      value: 2,
      contributors: 3
    })
    expect(result.players[0].combined[calc.id]).deep.eq({
      value: 1,
      contributors: 3
    })
    expect(result.players[1].combined[skill.id]).deep.eq({
      value: 0,
      contributors: 1
    })
    expect(result.players[2].combined[skill.id]).deep.eq({
      value: null,
      contributors: 0
    })
    expect(result.players[0].notes).length(2)
    expect(result.players[0].notes[0]).deep.eq({
      assessmentId: 'Saturday',
      assessorId: 'coach',
      author: 'Babe Ruth',
      text: 'Keep the old note',
      included: false
    })
    expect(result.players[0].sources.map(day => day.assessmentId)).deep.eq([
      'Saturday',
      'Sunday'
    ])
    expect(result.editableSources).deep.eq([
      { id: 'Saturday', name: 'Saturday' }
    ])
    expect(editableRatingsMessage(result.editableSources, false)).eq(
      'Ratings can still change. We recommend closing Saturday before starting the draft.'
    )
    expect(editableRatingsMessage(result.editableSources, true)).eq(
      'Ratings can still change while Saturday is open.'
    )
    a.assessment.state = 'closed'
    a.players[0].combined.arm = { value: 1, contributors: 1 }
    expect(draftRatings(pool, [a, b]).players[0].combined[skill.id].value).eq(
      0.5
    )
    expect(
      editableRatingsMessage(draftRatings(pool, [a, b]).editableSources, true)
    ).eq(null)
    expect(
      draftRatings(pool, []).players.every(
        p => Object.keys(p.combined).length === 0
      )
    ).eq(true)
  })
  it('compares the referenced definition chain before combining copied formulas', () => {
    const scaled = { ...formula, formula: '=A' }
    const total = {
      ...formula,
      id: 'total',
      origin: 'original-total',
      letter: 'C',
      formula: '=B+B'
    }
    function day(
      name: string,
      rubric: RatingDefinition[],
      value: number
    ): AssessmentResults {
      const result = source(name, 'closed', arm, [['p', 1, 1]])
      result.assessment.rubric = rubric
      result.players[0].combined.total = { value, contributors: 1 }
      return result
    }
    const original = day('Original', [arm, scaled, total], 2)
    const equivalent = day(
      'Copy',
      [
        { ...total, formula: '=y + Y' },
        { ...scaled, letter: 'Y', formula: '= x' },
        { ...arm, name: 'Throw', letter: 'X' },
        { ...arm, id: 'unrelated', letter: 'U' }
      ],
      4
    )
    const differentFormula = day(
      'Changed formula',
      [arm, { ...scaled, formula: '=A*100' }, total],
      200
    )
    const differentScale = day(
      'Changed scale',
      [{ ...arm, maximum: 10 }, scaled, total],
      6
    )
    const independentInput = day(
      'Replaced input',
      [{ ...arm, origin: 'independent-arm' }, scaled, total],
      8
    )
    const days = [
      original,
      equivalent,
      differentFormula,
      differentScale,
      independentInput
    ]
    const mapping = {
      assessmentId: 'Changed formula',
      ratingId: scaled.id,
      targetAssessmentId: 'Original',
      targetRatingId: scaled.id
    }
    function totals(mappings: DraftMetricMapping[] = []): CombinedReading[] {
      const result = draftRatings(pool, days, mappings)
      return result.metrics
        .filter(metric => metric.sources[0].rating.id === total.id)
        .map(metric => result.players[0].combined[metric.id])
    }
    const separate = [
      { value: 3, contributors: 2 },
      { value: 200, contributors: 1 },
      { value: 6, contributors: 1 },
      { value: 8, contributors: 1 }
    ]
    expect(totals()).to.deep.equal(separate)
    expect(totals([mapping])).to.deep.equal(separate)
    expect(
      totals([{ ...mapping, ratingId: total.id, targetRatingId: total.id }])
    ).to.deep.equal([
      { value: 206 / 3, contributors: 3 },
      { value: 6, contributors: 1 },
      { value: 8, contributors: 1 }
    ])
  })
  it('separates historical days with the same local ID and honors their recorded mapping until a field is replaced', () => {
    const legacyArm = { ...arm, origin: undefined }
    const days = ['First', 'Second'].map((day, index) =>
      source(day, 'closed', legacyArm, [['p', index + 2, 1]])
    )
    const raw = draftRatings(pool, days).metrics.filter(m => m.name === 'Arm')
    expect(raw).length(2)
    expect(raw[0].id).not.eq(raw[1].id)
    const historicalKey = JSON.stringify(['arm', 'integer', 0, 5, null])
    const mapping = {
      assessmentId: 'Second',
      ratingId: 'arm',
      targetAssessmentId: 'First',
      targetRatingId: 'arm',
      sourceDefinition: historicalKey,
      targetDefinition: historicalKey
    }
    const reviewed = (): ReturnType<typeof draftRatings> =>
      draftRatings(pool, days, [mapping], { reviewConflicts: true })
    const grouped = reviewed()
    expect(grouped.mappingWarnings).deep.eq([])
    expect(grouped.players[0].combined[raw[0].id]).deep.eq({
      value: 2.5,
      contributors: 2
    })
    days[1].assessment.rubric[0] = arm
    expect(reviewed().metrics.filter(m => m.name === 'Arm')).length(2)
    expect(reviewed().mappingWarnings).deep.eq([
      'Second: review the mapping for Arm'
    ])
  })
  it('projects original readings only for linked identities and retains a source if a player leaves its sheet', () => {
    const day = source('Saturday', 'open', arm, [
      ['p', 0, 1],
      ['q', 4, 1]
    ])
    day.players[0].observations[0].scores = {
      arm: { value: 0 },
      scaled: { value: null, reason: 'missing' }
    }
    const result = draftRatings(pool, [
      { ...day, importedPlayerIds: ['p', 'p', 'r'] }
    ])
    const [p, q, r] = result.players
    expect(p.sources).to.have.length(1)
    expect(p.sources[0]).to.deep.include({
      state: 'open',
      observations: [
        {
          assessorId: 'coach',
          author: 'Babe Ruth',
          included: false,
          scores: day.players[0].observations[0].scores
        }
      ]
    })
    expect(q.sources).to.deep.equal([])
    expect(q.notes).to.deep.equal([])
    expect(r.sources[0]).to.deep.include({
      assessmentId: 'Saturday',
      number: null,
      observations: []
    })
    expect(r.combined[result.metrics[0].id].value).to.equal(null)
  })
  it('combines raw observations on the same day under one pool representative and keeps their source identities', () => {
    const day = source('Saturday', 'open', arm, [
      ['p', 2, 1],
      ['q', 4, 1]
    ])
    const result = draftRatings([pool[0]], [day], [], {
      representatives: new Map([
        ['p', 'p'],
        ['q', 'p']
      ])
    })
    expect(result.players).length(1)
    const player = result.players[0]
    expect(player.combined[result.metrics[0].id]).deep.eq({
      value: 3,
      contributors: 2
    })
    expect(player.sources.map(s => s.sourcePlayerId)).deep.eq(['p', 'q'])
    expect(player.notes.map(n => n.sourcePlayerId)).deep.eq(['p', 'q'])
  })
  it('separates a mapped formula after either reviewed dependency changes, even if both definitions become identical', () => {
    const first = source('Saturday', 'open', { ...arm, maximum: 10 }, [
      ['p', 2, 1]
    ])
    const second = source('Sunday', 'open', arm, [['p', 4, 1]])
    const days = [first, second]
    const fields = draftRatings(pool, days).metrics.flatMap(
      metric => metric.sources
    )
    const mapping = {
      assessmentId: 'Saturday',
      ratingId: 'scaled',
      targetAssessmentId: 'Sunday',
      targetRatingId: 'scaled',
      sourceDefinition: fields.find(
        s => s.assessmentId === 'Saturday' && s.rating.id === 'scaled'
      )!.definitionKey,
      targetDefinition: fields.find(
        s => s.assessmentId === 'Sunday' && s.rating.id === 'scaled'
      )!.definitionKey
    }
    const read = (): ReturnType<typeof draftRatings> =>
      draftRatings(pool, days, [mapping], { reviewConflicts: true })
    expect(read().metrics.filter(m => m.name === 'Scaled')).length(1)
    second.assessment.rubric[0] = { ...arm, maximum: 10 }
    expect(read().metrics.filter(m => m.name === 'Scaled')).length(2)
    expect(read().mappingWarnings).deep.eq([
      'Saturday: review the mapping for Scaled'
    ])
    second.assessment.rubric[0] = arm
    first.assessment.rubric[0] = arm
    expect(read().metrics.filter(m => m.name === 'Scaled')).length(2)
    expect(read().mappingWarnings).deep.eq([
      'Saturday: review the mapping for Scaled'
    ])
  })
  it('keeps independent or scale-changed definitions apart unless explicitly mapped, and guards against a duplicate column in one day', () => {
    const a = source('Day one', 'open', arm, [['p', 3, 2]])
    const other = { ...arm, id: 'throw', name: 'Throw' }
    const b = source('Day two', 'open', other, [['p', null, 0]])
    expect(draftRatings(pool, [a, b]).metrics).length(4)
    expect(
      editableRatingsMessage(draftRatings(pool, [a, b]).editableSources, true)
    ).eq('Ratings can still change while Day one, Day two are open.')
    const mapping = {
      assessmentId: 'Day two',
      ratingId: 'throw',
      targetAssessmentId: 'Day one',
      targetRatingId: 'arm'
    }
    const mapped = draftRatings(pool, [a, b], [mapping])
    expect(mapped.metrics).length(3)
    const skill = mapped.metrics.find(m => m.name === 'Arm')!
    expect(skill.sources.map(s => s.rating.id)).deep.eq(['arm', 'throw'])
    expect(mapped.players[0].combined[skill.id]).deep.eq({
      value: 3,
      contributors: 2
    })
    expect(() =>
      draftRatings(
        pool,
        [a],
        [
          {
            assessmentId: 'Day one',
            ratingId: 'arm',
            targetAssessmentId: 'Day one',
            targetRatingId: 'scaled'
          }
        ]
      )
    ).to.throw('same assessment')
    b.assessment.rubric[0] = { ...arm, maximum: 10 }
    expect(
      draftRatings(pool, [a, b]).metrics.filter(m => m.name === 'Arm')
    ).length(2)
  })
})
