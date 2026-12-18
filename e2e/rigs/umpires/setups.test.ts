import { expect } from 'chai'
import { describe, it } from 'mocha'

import type { FixtureManifest } from '../../core/fixtures'
import type { Sql } from './seed'
import { editingState, layoutState, notesState, renameUma } from './setups'

const WORLD: FixtureManifest = {
  world: 'umpire-league',
  nonce: 'n1',
  accounts: {
    ada: {
      role: 'ada',
      email: 'a@example.test',
      password: 'p',
      userId: 'usr_ada',
      displayName: 'Ada Lee'
    },
    uma: {
      role: 'uma',
      email: 'u@example.test',
      password: 'p',
      userId: 'usr_uma',
      displayName: 'Uma Lee'
    },
    lou: {
      role: 'lou',
      email: 'l@example.test',
      password: 'p',
      userId: 'usr_lou',
      displayName: 'Lou Gehrig'
    },
    billy: {
      role: 'billy',
      email: 'b@example.test',
      password: 'p',
      userId: 'usr_billy',
      displayName: 'Billy Lee'
    }
  },
  ids: {
    league: 'lea_1',
    regular: 'sea_r',
    playoffs: 'sea_p',
    visitors: 'lea_2',
    hawks: 'tem_h',
    eagles: 'tem_e',
    majors: 'ulv_m',
    game: 'gam_1',
    plate: 'uty_p',
    field: 'uty_f',
    yearShift: '11'
  }
}

function recorder(): { sql: Sql; sent: Array<[string, unknown[]]> } {
  const sent: Array<[string, unknown[]]> = []
  return {
    sent,
    sql: async (text, values = []) => {
      sent.push([text, values])
      return { rows: [], rowCount: 1 }
    }
  }
}

describe('the umpire spec setups', function () {
  it('makes Ada and Billy umpires, two levels and an optional Field umpire', async function () {
    const { sql, sent } = recorder()
    const levels = await editingState(sql, WORLD)
    expect(levels.aa).matches(/^ulv_/)
    expect(levels.aaa).matches(/^ulv_/)
    expect(sent.slice(0, 2).map(([, values]) => values)).deep.equals([
      ['lea_1', 'usr_ada', 'usr_ada'],
      ['lea_1', 'usr_billy', 'usr_ada']
    ])
    expect(sent.at(-1)).deep.equals([
      'update division_umpire_type_requirements set optional_count = $1 where type_id = $2 and division_id = $3',
      [1, 'uty_f', 'sea_r']
    ])
  })

  it('adds the note types and the next two days’ games', async function () {
    const { sql, sent } = recorder()
    const notes = await notesState(sql, WORLD)
    expect(notes.color).matches(/^unt_/)
    expect(notes.second).matches(/^gam_/)
    const copies = sent
      .filter(([text]) => text.includes('jsonb_populate_record'))
      .map(([, values]) => JSON.parse(String(values[1])).start_at)
    expect(copies).deep.equals(['2038-04-05T00:00:00Z', '2038-04-06T00:00:00Z'])
  })

  it('lays out the schedule: thirty days, a prior game, notes, leagues and Fall Minors', async function () {
    const { sql, sent } = recorder()
    const layout = await layoutState(sql, WORLD)
    expect(layout.daily).lengthOf(30)
    expect(layout.fallGames).lengthOf(30)
    const prior = sent.find(([, values]) =>
      String(values[1]).includes('2025-11-10T22:00:00Z')
    )
    expect(JSON.parse(String(prior![1][1]))).deep.include({
      division_id: 'sea_p'
    })
    expect(
      sent
        .filter(([text]) => text.startsWith('insert into league_umpires'))
        .map(([, values]) => values)
    ).deep.equals([
      ['lea_1', 'usr_ada', 'usr_ada'],
      ['lea_2', 'usr_uma', 'usr_lou']
    ])
    expect(
      sent.find(([text]) =>
        text.startsWith('insert into umpire_assignments')
      )![1]
    ).deep.equals(['gam_1', 'uty_p:1', 'usr_uma', 'usr_ada', null])
    await renameUma(sql, WORLD)
    expect(sent.at(-1)).deep.equals([
      'update users set first_name = $1, last_name = $2 where id = $3',
      ['Ken Griffey Junior', 'Trout', 'usr_uma']
    ])
  })
})
