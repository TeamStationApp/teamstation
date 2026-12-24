import { expect } from 'chai'

import { isWaitTimeout } from '../../core/masonPage'
import type { WebSession } from '../../core/spec'

/**
 * Playing a game's sponsor reel in a browser, timed by the game's own clock
 * (#220). The app counts a view from five seconds of that clock
 * (`useReelViews`), and a picture that stalls holds it, so a wait by the
 * test's clock can end before the view does.
 */

/**
 * How long before the reel a play is opened, in seconds: longer than a page
 * takes to answer, so the reel is seen from its start.
 */
export const REEL_LEAD_SEC = 12

/** Seconds of the game's clock that are a view, with half a second over. */
export const REEL_VIEW_SEC = 5.5

/**
 * Seconds the game has played under the reel, or null while no reel is
 * drawn. Counted in the page from the first call, as `useReelPlayedMs` does:
 * the game's clock from one display frame to the next, without a step over
 * two seconds (a seek, or a page that was blocked). `state` is for a failure:
 * whether the game is paused and the page visible now (a hidden page draws no
 * frames), and the last key or press since the first call, and whether a
 * script made it.
 */
function reelPlayed(): { sec: number; state: string } | null {
  const page = document
  if (page.querySelector('[data-testid="sponsor-reel"]') === null) return null
  const win = window as unknown as {
    reelPlayedSec?: number
    reelInput?: string
    requestAnimationFrame: (run: () => void) => void
    addEventListener: typeof window.addEventListener
  }
  const findGame = (): HTMLVideoElement | undefined =>
    [...page.querySelectorAll('video')].find(
      video => video.closest('[data-testid="sponsor-reel"]') === null
    )
  if (win.reelPlayedSec === undefined) {
    let total = 0
    let last = NaN
    win.reelInput = 'no key or press'
    for (const name of ['keydown', 'pointerdown'] as const)
      win.addEventListener(
        name,
        event => {
          const by = event.isTrusted ? '' : ' by a script'
          win.reelInput = `a ${name} at ${total.toFixed(1)} s${by}`
        },
        true
      )
    const frame = (): void => {
      const game = findGame()
      const now = game === undefined ? NaN : game.currentTime
      const step = now - last
      if (step > 0 && step <= 2) total += step
      win.reelPlayedSec = total
      last = now
      win.requestAnimationFrame(frame)
    }
    frame()
  }
  const game = findGame()
  const play =
    game === undefined ? 'no game' : game.paused ? 'paused' : 'playing'
  return {
    sec: win.reelPlayedSec!,
    state: `${play}, page ${page.visibilityState}, ${win.reelInput!}`
  }
}

/** What `wait` answers; a wait whose page worked but ran out fails as `missed`. */
async function orMissed<T>(wait: Promise<T>, missed: string): Promise<T> {
  try {
    return await wait
  } catch (error) {
    if (!isWaitTimeout(error) || error.lastError != null) throw error
    return expect.fail(missed)
  }
}

/**
 * Waits until the game has played `seconds` under the reel since it was first
 * seen. Fails when the reel goes off first, and when no reel comes on, or the
 * game plays less than that under it, each within `timeout` ms.
 */
export async function reelPlayedFor(
  web: WebSession,
  seconds = REEL_VIEW_SEC,
  timeout = 60_000
): Promise<void> {
  await orMissed(
    web.web.waitFor(reelPlayed, { timeout }),
    `no sponsor reel came on within ${timeout} ms`
  )
  const end = Date.now() + timeout
  for (;;) {
    const played = await web.web.evaluate(reelPlayed)
    expect(played, `the reel on for ${seconds} s of the game`).not.equals(null)
    if (played!.sec >= seconds) return
    expect(
      Date.now(),
      `the game played only ${played!.sec.toFixed(1)} s under the reel in ${timeout} ms (${played!.state})`
    ).below(end)
    await new Promise(resolve => setTimeout(resolve, 200))
  }
}

/**
 * Pauses the game, which holds the reel where it is, so a checkpoint may
 * take longer than the rest of the reel. Fails when the reel was already
 * over, and when it does not stop with the game.
 */
export async function holdReel(web: WebSession): Promise<void> {
  const on = await web.web.evaluate(() => {
    for (const video of document.querySelectorAll('video'))
      if (video.closest('[data-testid="sponsor-reel"]') === null) video.pause()
    return document.querySelector('[data-testid="sponsor-reel"]') !== null
  })
  expect(on, 'the reel still on when the game was paused').equals(true)
  await orMissed(
    web.web.waitFor(
      () => {
        const reel = document.querySelector(
          '[data-testid="sponsor-reel"] video'
        )
        return (
          reel !== null &&
          [...document.querySelectorAll('video')].every(video => video.paused)
        )
      },
      { timeout: 10_000 }
    ),
    'the reel did not stop with the paused game'
  )
}
