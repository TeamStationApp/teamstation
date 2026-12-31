import { expect } from 'chai'
import { afterEach, beforeEach, describe, it } from 'mocha'
import React, { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { Platform } from 'react-native'

import { TeamStationClient } from '../../common/api'
import type { RecapDocument } from '../../common/gameRecap'
import { find, preferMotion, press, text } from '../../test/gameFormDom'
import { lstrings } from '../locales/strings'
import { ThemeProvider } from '../theme/ThemeContext'
import {
  GameRecapSection,
  type GameRecapSectionProps
} from './GameRecapSection'
import type { RecapRead } from './useGameRecap'

const DOCUMENT: RecapDocument = {
  headline: 'Herons hold off the Foxes',
  dateLine: 'Saturday, April 10',
  paragraphs: [
    [
      { text: 'It was close.', kind: 'totals', plays: [] },
      { text: 'Alder Q. doubled in the third.', kind: 'play', plays: [4] }
    ],
    [{ text: 'The Herons won 3-2.', kind: 'totals', plays: [] }]
  ]
}
const ready = (document = DOCUMENT): RecapRead => ({
  state: 'ready',
  document,
  clips: {}
})

let root: Root | undefined
let restore: () => void = () => undefined
let signIns = 0
let retries = 0
let opened: number[] = []
const defaults: GameRecapSectionProps = {
  client: new TeamStationClient({ baseUrl: '/api/v1' }),
  game: {
    id: 'g1',
    nonMemberView: false,
    homeTeamId: 'herons',
    homeTeamName: 'Pine Hollow Herons',
    awayTeamId: 'foxes',
    awayTeamName: 'Cedar Creek Foxes'
  },
  signedIn: true,
  onSignIn: () => {
    signIns++
  },
  read: { state: 'loading' },
  onRetry: () => {
    retries++
  },
  onOpenClip: play => {
    opened.push(play)
  }
}

async function draw(props: Partial<GameRecapSectionProps> = {}): Promise<void> {
  if (root == null) {
    const host = document.createElement('div')
    document.body.append(host)
    root = createRoot(host)
  }
  await act(async () => {
    root!.render(
      <ThemeProvider>
        <GameRecapSection {...defaults} {...props} />
      </ThemeProvider>
    )
  })
}
async function wait(ms: number): Promise<void> {
  await act(async () => {
    await new Promise(resolve => setTimeout(resolve, ms))
  })
}

/** What the section shows, by test id, without what is on its way out. */
const shown = (): string[] =>
  [
    ...document
      .querySelector('[data-testid="game-recap"]')!
      .querySelectorAll<HTMLElement>('[data-testid^="recap-"]')
  ]
    .filter(node => node.closest('[aria-hidden="true"]') == null)
    .map(node => node.dataset.testid!)
/** Whether the state of that test id is short of whole, on its way in. */
function fadesIn(testId: string): boolean {
  let node = document.querySelector<HTMLElement>(`[data-testid="${testId}"]`)
  while (node != null) {
    if (node.style.opacity !== '' && Number(node.style.opacity) < 1) return true
    node = node.parentElement
  }
  return false
}

/** The article's links, without what is on its way out. */
const links = (): HTMLElement[] =>
  [...document.querySelectorAll<HTMLElement>('[role="link"]')].filter(
    node => node.closest('[aria-hidden="true"]') == null
  )
const clip = { videoId: 'v1', start: 1, end: 9 }
/** The room a short window gives the player beside the article. */
const BESIDE: GameRecapSectionProps['beside'] = {
  player: <div data-testid="the-player" />,
  playerWidth: 300,
  sideWidth: 240,
  top: 120,
  column: { left: 16, right: 16 },
  insets: { left: 0, right: 0 }
}

describe('the Recap section', function () {
  beforeEach(() => {
    restore = preferMotion(false)
    signIns = 0
    retries = 0
    opened = []
  })
  afterEach(async () => {
    await act(async () => {
      root?.unmount()
    })
    root = undefined
    document.body.replaceChildren()
    restore()
  })

  it('shows a spinner while the session or the first read is out, and no other words', async () => {
    await draw({ signedIn: null })
    expect(shown()).deep.equals(['recap-loading'])
    expect(
      document.querySelector('[role="progressbar"]')!.getAttribute('aria-label')
    ).equals('Loading session')
    await draw()
    await wait(300)
    expect(shown()).deep.equals(['recap-loading'])
    expect(
      document.querySelector('[role="progressbar"]')!.getAttribute('aria-label')
    ).equals(lstrings.recap_loading)
    expect(text()).equals('')
  })

  it('says "Waiting for recap" while it is written, and only then', async () => {
    for (const state of [
      'loading',
      'unavailable',
      'failed',
      'absent'
    ] as const) {
      await draw({ read: { state } })
      await wait(300)
      expect(text(), state).not.includes('Waiting for recap')
    }
    await draw({ read: { state: 'pending' } })
    expect(shown()).includes('recap-pending')
    expect(text()).includes('Waiting for recap')
  })

  it('draws the article: its headline, its date and its paragraphs', async () => {
    await draw({ read: ready() })
    expect(shown()).deep.equals(['recap-article'])
    expect(document.querySelector('[role="heading"]')!.textContent).equals(
      'Herons hold off the Foxes'
    )
    expect(text()).equals(
      [
        'Herons hold off the Foxes',
        'Saturday, April 10',
        'It was close. Alder Q. doubled in the third.',
        'The Herons won 3-2.'
      ].join('')
    )
  })

  it('cross-fades from one state to the next: the wait to the article, an old text to a new wait', async () => {
    await draw({ read: { state: 'pending' } })
    await wait(300)
    await draw({ read: ready() })
    expect(shown()).deep.equals(['recap-article'])
    expect(fadesIn('recap-article')).equals(true)
    // The scorer corrects the game: the old text goes at once.
    await draw({ read: { state: 'pending' } })
    expect(shown()).deep.equals(['recap-pending'])
    expect(fadesIn('recap-pending')).equals(true)
    await wait(300)
    expect(text()).not.includes('Herons hold off')
    // Another text is another article.
    await draw({ read: ready() })
    await wait(300)
    await draw({ read: ready({ ...DOCUMENT, headline: 'Herons win it' }) })
    expect(shown()).deep.equals(['recap-article'])
    expect(fadesIn('recap-article')).equals(true)
    await wait(300)
    expect(text()).includes('Herons win it')
    expect(text()).not.includes('Herons hold off')
  })

  it('keeps the same article drawn when only its clips change', async () => {
    await draw({ read: ready() })
    const article = document.querySelector('[data-testid="recap-article"]')
    const clips = { 4: { videoId: 'v1', start: 1, end: 9 } }
    await draw({ read: { state: 'ready', document: DOCUMENT, clips } })
    expect(document.querySelector('[data-testid="recap-article"]')).equals(
      article
    )
    expect(shown()).deep.equals(['recap-article'])
  })

  it('says it could not be written, and offers nothing to press', async () => {
    await draw({ read: { state: 'failed' } })
    expect(document.querySelector('[role="alert"]')!.textContent).equals(
      'The recap could not be written.'
    )
    expect(document.querySelector('[role="button"]')).equals(null)
  })

  it('says it could not be loaded, and tries again when asked to', async () => {
    await draw({ read: { state: 'unavailable' } })
    expect(document.querySelector('[role="alert"]')!.textContent).equals(
      'The recap could not be loaded.'
    )
    await press('Try again')
    expect(retries).equals(1)
  })

  it('is a wall in its own words to a non-member and a guest, whatever was read, and lifts', async () => {
    const game = { ...defaults.game, nonMemberView: true }
    await draw({ game, read: ready() })
    expect(shown()).deep.equals(['recap-members-only'])
    expect(text()).includes(lstrings.recap_members_only)
    expect(text()).not.includes('Herons hold off')
    expect(find('Request membership')).not.equals(undefined)
    await draw({ game, signedIn: false, read: ready() })
    await wait(300)
    expect(shown()).deep.equals(['recap-members-only'])
    await press('Log in / Sign up')
    expect(signIns).equals(1)
    // Let in: the wall fades out as the article fades in.
    await draw({ read: ready() })
    expect(fadesIn('recap-article')).equals(true)
    expect(shown()).deep.equals(['recap-article'])
  })

  it('with Reduce Motion on, still only fades', async () => {
    restore()
    restore = preferMotion(true)
    await draw({ read: { state: 'pending' } })
    await wait(300)
    await draw({ read: ready() })
    expect(shown()).deep.equals(['recap-article'])
    expect(fadesIn('recap-article')).equals(true)
  })

  it('on the phones, fades in where a player above puts it with Reduce Motion on, and takes no fade with motion on', async () => {
    const os = Object.getOwnPropertyDescriptor(Platform, 'OS')!
    Object.defineProperty(Platform, 'OS', { ...os, value: 'ios' })
    const section = (): number => {
      const { opacity } = document.querySelector<HTMLElement>(
        '[data-testid="game-recap"]'
      )!.style
      return opacity === '' ? 1 : Number(opacity)
    }
    try {
      for (const reduced of [false, true]) {
        await act(async () => {
          root?.unmount()
        })
        root = undefined
        restore()
        restore = preferMotion(reduced)
        await draw({ read: ready(), playerAbove: false })
        await wait(300)
        for (const playerAbove of [true, false]) {
          await draw({ read: ready(), playerAbove })
          await wait(30)
          if (reduced) expect(section()).lessThan(1)
          else expect(section()).equals(1)
          await wait(300)
          expect(section()).equals(1)
        }
      }
    } finally {
      Object.defineProperty(Platform, 'OS', os)
    }
  })

  describe('its sentences that have a video', () => {
    const MIXED: RecapDocument = {
      ...DOCUMENT,
      paragraphs: [
        [
          { text: 'It was close.', kind: 'totals', plays: [] },
          { text: 'Alder Q. doubled in the third.', kind: 'play', plays: [4] },
          { text: 'Two singles followed.', kind: 'play', plays: [5, 6] },
          { text: 'Birch R. homered.', kind: 'play', plays: [7] }
        ],
        [{ text: 'Cedar S. walked.', kind: 'play', plays: [9] }]
      ]
    }
    const read = (...plays: number[]): RecapRead => ({
      state: 'ready',
      document: MIXED,
      clips: Object.fromEntries(plays.map(play => [String(play), clip]))
    })

    it('are links, those about one play with a clip alone, and open that play', async () => {
      await draw({ read: read(4, 5, 6, 9) })
      expect(links().map(node => node.textContent)).deep.equals([
        'Alder Q. doubled in the third.',
        'Cedar S. walked.'
      ])
      expect(text()).includes(
        'It was close. Alder Q. doubled in the third. Two singles followed. Birch R. homered.'
      )
      await act(async () => {
        links()[1].click()
      })
      await act(async () => {
        links()[0].click()
      })
      expect(opened).deep.equals([9, 4])
    })

    it('turn into links and back by a cross-fade of their paragraph, the article and the page’s scroll left alone', async () => {
      await draw({ read: read() })
      expect(links()).length(0)
      const article = document.querySelector('[data-testid="recap-article"]')
      const heading = document.querySelector('[role="heading"]')
      document.documentElement.scrollTop = 80
      const layers = (words: string): number =>
        [...document.querySelectorAll('div')].filter(node =>
          node.childElementCount === 0 || node.querySelector('div') == null
            ? node.textContent === words
            : false
        ).length
      expect(layers('Cedar S. walked.')).equals(1)
      await draw({ read: read(9) })
      expect(links().map(node => node.textContent)).deep.equals([
        'Cedar S. walked.'
      ])
      // The old words fade off the new, over them; the first paragraph has
      // nothing to change.
      expect(layers('Cedar S. walked.')).equals(2)
      const old = [
        ...document.querySelectorAll<HTMLElement>('[aria-hidden="true"]')
      ].filter(node => node.textContent === 'Cedar S. walked.')
      expect(old).length(1)
      expect(getComputedStyle(old[0]).position).equals('absolute')
      await wait(300)
      expect(layers('Cedar S. walked.')).equals(1)
      await draw({ read: read() })
      expect(links()).length(0)
      await wait(300)
      expect(document.querySelector('[data-testid="recap-article"]')).equals(
        article
      )
      expect(document.querySelector('[role="heading"]')).equals(heading)
      expect(document.documentElement.scrollTop).equals(80)
      document.documentElement.scrollTop = 0
    })
  })

  describe('in a short window', () => {
    const none = ready()
    const some: RecapRead = {
      state: 'ready',
      document: DOCUMENT,
      clips: { 4: clip }
    }
    const columns = (): HTMLElement | undefined =>
      [
        ...document.querySelectorAll<HTMLElement>(
          '[data-testid="recap-columns"]'
        )
      ].find(node => node.closest('[aria-hidden="true"]') == null)
    /** The article's own node, not one on its way out. */
    const article = (): HTMLElement =>
      [
        ...document.querySelectorAll<HTMLElement>(
          '[data-testid="recap-article"]'
        )
      ].find(node => node.closest('[aria-hidden="true"]') == null)!

    for (const reduced of [false, true])
      it(`fades the article to its column at its first clip, once, and keeps it there${reduced ? ', with Reduce Motion on too' : ''}`, async () => {
        restore()
        restore = preferMotion(reduced)
        await draw({ read: none, beside: BESIDE })
        expect(columns()).equals(undefined)
        const whole = article()
        await draw({ read: some, beside: BESIDE })
        expect(columns()).not.equals(undefined)
        expect(article()).not.equals(whole)
        expect(whole.isConnected).equals(true)
        expect(fadesIn('recap-columns')).equals(true)
        await wait(300)
        expect(whole.isConnected).equals(false)
        const placed = article()
        expect(columns()!.contains(placed)).equals(true)
        expect(
          document.querySelector<HTMLElement>('[data-testid="recap-side"]')!
            .style.width
        ).equals('240px')
        const peg = document.querySelector<HTMLElement>(
          '[data-testid="recap-peg"]'
        )!
        expect(peg.style.width).equals('300px')
        expect(peg.style.top).equals('120px')
        expect(peg.querySelector('[data-testid="the-player"]')).not.equals(null)
        // The clips go, and come back: the column stays.
        await draw({ read: none, beside: BESIDE })
        expect(article()).equals(placed)
        await draw({ read: some, beside: BESIDE })
        expect(article()).equals(placed)
        expect(fadesIn('recap-columns')).equals(false)
      })

    it('stands in its column from the start when it opens with a clip, or turns with one', async () => {
      await draw({ read: some, beside: BESIDE })
      expect(columns()).not.equals(undefined)
      expect(fadesIn('recap-columns')).equals(false)
      await draw({ read: some })
      expect(columns()).equals(undefined)
      await draw({ read: some, beside: BESIDE })
      expect(columns()).not.equals(undefined)
      expect(document.querySelectorAll('[data-testid="recap-article"]')).length(
        1
      )
    })
  })
})
