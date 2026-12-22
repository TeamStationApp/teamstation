import { expect } from 'chai'
import { asArray, asNumber, asObject, asString } from 'cleaners'
import { describe, it } from 'mocha'

import { asLiteral } from './asLiteral'
import { asPracticePreview, asPracticeResult } from './practicePreviews'

const preview = {
  id: 'preview',
  leagueId: 'league',
  status: 'open',
  teamNames: { a: 'Hawks' },
  divisionNames: { s: 'Spring' },
  fieldNames: { f: 'Demo Park/North' },
  timezones: { s: 'UTC' },
  practices: [
    {
      key: 'one',
      divisionId: 's',
      teamId: 'a',
      fieldId: 'f',
      startAt: '2027-03-01T16:00:00.000Z',
      endAt: '2027-03-01T17:30:00.000Z'
    }
  ],
  shortfalls: []
}

describe('a practice preview as the app reads it', () => {
  it('keeps the practices booked over another league’s booking, and reads a preview without them as none', () => {
    const bookedOver = { one: { league: 'Demo League A', kind: 'game' } }
    expect(
      asPracticePreview({ ...preview, bookedOver }).bookedOver
    ).deep.equals(bookedOver)
    expect(asPracticePreview(preview).bookedOver).deep.equals({})
    expect(() =>
      asPracticePreview({
        ...preview,
        bookedOver: { one: { league: 'Demo League A', kind: 'meeting' } }
      })
    ).throws(TypeError)
  })

  const line = {
    divisionId: 's',
    teamId: 'a',
    weekOf: '2027-03-08',
    part: 'weekdays',
    wanted: 2,
    placed: 0,
    cause: 'noFieldTime'
  }

  it('reads a shortfall the time limit left, and leaves the mark off every other', () => {
    const read = (shortfall: object): unknown =>
      asPracticeResult({ practices: [], shortfalls: [shortfall] }).shortfalls[0]
    expect(read({ ...line, timeLimit: true })).deep.equals({
      ...line,
      timeLimit: true
    })
    // The server compares a stored result with one sent again.
    expect(read(line)).deep.equals(line)
    expect(read({ ...line, timeLimit: false })).deep.equals(line)
    expect(() => read({ ...line, timeLimit: 'yes' })).throws(TypeError)
  })

  it('is read by an app from before the time limit, as a week with no field time', () => {
    // That app's cleaner of a preview.
    const asPreviewBefore = asObject({
      id: asString,
      leagueId: asString,
      status: asLiteral('open', 'published', 'discarded'),
      teamNames: asObject(asString),
      divisionNames: asObject(asString),
      fieldNames: asObject(asString),
      timezones: asObject(asString),
      practices: asArray(
        asObject({
          key: asString,
          divisionId: asString,
          teamId: asString,
          fieldId: asString,
          startAt: asString,
          endAt: asString
        })
      ),
      shortfalls: asArray(
        asObject({
          divisionId: asString,
          teamId: asString,
          weekOf: asString,
          part: asLiteral('weekdays', 'weekend'),
          wanted: asNumber,
          placed: asNumber,
          cause: asLiteral('blackout', 'noFieldTime', 'teamBusy')
        })
      )
    })
    expect(
      asPreviewBefore({
        ...preview,
        shortfalls: [{ ...line, timeLimit: true }]
      })
    ).deep.equals({ ...preview, shortfalls: [line] })
  })
})
