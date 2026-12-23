import { mock } from 'node:test'

import { expect } from 'chai'
import { afterEach, describe, it } from 'mocha'

import { withQueryReplies } from '../../test/queryReplies'
import { atomic } from '../db/atomic'
import * as crossDivision from '../seasons/crossDivision'
import { type GameFigureIds, noteGameFigures } from './syncRevision'

const row: GameFigureIds = {
  home_team_id: 'hawks',
  away_team_id: 'rays',
  division_id: 'west',
  cross_division_id: 'east',
  counts_in_both: true
}

describe('a change to a crossover’s figures', () => {
  afterEach(() => {
    mock.restoreAll()
  })

  it('reads the columns that say where it counts, and tells the divisions it left', async () => {
    const counted = mock.method(crossDivision, 'countedIn', async () => [
      'west',
      'east'
    ])
    const told: unknown[] = []
    await withQueryReplies(
      ({ sql, parameters }) => {
        if (sql.includes('from "games"')) {
          expect(sql).includes('"cross_division_id", "counts_in_both"')
          return [
            {
              ...row,
              division_id: 'west',
              cross_division_id: null,
              counts_in_both: false,
              homeDivisionId: 'west',
              awayDivisionId: 'west'
            }
          ]
        }
        told.push(...parameters)
        return []
      },
      async db => {
        await atomic(db, async trx => {
          await noteGameFigures(trx, 'gam_1', row)
        })
      }
    )
    // What it counted in before, from the row it had.
    expect(counted.mock.calls[0].arguments[1]).deep.equals(row)
    const text = JSON.stringify(told)
    for (const id of ['west', 'east', 'hawks', 'rays'])
      expect(text).includes(id)
  })
})
