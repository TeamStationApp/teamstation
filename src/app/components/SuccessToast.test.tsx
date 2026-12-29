/* eslint-disable @typescript-eslint/unbound-method -- Retain accessibility functions for restoration. */
import { expect } from 'chai'
import { afterEach, describe, it } from 'mocha'
import React, { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { AccessibilityInfo } from 'react-native'

import { type FrameClock, installFrameClock } from '../../test/frameClock'
import { onSteadyClock, steadily } from '../../test/steadyClock'
import { scoringSheetTheme } from '../scoring/scoringSheetTheme'
import { ScopedThemeProvider, ThemeProvider } from '../theme/ThemeContext'
import { tsBallpark } from '../theme/tsBallpark'
import { FLOATING_BOTTOM_REM, FLOATING_HEIGHT_REM } from './AppNav'
import {
  FIELD_HEIGHT_REM,
  FIELD_ROOM_REM,
  KEYBOARD_GAP,
  noticeKeyboardGap
} from './keyboardGap'
import type { NoticeCovers } from './noticeCovers'
import {
  ChannelToast,
  noticeChannel,
  noticeShift,
  type SuccessNotice,
  SuccessToast
} from './SuccessToast'

let root: Root | undefined
let restoreTimers: (() => void) | undefined
let restoreWidth: (() => void) | undefined
afterEach(async () => {
  await act(async () => root?.unmount())
  root = undefined
  restoreTimers?.()
  restoreTimers = undefined
  restoreWidth?.()
  restoreWidth = undefined
  document.body.replaceChildren()
})

function controlledDismissals(): Array<{
  fire: () => void
  canceled: boolean
}> {
  const originalSet = globalThis.setTimeout
  const originalClear = globalThis.clearTimeout
  const timers: Array<{
    fire: () => void
    canceled: boolean
    handle: ReturnType<typeof setTimeout>
  }> = []
  globalThis.setTimeout = ((
    callback: () => void,
    delay: number,
    ...args: unknown[]
  ) => {
    if (delay !== 5000) return originalSet(callback, delay, ...args)
    const handle = originalSet(() => undefined, 60000)
    timers.push({ fire: callback, canceled: false, handle })
    return handle
  }) as typeof setTimeout
  globalThis.clearTimeout = ((handle: ReturnType<typeof setTimeout>) => {
    const timer = timers.find(timer => timer.handle === handle)
    if (timer != null) timer.canceled = true
    originalClear(handle)
  }) as typeof clearTimeout
  restoreTimers = () => {
    for (const timer of timers) originalClear(timer.handle)
    globalThis.setTimeout = originalSet
    globalThis.clearTimeout = originalClear
  }
  return timers
}

/** Answers Reduce Motion as asked until the test ends. */
async function prefer(reduced: boolean): Promise<void> {
  const query = AccessibilityInfo.isReduceMotionEnabled
  const subscribe = AccessibilityInfo.addEventListener
  AccessibilityInfo.isReduceMotionEnabled = async () => reduced
  AccessibilityInfo.addEventListener = () => ({ remove: () => undefined })
  const restore = restoreWidth
  restoreWidth = () => {
    AccessibilityInfo.isReduceMotionEnabled = query
    AccessibilityInfo.addEventListener = subscribe
    restore?.()
  }
  // Each toast starts from the answer the last view heard.
  const host = document.createElement('div')
  document.body.append(host)
  const settling = createRoot(host)
  await act(async () => {
    settling.render(
      <ThemeProvider>
        <SuccessToast />
      </ThemeProvider>
    )
    await new Promise(resolve => setTimeout(resolve, 0))
  })
  await act(async () => {
    settling.unmount()
  })
  host.remove()
}

/** Every pill drawn, in order: its text, whether it is read out, how solid it is and how far below its place. */
function pills(): Array<{
  text: string
  read: boolean
  opacity: number
  drop: number
}> {
  return [
    ...document.querySelectorAll<HTMLElement>('[data-testid="notice-toast"]')
  ].map(node => ({
    text: node.textContent ?? '',
    read: node.querySelector('[role="alert"]') !== null,
    opacity: node.style.opacity === '' ? 1 : Number(node.style.opacity),
    drop: Number(
      /translateY\((-?[\d.]+)px\)/.exec(node.style.transform)?.[1] ?? '0'
    )
  }))
}

async function waitFor(ms: number): Promise<void> {
  await act(async () => {
    await new Promise(resolve => setTimeout(resolve, ms))
  })
}

describe('where a notice is drawn', () => {
  // As on an iPhone: resting 99 up, 80 of room over a 336-point keyboard.
  const resting = {
    entered: 1,
    reduced: false,
    rest: 0,
    mounted: 99,
    gap: 80,
    height: 0,
    open: 0,
    // A 46-point notice in an 852-point window, 59 under its top.
    highest: 99 + 46 + 59 - 852
  }
  const up = { ...resting, height: -336, open: 1 }

  it('rests with no keyboard, and stands its gap above an open one', () => {
    expect(noticeShift(resting)).equals(0)
    // Its foot: 99 and the shift up from the window's own.
    expect(99 - noticeShift(up)).equals(336 + 80)
    expect(noticeShift({ ...resting, height: -168, open: 0.5 })).equals(
      noticeShift(up) / 2
    )
    // Its room and all, a low enough bar is under the notice already.
    expect(noticeShift({ ...resting, height: -19, open: 1 })).equals(0)
    // A hardware keyboard's bar is not: the notice keeps its room over it.
    expect(99 - noticeShift({ ...resting, height: -55, open: 1 })).equals(135)
  })

  it('stops under the top of a window too short for the lift', () => {
    // An iPad window 500 points tall, under a 420-point keyboard.
    const highest = 99 + 46 + 24 - 500
    const short = { ...resting, height: -420, open: 1, highest }
    expect(99 - noticeShift(short) + 46).equals(500 - 24)
    // Partway up it is not held yet.
    expect(noticeShift({ ...short, height: -210, open: 0.5 })).equals(
      (-420 + 19) / 2
    )
    // Too short for its resting place too: it stays there.
    expect(noticeShift({ ...short, highest: 10 })).equals(0)
  })

  it('clears a field scrolled to the keyboard', () => {
    const room = noticeKeyboardGap(tsBallpark, 'ios')
    expect(room).equals(80)
    expect(room - (KEYBOARD_GAP + tsBallpark.rem(FIELD_HEIGHT_REM))).equals(16)
  })

  it('clears a field an Android page has scrolled, which stands higher', () => {
    const fieldTop = tsBallpark.rem(FIELD_ROOM_REM + FIELD_HEIGHT_REM)
    expect(noticeKeyboardGap(tsBallpark, 'android') - fieldTop).equals(
      KEYBOARD_GAP
    )
  })

  it('rises and sinks about the lifted place, and only fades with Reduce Motion on', () => {
    expect(noticeShift({ ...up, entered: 0.25 })).equals(noticeShift(up) + 18)
    expect(noticeShift({ ...up, entered: 0.25, reduced: true })).equals(
      noticeShift(up)
    )
  })

  it('stands in the same place over the keyboard whatever the banner does', () => {
    expect(noticeShift({ ...resting, rest: -40 })).equals(-40)
    expect(noticeShift({ ...up, rest: -40 })).equals(noticeShift(up))
  })
})

describe('success confirmation toast', () => {
  onSteadyClock()
  /** A notice on show, then the offline banner under it, `height` tall. */
  async function overBanner(): Promise<(height: number) => Promise<void>> {
    controlledDismissals()
    const host = document.createElement('div')
    document.body.append(host)
    root = createRoot(host)
    const banner = async (height: number): Promise<void> => {
      await act(async () => {
        root!.render(
          <ThemeProvider>
            <SuccessToast
              notice={{ id: 1, message: 'Game changes saved' }}
              bannerHeight={height}
            />
          </ThemeProvider>
        )
      })
    }
    await banner(0)
    await waitFor(320)
    return banner
  }
  const foot = (): string =>
    getComputedStyle(document.querySelector('[data-testid="notice-toast"]')!)
      .bottom

  it('eases up as the offline banner comes, and back down as it goes', async () => {
    await prefer(false)
    const banner = await overBanner()
    const before = foot()
    await banner(40)
    await waitFor(40)
    expect(foot()).equals(before)
    expect(pills()[0].drop).lessThan(0).and.greaterThan(-40)
    await waitFor(320)
    expect(pills()[0].drop).equals(-40)
    await banner(0)
    await waitFor(40)
    expect(pills()[0].drop).lessThan(0).and.greaterThan(-40)
    await waitFor(320)
    expect(pills()[0]).deep.include({ opacity: 1, drop: 0 })
    expect(foot()).equals(before)
  })

  it('fades out and in at its new place with Reduce Motion on', async () => {
    await prefer(true)
    const banner = await overBanner()
    await banner(40)
    const seen: Array<{ opacity: number; drop: number }> = []
    for (let n = 0; n < 24; n++) {
      await waitFor(16)
      const [{ opacity, drop }] = pills()
      seen.push({ opacity, drop })
    }
    expect(new Set(seen.map(({ drop }) => drop))).deep.equals(new Set([0, -40]))
    // Fading in both places, and moved only while all but unseen.
    for (const place of [0, -40])
      expect(
        seen.some(
          at => at.drop === place && at.opacity > 0.01 && at.opacity < 0.99
        ),
        `fades at ${place}`
      ).equals(true)
    expect(seen.find(at => at.drop === -40)!.opacity).lessThan(0.6)
    expect(seen.at(-1)).deep.equals({ opacity: 1, drop: -40 })
  })

  it('rises into place as it fades in, and sinks away as it fades out', async () => {
    const timers = controlledDismissals()
    await prefer(false)
    const host = document.createElement('div')
    document.body.append(host)
    root = createRoot(host)
    await act(async () => {
      root!.render(
        <ThemeProvider>
          <SuccessToast notice={{ id: 1, message: 'Game changes saved' }} />
        </ThemeProvider>
      )
    })
    // As it is first drawn, and part-way up: the first draw alone would not
    // show that it rises.
    const drops: number[] = []
    for (const ms of [0, 40]) {
      if (ms > 0) await waitFor(ms)
      const [rising] = pills()
      expect(rising.text).equals('Game changes saved')
      expect(rising.read).equals(true)
      expect(rising.opacity).lessThan(1)
      expect(rising.drop).greaterThan(0)
      if (ms > 0) expect(rising.opacity).greaterThan(0)
      drops.push(rising.drop)
    }
    expect(drops[1]).lessThan(drops[0])
    await waitFor(320)
    expect(pills()).deep.equals([
      { text: 'Game changes saved', read: true, opacity: 1, drop: 0 }
    ])
    await act(async () => {
      timers[0].fire()
    })
    await waitFor(60)
    const [sinking] = pills()
    // Going, it is no longer read out.
    expect(sinking.read).equals(false)
    expect(sinking.opacity).within(0.01, 0.99)
    expect(sinking.drop).greaterThan(0).and.lessThan(drops[0])
    await waitFor(300)
    expect(pills()).deep.equals([])
  })

  it('is seen to rise where the phone draws nothing for longer than that takes', async () => {
    controlledDismissals()
    await prefer(false)
    const host = document.createElement('div')
    document.body.append(host)
    root = createRoot(host)
    const clock: FrameClock = installFrameClock(performance.now())
    const pass = async (ms: number): Promise<void> => {
      await act(async () => {
        clock.advance(ms)
      })
    }
    try {
      await act(async () => {
        root!.render(
          <ThemeProvider>
            <SuccessToast notice={{ id: 1, message: 'Game changes saved' }} />
          </ThemeProvider>
        )
      })
      await pass(16)
      clock.stall(400)
      await pass(16)
      const [rising] = pills()
      expect(rising.opacity).within(0.01, 0.99)
      expect(rising.drop).greaterThan(0)
      await pass(320)
      expect(pills()).deep.equals([
        { text: 'Game changes saved', read: true, opacity: 1, drop: 0 }
      ])
    } finally {
      clock.restore()
    }
  })

  it('sinks the notice on show as the next rises, reading out only the next', async () => {
    controlledDismissals()
    await prefer(false)
    const host = document.createElement('div')
    document.body.append(host)
    root = createRoot(host)
    const show = async (id: number, message: string): Promise<void> => {
      await act(async () => {
        root!.render(
          <ThemeProvider>
            <SuccessToast notice={{ id, message }} />
          </ThemeProvider>
        )
      })
    }
    await show(1, 'Game changes saved')
    await waitFor(320)
    await show(2, 'Game proposal sent')
    await waitFor(60)
    const [next, before] = pills()
    expect([next.text, next.read]).deep.equals(['Game proposal sent', true])
    expect([before.text, before.read]).deep.equals([
      'Game changes saved',
      false
    ])
    expect(next.opacity).within(0.01, 0.99)
    expect(before.opacity).within(0.01, 0.99)
    await waitFor(320)
    expect(pills()).deep.equals([
      { text: 'Game proposal sent', read: true, opacity: 1, drop: 0 }
    ])
  })

  it('stands above what floats at the foot of its own scene, not above the bar', async () => {
    controlledDismissals()
    const host = document.createElement('div')
    document.body.append(host)
    root = createRoot(host)
    /** Where its foot stands, once it has come or moved there. */
    const place = async (clear: number): Promise<number> => {
      await act(async () => {
        root!.render(
          <ThemeProvider>
            <SuccessToast
              notice={{ id: 1, message: 'Added Mookie B' }}
              clear={clear}
            />
          </ThemeProvider>
        )
      })
      await waitFor(320)
      return parseFloat(foot()) - pills()[0].drop
    }
    const alone = await place(0)
    expect(alone).equals(tsBallpark.rem(1))
    expect(await place(60)).equals(alone + 60)
  })

  it('only fades with Reduce Motion on', async () => {
    const timers = controlledDismissals()
    await prefer(true)
    const host = document.createElement('div')
    document.body.append(host)
    root = createRoot(host)
    await act(async () => {
      root!.render(
        <ThemeProvider>
          <SuccessToast notice={{ id: 1, message: 'Game changes saved' }} />
        </ThemeProvider>
      )
    })
    await waitFor(60)
    const [coming] = pills()
    expect(coming.opacity).within(0.01, 0.99)
    expect(coming.drop).equals(0)
    await waitFor(300)
    await act(async () => {
      timers[0].fire()
    })
    await waitFor(60)
    const [going] = pills()
    expect(going.opacity).within(0.01, 0.99)
    expect(going.drop).equals(0)
  })

  it('clears floating navigation on a phone and keeps desktop confirmation near the bottom', async () => {
    controlledDismissals()
    const old = Object.getOwnPropertyDescriptor(
      document.documentElement,
      'clientWidth'
    )
    restoreWidth = () => {
      if (old != null)
        Object.defineProperty(document.documentElement, 'clientWidth', old)
      else
        delete (document.documentElement as unknown as Record<string, unknown>)
          .clientWidth
      window.dispatchEvent(new window.Event('resize'))
    }
    const host = document.createElement('div')
    document.body.append(host)
    root = createRoot(host)
    const show = async (width: number): Promise<HTMLElement> => {
      await act(async () => {
        Object.defineProperty(document.documentElement, 'clientWidth', {
          configurable: true,
          get: () => width
        })
        window.dispatchEvent(new window.Event('resize'))
        root!.render(
          <ThemeProvider>
            <SuccessToast
              notice={{ id: width, message: 'Game changes saved' }}
            />
          </ThemeProvider>
        )
      })
      return [...host.querySelectorAll<HTMLElement>('div')].find(
        node => getComputedStyle(node).position === 'absolute'
      )!
    }
    const phone = await show(390)
    expect(getComputedStyle(phone).bottom).equals(
      `${tsBallpark.rem(FLOATING_HEIGHT_REM + FLOATING_BOTTOM_REM + 1)}px`
    )
    const desktop = await show(1440)
    expect(getComputedStyle(desktop).bottom).equals(`${tsBallpark.rem(2)}px`)
  })
  it('restarts the full dismissal window when a success arrives during the old fade', async () => {
    const timers = controlledDismissals()
    const host = document.createElement('div')
    document.body.append(host)
    root = createRoot(host)
    const show = async (id: number, message: string): Promise<void> => {
      await act(async () => {
        root!.render(
          <ThemeProvider>
            <SuccessToast notice={{ id, message }} />
          </ThemeProvider>
        )
      })
    }
    await show(1, 'Game changes saved')
    expect(timers).length(1)
    await act(async () => {
      timers[0].fire()
    })
    await show(2, 'Game proposal sent')
    expect(timers[0].canceled).equals(true)
    expect(timers).length(2)
    await act(async () => {
      await new Promise(resolve => setTimeout(resolve, 350))
    })
    expect(document.querySelector('[role="alert"]')!.textContent).equals(
      'Game proposal sent'
    )
    await act(async () => {
      timers[1].fire()
      await new Promise(resolve => setTimeout(resolve, 350))
    })
    expect(document.querySelector('[role="alert"]')).equals(null)
  })

  it('cancels the current dismissal timer when its shell unmounts', async () => {
    const timers = controlledDismissals()
    const host = document.createElement('div')
    document.body.append(host)
    root = createRoot(host)
    await act(async () => {
      root!.render(
        <ThemeProvider>
          <SuccessToast notice={{ id: 1, message: 'Game changes saved' }} />
        </ThemeProvider>
      )
    })
    expect(timers).length(1)
    await act(async () => {
      root!.unmount()
    })
    root = undefined
    expect(timers[0].canceled).equals(true)
  })
  it('announces white text on blue glass and fades after five seconds', async function () {
    const host = document.createElement('div')
    document.body.append(host)
    root = createRoot(host)
    await act(async () => {
      root!.render(
        <ThemeProvider>
          <SuccessToast notice={{ id: 1, message: 'Game changes saved' }} />
        </ThemeProvider>
      )
    })
    const text = document.querySelector<HTMLElement>('[role="alert"]')!
    expect(text.textContent).equals('Game changes saved')
    expect(window.getComputedStyle(text).color).equals('rgb(255, 255, 255)')
    expect(window.getComputedStyle(text.parentElement!).backgroundColor).equals(
      'rgba(23, 105, 210, 0.82)'
    )
    await act(async () => {
      await new Promise(resolve => setTimeout(resolve, 5400))
    })
    expect(document.querySelector('[role="alert"]')).equals(null)
  })
  for (const [where, theme] of [
    ['a screen', tsBallpark],
    ['a dark sheet', scoringSheetTheme(tsBallpark)]
  ] as const)
    it(`draws a failure in the same pill and the same red over ${where}, keeping white text legible`, async () => {
      controlledDismissals()
      const host = document.createElement('div')
      document.body.append(host)
      root = createRoot(host)
      const show = async (
        id: number,
        tone?: 'error'
      ): Promise<{ text: HTMLElement; tint: CSSStyleDeclaration }> => {
        await act(async () => {
          root!.render(
            <ThemeProvider>
              <ScopedThemeProvider theme={theme}>
                <SuccessToast notice={{ id, message: 'Not copied', tone }} />
              </ScopedThemeProvider>
            </ThemeProvider>
          )
        })
        const text = document.querySelector<HTMLElement>('[role="alert"]')!
        return { text, tint: getComputedStyle(text.parentElement!) }
      }
      const failure = await show(1, 'error')
      const [r, g, b] = [1, 3, 5].map(at =>
        parseInt(tsBallpark.dangerColor.slice(at, at + 2), 16)
      )
      expect(failure.tint.backgroundColor).equals(
        `rgba(${r}, ${g}, ${b}, 0.82)`
      )
      expect(failure.tint.borderColor).equals('rgba(255, 218, 214, 0.65)')
      expect(getComputedStyle(failure.text).color).equals('rgb(255, 255, 255)')
      // White on the tint over the brightest backdrop, a white page: AA text.
      const luminance = (channels: number[]): number =>
        channels
          .map(value => value / 255)
          .map(c => (c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4))
          .reduce((sum, c, i) => sum + c * [0.2126, 0.7152, 0.0722][i], 0)
      const onWhite = [r, g, b].map(c => Math.round(c * 0.82 + 255 * 0.18))
      expect(1.05 / (luminance(onWhite) + 0.05)).at.least(4.5)
      // The same notice with no tone is the blue confirmation, as before.
      const confirmation = await show(2)
      expect(confirmation.tint.backgroundColor).equals(
        'rgba(23, 105, 210, 0.82)'
      )
      expect(confirmation.tint.borderColor).equals('rgba(180, 214, 255, 0.65)')
    })
  it('tells its host once of a notice whose five seconds are up, by what it was given last', async () => {
    const dismissals = controlledDismissals()
    const host = document.createElement('div')
    document.body.append(host)
    root = createRoot(host)
    const told: string[] = []
    const notice = { id: 1, message: 'Not saved' }
    for (const by of ['first', 'last'])
      await act(async () => {
        root!.render(
          <ThemeProvider>
            <SuccessToast
              notice={notice}
              onEnded={({ id }) => {
                told.push(`${by} ${id}`)
              }}
            />
          </ThemeProvider>
        )
      })
    expect(told).deep.equals([])
    await act(async () => {
      dismissals[0].fire()
    })
    expect(told).deep.equals(['last 1'])
  })
  it('updates a repeated success and clears its timer when hidden', async () => {
    const host = document.createElement('div')
    document.body.append(host)
    root = createRoot(host)
    await act(async () => {
      root!.render(
        <ThemeProvider>
          <SuccessToast notice={{ id: 1, message: 'Game changes saved' }} />
        </ThemeProvider>
      )
    })
    await act(async () => {
      root!.render(
        <ThemeProvider>
          <SuccessToast notice={{ id: 2, message: 'Game proposal sent' }} />
        </ThemeProvider>
      )
    })
    expect(document.querySelector('[role="alert"]')!.textContent).equals(
      'Game proposal sent'
    )
    await act(async () => {
      root!.render(
        <ThemeProvider>
          <SuccessToast />
        </ThemeProvider>
      )
    })
    expect(document.querySelector('[role="alert"]')).equals(null)
  })

  it('draws a channel’s notice in its toast alone, never the host that holds the channel', async () => {
    controlledDismissals()
    const channel = noticeChannel()
    let shellDraws = 0
    function Shell(): React.ReactElement {
      shellDraws++
      return (
        <ThemeProvider>
          <ChannelToast channel={channel} />
        </ThemeProvider>
      )
    }
    const host = document.createElement('div')
    document.body.append(host)
    root = createRoot(host)
    await act(async () => {
      root!.render(<Shell />)
    })
    expect(document.querySelector('[role="alert"]')).equals(null)
    expect(shellDraws).equals(1)
    await act(async () => {
      channel.show({ id: 1, message: 'Hours saved.' })
    })
    expect(document.querySelector('[role="alert"]')!.textContent).equals(
      'Hours saved.'
    )
    await act(async () => {
      channel.show({ id: 2, message: 'Not saved', tone: 'error' })
    })
    expect(document.querySelector('[role="alert"]')!.textContent).equals(
      'Not saved'
    )
    expect(channel.current()).deep.equals({
      id: 2,
      message: 'Not saved',
      tone: 'error'
    })
    expect(shellDraws).equals(1)
    // A toast gone stops listening.
    await act(async () => root?.unmount())
    root = undefined
    channel.show({ id: 3, message: 'After' })
  })
})

describe('a notice that something can cover', () => {
  let restoreClock: (() => void) | undefined
  afterEach(() => {
    restoreClock?.()
    restoreClock = undefined
  })

  /**
   * The time of day as a test moves it, and every timer of a second or more
   * run by it. What eases keeps its own clock.
   */
  function heldClock(): {
    pass: (ms: number) => Promise<void>
    waiting: () => number
  } {
    const { setTimeout: set, clearTimeout: clear } = globalThis
    const now = Date.now
    let time = now()
    const timers = new Map<unknown, { at: number; run: () => void }>()
    Date.now = () => time
    globalThis.setTimeout = ((run: () => void, ms = 0, ...args: unknown[]) => {
      if (ms < 1000) return set(run, ms, ...args)
      const handle = {}
      timers.set(handle, { at: time + ms, run })
      return handle
    }) as unknown as typeof setTimeout
    globalThis.clearTimeout = ((handle: ReturnType<typeof set>) => {
      if (!timers.delete(handle)) clear(handle)
    }) as typeof clearTimeout
    restoreClock = () => {
      Date.now = now
      globalThis.setTimeout = set
      globalThis.clearTimeout = clear
    }
    return {
      pass: async ms => {
        await act(async () => {
          time += ms
          for (const [handle, timer] of [...timers])
            if (timer.at <= time) {
              timers.delete(handle)
              timer.run()
            }
        })
      },
      waiting: () => timers.size
    }
  }
  /** A cover a test puts over the notices and takes off. */
  function cover(on = false): NoticeCovers & {
    set: (on: boolean) => Promise<void>
    listeners: Set<() => void>
  } {
    const listeners = new Set<() => void>()
    let covered = on
    return {
      covered: () => covered,
      subscribe: listener => {
        listeners.add(listener)
        return () => {
          listeners.delete(listener)
        }
      },
      set: async next => {
        covered = next
        await act(async () => {
          for (const listener of [...listeners]) listener()
        })
      },
      listeners
    }
  }
  async function show(
    notice: SuccessNotice | undefined,
    covers?: NoticeCovers,
    onEnded?: (notice: SuccessNotice) => void
  ): Promise<void> {
    if (root == null) {
      const host = document.createElement('div')
      document.body.append(host)
      root = createRoot(host)
    }
    await act(async () => {
      root!.render(
        <ThemeProvider>
          <SuccessToast notice={notice} covers={covers} onEnded={onEnded} />
        </ThemeProvider>
      )
    })
  }
  /** The notices still read out, not those sinking away. */
  const standing = (): string[] =>
    pills()
      .filter(({ read }) => read)
      .map(({ text }) => text)
  const ADDED = { id: 1, message: 'Mookie B was added.' }

  it('U16: has the rest of its five seconds once it is uncovered', async () => {
    const clock = heldClock()
    const covers = cover()
    await show(ADDED, covers)
    await clock.pass(2000)
    await covers.set(true)
    await clock.pass(20000)
    expect(standing(), 'covered').deep.equals([ADDED.message])
    await covers.set(false)
    await clock.pass(2999)
    expect(standing(), 'seen just under five').deep.equals([ADDED.message])
    await clock.pass(1)
    expect(standing()).deep.equals([])
  })

  it('U16: adds up the times it is seen, however often it is told the same', async () => {
    const clock = heldClock()
    const covers = cover()
    await show(ADDED, covers)
    for (const seen of [1000, 2000]) {
      await clock.pass(seen / 2)
      await covers.set(false)
      await clock.pass(seen / 2)
      await covers.set(true)
      await clock.pass(6000)
      await covers.set(true)
      await covers.set(false)
    }
    await clock.pass(1999)
    expect(standing()).deep.equals([ADDED.message])
    await clock.pass(1)
    expect(standing()).deep.equals([])
  })

  it('U16: has all five seconds left when it comes covered', async () => {
    const clock = heldClock()
    const covers = cover(true)
    await show(ADDED, covers)
    await clock.pass(20000)
    await covers.set(false)
    await clock.pass(4999)
    expect(standing()).deep.equals([ADDED.message])
    await clock.pass(1)
    expect(standing()).deep.equals([])
  })

  it('U16: starts a count of its own for the next notice', async () => {
    const clock = heldClock()
    const covers = cover()
    await show(ADDED, covers)
    await clock.pass(4000)
    const next = { id: 2, message: 'Not saved', tone: 'error' as const }
    await show(next, covers)
    await clock.pass(4999)
    expect(standing()).deep.equals([next.message])
    await clock.pass(1)
    expect(standing()).deep.equals([])
  })

  it(
    'U16: ends once, though a sheet opens and closes after its time is up',
    steadily(async () => {
      const covers = cover()
      const ended: number[] = []
      await show(ADDED, covers, ({ id }) => {
        ended.push(id)
      })
      await waitFor(6000)
      expect(ended, 'its time is up').deep.equals([ADDED.id])
      await covers.set(true)
      await waitFor(1000)
      await covers.set(false)
      await waitFor(6000)
      expect(ended, 'after the sheet').deep.equals([ADDED.id])
      expect(standing()).deep.equals([])
    })
  )

  it('U16: leaves no timer and hears nothing once it is unmounted', async () => {
    const clock = heldClock()
    const covers = cover()
    await show(ADDED, covers)
    expect([clock.waiting(), covers.listeners.size]).deep.equals([1, 1])
    await act(async () => {
      root!.unmount()
    })
    root = undefined
    expect([clock.waiting(), covers.listeners.size]).deep.equals([0, 0])
  })

  it('U17: leaves after five seconds whatever is open where nothing is said to cover it', async () => {
    const clock = heldClock()
    const sheet = document.createElement('div')
    sheet.setAttribute('aria-modal', 'true')
    document.body.append(sheet)
    await show(ADDED)
    await clock.pass(4999)
    expect(standing()).deep.equals([ADDED.message])
    await clock.pass(1)
    expect(standing()).deep.equals([])
  })
})
