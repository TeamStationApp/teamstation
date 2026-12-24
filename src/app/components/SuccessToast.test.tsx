/* eslint-disable @typescript-eslint/unbound-method -- Retain accessibility functions for restoration. */
import { expect } from 'chai'
import { afterEach, describe, it } from 'mocha'
import React, { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { AccessibilityInfo } from 'react-native'

import { ThemeProvider } from '../theme/ThemeContext'
import { tsBallpark } from '../theme/tsBallpark'
import { FLOATING_BOTTOM_REM, FLOATING_HEIGHT_REM } from './AppNav'
import { ChannelToast, noticeChannel, SuccessToast } from './SuccessToast'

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

describe('success confirmation toast', () => {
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
    const [rising] = pills()
    expect(rising.text).equals('Game changes saved')
    expect(rising.read).equals(true)
    expect(rising.opacity).lessThan(1)
    expect(rising.drop).greaterThan(0)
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
    expect(sinking.opacity).lessThan(1)
    expect(sinking.drop).greaterThan(0)
    await waitFor(300)
    expect(pills()).deep.equals([])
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
    expect(before.opacity).lessThan(1)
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
    const bottom = async (clear: number): Promise<number> => {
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
      return parseFloat(
        document.querySelector<HTMLElement>('[data-testid="notice-toast"]')!
          .style.bottom
      )
    }
    const alone = await bottom(0)
    expect(alone).equals(tsBallpark.rem(1))
    expect(await bottom(60)).equals(alone + 60)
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
    expect(coming.opacity).lessThan(1)
    expect(coming.drop).equals(0)
    await waitFor(300)
    await act(async () => {
      timers[0].fire()
    })
    await waitFor(60)
    const [going] = pills()
    expect(going.opacity).lessThan(1)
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
    this.timeout(8000)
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
  it('draws a failure in the same pill on the danger colour, keeping white text legible', async () => {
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
            <SuccessToast notice={{ id, message: 'Not copied', tone }} />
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
    expect(failure.tint.backgroundColor).equals(`rgba(${r}, ${g}, ${b}, 0.82)`)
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
    expect(confirmation.tint.backgroundColor).equals('rgba(23, 105, 210, 0.82)')
    expect(confirmation.tint.borderColor).equals('rgba(180, 214, 255, 0.65)')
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
