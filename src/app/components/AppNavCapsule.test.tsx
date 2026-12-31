import { expect } from 'chai'
import { afterEach, beforeEach, describe, it } from 'mocha'
import React, { act, useRef } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { GestureHandlerRootView } from 'react-native-gesture-handler'

import { ignoredReduceMotion } from '../../test/ignoredReduceMotion'
import { ThemeProvider } from '../theme/ThemeContext'
import { AppNavCapsule } from './AppNavCapsule'
import { LibraryMotion } from './LibraryMotion'
import { NAV_TABS, type NavTabId } from './tabBarModel'
import { useCapsuleDrag } from './useCapsuleDrag'
import {
  resetMotionPreference,
  useMotionPreference
} from './useMotionPreference'

describe('selecting a lower tab with a drag', () => {
  it('previews each new slot, honors release bounds and delivers one request', async () => {
    const host = document.createElement('div')
    const root = createRoot(host)
    const requests: NavTabId[] = []
    let haptics = 0
    let bar!: ReturnType<typeof useCapsuleDrag>
    function Capsule(): React.ReactElement {
      const bounds = useRef({ width: 400, height: 52, count: 5 })
      bar = useCapsuleDrag(
        bounds,
        0,
        id => requests.push(id),
        () => {
          haptics++
        }
      )
      return <span>{bar.dragged ?? 'rest'}</span>
    }
    try {
      await act(async () => {
        root.render(<Capsule />)
      })
      bar.press('home')
      for (const [y, canceled, expected] of [
        [-52, false, 'search'],
        [-53, false, null],
        [10, true, null]
      ] as const) {
        requests.length = 0
        haptics = 0
        await act(async () => {
          bar.gesture.onTouchesDown()
          bar.gesture.onActivate({ x: 30 })
        })
        expect(host.textContent).equals('0')
        await act(async () => {
          bar.gesture.onUpdate({ x: 280 })
          bar.gesture.onUpdate({ x: 285 })
        })
        expect(host.textContent).equals('3')
        expect(haptics).equals(1)
        expect(requests).deep.equals([])
        // The press a release sends lands before the next frame, as a
        // browser's click follows its pointerup: in the same turn, as a
        // loaded machine can run a frame between two acts.
        await act(async () => {
          bar.gesture.onDeactivate({ x: 280, y, canceled })
          bar.gesture.onFinalize()
          bar.press('home')
        })
        expect(requests).deep.equals(expected == null ? [] : [expected])
        expect(host.textContent).equals('rest')
      }
      await new Promise<void>(resolve =>
        requestAnimationFrame(() => {
          resolve()
        })
      )
      bar.press('chat')
      expect(requests).deep.equals(['chat'])
    } finally {
      await act(async () => {
        root.unmount()
      })
    }
  })
  it('springs back without a request when the drag returns to the selected tab', async () => {
    const host = document.createElement('div')
    const root = createRoot(host)
    const requests: NavTabId[] = []
    let bar!: ReturnType<typeof useCapsuleDrag>
    function Capsule(props: { selected: number }): React.ReactElement {
      const bounds = useRef({ width: 400, height: 52, count: 5 })
      bar = useCapsuleDrag(
        bounds,
        props.selected,
        id => requests.push(id),
        () => {}
      )
      return <span>{bar.dragged ?? 'rest'}</span>
    }
    const nextFrame = async (): Promise<void> => {
      await new Promise<void>(resolve =>
        requestAnimationFrame(() => {
          resolve()
        })
      )
    }
    const drag = async (
      from: number,
      over: number,
      to: number
    ): Promise<void> => {
      await act(async () => {
        bar.gesture.onTouchesDown()
        bar.gesture.onActivate({ x: from })
        bar.gesture.onUpdate({ x: over })
      })
      expect(host.textContent).equals(String(Math.floor(over / 80)))
      await act(async () => {
        bar.gesture.onUpdate({ x: to })
        bar.gesture.onDeactivate({ x: to, y: 26, canceled: false })
        bar.gesture.onFinalize()
      })
      expect(host.textContent).equals('rest')
    }
    try {
      await act(async () => {
        root.render(<Capsule selected={0} />)
      })
      // Home is selected and three screens deep: toward Chat and back again.
      await drag(30, 370, 30)
      expect(requests).deep.equals([])
      // The same return from a drag that began on another tab still springs
      // back to the selection, not to the tab under the first touch.
      await act(async () => {
        root.render(<Capsule selected={2} />)
      })
      await drag(30, 370, 200)
      expect(requests).deep.equals([])
      await drag(200, 30, 30)
      expect(requests).deep.equals(['home'])
      // A plain tap on the selected tab still asks for its root.
      await nextFrame()
      bar.press('schedule')
      expect(requests).deep.equals(['home', 'schedule'])
    } finally {
      await act(async () => {
        root.unmount()
      })
    }
  })
})

describe('the capsule’s labels as the app ships, with the system reporting Reduce Motion on', () => {
  let system: ReturnType<typeof ignoredReduceMotion>
  let host: HTMLElement
  let root: Root
  const draw = async (view: React.ReactElement | null): Promise<void> => {
    await act(async () => {
      root.render(
        <ThemeProvider>
          <LibraryMotion />
          <GestureHandlerRootView>{view}</GestureHandlerRootView>
        </ThemeProvider>
      )
    })
    // Reanimated starts a web entrance on the frame after its view mounts.
    await new Promise<void>(resolve =>
      requestAnimationFrame(() => {
        resolve()
      })
    )
  }
  beforeEach(async () => {
    system = ignoredReduceMotion()
    host = document.body.appendChild(document.createElement('div'))
    root = createRoot(host)
    // As at launch, it is set in a commit before the app's own.
    await draw(null)
    resetMotionPreference()
  })
  afterEach(async () => {
    await act(async () => {
      root.unmount()
    })
    host.remove()
    system.restore()
  })
  const bar = (compact: boolean): React.ReactElement => (
    <AppNavCapsule
      mode="floating"
      selected="schedule"
      onSelect={() => undefined}
      bottom={21}
      compact={compact}
      reduced={false}
    />
  )
  /** How each label drawn comes: standing, or fading in over some time. */
  const labels = (): string[] =>
    [...host.querySelectorAll<HTMLElement>('[role="tab"]')].flatMap(tab => {
      const label = [...tab.children].find(
        child => child.textContent === tab.getAttribute('aria-label')
      ) as HTMLElement | undefined
      if (label == null) return []
      const { animationDuration, visibility } = label.style
      if (animationDuration !== '') return [`fades in ${animationDuration}`]
      return [visibility === 'hidden' ? 'hidden' : 'stands']
    })
  const all = (look: string): string[] => NAV_TABS.map(() => look)

  it('stand from the first frame in the bar the launch draws, and fade in as it comes back to full', async () => {
    await draw(bar(false))
    expect(labels()).deep.equals(all('stands'))
    await draw(bar(true))
    await draw(bar(false))
    expect(labels()).deep.equals(all('fades in 0.16s'))
    expect(system.asked).deep.equals([])
  })

  it('fade in with a bar that comes after another view has asked', async () => {
    function Asks(): React.ReactElement {
      return <i>{String(useMotionPreference())}</i>
    }
    await draw(<Asks />)
    await draw(
      <>
        <Asks />
        {bar(false)}
      </>
    )
    expect(labels()).deep.equals(all('fades in 0.16s'))
  })
})
