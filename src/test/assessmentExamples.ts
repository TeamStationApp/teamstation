import type { AssessmentResults } from '../common/leagueAssessments'

export function fieldExample(): AssessmentResults {
  const people = [
    {
      userId: 'ted',
      name: 'Ted Williams',
      firstName: 'Ted',
      lastName: 'Williams',
      number: 10
    },
    {
      userId: 'frank',
      name: 'Frank Thomas',
      firstName: 'Frank',
      lastName: 'Thomas',
      number: 2
    }
  ]
  const assessment: AssessmentResults['assessment'] = {
    id: 'sat',
    leagueId: 'league',
    season: { id: 'season', name: 'Spring' },
    name: 'Saturday tryouts',
    state: 'open',
    version: 3,
    createdAt: '2026-10-01T00:00:00Z',
    closedAt: null,
    closedBy: null,
    playerCount: 2,
    assessorCount: 2,
    rubric: [
      {
        id: 'arm',
        letter: 'A',
        name: 'Throwing',
        description: 'Throw accuracy',
        type: 'integer',
        minimum: 0,
        maximum: 5
      },
      {
        id: 'field',
        letter: 'B',
        name: 'Fielding',
        description: 'First touch',
        type: 'decimal',
        minimum: 0,
        maximum: 5
      },
      {
        id: 'average',
        letter: 'C',
        name: 'Average',
        description: 'Mean of both',
        type: 'formula',
        formula: '=(A+B)/2'
      },
      {
        id: 'note',
        letter: 'D',
        name: 'Observation',
        description: 'Describe the play',
        type: 'text'
      }
    ],
    rubricLocked: false,
    canAdmin: true,
    assigned: true,
    started: true,
    lastPlayerId: 'ted',
    lastRatingId: 'arm',
    players: people,
    assessors: [
      { userId: 'cal', name: 'Cal Ripken' },
      { userId: 'ozzie', name: 'Ozzie Smith' }
    ]
  }
  return {
    assessment,
    players: people.map((p, i): AssessmentResults['players'][number] => ({
      ...p,
      observed: i === 0 ? 2 : 0,
      combined:
        i === 0
          ? {
              arm: { value: 2, contributors: 2 },
              field: { value: 3.5, contributors: 1 },
              average: { value: 2.75, contributors: 1 }
            }
          : {},
      observations: assessment.assessors.map(a => ({
        assessorId: a.userId,
        included: true,
        inclusionVersion: 0,
        scores: {
          arm: { value: i === 0 ? 2 : null },
          field: { value: i === 0 ? 3.5 : null },
          average: { value: i === 0 ? 2.75 : null }
        },
        note: i === 0 ? 'Clean throw' : null,
        versions: { arm: 1, note: 1 }
      }))
    }))
  }
}
