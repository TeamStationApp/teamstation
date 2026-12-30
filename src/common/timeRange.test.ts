import { expect } from 'chai'
import { describe, it } from 'mocha'

import { timeRange } from './timeRange'

const LA = 'America/Los_Angeles'
const NEW_YORK = 'America/New_York'

/** Each case: what it shows, the start, the end, the zone and the text. */
type Case = [string, string, string | null, string, string]

function check(cases: Case[]): void {
  for (const [name, startAt, endAt, timezone, text] of cases)
    it(name, () => {
      expect(timeRange(startAt, endAt, timezone)).equals(text)
    })
}

describe('timeRange', () => {
  check([
    [
      'writes one AM or PM for a start and end in the same half of a day',
      '2027-07-01T16:00:00.000Z',
      '2027-07-01T18:00:00.000Z',
      LA,
      '9 - 11 AM'
    ],
    [
      'writes the minutes of a time off the hour',
      '2027-07-01T19:30:00.000Z',
      '2027-07-01T20:30:00.000Z',
      LA,
      '12:30 - 1:30 PM'
    ],
    [
      'writes the minutes of one side alone',
      '2027-07-01T16:05:00.000Z',
      '2027-07-01T18:00:00.000Z',
      LA,
      '9:05 - 11 AM'
    ],
    [
      'writes both marks for different halves',
      '2027-07-01T18:00:00.000Z',
      '2027-07-01T19:30:00.000Z',
      LA,
      '11 AM - 12:30 PM'
    ],
    [
      'writes noon as 12 PM',
      '2027-07-01T17:00:00.000Z',
      '2027-07-01T19:00:00.000Z',
      LA,
      '10 AM - 12 PM'
    ],
    [
      'writes midnight as 12 AM',
      '2027-07-01T07:00:00.000Z',
      '2027-07-01T08:30:00.000Z',
      LA,
      '12 - 1:30 AM'
    ],
    [
      'keeps both marks when it ends at midnight',
      '2027-07-02T06:00:00.000Z',
      '2027-07-02T07:00:00.000Z',
      LA,
      '11 PM - 12 AM'
    ],
    [
      'keeps both marks when it ends in the same half of another day',
      '2027-07-02T04:00:00.000Z',
      '2027-07-03T05:00:00.000Z',
      LA,
      '9 PM - 10 PM'
    ]
  ])
})

describe('timeRange with no end', () => {
  check([
    [
      'writes a start on the hour alone',
      '2027-07-01T15:00:00.000Z',
      null,
      LA,
      '8 AM'
    ],
    [
      'writes a start off the hour alone',
      '2027-07-01T15:30:00.000Z',
      null,
      LA,
      '8:30 AM'
    ]
  ])
})

describe('timeRange across zones and clock changes', () => {
  check([
    [
      'reads the clock in the zone given',
      '2027-07-01T16:00:00.000Z',
      '2027-07-01T18:00:00.000Z',
      NEW_YORK,
      '12 - 2 PM'
    ],
    // 6 to 7:30 PM on July 1 in Los Angeles is July 2 in Tokyo.
    [
      'reads the half in a zone where it is another day',
      '2027-07-02T01:00:00.000Z',
      '2027-07-02T02:30:00.000Z',
      'Asia/Tokyo',
      '10 - 11:30 AM'
    ],
    // One evening in Los Angeles, and past midnight in New York.
    [
      'keeps one mark where the day is the same',
      '2027-07-02T03:00:00.000Z',
      '2027-07-02T04:30:00.000Z',
      LA,
      '8 - 9:30 PM'
    ],
    [
      'keeps both marks where the day turns',
      '2027-07-02T03:00:00.000Z',
      '2027-07-02T04:30:00.000Z',
      NEW_YORK,
      '11 PM - 12:30 AM'
    ],
    // March 14, 2027: 2 AM is 3 AM.
    [
      'skips the hour that spring takes',
      '2027-03-14T09:30:00.000Z',
      '2027-03-14T10:30:00.000Z',
      LA,
      '1:30 - 3:30 AM'
    ],
    // November 7, 2027: 1 AM comes twice, so three hours read as two.
    [
      'counts the hour that autumn repeats once',
      '2027-11-07T07:30:00.000Z',
      '2027-11-07T10:30:00.000Z',
      LA,
      '12:30 - 2:30 AM'
    ]
  ])
})
