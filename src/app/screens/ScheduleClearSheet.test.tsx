import { expect } from 'chai'
import { afterEach, describe, it } from 'mocha'
import React, { act } from 'react'

import { TeamStationClient } from '../../common/api'
import type {
  ScheduleSettings,
  ScheduleSetup
} from '../../common/divisionScheduling'
import type {
  ClearCounts,
  ClearReview,
  ClearSelection
} from '../../common/scheduleClearing'
import { formatDateRange } from '../../common/seasonTimeFrames'
import { find, mount, press, text, unmount } from '../../test/gameFormDom'
import { ScheduleClearSheet } from './ScheduleClearSheet'

const SETTINGS: ScheduleSettings = {
  fieldSize: '50/70',
  fieldIds: ['fld_one'],
  gameMinutes: 90,
  bufferMinutes: 10,
  regularGames: 3,
  exhibitionGames: 1,
  doubleheaders: 'ifNecessary',
  startsOn: '2027-03-01',
  endsOn: '2027-07-31',
  blackouts: [],
  windows: []
}
const SETUP: ScheduleSetup = {
  leagueId: 'lea_a',
  divisionIds: ['sea_a'],
  fieldIds: ['fld_one'],
  addedFieldIds: [],
  divisions: [
    {
      id: 'sea_a',
      name: 'Demo Regular',
      year: 2027,
      timezone: 'America/New_York',
      participants: 7,
      exhibitionTeams: 0,
      teams: [],
      saved: true,
      settings: SETTINGS
    }
  ],
  fields: []
}
const REVIEW: ClearReview = {
  games: { cleared: 3, kept: 2 },
  practices: { deleted: 7 },
  pendingRequests: 0,
  reviewToken: 'review'
}

const DATES = 'Clear date range'
const row = (): HTMLElement => find(DATES)!
const sheet = (): Element | null =>
  document.querySelector('[data-testid="schedule-clear-sheet"]')
const dialogs = (): number =>
  document.querySelectorAll('[aria-modal="true"]').length
const dialog = (): Element | null =>
  document.querySelector('[aria-modal="true"]')

/** The sheet, over a client whose answers the case gives as it likes. */
async function open(
  answer: () => Promise<ClearReview> = async () => REVIEW
): Promise<{ asked: ClearSelection[]; cleared: ClearCounts[] }> {
  const asked: ClearSelection[] = []
  const cleared: ClearCounts[] = []
  const client = new TeamStationClient({ baseUrl: '/api/v1' })
  client.clearSchedule = async (_league, selection) => {
    asked.push(selection)
    return await answer()
  }
  await mount(
    <ScheduleClearSheet
      client={client}
      leagueId="lea_a"
      setup={SETUP}
      onClose={() => undefined}
      onCleared={result => {
        cleared.push(result)
      }}
    />
  )
  return { asked, cleared }
}

describe('the sheet that clears games and practices', function () {
  afterEach(unmount)

  it('swaps its content for the calendar, in the one dialog it keeps', async function () {
    const { asked, cleared } = await open()
    const division = formatDateRange('2027-03-01', '2027-07-31')
    expect(row().textContent).includes('Dates').and.includes(division)
    expect(dialogs()).equals(1)
    // The dialog stays mounted through each swap, so no modal is dismissed
    // while another is presented.
    const kept = dialog()

    await press(DATES)
    expect(sheet()).equals(null)
    expect(dialogs()).equals(1)
    expect(dialog()).equals(kept)
    // It opens on the range it is given; Cancel goes back with it unchanged.
    expect(find('2027-03-01')).not.equals(undefined)
    expect(text()).includes(division)
    await press('Cancel')
    expect(sheet()).not.equals(null)
    expect(dialogs()).equals(1)
    expect(dialog()).equals(kept)
    expect(row().textContent).includes(division)

    await press(DATES)
    await press('2027-03-02')
    await press('2027-03-05')
    await press('Use this range')
    expect(sheet()).not.equals(null)
    expect(dialogs()).equals(1)
    expect(dialog()).equals(kept)
    const chosen = formatDateRange('2027-03-02', '2027-03-05')
    expect(row().textContent).includes(chosen)

    await press('Review clearing')
    expect(asked).deep.equals([
      {
        divisionIds: ['sea_a'],
        from: '2027-03-02',
        until: '2027-03-05',
        games: true,
        practices: true
      }
    ])
    // The review reads the same dates.
    expect(text()).includes(chosen).and.includes('Practices to delete')
    await press('Confirm clearing')
    expect(cleared).deep.equals([REVIEW])
  })

  it('keeps its Dates row’s name and look, unpressed, while the review is out', async function () {
    let finish: () => void = () => undefined
    await open(
      async () =>
        await new Promise((_resolve, reject) => {
          finish = () => {
            reject(new Error('Review unavailable'))
          }
        })
    )
    const before = row().textContent
    expect(before).includes('chevron_right')
    await press('Review clearing')
    expect(row().getAttribute('aria-disabled')).equals('true')
    expect(row().textContent).equals(before)
    await press(DATES)
    expect(sheet()).not.equals(null)
    expect(find('Use this range')).equals(undefined)

    await act(async () => {
      finish()
    })
    expect(text()).includes('Review unavailable')
    expect(row().getAttribute('aria-disabled')).not.equals('true')
    await press(DATES)
    expect(find('Use this range')).not.equals(undefined)
  })
})
