import { expect } from 'chai'
import { afterEach, beforeEach, describe, it } from 'mocha'
import React, { act } from 'react'
import { Platform, Text } from 'react-native'
import { SafeAreaProvider } from 'react-native-safe-area-context'

import { heldTimers } from '../../test/fakeScreenScope'
import { propsOf } from '../../test/fiberProps'
import {
  find,
  preferMotion,
  press,
  redraw,
  settle,
  text,
  unmount
} from '../../test/gameFormDom'
import { measureBoxes } from '../../test/measureBoxes'
import { steadily } from '../../test/steadyClock'
import { eventually } from '../../test/testTime'
import { InPlaceFade } from '../components/InPlaceFade'
import { Modal } from '../components/Modal'
import {
  type PeopleFound,
  PersonSearch,
  PersonSearchScene
} from './PersonSearchScene'

const LEAVE_MS = 600
const found = (
  over: Partial<PeopleFound<string>> = {}
): PeopleFound<string> => ({
  rows: [],
  loading: false,
  offline: false,
  query: '',
  retry: () => undefined,
  ...over
})
const leaf = (words: string): HTMLElement =>
  [...document.querySelectorAll<HTMLElement>('[dir="auto"]')].find(
    node => node.textContent === words
  )!

/**
 * Waits for what faded out to have gone. A set time will not do: on a busy
 * machine it can pass before the fade has had its frames.
 */
const untilLeft = async (
  what: string,
  there: () => boolean = () => text().includes(what)
): Promise<void> => {
  await eventually(
    `${what} gone`,
    async () => {
      await settle(20)
      return there()
    },
    still => !still,
    { timeoutMs: 10_000 }
  )
}

describe('a scene that finds somebody', function () {
  let restore: Array<() => void> = []
  let timers: ReturnType<typeof heldTimers>
  beforeEach(() => {
    timers = heldTimers(LEAVE_MS)
    restore = [measureBoxes(), timers.restore, preferMotion(false)]
  })
  afterEach(async () => {
    await unmount()
    // Last first: `preferMotion` puts back what it was put in over.
    for (const each of restore.reverse()) each()
  })
  const scene = (
    visible: boolean,
    log: string[] = [],
    busy = false
  ): React.ReactElement => (
    <PersonSearchScene
      visible={visible}
      name="Add Player"
      busy={busy}
      onBack={() => log.push('back')}
      onDismiss={() => log.push('dismiss')}
      onGone={() => log.push('gone')}
    >
      <Text>Inside</Text>
    </PersonSearchScene>
  )

  it('draws nothing until it is up, slides, and is drawn until it has left', async function () {
    const log: string[] = []
    await redraw(scene(false, log))
    expect(propsOf(Modal)).deep.equals([])
    await redraw(scene(true, log))
    expect(text()).includes('Inside')
    expect(
      propsOf<{ animationType: string; visible: boolean }>(Modal)[0]
    ).include({ animationType: 'slide', visible: true })
    await redraw(scene(false, log))
    // Leaving: still drawn, hidden, and not gone yet.
    expect(propsOf<{ visible: boolean }>(Modal)[0].visible).equals(false)
    expect(log).deep.equals([])
    // Up again before it left: it stays.
    await redraw(scene(true, log))
    expect(timers.pending()).equals(0)
    await redraw(scene(false, log))
    await act(async () => {
      timers.fire()
    })
    expect(propsOf(Modal)).deep.equals([])
    expect(log).deep.equals(['gone'])
  })

  it('has gone as its modal says so, once, and not when it is up again', async function () {
    const log: string[] = []
    await redraw(scene(true, log))
    const dismissed = async (): Promise<void> => {
      await act(async () => {
        propsOf<{ onDismiss: () => void }>(Modal)[0].onDismiss()
      })
    }
    await dismissed()
    expect(log).deep.equals([])
    await redraw(scene(false, log))
    await dismissed()
    expect(log).deep.equals(['gone'])
    expect(timers.pending()).equals(0)
  })

  const search = (
    people: PeopleFound<string>,
    over: Partial<React.ComponentProps<typeof PersonSearch<string>>> = {}
  ): React.ReactElement => (
    <PersonSearch
      title="Add Player"
      onCancel={() => undefined}
      query=""
      onQuery={() => undefined}
      found={people}
      keyOf={name => name}
      renderItem={name => <Text>{name}</Text>}
      none="Nobody yet."
      {...over}
    />
  )

  /** What each cross-fade in the scene shows now: its title, body and list. */
  const states = (): string[] =>
    propsOf<{ id: string }>(InPlaceFade).map(props => props.id)

  it('cross-fades between the spinner, people, nobody and a failure', async function () {
    let retried = 0
    await redraw(search(found({ loading: true })))
    expect(states()).deep.equals(['Add Player', 'search', 'loading'])
    expect(
      document.querySelector('[data-testid="Candidates loading"]')
    ).not.equals(null)
    await redraw(search(found({ rows: ['Mookie Betts'] })))
    expect(states().at(-1)).equals('people ')
    await untilLeft(
      'the spinner',
      () => document.querySelector('[data-testid="Candidates loading"]') != null
    )
    expect(text()).includes('Mookie Betts')
    // A search that keeps finding people fades from one answer to the next.
    await redraw(search(found({ rows: ['Mookie Betts'], query: 'mo' })))
    expect(states().at(-1)).equals('people mo')
    await redraw(search(found({ query: 'zz' })))
    expect(states().at(-1)).equals('nobody zz')
    await untilLeft('Mookie Betts')
    expect(text()).includes('No players match “zz”.')
    await redraw(search(found()))
    expect(states().at(-1)).equals('nobody ')
    expect(text()).includes('Nobody yet.')
    await redraw(
      search(found({ error: 'It did not answer.', retry: () => retried++ }))
    )
    expect(states().at(-1)).equals('failed')
    expect(leaf('It did not answer.').getAttribute('role')).equals('alert')
    await press('Retry')
    expect(retried).equals(1)
    await redraw(search(found({ offline: true, rows: ['Mookie Betts'] })))
    expect(states().at(-1)).equals('offline')
    expect(text()).includes('Searching needs a connection.')
  })

  it(
    'cross-fades its title and its list with a form, both ways',
    steadily(async function () {
      const people = found({ rows: ['Mookie Betts'] })
      await redraw(search(people))
      expect(states().slice(0, 2)).deep.equals(['Add Player', 'search'])
      await redraw(
        search(people, { title: 'Add to Roster', form: <Text>Jersey</Text> })
      )
      expect(states().slice(0, 2)).deep.equals(['Add to Roster', 'form'])
      await settle()
      expect(text()).includes('Jersey')
      expect(text()).not.includes('Mookie Betts')
      await redraw(search(people))
      expect(states().slice(0, 2)).deep.equals(['Add Player', 'search'])
      await settle()
      expect(text()).includes('Mookie Betts')
      expect(text()).not.includes('Jersey')
    })
  )

  it('stands its notice above the dock on a phone, and at the foot in a browser', async function () {
    const notice = { id: 1, message: 'Added Mookie B' }
    const bottomOf = (): number =>
      parseFloat(
        document.querySelector<HTMLElement>('[data-testid="notice-toast"]')!
          .style.bottom
      )
    const noted = (
      <SafeAreaProvider
        initialMetrics={{
          frame: { x: 0, y: 0, width: 390, height: 844 },
          insets: { top: 0, right: 0, bottom: 0, left: 0 }
        }}
      >
        {search(found(), { notice })}
      </SafeAreaProvider>
    )
    await redraw(noted)
    const inBrowser = bottomOf()
    await unmount()
    const was = Platform.OS
    Platform.OS = 'ios'
    try {
      await redraw(noted)
      // The field's 48 points and the 12 it floats above the edge by.
      expect(bottomOf() - inBrowser).equals(60)
      expect(document.querySelector('[data-testid="search-dock"]')).not.equals(
        null
      )
    } finally {
      Platform.OS = was
    }
  })

  it('leaves Cancel out of reach while busy', async function () {
    await redraw(search(found(), { busy: true }))
    expect(find('Cancel')!.getAttribute('aria-disabled')).equals('true')
  })
})
