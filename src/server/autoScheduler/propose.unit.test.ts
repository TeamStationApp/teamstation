import { mock } from 'node:test'

import { expect } from 'chai'
import { afterEach, describe, it } from 'mocha'

import { twoLeagues } from '../../common/autoScheduler/fixtures.test'
import type { PlannedGame } from '../../common/autoScheduler/types'
import type { GameProposal } from '../../common/gameApprovals'
import { withQueryReplies } from '../../test/queryReplies'
import * as approvals from '../schedule/gameApprovals'
import { changedDivisions, type Tallies } from './cancel'
import { proposePlanned } from './propose'
import type { Snapshot } from './snapshot'

const actor = { userId: 'usr_admin', scopes: [], isAdmin: false }
const clock = { now: () => new Date('2027-01-01') }

describe('proposing a run’s games again', function () {
  afterEach(function () {
    mock.restoreAll()
  })

  it('files a game between two divisions as it was, though no group joins them, and counts it for the visitors’ own', async function () {
    const engine = twoLeagues()
    const [west, , east] = engine.divisions
    const planned = (key: string): PlannedGame => ({
      key,
      divisionId: west.id,
      homeTeamId: west.participants[0],
      awayTeamId: east.participants[0],
      exhibition: false,
      fieldId: engine.fields[0].id,
      size: '50/70',
      startAt: '2027-03-06T16:00:00Z',
      endAt: '2027-03-06T17:30:00Z'
    })
    const snap: Snapshot = {
      engine,
      existing: 'replace',
      teamIds: null,
      knownGameIds: [],
      replaceGameIds: [],
      reschedules: [],
      crossings: {
        'listed:prv:one': { crossDivisionId: east.id, countsInBoth: true }
      },
      teams: [],
      divisions: [],
      fields: []
    }
    const proposed = mock.method(
      approvals,
      'proposeGames',
      async (_db: unknown, _actor: unknown, bodies: GameProposal[]) =>
        bodies.map((_body, i) => ({
          id: `request-${i}`,
          status: 'accepted',
          game_id: `game-${i}`
        }))
    )
    const tallies: Tallies = new Map()
    await withQueryReplies(
      ({ sql }) =>
        sql.includes('from "system_settings"') ? [{ value: true }] : [],
      async db => {
        await proposePlanned(
          db,
          actor,
          'spv_new',
          snap,
          [planned('listed:prv:one')],
          clock,
          tallies
        )
      }
    )
    const context = proposed.mock.calls[0].arguments.at(-1) as unknown as {
      crossovers: Map<string, approvals.CrossoverFiling>
    }
    expect([...context.crossovers]).deep.equals([
      [
        'schedule:spv_new:listed:prv:one',
        { crossDivisionId: east.id, countsInBoth: true }
      ]
    ])
    expect(changedDivisions(tallies)).deep.equals([west.id, east.id])
  })
})
