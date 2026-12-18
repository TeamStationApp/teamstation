import { expect } from 'chai'
import { describe, it } from 'mocha'

import { HttpError } from '../../common/errors'
import { divisionConflict, withDivisionConflict } from './divisionConflict'

/** A refusal as the Postgres driver hands it over. */
function pgError(code: string, detail?: string): Error {
  return Object.assign(new Error('raised by a trigger'), { code, detail })
}

describe('division conflicts', function () {
  it('answers a team in two divisions of one season with the other division', function () {
    const error = divisionConflict(pgError('TS001', 'Demo Majors'))
    expect(error).instanceOf(HttpError)
    expect(error?.status).equals(409)
    expect(error?.message).equals(
      'This team already plays in Demo Majors this season'
    )
  })

  it("answers another league's season", function () {
    const error = divisionConflict(pgError('TS002'))
    expect(error?.status).equals(409)
    expect(error?.message).equals('That season belongs to another league')
  })

  it('leaves every other error alone', function () {
    expect(divisionConflict(pgError('23505'))).equals(undefined)
    expect(divisionConflict(new Error('anything'))).equals(undefined)
    expect(divisionConflict(undefined)).equals(undefined)
    expect(divisionConflict(null)).equals(undefined)
  })

  it("returns the write's answer", async function () {
    expect(await withDivisionConflict(async () => 'written')).equals('written')
  })

  it('rethrows a refusal as its 409', async function () {
    const error = await withDivisionConflict(async () => {
      throw pgError('TS001', 'Demo Minors')
    }).catch((caught: unknown) => caught)
    expect(error).instanceOf(HttpError)
    expect((error as HttpError).code).equals('conflict')
    expect((error as HttpError).message).equals(
      'This team already plays in Demo Minors this season'
    )
  })

  it('rethrows any other error unchanged', async function () {
    const thrown = pgError('40001')
    const error = await withDivisionConflict(async () => {
      throw thrown
    }).catch((caught: unknown) => caught)
    expect(error).equals(thrown)
  })
})
