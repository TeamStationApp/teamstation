/* eslint-disable @typescript-eslint/unbound-method -- Retain accessibility functions for restoration. */
import { expect } from 'chai'
import { afterEach, describe, it } from 'mocha'
import React from 'react'
import { flushSync } from 'react-dom'
import { createRoot, type Root } from 'react-dom/client'
import { AccessibilityInfo, Animated, Platform } from 'react-native'

import {
  expectWay,
  framesOf,
  letsTapsBy,
  pass,
  strengthOf,
  untilGone
} from '../../test/easedIn'
import { stubFieldInsets } from '../../test/fieldInsetsStub'
import { preferMotion } from '../../test/gameFormDom'
import { type HeldClock, holdClock } from '../../test/heldClock'
import { act } from '../../test/settledAct'
import { steadily } from '../../test/steadyClock'
import { windowSize } from '../../test/tessTestKit'
import { PillButton } from '../components/PillTabs'
import {
  SceneCoveredProvider,
  SceneShownProvider
} from '../components/sceneShown'
import {
  BaseballScreen,
  type BaseballScreenProps
} from '../field/BaseballScreen'
import { topLift } from '../field/fieldSafeArea'
import { changeTheme, ThemeProvider } from '../theme/ThemeContext'
import { tsBallpark } from '../theme/tsBallpark'
import { tsDark } from '../theme/tsDark'
import { WalkUpControl } from '../walkup/WalkUpControl'
import { OutcomeControls } from './OutcomeControls'
import { CORRECTION_WINDOW_MS } from './scoringTypes'

let root: Root | undefined
/** What is named so: the one that can be reached, or else one going away. */
const node = (label: string): HTMLElement | null =>
  document.querySelector(
    `[aria-label="${label}"]:not([aria-hidden="true"] *)`
  ) ?? document.querySelector(`[aria-label="${label}"]`)
const style = (element: Element): CSSStyleDeclaration =>
  window.getComputedStyle(element)
afterEach(async () => {
  await act(async () => {
    root?.unmount()
    changeTheme(tsBallpark)
  })
  root = undefined
})
describe('scoring UI updates', () => {
  it('shares camera-view pill styling and routes both Done buttons through one guarded action', async () => {
    const host = document.createElement('div')
    document.body.appendChild(host)
    root = createRoot(host)
    let finishes = 0
    let pitches = 0
    const props: BaseballScreenProps = {
      field: {
        players: [],
        selected: '',
        onSelect: () => undefined,
        view: 'home',
        zoom: 1
      },
      onMenu: () => undefined,
      onUndo: () => undefined,
      onPitch: () => {
        pitches++
      },
      canPitch: true,
      summary: 'Game',
      historyLabel: 'Ball'
    }
    const render = async (
      changes: Partial<BaseballScreenProps>
    ): Promise<void> => {
      await act(async () => {
        root!.render(
          <ThemeProvider>
            <PillButton label="Home Plate Camera" role="tab" selected />
            <BaseballScreen
              {...props}
              {...changes}
              ballInPlayControl={
                <OutcomeControls
                  disabled={false}
                  onActive={() => undefined}
                  onChoose={() => undefined}
                />
              }
            />
          </ThemeProvider>
        )
      })
    }
    await render({})
    expect(node('Bottom Finish at-bat')).equals(null)
    for (const theme of [tsBallpark, tsDark]) {
      await act(async () => {
        changeTheme(theme)
      })
      await render({
        instruction: 'Choose receiver',
        onFinish: () => {
          finishes++
        },
        canFinish: true
      })
      // The strip's pill takes a new theme's colours in the frame after.
      await act(async () => {
        await new Promise(resolve => setTimeout(resolve, 50))
      })
      const bottom = node('Bottom Finish at-bat')!
      const schedule = node('Home Plate Camera')!
      // A pill's colour is an animated style, drawn a frame after its theme.
      const fill = (pill: HTMLElement): string =>
        style(pill.firstElementChild!).backgroundColor
      for (let at = 0; at < 1000 && fill(bottom) !== fill(schedule); at += 20)
        await act(async () => {
          await new Promise(resolve => setTimeout(resolve, 20))
        })
      for (const property of [
        'borderRadius',
        'boxShadow',
        'minHeight',
        'backgroundColor'
      ] as const)
        expect(style(bottom.firstElementChild!)[property], property).equals(
          style(schedule.firstElementChild!)[property]
        )
      for (const side of ['paddingLeft', 'paddingRight'] as const)
        expect(style(bottom.firstElementChild!)[side]).equals(
          style(schedule.firstElementChild!)[side]
        )
      expect(style(bottom.querySelector('[dir="auto"]')!).color).equals(
        style(schedule.querySelector('[dir="auto"]')!).color
      )
      expect(style(bottom).minHeight).equals('48px')
      expect(style(bottom.firstElementChild!).minHeight).equals('36px')
      await act(async () => {
        bottom.click()
        node('Finish at-bat')!.click()
      })
      expect(finishes).equals(theme === tsBallpark ? 2 : 4)
      for (const [label, color, text] of [
        ['Ball', 'rgb(15, 92, 59)', 'rgb(255, 255, 255)'],
        ['Called Strike', 'rgb(146, 64, 14)', 'rgb(255, 255, 255)'],
        ['Swing and Miss', 'rgb(130, 30, 20)', 'rgb(255, 255, 255)'],
        ['Foul Ball', 'rgb(127, 100, 69)', 'rgb(23, 23, 23)']
      ]) {
        const button = node(label)!
        expect(style(button).backgroundColor).equals(color)
        const face = button.querySelector<HTMLElement>(
          '[data-testid="scoring-control-label"]'
        )!
        expect(style(face).color).equals(text)
        // The label spans the button rather than hugging its widest line,
        // so Android's rounded-down width cannot wrap a line a third time.
        expect(style(face).alignSelf, label).equals('stretch')
        expect(style(face.parentElement!).alignSelf, label).equals('stretch')
      }
      expect(node('Foul Ball')!.textContent).equals('FOUL\nBALL')
      for (const label of ['Swing', 'Bunt']) {
        const button = node(`${label} in Play`)!
        expect(button.querySelector('svg')).not.equals(null)
        expect(button.textContent).contains(label.toUpperCase())
        expect(button.textContent).contains('IN PLAY')
        expect(style(button).height).equals('56px')
      }
    }
    await render({
      remainingMs: CORRECTION_WINDOW_MS,
      canFinish: false,
      canPitch: false,
      onFinish: () => {
        finishes++
      }
    })
    await act(async () => {
      node('Bottom Finish at-bat')!.click()
      node('Finish at-bat')!.click()
      node('Ball')!.click()
    })
    expect(finishes).equals(4)
    expect(pitches).equals(0)
    await render({
      onFinish: () => {
        finishes++
      }
    })
    await untilGone('Bottom Finish at-bat')
    await render({ instruction: 'Trajectory' })
    expect(node('Bottom Finish at-bat')).equals(null)
  })

  it('lifts the header and the field into a phone browser’s top inset, and leaves the deck where it was', async () => {
    const restore = stubFieldInsets(() => ({
      top: 59,
      bottom: 34,
      left: 0,
      right: 0
    }))
    try {
      const host = document.createElement('div')
      document.body.appendChild(host)
      root = createRoot(host)
      let finishes = 0
      await act(async () => {
        root!.render(
          <ThemeProvider>
            <BaseballScreen
              field={{
                players: [],
                selected: '',
                onSelect: () => undefined,
                view: 'home',
                zoom: 1
              }}
              onMenu={() => undefined}
              onUndo={() => undefined}
              onPitch={() => undefined}
              canPitch
              summary="Game"
              instruction="Tap a fielder"
              canFinish
              onFinish={() => {
                finishes++
              }}
            />
          </ThemeProvider>
        )
      })
      const lifted = [...host.querySelectorAll<HTMLElement>('div')]
        .map(div => div.style.transform)
        .filter(
          transform =>
            transform.startsWith('translateY(') &&
            transform !== 'translateY(0px)'
        )
      expect(lifted).deep.equals([`translateY(-${topLift(59, 'web')}px)`])
      // The deck's bottom padding, and so the deck and Done, are unmoved.
      const menu = node('Open scoring menu')
      const overlay = menu?.parentElement?.parentElement?.parentElement
      const deck = overlay?.lastElementChild
      expect(deck?.contains(node('Ball'))).equals(true)
      await act(async () => {
        node('Bottom Finish at-bat')!.click()
      })
      expect(finishes).equals(1)
    } finally {
      restore()
    }
  })
})

describe('the scoring buttons on the phones, between their states', () => {
  const undo: Array<() => void> = []
  let pitched: string[] = []
  let finishes = 0
  afterEach(() => {
    while (undo.length > 0) undo.pop()!()
  })
  /** On iOS, with motion on. */
  function begin(): void {
    pitched = []
    finishes = 0
    const os = Object.getOwnPropertyDescriptor(Platform, 'OS')!
    Object.defineProperty(Platform, 'OS', { configurable: true, value: 'ios' })
    undo.push(preferMotion(false), () => {
      Object.defineProperty(Platform, 'OS', os)
    })
    const host = document.createElement('div')
    document.body.appendChild(host)
    root = createRoot(host)
    undo.push(() => {
      host.remove()
    })
  }
  async function draw(changes: Partial<BaseballScreenProps>): Promise<void> {
    await act(async () => {
      root!.render(
        <ThemeProvider>
          <BaseballScreen
            field={{
              players: [],
              selected: '',
              onSelect: () => undefined,
              view: 'home',
              zoom: 1
            }}
            onMenu={() => undefined}
            onUndo={() => undefined}
            onPitch={kind => pitched.push(kind)}
            onFinish={() => {
              finishes++
            }}
            canPitch
            summary="Game"
            {...changes}
          />
        </ThemeProvider>
      )
    })
  }
  const press = async (element: HTMLElement): Promise<void> => {
    await act(async () => {
      element.click()
    })
  }
  const row = (): HTMLElement =>
    document.querySelector<HTMLElement>('[data-testid="walk-up-row"]')!
  /** What holds each thing's place in the row over the buttons. */
  const places = (): string[] =>
    [...row().children].map(box => {
      const { width, height, marginRight, flexGrow } = style(box)
      return [width, height, marginRight, flexGrow].join(' ')
    })
  const PITCHES: Array<[label: string, kind: string]> = [
    ['Ball', 'ball'],
    ['Called Strike', 'called'],
    ['Swing and Miss', 'swing'],
    ['Foul Ball', 'foul'],
    ['Swing in Play', 'play']
  ]

  it(
    'ease between dim and lit, each disabled at once and drawn with one opacity',
    steadily(async () => {
      begin()
      await draw({})
      /** Every button's strength, in each frame until all are at rest. */
      const watch = async (from: number, to: number): Promise<void> => {
        const seen = PITCHES.map((): number[] => [])
        await framesOf(() => {
          PITCHES.forEach(([label], index) =>
            seen[index].push(strengthOf(node(label)!))
          )
          return 0
        })
        for (const values of seen) expectWay(values, from, to)
      }
      for (const [label] of PITCHES)
        expect(strengthOf(node(label)!), label).equals(1)
      await draw({ canPitch: false })
      for (const [label] of PITCHES) {
        expect(node(label)!.getAttribute('aria-disabled')).equals('true')
        expect(strengthOf(node(label)!), label).greaterThan(0.9)
        await press(node(label)!)
      }
      expect(pitched).deep.equals([])
      await watch(1, 0.5)

      await draw({})
      for (const [label] of PITCHES) {
        expect(strengthOf(node(label)!), label).lessThan(0.6)
        await press(node(label)!)
      }
      expect(pitched).deep.equals(PITCHES.map(([, kind]) => kind))
      await watch(0.5, 1)

      // Only the kinds left out go dark.
      await draw({ enabledPitchKinds: ['ball'] })
      await pass(400)
      expect(strengthOf(node('Ball')!)).equals(1)
      expect(strengthOf(node('Foul Ball')!)).equals(0.5)
    })
  )

  it(
    'bring Done in and out over them with nothing moving, and ease it between dark and lit',
    steadily(async () => {
      begin()
      const done = 'Bottom Finish at-bat'
      await draw({})
      expect(node(done)).equals(null)
      const kept = places()
      const shown = { instruction: 'Choose receiver', canFinish: true }
      await draw(shown)
      expect(strengthOf(node(done)!)).lessThan(0.1)
      expect(places()).deep.equals(kept)
      expectWay(await framesOf(() => strengthOf(node(done)!)), 0, 1)

      const pill = node(done)!
      await draw({ ...shown, canFinish: false })
      expect(pill.getAttribute('aria-disabled')).equals('true')
      await press(pill)
      expect(finishes).equals(0)
      expectWay(await framesOf(() => strengthOf(pill)), 1, 0.5)
      await draw(shown)
      await press(pill)
      expect(finishes, 'in the first frame').equals(1)
      expectWay(await framesOf(() => strengthOf(pill)), 0.5, 1)
      expect(node(done), 'the same pill').equals(pill)

      // Both go off together: it leaves lit, by its box's fade alone.
      await draw({})
      expect(node(done)).equals(pill)
      // The one view the box fades it out with.
      const layer = document.querySelector(
        '[data-testid="scoring-done-box"]'
      )!.firstElementChild!
      const own = (): number => strengthOf(pill, layer)
      expect(own()).equals(1)
      expect(letsTapsBy(pill)).equals(true)
      await press(pill)
      expect(finishes).equals(1)
      expect(places()).deep.equals(kept)
      expectWay(
        await framesOf(() => {
          if (!pill.isConnected) return 0
          expect(own(), 'lit').equals(1)
          return strengthOf(pill)
        }),
        1,
        0
      )
      expect(node(done)).equals(null)
    })
  )

  it(
    'bring the walk-up song button in, and out as it was, beside a Done that stays',
    steadily(async () => {
      begin()
      let songs = 0
      const song = (batterName: string): React.ReactElement => (
        <WalkUpControl
          batterName={batterName}
          playing={false}
          dimmed={false}
          onPress={() => {
            songs++
          }}
        />
      )
      const note = (): HTMLElement | null =>
        document.querySelector('[data-testid="walk-up-note"]')
      const shown = { instruction: 'Choose receiver', canFinish: true }
      await draw(shown)
      const pill = node('Bottom Finish at-bat')!
      const kept = places()
      await draw({ ...shown, walkUpControl: song('Mookie B') })
      expect(strengthOf(note()!)).lessThan(0.1)
      expect(places()).deep.equals(kept)
      expectWay(await framesOf(() => strengthOf(note()!)), 0, 1)
      await press(note()!)
      expect(songs).equals(1)

      await draw(shown)
      const leaving = note()!
      expect(leaving.getAttribute('aria-label')).includes('Mookie B')
      expect(style(leaving.parentElement!).pointerEvents).equals('none')
      expect(style(leaving).pointerEvents).equals('none')
      expect(places()).deep.equals(kept)
      expectWay(
        await framesOf(() => (leaving.isConnected ? strengthOf(leaving) : 0)),
        1,
        0
      )
      expect(note()).equals(null)
      expect(node('Bottom Finish at-bat')).equals(pill)
      expect(strengthOf(pill)).equals(1)
    })
  )
})

describe('the Undo strip, between its states', () => {
  const query = AccessibilityInfo.isReduceMotionEnabled
  const subscribe = AccessibilityInfo.addEventListener
  let clock: HeldClock | undefined
  let undos = 0
  /** How often a view has begun to follow Reduce Motion. */
  let followed = 0
  let restoreWindow: (() => Promise<void>) | undefined

  /** Undo names the play told in these lines, or nothing at all. */
  const told = (
    primary?: string,
    secondary?: string
  ): Partial<BaseballScreenProps> =>
    primary == null
      ? {}
      : { historyLabel: primary, historyDetail: { primary, secondary } }

  /** Reduce Motion as asked, on a clock that only `frame` moves. */
  function begin(reduced: boolean): void {
    undos = 0
    followed = 0
    clock ??= holdClock(Animated)
    AccessibilityInfo.isReduceMotionEnabled = async () => reduced
    AccessibilityInfo.addEventListener = () => {
      followed++
      return { remove: () => undefined }
    }
    const host = document.createElement('div')
    document.body.appendChild(host)
    root = createRoot(host)
  }

  afterEach(async () => {
    clock?.release()
    clock = undefined
    await restoreWindow?.()
    restoreWindow = undefined
    AccessibilityInfo.isReduceMotionEnabled = query
    AccessibilityInfo.addEventListener = subscribe
  })

  /** Draws the strip, and looks at its first frame before another is drawn. */
  async function draw(
    changes: Partial<BaseballScreenProps>,
    firstFrame: () => void = () => undefined,
    scene: 'top' | 'outgoing' | 'covered' = 'top'
  ): Promise<void> {
    await act(async () => {
      flushSync(() => {
        root!.render(
          <SceneShownProvider value={scene === 'top'}>
            <SceneCoveredProvider value={scene === 'covered'}>
              <ThemeProvider>
                <BaseballScreen
                  field={{
                    players: [],
                    selected: '',
                    onSelect: () => undefined,
                    view: 'home',
                    zoom: 1
                  }}
                  onMenu={() => undefined}
                  onUndo={() => {
                    undos++
                  }}
                  onPitch={() => undefined}
                  canPitch
                  summary="Game"
                  {...changes}
                />
              </ThemeProvider>
            </SceneCoveredProvider>
          </SceneShownProvider>
        )
      })
      firstFrame()
    })
  }

  const strip = (): HTMLElement =>
    document.querySelector<HTMLElement>(
      '[aria-label="Nothing to undo"], [aria-label^="Undo "]'
    )!
  /** How strongly a view is drawn, the views around it included, up to `within`. */
  function strengthOf(of: HTMLElement, within?: HTMLElement): number {
    let product = 1
    for (
      let view: HTMLElement | null = of;
      view != null && view !== within;
      view = view.parentElement
    ) {
      const { opacity: own, visibility } = style(view)
      product *= visibility === 'hidden' ? 0 : own === '' ? 1 : Number(own)
    }
    return product
  }
  const opacity = (): number => strengthOf(strip())
  /** Draws the next frame, 16 ms on, so that no fade is over before its first one. */
  async function frame(ms?: number): Promise<number> {
    await clock!.frame(ms)
    return opacity()
  }
  /** The opacity of every frame until well past the longest fade. */
  async function framesToRest(): Promise<number[]> {
    const seen: number[] = []
    for (let n = 0; n < 20; n++) seen.push(await frame())
    return seen
  }
  const between = (value: number): boolean => value > 0.501 && value < 0.999

  const PRIMARY = 'scoring-control-label'
  const SECONDARY = 'scoring-undo-description'
  const named = (testID: string): HTMLElement[] => [
    ...strip().querySelectorAll<HTMLElement>(`[data-testid="${testID}"]`)
  ]
  /** The one element a line's test id names. */
  function line(testID: string): HTMLElement {
    const elements = named(testID)
    expect(elements.length, testID).equals(1)
    return elements[0]
  }
  /** Every element that draws these words in the strip. */
  const drawing = (words: string): HTMLElement[] =>
    [...strip().querySelectorAll<HTMLElement>('*')].filter(
      view => view.children.length === 0 && view.textContent === words
    )
  /** The one element that draws these words. */
  function wordsOf(words: string): HTMLElement {
    const elements = drawing(words)
    expect(elements.length, `"${words}" drawn`).equals(1)
    return elements[0]
  }
  /** How strongly these words are drawn within the strip: 0 when they are not there. */
  const strength = (words: string): number =>
    drawing(words).length === 0 ? 0 : strengthOf(wordsOf(words), strip())
  /** How far these words have travelled from their line's start. */
  function travelled(words: string): number {
    for (
      let view: HTMLElement | null = wordsOf(words);
      view != null;
      view = view.parentElement
    ) {
      const moved = /translateX\((-?[\d.]+)px\)/.exec(view.style.transform)
      if (moved != null) return Number(moved[1])
    }
    return 0
  }
  /** Lays a line out in a strip with `width` for words that take `content`. */
  async function layOut(
    testID: string,
    width: number,
    content: number
  ): Promise<void> {
    const viewport = named(`${testID}-viewport`)[0]
    const inner = named(`${testID}-motion`)[0].parentElement!
    // On screen, or the words would wait where they are.
    restoreWindow ??= (await windowSize(390, 800)).restore
    viewport.getBoundingClientRect = () => new window.DOMRect(0, 0, width, 12)
    for (const [view, size] of [
      [viewport, width],
      [inner, content]
    ] as const)
      await act(async () => {
        ;(
          view as HTMLElement & {
            __reactLayoutHandler: (event: unknown) => void
          }
        ).__reactLayoutHandler({
          nativeEvent: { layout: { x: 0, y: 0, width: size, height: 12 } }
        })
      })
  }
  /** Lets the line look where it is, which it does before it moves. */
  async function looks(): Promise<void> {
    await act(async () => {
      await new Promise(resolve => setTimeout(resolve, 5))
    })
  }
  const falling = (values: number[]): number[] =>
    [...values].sort((a, b) => b - a)
  const rising = (values: number[]): number[] =>
    [...values].sort((a, b) => a - b)
  const partly = (value: number): boolean => value > 0.001 && value < 0.999

  async function easesToDisabled(): Promise<void> {
    await draw(told('Ball'))
    expect(opacity()).equals(1)
    await draw(told(), () => {
      expect(opacity(), 'first frame').closeTo(1, 0.05)
      expect(strip().getAttribute('aria-label')).equals('Nothing to undo')
      expect(strip().getAttribute('aria-disabled')).equals('true')
    })
    const seen = await framesToRest()
    expect(seen.some(between), seen.join(' ')).equals(true)
    expect(Math.min(...seen)).closeTo(0.5, 0.001)
    expect(seen).deep.equals([...seen].sort((a, b) => b - a))
    expect(seen.at(-1)).equals(0.5)
  }

  async function crossFades(): Promise<void> {
    await draw(told('Ball'))
    const ball = line(PRIMARY)
    expect(ball.textContent).equals('Ball')
    const second = line(SECONDARY)
    await draw(told('Called strike'), () => {
      expect(line(PRIMARY).textContent, 'first frame').equals('Called strike')
      expect(strength('Called strike'), 'first frame').equals(0)
      expect(strength('Ball'), 'first frame').equals(1)
    })
    // Another render of the screen shows nothing sooner.
    await draw(told('Called strike'), () => {
      expect(strength('Called strike'), 'drawn again').lessThan(0.999)
    })
    // The words that leave are the ones that were there, out of the way.
    expect(wordsOf('Ball')).equals(ball)
    expect(ball.closest('[aria-hidden="true"]')).not.equals(null)
    expect(ball.closest('[data-testid]')).equals(
      strip().closest('[data-testid]')
    )
    let laid: HTMLElement | null = ball
    while (laid != null && style(laid).position !== 'absolute')
      laid = laid.parentElement
    expect(laid != null && strip().contains(laid), 'laid over').equals(true)
    // Only the line whose words changed fades.
    expect(line(SECONDARY)).equals(second)
    const seen: Array<{ from: number; to: number }> = []
    for (let n = 0; n < 20; n++) {
      await frame()
      seen.push({ from: strength('Ball'), to: strength('Called strike') })
      expect(line(PRIMARY).textContent).equals('Called strike')
    }
    const from = seen.map(one => one.from)
    const to = seen.map(one => one.to)
    expect(from, 'leaving').deep.equals(falling(from))
    expect(to, 'arriving').deep.equals(rising(to))
    expect(from.some(partly), from.join(' ')).equals(true)
    expect(to.some(partly), to.join(' ')).equals(true)
    expect(to.at(-1)).equals(1)
    expect(ball.isConnected).equals(false)
    // No words on the second line: a space out of sight keeps its height.
    expect(line(SECONDARY).textContent).equals('')
    const holder = [
      ...strip().querySelectorAll<HTMLElement>('[aria-hidden="true"]')
    ].find(view => view.textContent === '\u00a0')!
    expect(holder.getAttribute('style')).contains('font-size: 9px')
    expect(holder.getAttribute('style')).equals(second.getAttribute('style'))
    expect(style(holder).position).not.equals('absolute')
    expect(holder.hasAttribute('data-testid')).equals(false)

    // To nothing to undo, both lines change.
    await draw(told(), () => {
      expect(line(PRIMARY).textContent, 'first frame').equals('No plays yet')
      expect(line(SECONDARY).textContent).equals(
        'Your last action appears here'
      )
      expect(strength('Your last action appears here')).equals(0)
      expect(strength('Called strike')).equals(1)
    })
    await framesToRest()
    expect(strength('No plays yet')).equals(1)
    expect(strength('Your last action appears here')).equals(1)
    line(PRIMARY)
    line(SECONDARY)
    expect(strip().textContent).not.contains('Called strike')
    expect(strip().textContent).not.contains('\u00a0')
  }

  it('eases to disabled when nothing is left to undo, its name and state changing at once', async () => {
    begin(false)
    await easesToDisabled()
  })

  it('eases back to live, taking a tap in the first frame', async () => {
    begin(false)
    await draw(told())
    expect(opacity()).equals(0.5)
    await draw(told('Ball'), () => {
      expect(opacity(), 'first frame').closeTo(0.5, 0.05)
      strip().click()
      expect(undos).equals(1)
    })
    const seen = await framesToRest()
    expect(seen.some(between), seen.join(' ')).equals(true)
    expect(Math.max(...seen)).closeTo(1, 0.001)
    expect(seen).deep.equals([...seen].sort((a, b) => a - b))
    expect(seen.at(-1)).equals(1)
  })

  it('cross-fades words that change, the leaving ones out of the way and unnamed', async () => {
    begin(false)
    await crossFades()
  })

  it('turns back from where it is when it changes during a fade', async () => {
    begin(false)
    await draw(told('Ball'))
    await draw(told())
    let at = opacity()
    for (let n = 0; n < 20 && at > 0.999; n++) at = await frame()
    expect(between(at), `midway ${at}`).equals(true)
    await draw(told('Ball'), () => {
      const now = opacity()
      expect(now, 'first frame').lessThan(0.999)
      expect(now).closeTo(at, 0.05)
    })
    const seen = await framesToRest()
    expect(seen).deep.equals([...seen].sort((a, b) => a - b))
    expect(seen.at(-1)).equals(1)
  })

  it('turns words round from where they are when they come back during their fade', async () => {
    begin(false)
    await draw(told('Ball'))
    await frame()
    const ball = line(PRIMARY)
    await draw(told('Called strike'))
    await frame()
    const at = { ball: strength('Ball'), strike: strength('Called strike') }
    expect(partly(at.ball), `Ball ${at.ball}`).equals(true)
    expect(partly(at.strike), `Called strike ${at.strike}`).equals(true)
    await draw(told('Ball'), () => {
      expect(line(PRIMARY), 'the same words').equals(ball)
      expect(strength('Ball'), 'first frame').equals(at.ball)
      expect(strength('Called strike'), 'first frame').equals(at.strike)
    })
    expect(ball.closest('[aria-hidden="true"]')).equals(null)
    const back: number[] = [at.ball]
    const away: number[] = [at.strike]
    for (let n = 0; n < 40; n++) {
      await frame()
      back.push(strength('Ball'))
      away.push(strength('Called strike'))
    }
    expect(back).deep.equals(rising(back))
    expect(away).deep.equals(falling(away))
    expect(back.at(-1)).equals(1)
    expect(line(PRIMARY)).equals(ball)
    expect(drawing('Called strike')).deep.equals([])
  })

  it('fades each of several quick changes from its own strength, and leaves only the last', async () => {
    begin(false)
    await draw(told('Ball'))
    await frame()
    const calls = ['Ball', 'Called strike', 'Foul ball', 'Swinging strike']
    const seen = new Map<string, number[]>(calls.map(call => [call, []]))
    const note = (): void => {
      for (const call of calls) seen.get(call)!.push(strength(call))
    }
    for (const call of calls.slice(1)) {
      const before = strength(calls[calls.indexOf(call) - 1])
      await draw(told(call), () => {
        expect(strength(calls[calls.indexOf(call) - 1]), call).equals(before)
      })
      note()
      await frame()
      note()
    }
    for (let n = 0; n < 40; n++) {
      await frame()
      note()
    }
    for (const call of calls.slice(0, -1)) {
      const values = seen.get(call)!
      // Up to its one peak, then down.
      const peak = values.indexOf(Math.max(...values))
      expect(values.slice(0, peak + 1)).deep.equals(
        rising(values.slice(0, peak + 1))
      )
      expect(values.slice(peak)).deep.equals(falling(values.slice(peak)))
      expect(drawing(call), call).deep.equals([])
    }
    expect(strength('Swinging strike')).equals(1)
    expect(line(PRIMARY).textContent).equals('Swinging strike')
  })

  it('leaves words that have travelled where they are while they fade', async () => {
    const long = 'Altuve scores; Alvarez to third; Betts to second'
    begin(false)
    await draw(told('Bregman walks', long))
    await layOut(SECONDARY, 100, 220)
    await frame()
    await frame(1000)
    await frame(1000)
    await frame(1000)
    const at = travelled(long)
    expect(at, 'travelled').within(-60, -10)
    const words = line(SECONDARY)
    await draw(told('Ball'), () => {
      expect(wordsOf(long), 'the same words').equals(words)
      expect(travelled(long), 'first frame').equals(at)
      expect(strength(long), 'first frame').equals(1)
    })
    await frame()
    await frame()
    expect(travelled(long), 'on their way out').equals(at)
    expect(partly(strength(long))).equals(true)

    // Back within the fade, they carry on from there after a pause.
    await draw(told('Bregman walks', long), () => {
      expect(line(SECONDARY)).equals(words)
      expect(travelled(long)).equals(at)
    })
    await looks()
    await frame(500)
    expect(travelled(long)).equals(at)
    expect(strength(long)).equals(1)
    await frame(600)
    await frame(500)
    expect(travelled(long)).within(at - 30, at - 5)
  })

  it('holds words that have travelled while the strip is held, and lets them go on after', async () => {
    const long = 'Altuve scores; Alvarez to third; Betts to second'
    begin(false)
    await draw(told('Bregman walks', long))
    await layOut(SECONDARY, 100, 220)
    await frame()
    await frame(1000)
    await frame(1000)
    await frame(1000)
    const at = travelled(long)
    expect(at, 'travelled').within(-60, -10)
    await draw({ ...told('Bregman walks', long), suspended: true }, () => {
      expect(travelled(long), 'first frame').equals(at)
    })
    await frame(3000)
    expect(travelled(long)).equals(at)
    await draw(told('Bregman walks', long), () => {
      expect(travelled(long), 'let go').equals(at)
    })
    await looks()
    await frame(1000)
    await frame(500)
    expect(travelled(long)).within(at - 30, at - 5)
  })

  it('holds words that have travelled while the scorer slides out, and starts them over once it is covered', async () => {
    const long = 'Altuve scores; Alvarez to third; Betts to second'
    const words = told('Bregman walks', long)
    begin(false)
    await draw(words)
    await layOut(SECONDARY, 100, 220)
    await frame()
    await frame(1000)
    await frame(1000)
    await frame(1000)
    const at = travelled(long)
    expect(at, 'travelled').within(-60, -10)
    await draw(words, undefined, 'outgoing')
    expect(travelled(long), 'first frame').equals(at)
    await frame(500)
    expect(travelled(long), 'sliding out').equals(at)
    await draw(words, undefined, 'covered')
    await frame()
    expect(travelled(long), 'covered').equals(0)
    await draw(words)
    await looks()
    await frame(1000)
    await frame(500)
    expect(travelled(long), 'a round from its start').within(-30, -5)
  })

  it('follows Reduce Motion once for each line, however often its words change', async () => {
    begin(false)
    await draw(told('Ball'))
    const atFirst = followed
    expect(atFirst).greaterThan(0)
    for (const words of [
      told('Bregman walks', 'Altuve to second'),
      told('Called strike'),
      told(),
      told('Ball')
    ]) {
      await draw(words)
      await framesToRest()
    }
    expect(followed).equals(atFirst)
  })

  it('drops the words that left on a page that draws no frame', async () => {
    begin(false)
    await draw(told('Ball'))
    const draws = globalThis.requestAnimationFrame
    try {
      globalThis.requestAnimationFrame = () => 0
      await draw(told('Called strike'))
      wordsOf('Ball')
      await clock!.pass(1000)
      expect(drawing('Ball')).deep.equals([])
      expect(line(PRIMARY).textContent).equals('Called strike')
    } finally {
      globalThis.requestAnimationFrame = draws
    }
  })

  it('goes with the whole screen in the middle of a fade', async () => {
    begin(false)
    await draw(told('Ball'))
    const complaints: unknown[] = []
    const complain = console.error
    console.error = (...said: unknown[]) => complaints.push(said.join(' '))
    try {
      await draw(told('Called strike'))
      await frame()
      expect(partly(strength('Ball'))).equals(true)
      await act(async () => {
        root?.unmount()
      })
      root = undefined
      expect(document.body.textContent).not.contains('Ball')
      await clock!.frame(1000)
    } finally {
      console.error = complain
    }
    expect(complaints).deep.equals([])
  })

  it('looks at rest as it always has, and fades nothing in as it is first drawn', async () => {
    for (const [changes, strength] of [
      [told('Ball'), 1],
      [told(), 0.5]
    ] as const) {
      begin(false)
      await draw(changes)
      await frame()
      expect(opacity()).equals(strength)
      const look = style(strip())
      expect(look.height).equals('56px')
      expect(look.backgroundColor).equals('rgb(26, 38, 32)')
      expect(look.borderTopColor).equals('rgb(56, 82, 67)')
      expect(style(line(PRIMARY)).fontSize).equals('12px')
      expect(style(line(PRIMARY)).color).equals('rgb(255, 255, 255)')
      expect(style(line(SECONDARY)).fontSize).equals('9px')
      expect(style(line(SECONDARY)).color).equals('rgb(203, 213, 225)')
      for (const testID of [PRIMARY, SECONDARY])
        for (
          let view: HTMLElement | null = line(testID);
          view != null;
          view = view.parentElement
        )
          expect(style(view).visibility).not.equals('hidden')
      for (const testID of [PRIMARY, SECONDARY])
        if (line(testID).textContent !== '')
          expect(strengthOf(line(testID), strip()), testID).equals(1)
      await act(async () => {
        root?.unmount()
      })
      root = undefined
    }
  })
})
