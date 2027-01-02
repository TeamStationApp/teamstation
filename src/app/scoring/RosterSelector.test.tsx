import { expect } from 'chai'
import { afterEach, describe, it } from 'mocha'
import React, { act, useLayoutEffect, useState } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import type { GestureResponderEvent, ViewProps } from 'react-native'

import { layOutAll, preferMotion, settle } from '../../test/gameFormDom'
import { onPlatform } from '../../test/heldSheets'
import { steadily } from '../../test/steadyClock'
import { changeTheme, ThemeProvider } from '../theme/ThemeContext'
import { tsBallpark } from '../theme/tsBallpark'
import { tsDark } from '../theme/tsDark'
import {
  RosterSelector,
  rosterTabWidth,
  rosterThumbWidth
} from './RosterSelector'
import { SettledList } from './SettledList'
let root: Root | undefined
let host: HTMLDivElement
const Harness = (): React.ReactElement => {
  const [value, setValue] = useState(0)
  return (
    <ThemeProvider>
      <RosterSelector
        labels={['Away', 'Home']}
        value={value}
        onChange={setValue}
      />
    </ThemeProvider>
  )
}
afterEach(async () => {
  await act(async () => {
    root?.unmount()
    changeTheme(tsBallpark)
  })
  root = undefined
})
/** The colours of the labels drawn, in order. */
const labelColors = (): string[] =>
  [...host.querySelectorAll('[role="tab"]')].map(
    tab => getComputedStyle(tab.firstElementChild!).color
  )
/** A label's colour as it is read back: under the thumb, or off it. */
const labelColor = (under: boolean): string => {
  const probe = document.createElement('div')
  probe.style.color = under
    ? tsBallpark.scoringMenuActiveText
    : tsBallpark.primaryTextColor
  return probe.style.color
}
/** One finger on a phone, down at `from` and at `x` by `time`. */
function finger(from: number, x: number, time: number): GestureResponderEvent {
  const at = {
    touchActive: true,
    startPageX: from,
    startPageY: 20,
    startTimeStamp: 1,
    previousPageX: from,
    previousPageY: 20,
    previousTimeStamp: 1,
    currentPageX: x,
    currentPageY: 20,
    currentTimeStamp: time
  }

  return {
    nativeEvent: { touches: [{}], pageX: x, pageY: 20 },
    touchHistory: {
      numberActiveTouches: 1,
      indexOfSingleActiveTouch: 0,
      mostRecentTimeStamp: time,
      touchBank: [at]
    }
  } as unknown as GestureResponderEvent
}
interface PhonePill {
  chosen: number[]
  /** The thumb's place, in px. */
  left: () => number
  responder: () => ViewProps
  /** Its labels' colours. */
  colors: () => string[]
  /** Puts the pill, 300 wide, at a window x, laying nothing out. */
  standsAt: (x: number) => void
  /** A finger comes down and, unless `wait` is 0, the pill is measured. */
  press: (x: number, wait?: number) => Promise<void>
  /** Whether the pill takes the finger from its tabs. */
  takes: (from: number, x: number) => boolean
  drag: (from: number, x: number, wait?: number) => Promise<void>
  lift: (from: number, x: number) => Promise<void>
  /** The phone takes the finger away. */
  taken: (from: number, x: number) => Promise<void>
}
/** A selector that fits its labels, on its first tab, as a phone slides it. */
async function phonePill(labels: string[]): Promise<PhonePill> {
  host = document.createElement('div')
  document.body.appendChild(host)
  root = createRoot(host)
  const chosen: number[] = []
  const Phone = (): React.ReactElement => {
    const [value, setValue] = useState(0)
    return (
      <ThemeProvider>
        <RosterSelector
          fitContent
          labels={labels}
          value={value}
          onChange={index => {
            chosen.push(index)
            setValue(index)
          }}
        />
      </ThemeProvider>
    )
  }
  await act(async () => {
    root!.render(<Phone />)
  })
  const thumb = host.querySelector<HTMLElement>(
    '[data-testid="Roster selector thumb"]'
  )!
  const pill = thumb.parentElement!
  interface Fiber {
    memoizedProps: ViewProps
    return: Fiber | null
  }
  const responder = (): ViewProps => {
    const key = Object.keys(pill).find(each =>
      each.startsWith('__reactFiber$')
    )!
    let fiber = Reflect.get(pill, key) as Fiber | null
    while (fiber != null && fiber.memoizedProps.onResponderMove == null)
      fiber = fiber.return
    return fiber!.memoizedProps
  }
  let time = 1
  return {
    chosen,
    left: () => parseFloat(thumb.style.left),
    responder,
    colors: labelColors,
    standsAt: x => {
      pill.getBoundingClientRect = () => ({
        x,
        y: 0,
        left: x,
        top: 0,
        width: 300,
        height: 36,
        right: x + 300,
        bottom: 36,
        toJSON: () => ({})
      })
    },
    press: async (x, wait = 20) => {
      await act(async () => {
        responder().onStartShouldSetResponderCapture!(finger(x, x, ++time))
      })
      if (wait > 0) await settle(wait)
    },
    takes: (from, x) =>
      responder().onMoveShouldSetResponderCapture!(finger(from, x, ++time)),
    drag: async (from, x, wait = 50) => {
      await act(async () => {
        responder().onResponderMove!(finger(from, x, ++time))
      })
      if (wait > 0) await settle(wait)
    },
    lift: async (from, x) => {
      await act(async () => {
        responder().onResponderRelease!(finger(from, x, time))
      })
    },
    taken: async (from, x) => {
      await act(async () => {
        responder().onResponderTerminate!(finger(from, x, time))
      })
    }
  }
}
/** Runs a test's body as on an iPhone, with motion, on the steady clock. */
const onAPhone = (body: () => Promise<void>): Mocha.AsyncFunc =>
  steadily(async () => {
    const web = onPlatform('ios')
    const restore = preferMotion(false)
    try {
      await body()
    } finally {
      restore()
      web()
    }
  })
describe('roster selector', function () {
  it('sizes the thumb as a share of its pill, or from the measured pill where a phone misreads one', function () {
    // Lineup / Defense on a Pixel: the pill measures 214 dp while the
    // row offered it 378 dp, and Yoga drew a `50%` thumb 189 dp wide.
    expect(rosterThumbWidth(214, 2, false)).equals(107)
    expect(rosterThumbWidth(214, 2, true)).equals('50%')
    expect(rosterThumbWidth(300, 3, false)).equals(100)
    // Before the first layout a phone draws no thumb; a share of the pill
    // itself is right from the start, and in each frame its width eases.
    expect(rosterThumbWidth(0, 2, false)).equals(0)
    expect(rosterThumbWidth(0, 2, true)).equals('50%')
    expect(rosterThumbWidth(0, 4, true)).equals('25%')
  })

  it('draws the web thumb over one segment before the pill is measured', async function () {
    host = document.createElement('div')
    document.body.appendChild(host)
    root = createRoot(host)
    await act(async () => {
      root!.render(
        <ThemeProvider>
          <RosterSelector
            fitContent
            labels={['Lineup', 'Defense']}
            value={0}
            onChange={() => {}}
          />
        </ThemeProvider>
      )
    })
    const thumb = host.querySelector<HTMLElement>(
      '[data-testid="Roster selector thumb"]'
    )!
    expect(thumb.style.width).equals('50%')
    expect(thumb.style.position).equals('absolute')
  })

  it('shares its pill equally among its tabs, whichever way it is going', function () {
    const tab = { count: 3, fitContent: true, labelWidth: 56 }
    // The widest label and its padding, and a third of whatever is beyond.
    expect(rosterTabWidth({ ...tab, filled: false })).deep.equals({
      flexGrow: 1,
      flexBasis: 80,
      flexShrink: 0,
      minWidth: 80
    })
    // All of its room may be less than its labels need.
    expect(rosterTabWidth({ ...tab, filled: true })).deep.equals({
      flexGrow: 1,
      flexBasis: 80,
      flexShrink: 1,
      minWidth: 0
    })
    // Not measured yet: its label's own width, or its share of all the room.
    expect(
      rosterTabWidth({ ...tab, labelWidth: 0, filled: false })
    ).deep.equals({ minWidth: 24 })
    for (const share of [
      { ...tab, labelWidth: 0, filled: true },
      { ...tab, fitContent: false, filled: false }
    ])
      expect(rosterTabWidth(share)).deep.equals({ width: `${100 / 3}%` })
  })

  it('names the roster screen’s three and four tabs by their words', async function () {
    host = document.createElement('div')
    document.body.appendChild(host)
    root = createRoot(host)
    for (const [labels, width] of [
      [['Roster', 'Lineup', 'Defense'], `${100 / 3}%`],
      [['Box Score', 'Roster', 'Lineup', 'Defense'], '25%']
    ] as const) {
      const chosen: number[] = []
      await act(async () => {
        root!.render(
          <ThemeProvider>
            <RosterSelector
              fitContent
              labels={[...labels]}
              value={1}
              onChange={index => {
                chosen.push(index)
              }}
            />
          </ThemeProvider>
        )
      })
      const tabs = [...host.querySelectorAll<HTMLElement>('[role="tab"]')]
      expect(tabs.map(tab => tab.getAttribute('aria-label'))).deep.equals(
        labels
      )
      expect(tabs.map(tab => tab.textContent)).deep.equals(labels)
      expect(tabs[1].getAttribute('aria-selected')).equals('true')
      expect(
        host.querySelector<HTMLElement>(
          '[data-testid="Roster selector thumb"]'
        )!.style.width
      ).equals(width)
      await act(async () => {
        tabs.at(-1)!.click()
      })
      expect(chosen).deep.equals([labels.length - 1])
    }
  })

  it('draws no thumb and selects no tab for a value of -1, and a tap or a drag still chooses', async function () {
    host = document.createElement('div')
    document.body.appendChild(host)
    root = createRoot(host)
    const chosen: number[] = []
    const Chooser = (): React.ReactElement => {
      const [value, setValue] = useState(-1)
      return (
        <ThemeProvider>
          <RosterSelector
            fitContent
            labels={['Roster', 'Lineup', 'Defense']}
            value={value}
            onChange={index => {
              chosen.push(index)
              setValue(index)
            }}
          />
        </ThemeProvider>
      )
    }
    await act(async () => {
      root!.render(<Chooser />)
    })
    const thumb = (): HTMLElement | null =>
      host.querySelector<HTMLElement>('[data-testid="Roster selector thumb"]')
    const tabs = (): HTMLElement[] => [
      ...host.querySelectorAll<HTMLElement>('[role="tab"]')
    ]
    const selected = (): Array<string | null> =>
      tabs().map(tab => tab.getAttribute('aria-selected'))
    const colors = (): string[] =>
      tabs().map(tab => getComputedStyle(tab.firstElementChild!).color)
    expect(thumb()?.style.opacity ?? '0').equals('0')
    expect(selected()).deep.equals(['false', 'false', 'false'])
    // Every label in the idle colour: none is drawn as chosen.
    expect(new Set(colors()).size).equals(1)
    await act(async () => {
      tabs()[1].click()
    })
    expect(chosen).deep.equals([1])
    expect(selected()).deep.equals(['false', 'true', 'false'])
    await settle()
    expect(thumb()!.style.opacity).equals('1')
    expect(new Set(colors()).size).equals(2)
    // From none, a drag across the pill chooses where it is let go.
    await act(async () => {
      root!.render(<Chooser key="again" />)
    })
    expect(thumb()?.style.opacity ?? '0').equals('0')
    const wrapper = host.querySelector('[data-testid="Roster selector fit"]')!
      .firstElementChild as HTMLElement
    wrapper.getBoundingClientRect = () => ({
      x: 0,
      y: 0,
      left: 0,
      top: 0,
      width: 300,
      height: 36,
      right: 300,
      bottom: 36,
      toJSON: () => ({})
    })
    for (const [type, x] of [
      ['pointerdown', 20],
      ['pointermove', 160],
      ['pointerup', 260]
    ] as const)
      await act(async () => {
        const event = new window.MouseEvent(type, {
          bubbles: true,
          button: 0,
          clientX: x,
          clientY: 10
        })
        Object.defineProperty(event, 'pointerId', { value: 1 })
        wrapper.dispatchEvent(event)
      })
    expect(chosen).deep.equals([1, 2])
    expect(selected()).deep.equals(['false', 'false', 'true'])
  })

  it(
    'stands its thumb on the choice as it is measured, and slides it to a new one',
    steadily(async () => {
      const restore = preferMotion(false)
      try {
        host = document.createElement('div')
        document.body.appendChild(host)
        root = createRoot(host)
        const draw = async (value: number): Promise<void> => {
          await act(async () => {
            root!.render(
              <ThemeProvider>
                <RosterSelector
                  labels={['L', 'R']}
                  value={value}
                  onChange={() => undefined}
                />
              </ThemeProvider>
            )
          })
        }
        const left = (): number =>
          parseFloat(
            host.querySelector<HTMLElement>(
              '[data-testid="Roster selector thumb"]'
            )!.style.left
          )
        await draw(1)
        await layOutAll()
        await settle(30)
        expect(left(), 'percent of the pill').equals(50)
        await draw(0)
        await settle(50)
        expect(left()).greaterThan(0).and.lessThan(50)
        await settle(300)
        expect(left()).equals(0)
        // The pill's width eases as the choice changes, told anew each frame:
        // the thumb slides on all the way.
        await draw(1)
        let last = 0
        for (let wide = 301; wide < 309; wide++) {
          await layOutAll(40, wide)
          await settle(16)
          expect(left() - last, 'in one frame').lessThan(25)
          expect(left()).at.least(last)
          last = left()
        }
        expect(last).greaterThan(0)
        await settle(300)
        expect(left()).equals(50)
      } finally {
        restore()
      }
    })
  )

  it(
    'draws its thumb on the choice from the first, and keeps it there as other tabs come',
    steadily(async () => {
      const restore = preferMotion(false)
      try {
        host = document.createElement('div')
        document.body.appendChild(host)
        root = createRoot(host)
        const draw = async (labels: string[], value: number): Promise<void> => {
          await act(async () => {
            root!.render(
              <ThemeProvider>
                <RosterSelector
                  fitContent
                  labels={labels}
                  value={value}
                  onChange={() => undefined}
                />
              </ThemeProvider>
            )
          })
        }
        const left = (): number =>
          parseFloat(
            host.querySelector<HTMLElement>(
              '[data-testid="Roster selector thumb"]'
            )!.style.left
          )
        await draw(['Roster', 'Lineup'], 1)
        expect(left(), 'before it is measured').equals(50)
        await layOutAll()
        for (let at = 0; at < 4; at++) {
          await settle(20)
          expect(left(), 'no slide as it is').equals(50)
        }
        // Two tabs come, one of them before the one chosen.
        await draw(['Box Score', 'Roster', 'Lineup', 'Defense'], 2)
        for (let at = 0; at < 4; at++) {
          await settle(20)
          expect(left(), 'on Lineup still').equals(50)
        }
        await draw(['Box Score', 'Roster', 'Lineup', 'Defense'], 3)
        await settle(20)
        expect(left(), 'a choice slides').greaterThan(50).and.lessThan(75)
        // A second one cuts it short, and it goes on from there.
        const midway = left()
        await draw(['Box Score', 'Roster', 'Lineup', 'Defense'], 0)
        expect(left()).closeTo(midway, 1)
        await settle(20)
        expect(left()).greaterThan(0).and.lessThan(midway)
        await settle(300)
        expect(left()).equals(0)
      } finally {
        restore()
      }
    })
  )

  it(
    'fades its thumb out with none chosen and in at the next, easing the labels',
    steadily(async () => {
      const restore = preferMotion(false)
      try {
        host = document.createElement('div')
        document.body.appendChild(host)
        root = createRoot(host)
        const draw = async (value: number): Promise<void> => {
          await act(async () => {
            root!.render(
              <ThemeProvider>
                <RosterSelector
                  fitContent
                  labels={['Roster', 'Lineup']}
                  value={value}
                  onChange={() => undefined}
                />
              </ThemeProvider>
            )
          })
        }
        const thumb = (): number =>
          Number(
            host.querySelector<HTMLElement>(
              '[data-testid="Roster selector thumb"]'
            )!.style.opacity
          )
        const color = (): string =>
          getComputedStyle(
            host.querySelector('[role="tab"]')!.firstElementChild!
          ).color
        await draw(0)
        await settle()
        const chosen = color()
        expect(thumb()).equals(1)
        await draw(-1)
        await settle(50)
        expect(thumb()).greaterThan(0).and.lessThan(1)
        const midway = color()
        await settle(400)
        expect(thumb()).equals(0)
        expect(color()).not.equals(chosen)
        expect([chosen, color()]).not.includes(midway)
        await draw(1)
        await settle(50)
        expect(thumb()).greaterThan(0).and.lessThan(1)
        await settle(400)
        expect(thumb()).equals(1)
      } finally {
        restore()
      }
    })
  )

  it(
    'takes all of its room and gives it back easing, from the width its labels need',
    steadily(async () => {
      const restore = preferMotion(false)
      try {
        host = document.createElement('div')
        document.body.appendChild(host)
        root = createRoot(host)
        const draw = async (filled: boolean): Promise<void> => {
          await act(async () => {
            root!.render(
              <ThemeProvider>
                <RosterSelector
                  fitContent
                  filled={filled}
                  labels={['Roster', 'Lineup', 'Defense']}
                  value={0}
                  onChange={() => undefined}
                />
              </ThemeProvider>
            )
          })
        }
        const fit = (): HTMLElement =>
          host.querySelector('[data-testid="Roster selector fit"]')!
        const grown = (): number => Number(fit().style.flexGrow)
        // The room above and below it, which it takes with the width.
        const padding = (): number => {
          const { paddingTop, paddingBottom } = fit().parentElement!.style
          expect(paddingBottom).equals(paddingTop)
          return parseFloat(paddingTop)
        }
        await draw(false)
        await layOutAll()
        await settle(30)
        expect(grown()).equals(0)
        expect(fit().style.flexBasis).equals('auto')
        expect(padding()).equals(6)
        for (const [filled, end] of [
          [true, 1],
          [false, 0]
        ] as const) {
          await draw(filled)
          await settle(50)
          expect(grown()).greaterThan(0).and.lessThan(1)
          // What it has not taken stands on both sides of it.
          const beside = Number(
            (fit().previousElementSibling as HTMLElement).style.flexGrow
          )
          expect(2 * beside + grown()).closeTo(1, 1e-6)
          expect(padding()).closeTo(6 * (1 - grown()), 1e-3)
          // The tabs share the pill's width and stand as tall as it, from
          // the first draw after the change on: they ease with it.
          for (const tab of host.querySelectorAll<HTMLElement>(
            '[role="tab"]'
          )) {
            expect(tab.style.flexGrow).equals('1')
            expect(tab.style.flexBasis).equals('324px')
            expect(tab.style.width).equals('')
            expect(getComputedStyle(tab).alignSelf).not.equals('center')
          }
          // Three labels laid out 300 wide, and the padding of each.
          expect(fit().style.flexBasis).equals(filled ? '972px' : 'auto')
          await settle(300)
          expect(grown()).equals(end)
          expect(padding()).equals(filled ? 0 : 6)
        }
      } finally {
        restore()
      }
    })
  )

  it(
    'slides its thumb under a finger on a phone, chooses where it lifts, and goes back when the swipe is taken',
    onAPhone(async () => {
      const pill = await phonePill(['Roster', 'Lineup', 'Defense'])
      const { chosen, left, takes, press, drag, lift, taken } = pill

      // Before the pill is measured there is nowhere to slide to.
      await drag(20, 200)
      expect(left()).equals(0)

      // The pill is 300 wide, 10 from the edge of the screen.
      pill.standsAt(10)
      await layOutAll(36, 300)
      await settle()

      // A tap's few points stay the tab's; a swipe is the pill's to keep.
      await press(60)
      expect(takes(60, 65)).equals(false)
      expect(takes(60, 80)).equals(true)
      expect(
        pill.responder().onResponderTerminationRequest!(finger(60, 80, 1))
      ).equals(false)

      // Its middle comes under the finger, and it stays in the pill.
      await drag(60, 135, 200)
      expect(left()).closeTo(75, 0.01)
      await drag(60, 160)
      expect(left()).closeTo(100, 0.01)
      await drag(60, 500)
      expect(left()).closeTo(200, 0.01)
      await drag(60, -40)
      expect(left()).closeTo(0, 0.01)
      expect(chosen).deep.equals([])

      // Let go over the last tab, it chooses it and stands on it.
      await drag(60, 240)
      await lift(60, 240)
      await settle()
      expect(chosen).deep.equals([2])
      expect(left()).closeTo(200, 0.01)

      // A swipe the phone takes away chooses nothing.
      await press(240)
      expect(takes(240, 200)).equals(true)
      await drag(240, 100, 200)
      expect(left()).closeTo(40, 0.01)
      await taken(240, 100)
      await settle()
      expect(chosen).deep.equals([2])
      expect(left()).closeTo(200, 0.01)
    })
  )

  it(
    'slides by where the pill stands as it is touched, not where it was laid out',
    onAPhone(async () => {
      const pill = await phonePill(['Away', 'Home'])
      // Laid out while its screen waits beside the window, and not again as
      // the screen comes back.
      pill.standsAt(814)
      await layOutAll(36, 300)
      await settle()
      pill.standsAt(10)
      await pill.press(60)
      expect(pill.takes(60, 80)).equals(true)
      await pill.drag(60, 235, 200)
      expect(pill.left()).closeTo(150, 0.01)
      await pill.lift(60, 235)
      await settle()
      expect(pill.chosen).deep.equals([1])
      expect(pill.left()).closeTo(150, 0.01)
    })
  )

  it(
    'follows a pill that moves under the finger, easing the thumb and choosing by the new place',
    onAPhone(async () => {
      const pill = await phonePill(['Away', 'Home'])
      const { chosen, left, colors, press, drag, lift } = pill
      const on = labelColor(true)
      const off = labelColor(false)
      pill.standsAt(10)
      await layOutAll(36, 300)
      await settle()

      // It moves between the touch and the first move.
      await press(200)
      pill.standsAt(40)
      await layOutAll(36, 300)
      await settle(20)
      await drag(200, 215, 200)
      expect(left(), 'taken up where the pill is now').closeTo(100, 0.01)
      expect(colors()).deep.equals([off, on])

      // It eases on, a little a frame, under a finger that holds still: the
      // thumb never jumps in it, and stays close to the finger throughout.
      let last = left()
      for (let x = 45; x <= 90; x += 5) {
        pill.standsAt(x)
        await layOutAll(36, 300)
        await settle(16)
        expect(last - left(), `a frame's way at ${x}`).within(0, 6)
        last = left()
        expect(last - (215 - x - 75), `off the finger at ${x}`).within(0, 25)
      }
      await settle(200)
      expect(left(), 'under the finger').closeTo(50, 0.01)
      expect(colors(), 'by the thumb').deep.equals([on, off])
      expect(chosen).deep.equals([])

      // It moves far at once, and the finger with it: still no jump.
      pill.standsAt(10)
      await layOutAll(36, 300)
      await settle(20)
      await drag(200, 216, 0)
      expect(left(), 'on its way').within(50, 105)
      await settle(200)
      expect(left(), 'under the finger again').closeTo(131, 0.01)
      pill.standsAt(90)
      await layOutAll(36, 300)
      await settle(20)
      await lift(200, 216)
      await settle()
      // Over Away where the pill stands now, and over Home where it stood.
      expect(chosen).deep.equals([0])
      expect(left()).closeTo(0, 0.01)
      expect(colors()).deep.equals([on, off])
    })
  )

  it(
    'keeps the thumb under a still finger as the pill widens',
    onAPhone(async () => {
      const pill = await phonePill(['Away', 'Home'])
      pill.standsAt(10)
      await layOutAll(36, 200)
      await settle()
      await pill.press(60)
      await pill.drag(60, 150, 200)
      expect(pill.left()).closeTo(90, 0.01)
      await layOutAll(36, 300)
      await settle(200)
      expect(pill.left()).closeTo(65, 0.01)
      // Past the middle of the narrow pill, and not of the wide one.
      await pill.lift(60, 150)
      await settle()
      expect(pill.chosen).deep.equals([0])
    })
  )

  it(
    'goes by no place read for another finger, or before its own is known',
    onAPhone(async () => {
      const pill = await phonePill(['Away', 'Home'])
      const { chosen, left, press, drag, lift } = pill
      pill.standsAt(10)
      await layOutAll(36, 300)
      await settle()

      // The finger slides before the pill has answered: it waits, and the
      // thumb comes to the finger with the answer, without another move.
      await press(60, 0)
      await drag(60, 210, 0)
      expect(left(), 'not known yet').equals(0)
      await settle(40)
      expect(left(), 'on its way to the finger').within(1, 124)
      await settle(200)
      expect(left(), 'under the finger').closeTo(125, 0.01)

      // Let go with a read still to answer: it chooses by the last answer,
      // and the late one moves nothing.
      pill.standsAt(814)
      await layOutAll(36, 300)
      await lift(60, 210)
      await settle()
      expect(chosen).deep.equals([1])
      expect(left()).closeTo(150, 0.01)

      // Laid out beside the window with no finger down, it is not asked where
      // it stands, and the next finger does not go by the last one's place.
      await layOutAll(36, 300)
      await settle(20)
      await press(250, 0)
      await drag(250, 60, 0)
      expect(left(), 'not known yet').closeTo(150, 0.01)
      // Gone before the answer, it chooses nothing.
      await lift(250, 60)
      await settle()
      expect(chosen).deep.equals([1])
      expect(left()).closeTo(150, 0.01)

      // A read of one finger's answers after the next is down.
      await press(250, 0)
      pill.standsAt(10)
      await press(250, 0)
      await drag(250, 60, 0)
      await settle(200)
      expect(left()).closeTo(0, 0.01)
      await lift(250, 60)
      await settle()
      expect(chosen).deep.equals([1, 0])
    })
  )

  it(
    'eases its thumb to the finger that takes it up, and to its tab as it is let go',
    onAPhone(async () => {
      const pill = await phonePill(['Away', 'Home'])
      const { chosen, left, press, drag, lift, taken } = pill
      pill.standsAt(10)
      await layOutAll(36, 300)
      await settle()

      // Begun on the tab that is not chosen: the thumb comes across to it.
      await press(250)
      await drag(250, 240)
      expect(left(), 'on its way to the finger').within(1, 149)
      // The finger goes on meanwhile, and the thumb still comes to it.
      await drag(250, 200)
      expect(left(), 'not at the finger yet').within(1, 114)
      await settle(150)
      expect(left(), 'under the finger').closeTo(115, 0.01)
      await drag(250, 190)
      expect(left(), 'with the finger').closeTo(105, 0.01)
      await lift(250, 190)
      await settle(50)
      expect(left(), 'on its way to its tab').within(106, 149)
      await settle()
      expect(chosen).deep.equals([1])
      expect(left()).closeTo(150, 0.01)

      // Begun on the chosen tab near its inner edge, off the thumb's middle.
      await press(165)
      await drag(165, 155)
      expect(left(), 'on its way to the finger').within(71, 149)
      await settle(150)
      expect(left(), 'under the finger').closeTo(70, 0.01)
      await taken(165, 155)
      await settle(50)
      expect(left(), 'on its way back').within(71, 149)
      await settle()
      expect(chosen).deep.equals([1])
      expect(left()).closeTo(150, 0.01)
    })
  )

  it(
    'colours its labels by where the thumb is under a finger, not by the choice',
    onAPhone(async () => {
      const pill = await phonePill(['Away', 'Home'])
      const { chosen, left, colors, press, drag, lift, taken } = pill
      const on = labelColor(true)
      const off = labelColor(false)
      pill.standsAt(10)
      await layOutAll(36, 300)
      await settle()
      expect(colors(), 'at rest').deep.equals([on, off])

      // Held over the other tab, which is not chosen yet.
      await press(60)
      await drag(60, 235, 200)
      expect(left()).closeTo(150, 0.01)
      expect(chosen).deep.equals([])
      expect(colors(), 'held over Home').deep.equals([off, on])
      // Held most of the way to either, both are in their full colours.
      await drag(60, 190)
      expect(left()).closeTo(105, 0.01)
      expect(colors(), 'held 0.7 of the way').deep.equals([off, on])
      await drag(60, 130)
      expect(left()).closeTo(45, 0.01)
      expect(colors(), 'held 0.3 of the way').deep.equals([on, off])
      // Half way, the thumb's edges cross both, and each is as far changed.
      await drag(60, 160)
      expect(left()).closeTo(75, 0.01)
      const [away, home] = colors()
      expect(away, 'half way').equals(home)
      expect([on, off]).not.includes(away)

      await taken(60, 160)
      await settle()
      expect(chosen).deep.equals([])
      expect(colors(), 'taken away').deep.equals([on, off])

      await press(60)
      await drag(60, 235, 200)
      await lift(60, 235)
      await settle()
      expect(chosen).deep.equals([1])
      expect(colors(), 'let go over Home').deep.equals([off, on])
    })
  )

  it(
    'colours its labels by the thumb for a tap, a choice from none, other tabs and a mouse',
    steadily(async () => {
      const restore = preferMotion(false)
      try {
        host = document.createElement('div')
        document.body.appendChild(host)
        root = createRoot(host)
        const chosen: number[] = []
        const draw = async (labels: string[], value: number): Promise<void> => {
          await act(async () => {
            root!.render(
              <ThemeProvider>
                <RosterSelector
                  labels={labels}
                  value={value}
                  onChange={index => {
                    chosen.push(index)
                  }}
                />
              </ThemeProvider>
            )
          })
        }
        const on = labelColor(true)
        const off = labelColor(false)
        const two = ['Roster', 'Lineup']
        const four = ['Box Score', 'Roster', 'Lineup', 'Defense']
        await draw(two, -1)
        expect(labelColors(), 'none chosen').deep.equals([off, off])
        await layOutAll(48, 300)
        await draw(two, 1)
        await settle()
        expect(labelColors(), 'chosen from none').deep.equals([off, on])
        // As a tap's slide goes by, they change only as its edge crosses them.
        await draw(two, 0)
        const thumb = host.querySelector<HTMLElement>(
          '[data-testid="Roster selector thumb"]'
        )!
        let partWay = 0
        for (let at = 0; at < 20; at++) {
          await settle(8)
          const place = parseFloat(thumb.style.left) / 50
          if (place > 0 && place < 1) partWay++
          if (place >= 0.65 || place <= 0.35)
            expect(labelColors(), `at ${place}`).deep.equals(
              place > 0.5 ? [off, on] : [on, off]
            )
          else
            for (const color of labelColors())
              expect([on, off], `at ${place}`).not.includes(color)
        }
        expect(partWay).greaterThan(2)
        await settle()
        expect(labelColors(), 'chosen by a tap').deep.equals([on, off])

        // Two tabs come, one of them before the one chosen.
        await draw(four, 1)
        await settle()
        expect(labelColors(), 'other tabs').deep.equals([off, on, off, off])

        const wrapper = host.firstElementChild as HTMLElement
        wrapper.getBoundingClientRect = () => ({
          x: 0,
          y: 0,
          left: 0,
          top: 0,
          width: 300,
          height: 48,
          right: 300,
          bottom: 48,
          toJSON: () => ({})
        })
        const mouse = async (type: string, x: number): Promise<void> => {
          await act(async () => {
            const event = new window.MouseEvent(type, {
              bubbles: true,
              button: 0,
              clientX: x,
              clientY: 10
            })
            Object.defineProperty(event, 'pointerId', { value: 1 })
            wrapper.dispatchEvent(event)
          })
          await settle(50)
        }
        await mouse('pointerdown', 110)
        await mouse('pointermove', 262.5)
        expect(chosen).deep.equals([])
        expect(labelColors(), 'held by a mouse').deep.equals([
          off,
          off,
          off,
          on
        ])
        await mouse('pointercancel', 262.5)
        await settle()
        expect(chosen).deep.equals([])
        expect(labelColors(), 'put back').deep.equals([off, on, off, off])
      } finally {
        restore()
      }
    })
  )

  it(
    'fades the thumb in where a tab is chosen from none, and out when none is',
    steadily(async () => {
      host = document.createElement('div')
      document.body.appendChild(host)
      root = createRoot(host)
      const show = async (value: number): Promise<void> => {
        await act(async () => {
          root!.render(
            <ThemeProvider>
              <RosterSelector
                labels={['Roster', 'Lineup', 'Defense']}
                value={value}
                onChange={() => {}}
              />
            </ThemeProvider>
          )
        })
      }
      const thumb = (): HTMLElement | null =>
        host.querySelector<HTMLElement>('[data-testid="Roster selector thumb"]')
      const settle = async (): Promise<void> => {
        await act(async () => {
          await new Promise(resolve => setTimeout(resolve, 400))
        })
      }
      await show(-1)
      await show(2)
      expect(Number(thumb()!.style.opacity)).lessThan(1)
      await settle()
      expect(Number(thumb()!.style.opacity)).equals(1)
      await show(-1)
      expect(Number(thumb()!.style.opacity)).greaterThan(0)
      await settle()
      expect(Number(thumb()!.style.opacity)).equals(0)
    })
  )

  it('uses themed halves and supports tap, immediate swipe, child capture loss and cancellation', async function () {
    host = document.createElement('div')
    document.body.appendChild(host)
    root = createRoot(host)
    await act(async () => {
      root!.render(<Harness />)
    })
    const wrapper = host.firstElementChild as HTMLElement
    wrapper.getBoundingClientRect = () => ({
      x: 10,
      y: 10,
      left: 10,
      top: 10,
      width: 320,
      height: 48,
      right: 330,
      bottom: 58,
      toJSON: () => ({})
    })
    const send = async (
      type: string,
      x: number,
      target: HTMLElement = wrapper
    ): Promise<void> => {
      await act(async () => {
        const e = new window.MouseEvent(type, {
          bubbles: true,
          button: 0,
          clientX: x,
          clientY: 20
        })
        Object.defineProperty(e, 'pointerId', { value: 1 })
        target.dispatchEvent(e)
      })
    }
    const tab = (name: string): HTMLElement =>
      host.querySelector(`[aria-label="${name}"]`)!
    for (const theme of [tsBallpark, tsDark]) {
      await act(async () => {
        changeTheme(theme)
      })
      expect(tab('Away').style.width).equals('50%')
      expect(tab('Home').style.width).equals('50%')
      expect(
        (wrapper.firstElementChild as HTMLElement).style.backgroundColor
      ).equals(
        theme.scoringSelectorIdle === '#D9DDD6'
          ? 'rgb(217, 221, 214)'
          : 'rgb(87, 93, 84)'
      )
      await act(async () => {
        tab('Home').click()
      })
      expect(tab('Home').getAttribute('aria-selected')).equals('true')
      await act(async () => {
        tab('Away').click()
      })
      await send('pointerdown', 60, tab('Away'))
      await send('pointermove', 240)
      await send('lostpointercapture', 240, tab('Away'))
      await send('pointerup', 240)
      expect(tab('Home').getAttribute('aria-selected')).equals('true')
      // A compatibility click cannot undo the swipe by activating its starting tab.
      await act(async () => {
        tab('Away').click()
      })
      expect(tab('Home').getAttribute('aria-selected')).equals('true')
      await send('pointerdown', 240)
      await send('pointermove', 40)
      await send('pointercancel', 40)
      await send('pointerup', 40)
      expect(tab('Home').getAttribute('aria-selected')).equals('true')
      await send('pointerdown', 240)
      await send('pointermove', 40)
      await send('lostpointercapture', 40)
      await send('pointerup', 40)
      expect(tab('Home').getAttribute('aria-selected')).equals('true')
    }
  })

  it('shows captions in their own row above the pill and names tabs apart from their text', async function () {
    host = document.createElement('div')
    document.body.appendChild(host)
    root = createRoot(host)
    const changes: number[] = []
    await act(async () => {
      root!.render(
        <ThemeProvider>
          <RosterSelector
            labels={['Owls', 'Hawks']}
            captions={['Away', 'Home']}
            accessibilityLabels={['Away Team', 'Home Team']}
            value={0}
            onChange={value => changes.push(value)}
          />
        </ThemeProvider>
      )
    })
    const captions = host.querySelector(
      '[data-testid="Roster selector captions"]'
    )!
    expect(captions.textContent).equals('AwayHome')
    const cells = Array.from(captions.children) as HTMLElement[]
    expect(cells.map(cell => cell.style.width)).deep.equals(['50%', '50%'])
    // The caption row comes before the pill, outside it.
    const away = host.querySelector('[aria-label="Away Team"]')!
    expect(
      captions.compareDocumentPosition(away) & Node.DOCUMENT_POSITION_FOLLOWING
    ).not.equals(0)
    expect(captions.contains(away)).equals(false)
    expect(away.textContent).equals('Owls')
    expect(host.querySelector('[aria-label="Home Team"]')!.textContent).equals(
      'Hawks'
    )
    expect(host.querySelector('[aria-label="Owls"]')).equals(null)
    await act(async () => {
      host.querySelector<HTMLElement>('[aria-label="Home Team"]')!.click()
    })
    expect(changes).deep.equals([1])
  })

  it(
    'moves the pill as its captions come and go',
    steadily(async function () {
      const restore = preferMotion(false)
      host = document.createElement('div')
      document.body.appendChild(host)
      root = createRoot(host)
      // The captions stand 21 px over the pill in the page's layout.
      let captionsTall = true
      const proto = window.HTMLElement.prototype
      Object.defineProperty(proto, 'getBoundingClientRect', {
        configurable: true,
        value(this: HTMLElement) {
          const marker = this.style.width === '1px'
          const y = marker || !captionsTall ? 0 : 21
          return { x: 0, y, width: 200, height: 40 }
        }
      })
      function LaidOut({ captioned }: { captioned: boolean }): null {
        useLayoutEffect(() => {
          captionsTall = captioned
        }, [captioned])
        return null
      }
      const draw = async (captioned: boolean): Promise<void> => {
        await act(async () => {
          root!.render(
            <ThemeProvider>
              <LaidOut captioned={captioned} />
              <SettledList>
                <RosterSelector
                  labels={['Owls', 'Hawks']}
                  captions={['Away', 'Home']}
                  captioned={captioned}
                  value={0}
                  onChange={() => {}}
                />
              </SettledList>
            </ThemeProvider>
          )
        })
      }
      try {
        await draw(true)
        await settle(30)
        let moving: HTMLElement | null =
          host.querySelector<HTMLElement>('[role="tab"]')
        while (moving?.style.transform === '') moving = moving.parentElement
        const pill = moving!
        const risen = (): number =>
          Number(/translateY\((-?[\d.]+)px\)/.exec(pill.style.transform)?.[1]) +
          (pill.style.top === '' ? 0 : Number.parseFloat(pill.style.top))
        for (const [captioned, from] of [
          [false, 21],
          [true, -21]
        ] as const) {
          await draw(captioned)
          expect(risen(), 'from where it stood').closeTo(from, 6)
          await settle(400)
          expect(risen()).equals(0)
          expect(pill.style.opacity).equals('1')
        }
        expect(
          host.querySelector('[data-testid="Roster selector captions"]')!
            .textContent
        ).equals('AwayHome')
      } finally {
        Reflect.deleteProperty(proto, 'getBoundingClientRect')
        restore()
      }
    })
  )

  for (const name of ['Owls', ''])
    it(`keeps two tabs with the same label ${JSON.stringify(name)} apart`, async function () {
      host = document.createElement('div')
      document.body.appendChild(host)
      root = createRoot(host)
      const warnings: unknown[] = []
      const error = console.error
      console.error = (...args: unknown[]) => {
        warnings.push(args)
      }
      const changes: number[] = []
      try {
        await act(async () => {
          root!.render(
            <ThemeProvider>
              <RosterSelector
                labels={[name, name]}
                captions={['Away', 'Home']}
                accessibilityLabels={['Away Team', 'Home Team']}
                value={0}
                onChange={value => changes.push(value)}
              />
            </ThemeProvider>
          )
        })
        const tabs = host.querySelectorAll('[role="tab"]')
        expect(tabs).length(2)
        await act(async () => {
          host.querySelector<HTMLElement>('[aria-label="Home Team"]')!.click()
        })
        await act(async () => {
          host.querySelector<HTMLElement>('[aria-label="Away Team"]')!.click()
        })
        expect(changes).deep.equals([1, 0])
        expect(
          warnings.filter(args => String(args).includes('same key'))
        ).deep.equals([])
      } finally {
        console.error = error
      }
    })
})
