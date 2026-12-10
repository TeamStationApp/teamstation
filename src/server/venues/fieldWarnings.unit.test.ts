import { expect } from 'chai'
import { it } from 'mocha'

import { coversGame } from '../../common/fieldAvailability'
import { weeklyWindow } from '../../common/windowPeriods'
import { withQueryReplies } from '../../test/queryReplies'
import { fieldFacts } from './fieldWarnings'

it('reads venue and field spans for exact warning checks at their boundaries', async () => {
  const date = '2027-04-10'
  const venue = { date, start: '09:00', end: '10:30' }
  const field = { date, start: '10:30', end: '11:00' }
  const hours = [{ weekday: 6, start: '08:00', end: '17:00' }]
  await withQueryReplies(
    [
      [
        'from "venue_fields"',
        [
          {
            field_id: 'fld_one',
            field_name: 'Field 1',
            name: 'Demo Park',
            sizes: ['50/70'],
            timezone: 'UTC',
            size_switch_minutes: 30,
            default_windows: weeklyWindow(hours),
            default_hours: hours,
            default_blackouts: [],
            default_timed_blackouts: [venue],
            timed_blackouts: [field]
          }
        ]
      ]
    ],
    async db => {
      const facts = (await fieldFacts(db, ['fld_one'])).get('fld_one')!
      expect(facts.availability.timedBlackouts).deep.equals([venue, field])
      expect(
        coversGame(facts.availability, date + 'T08:00:00Z', date + 'T09:00:00Z')
      ).equals(true)
      expect(
        coversGame(facts.availability, date + 'T09:00:00Z', date + 'T10:00:00Z')
      ).equals(false)
      expect(
        coversGame(facts.availability, date + 'T11:00:00Z', date + 'T12:00:00Z')
      ).equals(true)
    }
  )
})
