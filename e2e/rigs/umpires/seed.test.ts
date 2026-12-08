import { expect } from 'chai'
import { describe, it } from 'mocha'

import type { FixtureManifest } from '../../core/fixtures'
import {
  addFallMinors,
  addLevel,
  addNoteType,
  addUmpire,
  assign,
  certify,
  copyGame,
  dailyGames,
  gameTimes,
  insert,
  later,
  newId,
  requireCounts,
  rows,
  type Sql,
  stackSql,
  unready,
  update
} from './seed'

const WORLD: FixtureManifest = {
  world: 'umpire-league',
  nonce: 'n1',
  accounts: {},
  ids: {
    league: 'lea_1',
    hawks: 'tem_h',
    eagles: 'tem_e',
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
      return { rows: [{ n: sent.length }], rowCount: 1 }
    }
  }
}

describe('the umpire seed statements', function () {
  it('inserts and updates by parameter', async function () {
    const { sql, sent } = recorder()
    await insert(sql, 'umpire_levels', { id: 'ulv_a', name: 'AA' })
    await update(sql, 'leagues', { umpire_management: false }, { id: 'lea_1' })
    expect(sent).deep.equals([
      ['insert into umpire_levels (id, name) values ($1, $2)', ['ulv_a', 'AA']],
      [
        'update leagues set umpire_management = $1 where id = $2',
        [false, 'lea_1']
      ]
    ])
    expect(await rows(sql, 'select 1')).deep.equals([{ n: 3 }])
    expect(newId('gam')).matches(/^gam_[A-Za-z0-9_-]{16}$/)
    expect(stackSql({ stack: { control: { sql } } })).equals(sql)
    expect(() => stackSql({ stack: {} })).throws('no control routes')
  })

  it('copies the game under new ids, a day apart', async function () {
    const { sql, sent } = recorder()
    expect(gameTimes(WORLD)).deep.equals({
      start: '2038-04-04T00:00:00Z',
      end: '2038-04-04T02:00:00Z'
    })
    expect(later('2038-04-04T00:00:00Z', 1, -3)).equals(
      '2038-04-04T21:00:00.000Z'
    )
    const one = await copyGame(sql, 'gam_1', { notes: null })
    const [text, values] = sent[0]
    expect(text).contains('jsonb_populate_record')
    expect(values[0]).equals('gam_1')
    expect(JSON.parse(String(values[1]))).deep.equals({ notes: null, id: one })
    const ids = await dailyGames(sql, WORLD, 2)
    expect(ids).lengthOf(2)
    expect(JSON.parse(String(sent[2][1][1])).start_at).equals(
      '2038-04-05T00:00:00.000Z'
    )
  })

  it('adds Fall Minors with its level, counts, teams and games', async function () {
    const { sql, sent } = recorder()
    const fall = await addFallMinors(sql, WORLD, 2)
    expect(fall.games).lengthOf(2)
    const division = sent[0][1]
    expect(division).deep.equals([
      fall.fall,
      'lea_1',
      'Fall Minors',
      2038,
      '2038-03-02',
      '2038-06-30',
      'America/Los_Angeles'
    ])
    expect(sent.filter(([text]) => text.includes('division_teams'))).lengthOf(2)
    const firstGame = JSON.parse(String(sent.at(-2)![1][1]))
    expect(firstGame).deep.include({
      division_id: fall.fall,
      notes: null,
      start_at: '2038-04-03T21:00:00.000Z'
    })
  })

  it('sets counts, umpires, certifications, assignments, notes and levels', async function () {
    const { sql, sent } = recorder()
    await requireCounts(sql, WORLD, 'sea_1', { field: 2, optional: 1 })
    expect(sent.map(([, values]) => values)).deep.equals([
      ['sea_1', 'uty_p', 1, 0],
      ['sea_1', 'uty_f', 2, 1]
    ])
    await requireCounts(sql, WORLD, 'sea_2', { plate: false })
    expect(sent[2][1]).deep.equals(['sea_2', 'uty_p', 0, 0])
    await addUmpire(sql, 'lea_1', 'usr_a', 'usr_b')
    await certify(sql, 'usr_a', 'ulv_1', 'uty_f')
    await assign(sql, 'gam_1', 'uty_p:1', 'usr_a', 'usr_b')
    await assign(sql, 'gam_1', 'uty_f:1', 'usr_a', 'usr_b', 'tem_h')
    expect(sent.slice(4).map(([text]) => text.split(' (')[0])).deep.equals([
      'insert into league_umpires',
      'insert into umpire_certifications',
      'insert into umpire_assignments',
      'insert into umpire_assignments'
    ])
    expect(sent.at(-1)![1]).deep.equals([
      'gam_1',
      'uty_f:1',
      'usr_a',
      'usr_b',
      'tem_h'
    ])
    expect(await addNoteType(sql, WORLD, 'Jersey Color', 0)).matches(/^unt_/)
    expect(await addLevel(sql, WORLD, 'AA', 1)).matches(/^ulv_/)
  })

  it('takes Demo League back to before umpire management', async function () {
    const { sql, sent } = recorder()
    await unready(sql, WORLD)
    expect(sent.map(([text]) => text.split(' where')[0])).deep.equals([
      'delete from umpire_certifications',
      'delete from league_umpires',
      'delete from division_umpire_type_requirements',
      'delete from division_umpire_requirements',
      'delete from umpire_levels',
      'delete from umpire_types',
      'update leagues set umpire_management = $1, umpire_credits = $2'
    ])
  })
})
