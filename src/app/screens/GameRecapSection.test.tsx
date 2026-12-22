import { expect } from 'chai'
import { afterEach, beforeEach, describe, it } from 'mocha'
import React, { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'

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

/**
 * What the section draws, by test id. What gives way is no longer the
 * section's: Reanimated fades a copy of it, over what took its place.
 */
const shown = (): string[] =>
  [
    ...document
      .querySelector('[data-testid="game-recap"]')!
      .querySelectorAll<HTMLElement>('[data-testid^="recap-"]')
  ].map(node => node.dataset.testid!)
/** Whether the state of that test id is fading in, from the next frame. */
async function fadesIn(testId: string): Promise<boolean> {
  await wait(40)
  let node = document.querySelector<HTMLElement>(`[data-testid="${testId}"]`)
  while (node != null) {
    if (node.style.visibility === 'hidden' || node.style.animationName !== '')
      return true
    node = node.parentElement
  }
  return false
}

describe('the Recap section', function () {
  beforeEach(() => {
    restore = preferMotion(false)
    signIns = 0
    retries = 0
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
    expect(await fadesIn('recap-article')).equals(true)
    // The scorer corrects the game: the old text goes at once.
    await draw({ read: { state: 'pending' } })
    expect(shown()).deep.equals(['recap-pending'])
    expect(await fadesIn('recap-pending')).equals(true)
    await wait(300)
    expect(text()).not.includes('Herons hold off')
    // Another text is another article.
    await draw({ read: ready() })
    await wait(300)
    await draw({ read: ready({ ...DOCUMENT, headline: 'Herons win it' }) })
    expect(shown()).deep.equals(['recap-article'])
    expect(await fadesIn('recap-article')).equals(true)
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
    expect(await fadesIn('recap-article')).equals(true)
    expect(shown()).deep.equals(['recap-article'])
  })

  it('with Reduce Motion on, still only fades', async () => {
    restore()
    restore = preferMotion(true)
    await draw({ read: { state: 'pending' } })
    await wait(300)
    await draw({ read: ready() })
    expect(shown()).deep.equals(['recap-article'])
    expect(await fadesIn('recap-article')).equals(true)
  })
})
