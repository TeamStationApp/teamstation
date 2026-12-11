import type { ScoringAction } from '../../../src/common/scoring/actions'

/**
 * What the real interpreter answered for the two dictated defensive plays of
 * `src/app/scoring/dictatedDefense.integration.ts`, as that integration
 * printed them once both plays matched their expected throws, outs and
 * credits (made with a dictation key, never written by hand). The fixture
 * page fetches them at `/cases` and plays each through production scoring.
 */
export interface DefensiveThrowCase {
  said: string
  actions: ScoringAction[]
}

export const DEFENSIVE_THROW_CASES: DefensiveThrowCase[] = [
  {
    said: '6-4-3 double play',
    actions: [
      {
        type: 'ballInPlay',
        contact: 'swing',
        trajectory: 'ground_ball',
        fielder: 13
      },
      {
        type: 'result',
        eventType: 'field_out',
        outBy: 'throw'
      },
      {
        type: 'runnerMovement',
        runner: 4,
        to: '2B',
        out: true,
        reason: 'Force Out'
      }
    ]
  },
  {
    said: 'Grounder fielded by the first baseman and thrown to the pitcher for the out',
    actions: [
      {
        type: 'ballInPlay',
        contact: 'swing',
        trajectory: 'ground_ball',
        fielder: 11
      },
      {
        type: 'result',
        eventType: 'field_out',
        outBy: 'throw'
      }
    ]
  }
]
