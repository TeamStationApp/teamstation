import { expect } from 'chai'
import { afterEach, describe, it } from 'mocha'
import React from 'react'

import { TeamStationClient } from '../../common/api'
import type { PracticePreview } from '../../common/practicePreviews'
import {
  copyOf,
  firstStanding,
  standing,
  standingText
} from '../../test/fadingCopy'
import { installFrameClock, runFrames } from '../../test/frameClock'
import {
  mount,
  preferMotion,
  press,
  settle,
  text,
  unmount
} from '../../test/gameFormDom'
import { steadily } from '../../test/steadyClock'
import { PracticePreviewScreen } from './PracticePreviewScreen'

const open: PracticePreview = {
  id: 'preview',
  leagueId: 'league',
  status: 'open',
  divisionNames: { s: 'Spring' },
  teamNames: { a: 'Hawks', b: 'Bears' },
  fieldNames: { f: 'North diamond' },
  timezones: { s: 'America/New_York' },
  practices: [
    {
      key: '1',
      divisionId: 's',
      teamId: 'a',
      fieldId: 'f',
      startAt: '2027-03-08T00:00:00.000Z',
      endAt: '2027-03-08T01:30:00.000Z'
    },
    {
      key: '2',
      divisionId: 's',
      teamId: 'b',
      fieldId: 'f',
      startAt: '2027-03-03T21:00:00.000Z',
      endAt: '2027-03-03T22:30:00.000Z'
    },
    {
      key: '3',
      divisionId: 's',
      teamId: 'b',
      fieldId: 'f',
      startAt: '2027-03-08T21:00:00.000Z',
      endAt: '2027-03-08T22:30:00.000Z'
    }
  ],
  shortfalls: [
    {
      teamId: 'a',
      divisionId: 's',
      weekOf: '2027-03-01',
      part: 'weekdays',
      wanted: 2,
      placed: 1,
      cause: 'noFieldTime'
    }
  ],
  joinedTeamIds: {}
}
/** Each practice row's subtitle after its field, in page order. */
const afterField = (): string[] =>
  [...document.querySelectorAll('[dir="auto"]')]
    .map(node => node.textContent ?? '')
    .filter(line => line.includes(' · North diamond'))
    .map(line => line.slice(line.indexOf(' · North diamond') + 16))
async function show(
  overrides: Partial<TeamStationClient> = {},
  onDiscarded = (): void => {}
): Promise<void> {
  const client = Object.assign(new TeamStationClient({ baseUrl: '/api/v1' }), {
    practicePreview: async () => open,
    ...overrides
  })
  await mount(
    <PracticePreviewScreen
      client={client}
      previewId="preview"
      onDiscarded={onDiscarded}
    />
  )
  await settle(5)
}
describe('practice preview screen', () => {
  afterEach(unmount)
  it('lists practices by division-local week and team, with times, fields and named shortfalls', async () => {
    await show()
    const page = text()
    for (const label of [
      '3 practices',
      'SHORTFALLS',
      '1 of 2 weekday practices (no field time)',
      'WEEK OF MAR 1',
      'WEEK OF MAR 8',
      'Sunday, March 7',
      'EST · North diamond',
      'North diamond',
      'Hawks',
      'Bears'
    ])
      expect(page).includes(label)
    expect(page.indexOf('WEEK OF MAR 8')).greaterThan(
      page.indexOf('Sunday, March 7')
    )
  })
  it('says a shortfall is one the build’s time limit left', async () => {
    const [line] = open.shortfalls
    await show({
      practicePreview: async () => ({
        ...open,
        shortfalls: [{ ...line, timeLimit: true }]
      })
    })
    expect(text()).includes(
      '1 of 2 weekday practices (stopped at the build’s time limit)'
    )
    expect(text()).not.includes('no field time')
  })
  it('names the other teams in each shared slot, and the published practices a practice joins', async () => {
    const at = (
      key: string,
      teamId: string,
      day: string
    ): PracticePreview['practices'][number] => ({
      key,
      divisionId: 's',
      teamId,
      fieldId: 'f',
      startAt: `2027-03-${day}T21:00:00.000Z`,
      endAt: `2027-03-${day}T22:30:00.000Z`
    })
    const shared: PracticePreview = {
      ...open,
      teamNames: { a: 'Hawks', b: 'Bears', c: 'Owls', d: 'Terns' },
      practices: [
        at('a1', 'a', '08'),
        at('b1', 'b', '08'),
        at('c1', 'c', '08'),
        at('a2', 'a', '09'),
        at('b2', 'b', '10')
      ],
      shortfalls: [],
      // Bears' second practice joins the Terns' published one.
      joinedTeamIds: { b2: ['d'] }
    }
    await show({ practicePreview: async () => shared })
    // Bears, then Hawks, then Owls, each by time.
    expect(afterField()).deep.equals([
      ' · Shared with Hawks, Owls',
      ' · Shared with Terns',
      ' · Shared with Bears, Owls',
      '',
      ' · Shared with Bears, Hawks'
    ])
  })
  it('says a practice booked over another league’s game or practice, after its field and any shared teams', async () => {
    const at = (
      key: string,
      teamId: string,
      day: string
    ): PracticePreview['practices'][number] => ({
      key,
      divisionId: 's',
      teamId,
      fieldId: 'f',
      startAt: `2027-03-${day}T21:00:00.000Z`,
      endAt: `2027-03-${day}T22:30:00.000Z`
    })
    await show({
      practicePreview: async () => ({
        ...open,
        practices: [
          at('a1', 'a', '08'),
          at('b1', 'b', '08'),
          at('a2', 'a', '09')
        ],
        shortfalls: [],
        bookedOver: {
          a1: { league: 'Demo League A', kind: 'game' },
          a2: { league: 'Demo League B', kind: 'practice' }
        }
      })
    })
    // Bears, then Hawks, each by time.
    expect(afterField()).deep.equals([
      ' · Shared with Hawks',
      ' · Shared with Bears · Booked over Demo League A’s game: no free time was left',
      ' · Booked over Demo League B’s practice: no free time was left'
    ])
  })
  it('publishes and displays the saved status without offering to publish it again', async () => {
    const writes: string[] = []
    await show({
      publishPracticePreview: async id => {
        writes.push(id)
        return { ...open, status: 'published' }
      }
    })
    await press('Publish practices')
    expect(writes).deep.equals(['preview'])
    expect(standingText()).includes('3 practices published')
    expect(standingText()).not.includes('Discard preview')
  })
  it('reports a publication conflict and still lets the administrator discard the open preview', async () => {
    let closed = 0
    const discarded: string[] = []
    await show(
      {
        publishPracticePreview: async () => {
          throw new Error('The practice schedule has changed.')
        },
        discardPracticePreview: async id => {
          discarded.push(id)
        }
      },
      () => {
        closed++
      }
    )
    await press('Publish practices')
    expect(text()).includes('The practice schedule has changed.')
    await press('Discard preview')
    expect(discarded).deep.equals(['preview'])
    expect(closed).equals(1)
  })
  it('fades the list to its new place as one with Reduce Motion on, for a publish and a refused one, and moves it with motion', async () => {
    const list = (): HTMLElement =>
      standing('[dir="auto"]').find(node => node.textContent === 'SHORTFALLS')!
    for (const reduced of [true, false]) {
      const undo = preferMotion(reduced)
      const clock = installFrameClock()
      let refuse = true
      try {
        await show({
          publishPracticePreview: async () => {
            if (refuse) throw new Error('The practice schedule has changed.')
            return { ...open, status: 'published' }
          }
        })
        for (const said of ['The practice schedule has changed.', undefined]) {
          const before = list()
          await press('Publish practices')
          expect(firstStanding('[role="alert"]')?.textContent).equals(said)
          expect(list() === before).equals(!reduced)
          if (reduced) {
            expect(copyOf(before).leaving).equals(true)
            expect(copyOf(list()).opacity).lessThan(0.5)
          }
          await runFrames(clock, 600)
          expect(before.isConnected).equals(!reduced)
          expect(copyOf(list()).opacity).equals(1)
          refuse = false
        }
      } finally {
        clock.restore()
        undo()
        await unmount()
      }
    }
  })
  it('fades the list out where it stood with Reduce Motion on, though the line over it takes another line', async () => {
    const undo = preferMotion(true)
    try {
      await show({
        publishPracticePreview: async () => ({ ...open, status: 'published' })
      })
      const list = standing('[dir="auto"]').find(
        node => node.textContent === 'SHORTFALLS'
      )!
      Object.defineProperty(HTMLElement.prototype, 'getBoundingClientRect', {
        configurable: true,
        value: () =>
          new window.DOMRect(
            0,
            document.body.textContent!.includes('practices published')
              ? 119
              : 100,
            300,
            40
          )
      })
      await press('Publish practices')
      expect(copyOf(list).leaving).equals(true)
      expect(copyOf(list).view.style.top).equals('-19px')
    } finally {
      Reflect.deleteProperty(HTMLElement.prototype, 'getBoundingClientRect')
      undo()
    }
  })
  it(
    'fades the spinner, the reason it could not load and the practices into each other',
    steadily(async () => {
      let give: () => void = () => undefined
      let fail: () => void = () => undefined
      await show({
        practicePreview: async () => {
          await new Promise<void>((resolve, reject) => {
            give = resolve
            fail = () => {
              reject(new Error('Unable to open the preview.'))
            }
          })
          return open
        }
      })
      const spinner = firstStanding('[aria-label="Loading practice preview"]')!
      expect(copyOf(spinner).opacity).equals(1)
      fail()
      await settle(20)
      const alert = firstStanding('[role="alert"]')!
      expect(copyOf(alert).opacity).lessThan(1)
      expect(copyOf(spinner).leaving).equals(true)
      await settle(60)
      expect(copyOf(alert).opacity).within(0.01, 0.99)
      expect(copyOf(spinner).opacity).within(0.01, 0.99)
      await settle(400)
      await press('Retry')
      await settle(400)
      const again = firstStanding('[aria-label="Loading practice preview"]')!
      give()
      await settle(20)
      expect(copyOf(again).leaving).equals(true)
      const publish = [
        ...document.querySelectorAll<HTMLElement>('[role="button"]')
      ].find(node => node.textContent === 'Publish practices')!
      // The buttons and the list are one part of what fades in.
      const { view: loaded } = copyOf(publish)
      expect(copyOf(loaded).opacity).lessThan(1)
      await settle(60)
      expect(copyOf(loaded).opacity).within(0.01, 0.99)
      expect(copyOf(again).opacity).within(0.01, 0.99)
      await settle(400)
      expect(again.isConnected).equals(false)
      expect(copyOf(loaded).opacity).equals(1)
    })
  )
  it('can retry after a failed load and shows an empty build', async () => {
    let attempts = 0
    await show({
      practicePreview: async () => {
        if (attempts++ === 0) throw new Error('Unable to open the preview.')
        return { ...open, practices: [], shortfalls: [] }
      }
    })
    expect(text()).includes('Unable to open the preview.')
    await press('Retry')
    expect(text()).includes('0 practices')
  })
})
