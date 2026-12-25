import { LegendList } from '@legendapp/list/react-native'
import { expect } from 'chai'
import { afterEach, describe, it } from 'mocha'
import React, { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { Platform } from 'react-native'

import {
  type ExistingPlayerAnswer,
  ROSTER_CANDIDATE_MAX,
  type RosterEntry
} from '../../common/api'
import { HttpError } from '../../common/errors'
import type { ExistingRosterPlayer } from '../../common/playerSettings'
import {
  candidate,
  FakeCandidateClient,
  page
} from '../../test/fakeCandidateClient'
import { heldTimers } from '../../test/fakeScreenScope'
import { propsOf } from '../../test/fiberProps'
import { measureBoxes } from '../../test/measureBoxes'
import { motionSettled } from '../../test/motionTesting'
import { Modal } from '../components/Modal'
import { ThemeProvider } from '../theme/ThemeContext'
import { AddPlayerScene } from './AddPlayerScene'

let root: Root | undefined
let timers: ReturnType<typeof heldTimers> | undefined
let restoreRects: (() => void) | undefined
const node = (label: string): HTMLElement | null =>
  document.querySelector<HTMLElement>(`[aria-label="${label}"]`)
const text = (): string => document.body.textContent ?? ''
async function click(label: string): Promise<void> {
  const found = node(label)
  expect(found, label).not.equals(null)
  await act(async () => {
    found!.click()
  })
}
/** The scene has slid away, as its modal says; until then nothing is told. */
async function slidAway(told: unknown[]): Promise<void> {
  expect(told).deep.equals([])
  const [modal] = propsOf<{ visible: boolean; onDismiss: () => void }>(Modal)
  expect(modal.visible).equals(false)
  await act(async () => {
    modal.onDismiss()
  })
}
async function input(label: string, value: string): Promise<void> {
  await act(async () => {
    Object.getOwnPropertyDescriptor(
      window.HTMLInputElement.prototype,
      'value'
    )!.set!.call(node(label), value)
    node(label)!.dispatchEvent(new window.Event('input', { bubbles: true }))
  })
}

const burnes = candidate('Corbin Burnes', {
  userId: 'usr_burnes',
  bats: 'right',
  throws: 'right',
  tier: 'division',
  teams: [{ teamId: 'tem_bears', name: 'Valley Bears' }],
  affiliations: 'Valley Bears'
})
const entry = { userId: 'usr_burnes' } as unknown as RosterEntry

async function open({
  answer = async () => ({ entry, noticeId: 'req_1' }),
  offline = false
}: {
  answer?: () => Promise<ExistingPlayerAnswer>
  offline?: boolean
} = {}): Promise<{
  fake: FakeCandidateClient
  sent: Array<{ teamId: string; body: ExistingRosterPlayer }>
  added: string[]
  cancelled: number[]
}> {
  timers = heldTimers(500)
  restoreRects = measureBoxes()
  const fake = new FakeCandidateClient()
  fake.offline = offline
  const sent: Array<{ teamId: string; body: ExistingRosterPlayer }> = []
  const added: string[] = []
  const cancelled: number[] = []
  Object.assign(fake, {
    addExistingRosterPlayer: async (
      teamId: string,
      body: ExistingRosterPlayer
    ) => {
      sent.push({ teamId, body })
      return await answer()
    }
  })
  const host = document.createElement('div')
  document.body.appendChild(host)
  root = createRoot(host)
  await act(async () => {
    root!.render(
      <ThemeProvider>
        <AddPlayerScene
          client={fake.client}
          teamId="tem_falcons"
          onAdded={message => added.push(message)}
          onCancel={() => cancelled.push(1)}
        />
      </ThemeProvider>
    )
  })
  return { fake, sent, added, cancelled }
}

/** Makes the window this wide, as react-native-web reads it. */
async function windowWidth(width: number | null): Promise<void> {
  if (width == null)
    delete (document.documentElement as unknown as Record<string, unknown>)
      .clientWidth
  else
    Object.defineProperty(document.documentElement, 'clientWidth', {
      configurable: true,
      value: width
    })
  await act(async () => {
    window.dispatchEvent(new window.Event('resize'))
  })
}

describe('team settings Add Player', function () {
  afterEach(async () => {
    await act(async () => {
      root?.unmount()
    })
    root = undefined
    timers?.restore()
    timers = undefined
    restoreRects?.()
    restoreRects = undefined
    document.body.innerHTML = ''
  })

  it('uses Search’s field: at the top in a browser, above the list', async () => {
    await open()
    const field = document.querySelector('[data-testid="Player search field"]')!
    const list = document.querySelector('[data-testid="Candidate list"]')!
    expect(field, 'Search’s field').not.equals(null)
    expect(
      field.compareDocumentPosition(list) & Node.DOCUMENT_POSITION_FOLLOWING,
      'the field, then the list'
    ).not.equals(0)
    expect(document.querySelector('[data-testid="search-dock"]')).equals(null)
    // Search's own field (`SearchField`), labelled for players.
    expect(
      field.querySelector('[data-testid="search-field-input"]'),
      'Search’s input'
    ).not.equals(null)
    expect(node('Search players')?.tagName).equals('INPUT')
  })

  it('docks Search’s field at the bottom on a phone, with room under the last candidate for it', async () => {
    const was = Platform.OS
    Platform.OS = 'ios'
    try {
      await open()
      const dock = document.querySelector<HTMLElement>(
        '[data-testid="search-dock"]'
      )!
      expect(dock, 'the dock riding the keyboard').not.equals(null)
      expect(
        dock.querySelector(
          '[data-testid="Player search field"] [data-testid="search-field-input"]'
        ),
        'Search’s field in it'
      ).not.equals(null)
      // It rests the gap above the modal's own inset (none here), and the
      // list leaves room under its last row for it (its 48-point height
      // before it is measured), its gap and that inset. Riding the keyboard
      // is the phone's dock (SearchDock.native.tsx), tested with Search's.
      expect(getComputedStyle(dock).bottom).equals('12px')
      expect(
        getComputedStyle(
          document.querySelector('[data-testid="search-field-clearance"]')!
        ).height
      ).equals('60px')
    } finally {
      Platform.OS = was
    }
  })

  it('lists the candidates for the team with no game, and Cancel changes nothing', async () => {
    const { fake, sent, cancelled } = await open()
    expect(text()).includes('Add Player')
    expect(fake.last()).to.include({ teamId: 'tem_falcons' })
    expect(fake.last().gameId).equals(undefined)
    await act(async () => {
      fake.last().resolve([burnes, candidate('Max Fried')])
    })
    expect(node('Choose Corbin B')).not.equals(null)
    // The card draws the server's affiliation line in place of team pills,
    // and none for a candidate whose line is empty.
    const lines = [
      ...document.querySelectorAll('[data-testid="Candidate affiliations"]')
    ]
    expect(lines.map(line => line.textContent)).deep.equals(['Valley Bears'])
    expect(node('Choose Corbin B')!.contains(lines[0])).equals(true)
    await click('Cancel')
    await slidAway(cancelled)
    expect(cancelled).has.length(1)
    expect(sent).has.length(0)
  })

  it('is a sheet of the content column’s width on a wide window, and the whole screen on a phone', async () => {
    await windowWidth(1600)
    try {
      const { cancelled } = await open()
      const panel = document.querySelector<HTMLElement>(
        '[data-testid="Add Player panel"]'
      )!
      const width = parseFloat(panel.style.width)
      expect(width).greaterThan(390)
      expect(width).lessThan(1600)
      await click('Dismiss Add Player')
      await slidAway(cancelled)
      expect(cancelled).has.length(1)
    } finally {
      await act(async () => {
        root?.unmount()
      })
      root = undefined
      timers?.restore()
      restoreRects?.()
      document.body.innerHTML = ''
      await windowWidth(390)
    }
    try {
      await open()
      const panel = document.querySelector<HTMLElement>(
        '[data-testid="Add Player panel"]'
      )!
      expect(panel.style.width).equals('')
      expect(node('Dismiss Add Player')).equals(null)
    } finally {
      await windowWidth(null)
    }
  })

  it('shows Add to Roster with the short name and hands greyed, and adds him with the jersey and positions', async () => {
    const { fake, sent, added } = await open()
    await act(async () => {
      fake.last().resolve([burnes])
    })
    await click('Choose Corbin B')
    expect(text()).includes('Add to Roster')
    const first = node('First name') as HTMLInputElement
    expect([first.value, first.readOnly]).deep.equals(['Corbin', true])
    expect(node('Throws Right')!.textContent).equals('LR')
    expect(node('Throws Left')).equals(null)
    // No pool player in team settings.
    expect(node('Add as Pool Player')).equals(null)
    await input('Jersey number', '39')
    await click('Player position P')
    await click('Add to Roster')
    expect(sent).deep.equals([
      {
        teamId: 'tem_falcons',
        body: { userId: 'usr_burnes', jersey: '39', positions: ['P'] }
      }
    ])
    await slidAway(added)
    expect(added).deep.equals([
      'Added Corbin B to the roster. Their guardians were notified.'
    ])
  })

  it('asks for a slug as typed and adds the person it finds, who shares nothing with the reader', async () => {
    const { fake, sent } = await open()
    await act(async () => {
      fake.last().resolve([burnes])
    })
    await input('Search players', 'shoo-7k2q9xwd')
    await act(async () => {
      timers!.fire()
    })
    expect(fake.last().q).equals('shoo-7k2q9xwd')
    const stranger = candidate('Shohei Ohtani', { userId: 'usr_ohtani' })
    await act(async () => {
      fake.last().resolve([stranger])
    })
    await motionSettled()
    expect(node('Choose Corbin B')).equals(null)
    await click('Choose Shohei O')
    await click('Add to Roster')
    expect(sent.map(add => add.body.userId)).deep.equals(['usr_ohtani'])
  })

  for (const [answer, line] of [
    [
      { entry, noticeId: 'req_1', told: 'player' },
      'Added Corbin B to the roster. They were notified.'
    ],
    [
      { entry, noticeId: 'req_1', told: 'coaches' },
      'Added Corbin B to the roster. Their coaches were notified.'
    ],
    [
      { entry, noticeId: null, unchanged: true },
      'Corbin B is already on the roster'
    ]
  ] as const) {
    it(`says “${line}”`, async () => {
      const { fake, added } = await open({ answer: async () => answer })
      await act(async () => {
        fake.last().resolve([burnes])
      })
      await click('Choose Corbin B')
      await click('Add to Roster')
      await slidAway(added)
      expect(added).deep.equals([line])
    })
  }

  it('sends one add however it is pressed, and says nothing once it is gone', async () => {
    let finish: (answer: ExistingPlayerAnswer) => void = () => undefined
    const { fake, sent, added } = await open({
      answer: async () =>
        await new Promise(resolve => {
          finish = resolve
        })
    })
    await act(async () => {
      fake.last().resolve([burnes])
    })
    await click('Choose Corbin B')
    await act(async () => {
      node('Add to Roster')!.click()
      node('Add to Roster')!.click()
    })
    expect(sent).has.length(1)
    await act(async () => {
      root?.unmount()
    })
    root = undefined
    await act(async () => {
      finish({ entry, noticeId: null })
    })
    expect(added).deep.equals([])
  })

  it('says nothing of a notice nobody was sent, and Cancel on Add to Roster goes back to the list', async () => {
    const { fake, added } = await open({
      answer: async () => ({ entry, noticeId: null })
    })
    await act(async () => {
      fake.last().resolve([burnes])
    })
    await click('Choose Corbin B')
    await click('Cancel')
    // The form fades out as the list comes back.
    await act(async () => {
      await new Promise(resolve => setTimeout(resolve, 300))
    })
    expect(node('First name')).equals(null)
    expect(node('Choose Corbin B')).not.equals(null)
    await click('Choose Corbin B')
    await click('Add to Roster')
    await slidAway(added)
    expect(added).deep.equals(['Added Corbin B to the roster'])
  })

  it("stays over a pending add, and keeps the server's refusal", async () => {
    const pending = await open({
      answer: async () => ({ pendingRequestId: 'req_2' })
    })
    await act(async () => {
      pending.fake.last().resolve([burnes])
    })
    await click('Choose Corbin B')
    await click('Add to Roster')
    expect(text()).includes('This needs approval first. We sent the request.')
    expect(node('Add to Roster')!.getAttribute('aria-disabled')).equals('true')
    expect(pending.added).has.length(0)
    await act(async () => {
      root!.unmount()
    })
    document.body.innerHTML = ''
    timers?.restore()
    restoreRects?.()
    const refused = await open({
      answer: async () => {
        throw new HttpError('conflict', 'Corbin B is already on this team.')
      }
    })
    await act(async () => {
      refused.fake.last().resolve([burnes])
    })
    await click('Choose Corbin B')
    await input('Jersey number', '3x')
    expect(text()).includes('Use digits for the jersey number.')
    await input('Jersey number', '39')
    await click('Add to Roster')
    expect(text()).includes('Corbin B is already on this team.')
    await act(async () => {
      root!.unmount()
    })
    document.body.innerHTML = ''
    timers?.restore()
    restoreRects?.()
    const failed = await open({
      answer: async () => {
        throw new Error('socket hang up')
      }
    })
    await act(async () => {
      failed.fake.last().resolve([burnes])
    })
    await click('Choose Corbin B')
    await click('Add to Roster')
    expect(text()).includes('Unable to add the player. Please try again.')
  })

  it('says when nobody is near, when nothing matches, when refused and when offline', async () => {
    const nobody = await open()
    await act(async () => {
      nobody.fake.last().resolve([])
    })
    expect(text()).includes('Type three letters to search all players.')
    await input('Search players', 'Zzz')
    await act(async () => {
      timers!.fire()
    })
    await act(async () => {
      nobody.fake.last().resolve([])
    })
    expect(text()).includes('No players match “Zzz”.')
    await click('Clear search')
    await act(async () => {
      timers!.fire()
    })
    await act(async () => {
      nobody.fake.last().reject(new HttpError('forbidden', 'Not found'))
    })
    expect(text()).includes('Not found')
    await click('Retry')
    expect(nobody.fake.asks.length).greaterThan(3)
    await act(async () => {
      nobody.fake.last().resolve(page(30))
    })
    await act(async () => {
      root!.unmount()
    })
    document.body.innerHTML = ''
    timers?.restore()
    restoreRects?.()
    await open({ offline: true })
    expect(text()).includes('Searching needs a connection.')
  })

  it('draws one answer with no paging, and says when it holds the first hundred', async () => {
    const { fake } = await open()
    await act(async () => {
      fake.last().resolve(page(30))
    })
    const list = (): Record<string, any> =>
      propsOf<Record<string, any>>(LegendList)[0]
    expect(list().keyExtractor(burnes)).equals('usr_burnes')
    expect(list().onEndReached).equals(undefined)
    expect(text()).not.includes('Showing the first')
    await input('Search players', 'Player')
    await act(async () => {
      timers!.fire()
    })
    await act(async () => {
      fake.last().resolve(page(ROSTER_CANDIDATE_MAX))
    })
    expect(text()).includes(
      `Showing the first ${ROSTER_CANDIDATE_MAX} \u2014 type more to narrow.`
    )
  })
})
