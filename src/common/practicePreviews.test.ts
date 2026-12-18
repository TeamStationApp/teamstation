import { expect } from 'chai'
import { describe, it } from 'mocha'

import { asPracticePreview } from './practicePreviews'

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
})
