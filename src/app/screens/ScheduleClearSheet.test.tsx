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
import {
  firstStanding,
  leaves,
  standing,
  standingText
} from '../../test/fadingCopy'
import { propsOf } from '../../test/fiberProps'
import {
  find,
  mount,
  preferMotion,
  press,
  settle,
  text,
  unmount
} from '../../test/gameFormDom'
import { ListRow } from '../components/ListRow'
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
  interleagueLeft: { games: 0, leagueNames: [] },
  reviewToken: 'review'
}

const DATES = 'Clear date range'
const row = (): HTMLElement =>
  firstStanding(`[aria-label="${DATES}"]`) ?? find(DATES)!
const sheet = (): Element | null =>
  firstStanding('[data-testid="schedule-clear-sheet"]')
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

  it('cross-fades the selection, the review and the calendar, with Cancel and the error below them', async function () {
    let fail = true
    await open(async () => {
      if (fail) throw new Error('Review unavailable')
      return REVIEW
    })
    const cancels = (): number =>
      standing('[role="button"]').filter(node => node.textContent === 'Cancel')
        .length
    const choose = sheet()!
    await press('Review clearing')
    const line = firstStanding('[role="alert"]')!
    expect(line.textContent).equals('Review unavailable')
    // Neither is in the page that fades.
    expect(choose.contains(line)).equals(false)
    expect(cancels()).equals(1)

    // The calendar has its own Cancel; the sheet's goes, and its error.
    await press(DATES)
    expect(leaves(choose)).equals(true)
    await settle(400)
    expect(choose.isConnected).equals(false)
    expect(text()).not.includes('Review unavailable')
    expect(cancels()).equals(1)
    await press('Cancel')
    await settle(400)
    expect(cancels()).equals(1)

    fail = false
    const again = sheet()!
    await press('Review clearing')
    expect(leaves(again)).equals(true)
    const review = firstStanding('[data-testid="schedule-clear-review"]')!
    expect(sheet()).equals(null)
    await settle(400)
    expect(text()).not.includes('Review unavailable')
    await press('Edit selection')
    expect(leaves(review)).equals(true)
    expect(sheet()).not.equals(null)
  })

  it('with Reduce Motion on, fades a new dialog in for each thing it holds', async function () {
    const undo = preferMotion(true)
    try {
      let fail = true
      await open(async () => {
        if (fail) throw new Error('Review unavailable')
        return REVIEW
      })
      const steps: Array<[string, string]> = [
        ['Review clearing', 'Review unavailable'],
        [DATES, 'Use this range'],
        ['Cancel', 'CLEAR GAMES AND PRACTICES'],
        ['Review clearing', 'Practices to delete'],
        ['Edit selection', 'CLEAR GAMES AND PRACTICES']
      ]
      for (const [name, holds] of steps) {
        const last = standing('[role="button"]').find(
          node => (node.getAttribute('aria-label') ?? node.textContent) === name
        )!
        await act(async () => {
          last.click()
        })
        fail = false
        // The one it was pressed in leaves whole, at the size it had.
        expect(leaves(last), name).equals(true)
        expect(standingText(), name).includes(holds)
        await settle(400)
        expect(last.isConnected, name).equals(false)
        expect(dialogs(), name).equals(1)
      }
    } finally {
      undo()
    }
  })

  it('says in whole which game requests it withdraws', async function () {
    await open(async () => ({ ...REVIEW, pendingRequests: 2 }))
    await press('Review clearing')
    expect(
      propsOf<{ title: string; titleNumberOfLines?: number }>(ListRow).find(
        ({ title }) => title === 'Pending game requests to withdraw'
      )?.titleNumberOfLines
    ).equals(2)
    const whose = 'Requests your side sent or already accepted'
    expect(standingText()).includes(whose)
    await unmount()
    await open()
    await press('Review clearing')
    expect(text()).not.includes(whose)
  })

  it('says how many interleague games it leaves, and with whose league', async function () {
    await open(async () => ({
      ...REVIEW,
      interleagueLeft: { games: 4, leagueNames: ['Westside', 'Northside'] }
    }))
    await press('Review clearing')
    expect(standingText())
      .includes('Interleague games left')
      .and.includes('You are not an admin of Westside')
      .and.includes('Northside')
    await unmount()
    await open()
    await press('Review clearing')
    expect(text()).not.includes('Interleague games left')
  })
})
