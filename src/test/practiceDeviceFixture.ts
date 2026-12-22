import type { PracticeInput } from '../common/practiceScheduler/buildPractices'

/** A team with precisely one possible weekly practice. */
export function practiceDeviceFixture(): PracticeInput {
  const hours = [{ weekday: 1, start: '16:00', end: '17:30' }]
  return {
    divisions: [
      {
        id: 'spring',
        timezone: 'UTC',
        teamIds: ['hawks'],
        settings: {
          fieldIds: ['north'],
          blocks: [
            {
              from: '2027-03-01',
              until: '2027-03-07',
              hours,
              weekdayPractices: 1,
              weekendPractices: 0,
              practiceMinutes: 90,
              sameSlot: true,
              shareTeams: 0
            }
          ],
          blackouts: [],
          timedBlackouts: [],
          teamPreferences: {}
        }
      }
    ],
    fields: [
      {
        id: 'north',
        name: 'North field',
        availability: {
          timezone: 'UTC',
          startsOn: null,
          endsOn: null,
          hours,
          blackouts: []
        }
      }
    ],
    fieldBusy: [],
    teamBusy: [],
    gameDays: {},
    headCoaches: {},
    notBefore: 0
  }
}
