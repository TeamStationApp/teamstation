import { expect } from 'chai'
import { describe, it } from 'mocha'

import type { WebSession } from '../../core/spec'
import { type FakeWeb, fakeWeb, here, meshSession } from '../umpires/web.test'
import { reelViewsStored } from './sponsorEvents'
import type { SponsorSetup } from './sponsorGame'
import { holdReel, reelPlayedFor } from './sponsorReelPlay'

const GAME = '<video id="game"></video>'
const REEL = '<div data-testid="sponsor-reel"><video id="reel"></video></div>'

/** A game page whose videos can be paused. */
function gamePage(html: string): { web: FakeWeb; paused: string[] } {
  const web = fakeWeb(html, 'https://stack.example.test/games/gam_1')
  const paused: string[] = []
  for (const video of web.dom.window.document.querySelectorAll('video')) {
    Object.defineProperty(video, 'paused', {
      configurable: true,
      get: () => paused.includes('game')
    })
    video.pause = () => {
      paused.push(video.id)
    }
  }
  return { web, paused }
}

const session = (web: FakeWeb): WebSession => meshSession(web)

/** What `run` failed with, or `passed`. */
async function outcome(run: Promise<void>): Promise<string> {
  return await run.then(
    () => 'passed',
    (error: unknown) => (error instanceof Error ? error.message : String(error))
  )
}

describe('reelPlayedFor', function () {
  /**
   * A session on a page that draws one frame before each read after the
   * first, the game's clock moving by the next of `steps`, then standing.
   */
  function playing(
    steps: number[],
    onFrame: (web: FakeWeb) => void = () => {}
  ): { web: WebSession; frames: () => number } {
    const { web } = gamePage(REEL + GAME)
    const win = web.dom.window as unknown as Record<string, unknown>
    let next: () => void = () => {}
    win.requestAnimationFrame = (run: () => void) => {
      next = run
    }
    Object.defineProperty(web.dom.window.document, 'visibilityState', {
      configurable: true,
      get: () => 'visible'
    })
    let sec = 100
    let frames = 0
    Object.defineProperty(
      web.dom.window.document.querySelector('#game')!,
      'currentTime',
      { get: () => sec }
    )
    const page = session(here(web))
    const evaluate = page.web.evaluate.bind(page.web)
    page.web.evaluate = (async (...args: Parameters<typeof evaluate>) => {
      sec += steps[frames++] ?? 0
      onFrame(web)
      next()
      return await evaluate(...args)
    }) as typeof evaluate
    return { web: page, frames: () => frames }
  }

  it("waits for the game's clock, not the test's", async function () {
    const { web, frames } = playing([2, 0, 0, 2, 2])
    await reelPlayedFor(web, 5.5)
    expect(frames()).equals(5)
  })

  it('leaves out a step the app does not count', async function () {
    // Blocked for 2.5 s, then a seek back: neither is time played.
    const { web, frames } = playing([2, 2.5, -3, 2, 2])
    await reelPlayedFor(web, 5.5)
    expect(frames()).equals(5)
  })

  it('fails when the reel goes off before it has played long enough', async function () {
    const { web } = playing([1], page => {
      page.dom.window.document
        .querySelector('[data-testid="sponsor-reel"]')
        ?.remove()
    })
    expect(await outcome(reelPlayedFor(web, 5.5))).contains(
      'the reel on for 5.5 s of the game'
    )
  })

  it('fails when the game plays too little under the reel', async function () {
    const { web } = playing([1])
    expect(await outcome(reelPlayedFor(web, 5.5, 1))).contains(
      'the game played only 1.0 s under the reel in 1 ms (playing, page visible, no key or press)'
    )
  })

  it('says when the game was paused or the page hidden, and what was pressed', async function () {
    let pressed = false
    const { web } = playing([1], page => {
      if (pressed) return
      pressed = true
      const { document, Event } = page.dom.window
      Object.defineProperty(document.querySelector('#game')!, 'paused', {
        get: () => true
      })
      Object.defineProperty(document, 'visibilityState', {
        get: () => 'hidden'
      })
      document.dispatchEvent(new Event('keydown', { bubbles: true }))
    })
    expect(await outcome(reelPlayedFor(web, 5.5, 1))).contains(
      '(paused, page hidden, a keydown at 0.0 s by a script)'
    )
  })

  it('fails when no reel comes on, and passes a broken page on as it came', async function () {
    const { web } = gamePage(GAME)
    expect(await outcome(reelPlayedFor(session(web), 5.5, 500))).equals(
      'no sponsor reel came on within 500 ms'
    )
    const broken = {
      web: {
        waitFor: async () => {
          throw new Error('the page is gone')
        }
      }
    } as unknown as WebSession
    expect(await outcome(reelPlayedFor(broken))).equals('the page is gone')
  })
})

describe('holdReel', function () {
  /** `web`, with the reel pausing at its `polls`th read after the game. */
  function reelPausesAfter(web: FakeWeb, polls: number): void {
    let reads = 0
    Object.defineProperty(
      web.dom.window.document.querySelector('#reel')!,
      'paused',
      { get: () => ++reads > polls }
    )
  }

  it('pauses the game, not the reel, and waits for the reel to pause with it', async function () {
    const { web, paused } = gamePage(REEL + GAME)
    reelPausesAfter(web, 3)
    await holdReel(session(web))
    expect(paused).deep.equals(['game'])
    expect(web.clock.now, 'ms waited').equals(750)
  })

  it('is done at once when the reel stops with the game', async function () {
    const { web, paused } = gamePage(REEL + GAME)
    await holdReel(session(here(web)))
    expect(paused).deep.equals(['game'])
  })

  it('fails when the reel plays on, and says so when it was already over', async function () {
    const { web } = gamePage(REEL + GAME)
    reelPausesAfter(web, Infinity)
    expect(await outcome(holdReel(session(web)))).equals(
      'the reel did not stop with the paused game'
    )
    expect(await outcome(holdReel(session(gamePage(GAME).web)))).contains(
      'the reel still on when the game was paused'
    )
  })
})

describe('reelViewsStored', function () {
  const setup = (stored: number[]): SponsorSetup =>
    ({
      gameId: 'gam_1',
      control: {
        sql: async (_text: string, params: unknown[]) => {
          expect(params).deep.equals(['gam_1'])
          const count = stored.length > 1 ? stored.shift()! : stored[0]
          return { rows: Array.from({ length: count }, () => ({})) }
        }
      }
    }) as unknown as SponsorSetup

  it('waits until the views are stored, and takes no more than asked', async function () {
    await reelViewsStored(setup([0, 1]), 1)
    expect(await outcome(reelViewsStored(setup([2]), 1, 1))).contains(
      'reel views stored'
    )
  })
})
