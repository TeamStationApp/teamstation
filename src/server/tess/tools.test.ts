import { expect } from 'chai'
import { describe, it } from 'mocha'

import { TESS_HIDDEN } from '../../common/api'
import { MAX_BATCH } from './changes'
import { runTool, TOO_MANY_CHANGES, type ToolContext } from './tools'

/** A turn that has proposed `count` changes. No refusal reads its database. */
const contextAfter = (count: number): ToolContext => ({
  get db(): never {
    throw new Error('A refused call reached the database')
  },
  userId: 'usr_demo',
  credentials: {},
  origin: 'http://127.0.0.1:9',
  now: new Date('2026-05-02T15:00:00.000Z'),
  proposals: { count },
  startedAt: '2026-05-02 15:00:00+00'
})

const CODE = '482913'
const KEY = 'tsk_demo_4f7Q2mZx9LpRk3Vb'
const MERGE = {
  method: 'POST',
  path: '/me/merges',
  body: { email: 'casey@example.test', code: CODE },
  summary: 'Merge your other account into this one'
}

/** Why confirmChange refuses `input`. */
async function refusal(input: unknown, proposed = 0): Promise<unknown> {
  const { result, changeId } = await runTool(contextAfter(proposed), {
    type: 'tool_use',
    id: 'toolu_1',
    name: 'confirmChange',
    input
  })
  expect(changeId).equals(undefined)
  expect(result.is_error).equals(true)
  return result.content
}

describe('what confirmChange refuses to propose', function () {
  it('a summary, a detail, a path or another field that repeats the code or the key', async function () {
    for (const input of [
      { ...MERGE, summary: `Merge with code ${CODE}` },
      { ...MERGE, summary: 'Merge with code 482 913' },
      { ...MERGE, details: { Code: CODE } },
      { ...MERGE, details: { [`Code ${CODE}`]: 'used' } },
      {
        ...MERGE,
        body: { apiKey: KEY },
        details: { Proof: `the key ${KEY}` }
      },
      // Written as text, the body holds it all the same.
      {
        ...MERGE,
        body: JSON.stringify(MERGE.body),
        summary: `Merge with ${CODE}`
      }
    ])
      expect(await refusal(input)).includes('Never repeat the code')
    for (const input of [
      { ...MERGE, path: `/me/merges?note=${CODE}` },
      { ...MERGE, body: { ...MERGE.body, note: `it is ${CODE}` } }
    ])
      expect(await refusal(input)).includes("the body's own field")
  })

  it('an enrollment of several players at once, written as JSON or as text', async function () {
    const rows = [{ birthDate: '2015-08-15' }, { birthDate: null }]
    for (const body of [{ rows }, JSON.stringify({ rows })])
      expect(
        await refusal({
          method: 'POST',
          path: '/leagues/lea_1/assessments/asm_1/enrollment/commit',
          body,
          summary: 'Enroll the players'
        })
      ).includes('one row the organizer can confirm')
  })

  it('a value she was only shown hidden', async function () {
    for (const body of [{ code: TESS_HIDDEN }, { apiKey: TESS_HIDDEN }])
      expect(await refusal({ ...MERGE, body })).includes('Ask the person')
  })

  it('a file for any other route, a file and a body at once, and a body she writes past 100,000 characters', async function () {
    const game = {
      method: 'POST',
      path: '/games/gam_1/events',
      bodyAttachment: 'game.json',
      summary: 'Post the whole game'
    }
    for (const other of [
      { path: '/teams/tem_1/games' },
      { path: '/games/gam_1/events/9' },
      { method: 'PUT' },
      { method: 'DELETE' }
    ])
      expect(await refusal({ ...game, ...other })).includes(
        'bodyAttachment is only for'
      )
    expect(await refusal({ ...game, body: { plays: [] } })).includes('not both')
    expect(
      await refusal({
        method: 'POST',
        path: '/games/gam_1/events',
        body: { plays: ['x'.repeat(100001)] },
        summary: 'Post the whole game'
      })
    ).includes('too large')
  })

  it('what it always has: too many at once, a call it cannot read, a refused route and a query', async function () {
    expect(await refusal(MERGE, MAX_BATCH)).equals(TOO_MANY_CHANGES)
    expect(await refusal({ ...MERGE, method: 'GET' })).includes(
      'confirmChange takes'
    )
    expect(await refusal({ ...MERGE, path: '/me/account/password' })).includes(
      'password'
    )
    expect(await refusal({ ...MERGE, path: '/graphql' })).includes(
      'graphql_query'
    )
  })
})
