import { expect } from 'chai'

import { ConcurrentScoringRig } from '../../../../src/test/concurrentScoring/concurrentScoring'
import { defineHarness, type HarnessContext } from '../../../core/spec'
import { clearSignInLimits } from '../../../rigs/coach/coachApp'
import { dropRunner, maestroDriver } from '../../../rigs/fieldPointer'
import { findScene } from '../../../rigs/scoring/scoringPage'

/**
 * Two scorers on one game, each in a browser of its own. One scores a ground
 * out with runners on first and second, drags the runner who took second
 * Back in the correction window and presses Undo. The window then runs on: its
 * countdown falls until it closes by itself, and Ball takes a press. In the
 * next half inning the same play is closed with Done. The other scorer's
 * screen shows the same outs, runners and batter.
 */

const WINDOW = '[aria-label="Time to edit play"]'
const BALL = '[aria-label="Ball"]:not([aria-disabled="true"]):not(:disabled)'

type Page = NonNullable<ConcurrentScoringRig['clients'][number]['page']>

/** Each number the countdown showed, in order, and whether the window went. */
export interface Countdown {
  shown: number[]
  closed: boolean
}

/**
 * Follows the open window's countdown in the page itself, which misses no
 * number however long a read of the page takes. Answers what waits for the
 * window to go and gives what was seen.
 */
export async function watchCountdown(
  page: Pick<Page, 'evaluate'>
): Promise<(timeout?: number) => Promise<Countdown>> {
  await page.evaluate(selector => {
    const seen: { shown: number[]; closed: boolean } = {
      shown: [],
      closed: false
    }
    Object.assign(window, { countdownSeen: seen })
    const look = (): void => {
      const node = document.querySelector(selector)
      const value = node == null ? null : node.getAttribute('aria-valuenow')
      if (value == null) {
        seen.closed = true
        return
      }
      const left = Number(value)
      if (seen.shown[seen.shown.length - 1] !== left) seen.shown.push(left)
      setTimeout(look, 50)
    }
    look()
  }, WINDOW)
  return async (timeout = 15000) => {
    const end = Date.now() + timeout
    for (;;) {
      const seen = await page.evaluate(
        () => (window as unknown as { countdownSeen: Countdown }).countdownSeen
      )
      if (seen.closed || Date.now() > end) return seen
      await new Promise(resolve => setTimeout(resolve, 100))
    }
  }
}

/** The countdown fell, number by number, and the window closed at its end. */
export function assertRanOut({ shown, closed }: Countdown): void {
  const read = `the countdown read ${shown.join(', ')}`
  expect(closed, `the window closed by itself; ${read}`).equals(true)
  expect(shown.length, read).above(1)
  expect(shown, read).deep.equals([...new Set(shown)].sort((a, b) => b - a))
  expect(shown[shown.length - 1], read).most(1)
}

/** A press closed the window: it went with seconds still left on it. */
export function assertPressClosed({ shown, closed }: Countdown): void {
  const read = `the countdown read ${shown.join(', ')}`
  expect(closed, `the window closed; ${read}`).equals(true)
  expect(shown.at(-1) ?? 0, `closed by the press; ${read}`).least(2)
}

async function windowCloses(ctx: HarnessContext): Promise<void> {
  await clearSignInLimits(ctx)
  const rig = new ConcurrentScoringRig(ctx)
  try {
    await rig.open()
    const { m, page } = rig.clients[0]
    if (page == null) throw new Error('The scorer needs a page to read')
    const left = async (): Promise<number | null> =>
      await page.evaluate(selector => {
        const window = document.querySelector(selector)
        const value =
          window == null ? null : window.getAttribute('aria-valuenow')
        return value == null ? null : Number(value)
      }, WINDOW)
    // The runners wear no plates in a play: the drag reads the field's scene.
    const sendBack = async (): Promise<void> => {
      await page.evaluate(findScene, 10000)
      await dropRunner(maestroDriver(m), 2, 'Safe', 'back')
    }
    const play = async (): Promise<void> => {
      await rig.pitch(0, 'Swing in Play')
      await rig.tap(0, '^Batter Out$')
      await rig.tap(0, '^Ground Out$')
      await rig.defender(0, 6)
      await rig.trajectory(0)
      await rig.defender(0, 3, 1)
      await rig.tap(0, '^Finish defensive play$')
      await m.assertVisible({ css: WINDOW, timeout: 30000 })
    }
    let plays = 0
    const walks = async (): Promise<void> => {
      for (let walk = 0; walk < 2; walk++) {
        for (let ball = 0; ball < 4; ball++) await rig.pitch(0, 'Ball', true)
        await rig.finish(0)
        await rig.boundary(0, ++plays)
      }
    }
    const backUndone = async (): Promise<void> => {
      await sendBack()
      await rig.undo(0)
      await m.assertVisible({ css: WINDOW, timeout: 10000 })
    }
    /** The window is gone, and both scorers see one out, on second and third. */
    const closed = async (): Promise<void> => {
      expect(await left()).equals(null)
      const shown = await rig.summary(1)
      expect(shown).includes('1 outs')
      expect(shown).includes('first base empty')
      expect(shown).not.includes('second base empty')
      expect(shown).not.includes('third base empty')
      expect(await rig.summary(0)).equals(shown)
    }
    await walks()
    await play()
    await backUndone()
    const countdown = await watchCountdown(page)
    await m.takeScreenshot({ path: ctx.artifact('window-after-undo.png') })
    const counted = await countdown()
    await ctx.checkpoint(
      'countdown-moves',
      {
        readBack: async () => {
          assertRanOut(counted)
        }
      },
      m
    )
    await m.assertVisible({ css: BALL, timeout: 10000 })
    await m.takeScreenshot({ path: ctx.artifact('window-after.png') })
    await rig.boundary(0, ++plays)
    await ctx.checkpoint(
      'window-closes-itself',
      { readBack: closed },
      rig.clients[1].m
    )
    await rig.pitch(0, 'Ball')
    await rig.agree(0, '1 balls 0 strikes')
    // The same play in the next half inning, closed with Done: watching the
    // window run out leaves no time to press it in the first.
    for (let out = 0; out < 2; out++) {
      for (let strike = 0; strike < 3; strike++)
        await rig.pitch(0, 'Called Strike', true)
      await rig.finish(0)
      await rig.boundary(0, ++plays)
    }
    await walks()
    await play()
    await backUndone()
    const afterPress = await watchCountdown(page)
    await rig.tap(0, '^Finish at-bat$')
    const pressed = await afterPress()
    await m.assertVisible({ css: BALL, timeout: 10000 })
    await rig.boundary(0, ++plays)
    await ctx.checkpoint(
      'done-closes-window',
      {
        readBack: async () => {
          assertPressClosed(pressed)
          await closed()
        }
      },
      rig.clients[1].m
    )
    await rig.pitch(0, 'Ball')
    await rig.agree(0, '1 balls 0 strikes')
  } catch (error) {
    await rig.capture('failure').catch(() => {})
    throw error
  }
}

export default defineHarness({
  id: 'scoring/correction-window/undo-after-back',
  title: 'The correction window runs on after Back is undone',
  kind: 'e2e',
  covers: ['src/app/scoring/**', 'src/app/field/**'],
  stack: 'isolated',
  fixtures: ['concurrent-scoring'],
  exclusive: false,
  surfaces: {
    // The scoring screen draws in 3D: a browser with a GPU.
    'web-chromium': {
      devices: [],
      browser: { role: 'browser', needs: ['gpu'] }
    }
  },
  services: [],
  apps: [],
  secrets: [],
  costUsd: 0,
  minutes: 8,
  guards: [],
  faults: [],
  manual: false,
  sendsNoMail: true,
  scenarios: { 'window-closes': windowCloses }
})
