import { expect } from 'chai'
import type { Kysely } from 'kysely'
import { describe, it } from 'mocha'

import { HttpError } from '../../common/errors'
import { asPostEventsBody } from '../../common/gumboPlay'
import type { Database } from '../db/database'
import { IMPORTS_MOVED, postGamePlays } from './postPlays'

/** A play with no TeamStation record. */
const PLAY = {
  about: { atBatIndex: 0, inning: 1, halfInning: 'top' },
  result: { eventType: 'single', description: 'A single' },
  count: { outs: 0 }
}

/** A database the post must not reach before it answers. */
class Reached extends Error {}
const untouched = new Proxy(
  {},
  {
    get: () => {
      throw new Reached('The post reached the database')
    }
  }
) as unknown as Kysely<Database>

async function posted(body: Record<string, unknown>): Promise<unknown> {
  return await postGamePlays(untouched, 'gam_x', asPostEventsBody(body)).catch(
    (error: unknown) => error
  )
}

describe('the scoring route’s posts', function () {
  for (const [name, source] of [
    ['an outside scorer', { system: 'external' }],
    ['GameChanger', { system: 'gamechanger' }],
    ['a person typing', { system: 'manual' }],
    ['any other named sender', { system: 'otherScorer' }],
    ['a post that names no system', {}],
    ['a post with no source', undefined]
  ] as const)
    it(`refuses ${name} with the 400, record-less plays among them, writing nothing`, async function () {
      for (const body of [
        { plays: [PLAY] },
        { plays: [PLAY], mode: 'live', currentPlay: null },
        { plays: [] }
      ]) {
        const error = await posted({
          ...body,
          ...(source === undefined ? {} : { source })
        })
        expect(error).instanceOf(HttpError)
        expect((error as HttpError).status).equals(400)
        expect((error as HttpError).message).equals(IMPORTS_MOVED)
        expect(IMPORTS_MOVED).equals('imports use /api/import/v1')
      }
    })

  it('takes a TeamStation post whose plays and at-bat carry no record', async function () {
    for (const system of ['teamstation']) {
      const error = await posted({
        source: { system },
        mode: 'live',
        plays: [PLAY],
        currentPlay: {
          ...PLAY,
          about: { ...PLAY.about, atBatIndex: 1, isComplete: false }
        }
      })
      // Past the check, on to the database, as today.
      expect(error, system).instanceOf(Reached)
    }
  })

  it('reads no replaceFinal any more', function () {
    const body = asPostEventsBody({
      source: { system: 'teamstation' },
      plays: [PLAY],
      replaceFinal: true
    })
    expect(body).not.to.have.property('replaceFinal')
  })
})
