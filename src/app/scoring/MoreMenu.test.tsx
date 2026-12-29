import { expect } from 'chai'
import { afterEach, beforeEach, describe, it } from 'mocha'
import React, { act } from 'react'
import { flushSync } from 'react-dom'
import { createRoot, type Root } from 'react-dom/client'
import { AccessibilityInfo } from 'react-native'

import { rulesForGame } from '../../common/gameRules/forGame'
import { expectWay, framesOf, strengthOf } from '../../test/easedIn'
import { installFrameClock } from '../../test/frameClock'
import { preferMotion } from '../../test/gameFormDom'
import { onShow } from '../../test/onShow'
import { scoringSession } from '../../test/scoringSession'
import { ipride } from '../../test/softballRules'
import { steadily } from '../../test/steadyClock'
import { changeTheme, ThemeProvider } from '../theme/ThemeContext'
import { tsBallpark } from '../theme/tsBallpark'
import { tsDark } from '../theme/tsDark'
import { gameFixture } from './isUnscoredGame.test'
import { MORE_GROUPS, type MoreInput } from './moreActions'
import { MoreMenu } from './MoreMenu'
import { MoreMenu as NativeMoreMenu } from './MoreMenu.native'
import type { MoreMenuProps } from './moreMenuProps'
import { CONTROL_COLORS } from './ScoringControlAppearance'
import { initialScoringState, scoringReducer } from './scoringMachine'
import { SCORING_MENU } from './ScoringMenuAppearance'
import { playerRef } from './scoringSelectors'
import type { ScoringState } from './scoringTypes'
let root: Root | undefined
const inputs: MoreInput[] = []
function button(label: string): HTMLElement {
  const element = onShow(`[aria-label="${label}"]`)
  expect(element, label).not.equals(null)
  return element!
}
async function click(label: string): Promise<void> {
  await act(async () => {
    button(label).click()
  })
}
async function mount(
  native = false,
  occupied = false,
  pristine = false,
  edit?: (state: ScoringState) => void,
  props?: Partial<MoreMenuProps>
): Promise<(changed: Partial<MoreMenuProps>) => void> {
  let state = initialScoringState(scoringSession(gameFixture))
  if (occupied)
    state.session.liveData.linescore.offense.first = playerRef(state.session, 2)
  edit?.(state)
  if (!pristine) {
    state = scoringReducer(state, { type: 'PITCH', kind: 'called' })
    state = scoringReducer(state, { type: 'PITCH', kind: 'called' })
  }
  const host = document.createElement('div')
  document.body.appendChild(host)
  root = createRoot(host)
  const Component = native ? NativeMoreMenu : MoreMenu
  const render = (changed: Partial<MoreMenuProps>): void => {
    root!.render(
      <ThemeProvider>
        <Component
          state={state}
          disabled={false}
          onActive={() => undefined}
          onChoose={input => {
            inputs.push(input)
          }}
          {...props}
          {...changed}
        />
      </ThemeProvider>
    )
  }
  await act(async () => {
    render({})
  })
  return render
}
async function wait(ms: number): Promise<void> {
  await act(async () => {
    await new Promise(resolve => setTimeout(resolve, ms))
  })
}
async function escape(): Promise<void> {
  await act(async () => {
    document.dispatchEvent(
      new window.KeyboardEvent('keydown', { key: 'Escape', bubbles: true })
    )
  })
}

const ROW = 44
type Look = Pick<CSSStyleDeclaration, 'transform' | 'opacity'>
interface Laid {
  /** One pointer event on More, at a point or over a row's centre. */
  pointer: (type: string, at: [x: number, y: number] | string) => Promise<void>
  /** More's box, where a test gives one. */
  main: DOMRect
  /** Overrides where a row is in its list, by its label. */
  tops: Record<string, number>
  /** How far down the scorer holds everything in it for a moment. */
  carried: number
  /** The style each panel's look had as its layout was first read. */
  starts: Look[]
  restore: () => void
}
/**
 * Lays the open menu out as a browser would settle it: 44-point rows, More at
 * x 8 to 184 with its last row ending at y 700, above a button at y 800, and
 * Batter base at x 208 to 384 with its own top. The panels read as that from
 * their first frame to their last, whatever their look is scaled to.
 */
function layOutMore(main?: DOMRect): Laid {
  const html = window.HTMLElement.prototype
  const saved = (
    ['getBoundingClientRect', 'offsetTop', 'offsetHeight'] as const
  ).map(key => [key, Object.getOwnPropertyDescriptor(html, key)] as const)
  const rows = (panel: Element): Element[] => [
    ...panel.querySelectorAll('[data-more]')
  ]
  const laid: Laid = {
    main: main ?? new window.DOMRect(),
    tops: {},
    carried: 0,
    starts: [],
    pointer: async (type, at) => {
      let [x, y] = typeof at === 'string' ? [0, 0] : at
      if (typeof at === 'string') {
        const row = button(at)
        const panel = row.closest('[role="menu"]')!.getBoundingClientRect()
        x = panel.left + panel.width / 2
        y = panel.top + row.offsetTop + ROW / 2
      }
      await act(async () => {
        button('More').dispatchEvent(pointerEvent(type, x, y))
      })
    },
    restore: () => {
      for (const [key, descriptor] of saved)
        if (descriptor == null) Reflect.deleteProperty(html, key)
        else Object.defineProperty(html, key, descriptor)
    }
  }
  Object.defineProperty(html, 'getBoundingClientRect', {
    configurable: true,
    value(this: HTMLElement) {
      const all = rows(this)
      if (this.dataset.testid === 'baseball-screen')
        return new window.DOMRect(0, laid.carried, 393, 1200)
      if (all.length === 0 || this.style.position === '')
        return new window.DOMRect()
      if (this.style.position === 'relative') {
        const { transform, opacity } = this.style
        laid.starts.push({ transform, opacity })
        return new window.DOMRect()
      }
      const height = all.length * ROW
      if ((all[0] as HTMLElement).dataset.more === '1')
        return new window.DOMRect(
          208,
          Number.parseFloat(this.style.top) + laid.carried,
          176,
          height
        )
      const { x, y, width, height: given } = laid.main
      return given > 0
        ? new window.DOMRect(x, y + laid.carried, width, given)
        : new window.DOMRect(8, 700 - height + laid.carried, 176, height)
    }
  })
  Object.defineProperty(html, 'offsetTop', {
    configurable: true,
    get(this: HTMLElement) {
      const label = this.getAttribute('aria-label') ?? ''
      if (this.dataset.more == null) return 0
      return laid.tops[label] ?? rows(this.parentElement!).indexOf(this) * ROW
    }
  })
  Object.defineProperty(html, 'offsetHeight', {
    configurable: true,
    get(this: HTMLElement) {
      return this.dataset.more == null ? 0 : ROW
    }
  })
  return laid
}
function pointerEvent(type: string, x: number, y: number): MouseEvent {
  const event = new window.MouseEvent(type, {
    bubbles: true,
    button: 0,
    clientX: x,
    clientY: y
  })
  Object.defineProperty(event, 'pointerId', { value: 1 })
  return event
}
afterEach(async () => {
  await act(async () => {
    changeTheme(tsBallpark)
    root?.unmount()
  })
  root = undefined
  inputs.splice(0)
})
describe('More scoring menu', function () {
  it('omits headings and unavailable Balk in both themes', async () => {
    await mount()
    await click('More')
    for (const theme of [tsBallpark, tsDark]) {
      await act(async () => {
        changeTheme(theme)
      })
      const panel = button('More scoring actions')
      for (const group of MORE_GROUPS)
        expect(panel.textContent).not.includes(group.label)
      expect(onShow('[aria-label="Balk"]')).equals(null)
      expect(button('More').style.fontSize).equals('16px')
      expect(button('More').style.fontWeight).equals('400')
    }
  })

  it('keeps the primary menu left and the child right with dark green focus', async function () {
    await mount()
    await click('More')
    const parent = button('More scoring actions')
    const width = parent.style.width
    const left = parent.style.left
    expect(width).includes('50vw')
    await act(async () => {
      button('Put Batter on Base').focus()
    })
    expect(button('Put Batter on Base').style.backgroundImage).includes(
      'linear-gradient'
    )
    expect(button('Put Batter on Base').style.color).equals(
      'rgb(255, 255, 255)'
    )
    await click('Put Batter on Base')
    expect(parent.style.width).equals(width)
    expect(parent.style.left).equals(left)
    expect(button('Batter base').style.left).includes('50vw')
    await click('Dismiss More')
  })
  it('aligns the child with its parent, clamps to the viewport and follows scroll', async function () {
    const laid = layOutMore(new window.DOMRect(8, 0, 176, 264))
    try {
      await mount()
      await click('More')
      const parent = button('Put Batter on Base')
      laid.tops['Put Batter on Base'] = 230
      await click('Put Batter on Base')
      expect(button('Batter base').style.top).equals('230px')
      expect(
        parent.lastElementChild!.lastElementChild!.textContent?.endsWith('›')
      ).equals(true)
      expect(
        parent.querySelector('[data-testid="scoring-menu-label"]')
      ).not.equals(null)
      laid.tops['Put Batter on Base'] = 10000
      await act(async () => {
        window.dispatchEvent(new window.Event('scroll'))
      })
      expect(Number.parseFloat(button('Batter base').style.top)).at.most(
        window.innerHeight - 8
      )
      laid.tops['Put Batter on Base'] = -10
      await act(async () => {
        window.dispatchEvent(new window.Event('resize'))
      })
      expect(button('Batter base').style.top).equals('8px')
      await click('Dismiss More')
    } finally {
      laid.restore()
    }
  })
  for (const native of [false, true])
    it(`groups real scoring actions and places immediately on ${native ? 'native' : 'web'}`, async function () {
      await mount(native, false, true)
      await click('More')
      expect(document.body.textContent).not.includes('This pitch')
      expect(document.body.textContent).not.includes('Between pitches')
      expect(document.body.textContent).not.includes("Didn't see it")
      expect(onShow('[aria-label="Wild Pitch"]')).equals(null)
      expect(onShow('[aria-label="Passed Ball"]')).equals(null)
      await click('Hit by Pitch')
      expect(inputs.pop()?.action).equals('Hit by Pitch')
      await click('More')
      await click('Put Batter on Base')
      await click('Third')
      expect(inputs.pop()).deep.equals({
        action: 'Put Batter on Base',
        base: 3
      })
      expect(onShow('[aria-label="Confirm Placements"]')).equals(null)
      await click('More')
      await click('Place a Runner (Tiebreaker)')
      expect(inputs.pop()).deep.equals({
        action: 'Place a Runner (Tiebreaker)'
      })
      expect(onShow('[aria-label="Placed runner"]')).equals(null)
      await click('More')
      await click('Put Batter on Base')
      await click('First')
      expect(inputs.pop()).deep.equals({
        action: 'Put Batter on Base',
        base: 1
      })
      expect(inputs).has.length(0)
      await click('More')
      await click('Dismiss More')
    })
  for (const native of [false, true])
    it(`disables tiebreaker setup after a pitch on ${native ? 'native' : 'web'}`, async () => {
      await mount(native)
      await click('More')
      const choice = button('Place a Runner (Tiebreaker)')
      expect(
        choice.hasAttribute('disabled') ||
          choice.getAttribute('aria-disabled') === 'true'
      ).equals(true)
      await click('Place a Runner (Tiebreaker)')
      expect(inputs).has.length(0)
      expect(onShow('[aria-label="Placed runner"]')).equals(null)
      await click('Dismiss More')
    })
  for (const native of [false, true])
    it(`hides placement on occupied bases on ${native ? 'native' : 'web'}`, async () => {
      await mount(native, true)
      await click('More')
      expect(button('Balk')).not.equals(null)
      expect(onShow('[aria-label="Put Batter on Base"]')).equals(null)
      await click('Dismiss More')
    })
  it('supports captured release and rightward escape without scoring an opened menu', async function () {
    await mount()
    const { pointer, restore } = layOutMore()
    try {
      await pointer('pointerdown', [50, 800])
      await pointer('pointermove', [50, 700])
      await pointer('pointermove', 'Hit by Pitch')
      await pointer('pointerup', 'Hit by Pitch')
      expect(inputs.pop()?.action).equals('Hit by Pitch')
      // iOS Safari can omit the synthetic click after captured release.
      // The next real tap must still open More on its first press.
      await pointer('pointerdown', [50, 800])
      await pointer('pointerup', [50, 800])
      await click('More')
      expect(button('Hit by Pitch')).not.equals(null)
      await click('Dismiss More')
      await pointer('pointerdown', [50, 800])
      await pointer('pointermove', [50, 700])
      await pointer('pointermove', [500, 600])
      await pointer('pointerup', [500, 600])
      expect(inputs).has.length(0)
      expect(onShow('[aria-label="Hit by Pitch"]')).equals(null)
      await click('More') // compatibility click is ignored
      expect(onShow('[role="menu"]')).equals(null)
      await pointer('pointerdown', [50, 800])
      await pointer('pointermove', [50, 700])
      await pointer('pointercancel', [50, 700])
      expect(onShow('[aria-label="Hit by Pitch"]')).equals(null)
      await click('More')
      await escape()
      expect(onShow('[aria-label="Hit by Pitch"]')).equals(null)
    } finally {
      restore()
    }
  })
})

describe('More menu over the deck', () => {
  const saved = {
    innerWidth: Object.getOwnPropertyDescriptor(window, 'innerWidth'),
    innerHeight: Object.getOwnPropertyDescriptor(window, 'innerHeight')
  }
  const px = (value: string): number => Number.parseFloat(value)
  afterEach(() => {
    for (const key of ['innerWidth', 'innerHeight'] as const) {
      const descriptor = saved[key]
      if (descriptor != null) Object.defineProperty(window, key, descriptor)
      else Reflect.deleteProperty(window, key)
    }
    document.querySelector('[data-testid="scoring-deck"]')?.remove()
    document.querySelector('[data-testid="baseball-screen"]')?.remove()
  })
  // The window, the field column's width, and the deck's top: the deck is
  // 8 inside the column and More its leftmost fifth.
  for (const [width, height, column, deckTop] of [
    [1366, 1024, 1006, 880],
    [393, 852, 393, 541.12]
  ] as const)
    it(`opens above the deck inside a ${column}-wide field column`, async () => {
      for (const [key, value] of [
        ['innerWidth', width],
        ['innerHeight', height]
      ] as const)
        Object.defineProperty(window, key, { configurable: true, value })
      await mount()
      const host = button('More').closest('div')!.parentElement!
      host.dataset.testid = 'scoring-deck'
      const deck = new window.DOMRect(8, deckTop, column - 16, 120)
      host.getBoundingClientRect = () => deck
      const fifth = (deck.width - 24) / 5
      button('More').getBoundingClientRect = () =>
        new window.DOMRect(8, deckTop, fifth, 56)
      await click('More')
      const panel = button('More scoring actions')
      const left = px(panel.style.left)
      expect(left).equals(8)
      expect(height - px(panel.style.bottom)).closeTo(deckTop - 8, 0.01)
      const center = deck.left + deck.width / 2
      expect(left + px(panel.style.width)).at.most(center - 8 + 0.01)
      expect(px(panel.style.width)).at.most(300)
      await click('Put Batter on Base')
      const child = button('Batter base')
      const childLeft = px(child.style.left)
      expect(childLeft).at.least(left + px(panel.style.width) + 8)
      expect(childLeft + px(child.style.width)).at.most(deck.right)
      expect(childLeft + px(child.style.width)).at.most(column)
      if (column === width)
        // A phone keeps today's halves: the child at 50vw + 8.
        expect(childLeft).closeTo(width / 2 + 8, 0.01)
      await click('Dismiss More')
    })
  // An iPhone's window, scorer and deck under each of Safari's toolbars: a
  // hidden one leaves the window's foot below the scorer's.
  for (const [toolbar, height, scorer, deckTop] of [
    ['Top shown', 641, 641, 473],
    ['Top hidden', 749, 641, 473],
    ['Bottom hidden', 735, 635, 467],
    ['Compact hidden', 735, 695, 527]
  ] as const)
    it(`stands 8 px above the deck with Safari's toolbar on ${toolbar}`, async () => {
      for (const [key, value] of [
        ['innerWidth', 393],
        ['innerHeight', height]
      ] as const)
        Object.defineProperty(window, key, { configurable: true, value })
      await mount()
      const host = button('More').closest('div')!.parentElement!
      host.dataset.testid = 'scoring-deck'
      host.getBoundingClientRect = () =>
        new window.DOMRect(8, deckTop, 377, 120)
      const screen = document.createElement('div')
      screen.dataset.testid = 'baseball-screen'
      screen.getBoundingClientRect = () => new window.DOMRect(0, 0, 393, scorer)
      host.replaceWith(screen)
      screen.appendChild(host)
      await click('More')
      const { bottom, maxHeight } = button('More scoring actions').style
      expect(bottom).equals('176px')
      expect(scorer - px(bottom)).equals(deckTop - 8)
      expect(maxHeight).equals('calc(100% - 188px)')
      await click('Dismiss More')
    })
})

describe('More without Double Play', () => {
  for (const native of [false, true]) {
    const surface = native ? 'native' : 'web'
    it(`leaves Double Play to Swing and Bunt, with a runner on 1st, on ${surface}`, async () => {
      await mount(native, true)
      await click('More')
      expect(onShow('[aria-label="Double Play"]')).equals(null)
      await click('Dismiss More')
      await act(async () => {
        root?.unmount()
      })
      // Put Batter on Base is its only submenu.
      await mount(native)
      await click('More')
      await click('Put Batter on Base')
      expect(button('Batter base')).not.equals(null)
      await click('Dismiss More')
      expect(inputs).has.length(0)
    })
  }
})

describe('More on a window too short for it', () => {
  it('scrolls by a swipe, and under a drag held near its end, which chooses the row brought there', async () => {
    await mount(false, false, true)
    // Six rows of 44 in 200 points, scrolled down.
    const { pointer, restore } = layOutMore(new window.DOMRect(8, 12, 176, 200))
    const clock = installFrameClock()
    const frame = async (ms: number): Promise<void> => {
      await act(async () => {
        clock.frame(ms)
      })
    }
    try {
      await pointer('pointerdown', [50, 340])
      await pointer('pointermove', [50, 320])
      const panel = button('More scoring actions')
      const list = panel.firstElementChild as HTMLElement
      expect(list.style.touchAction).equals('none')
      Object.defineProperty(list, 'clientHeight', { value: 200 })
      Object.defineProperty(list, 'scrollHeight', { value: 264 })
      list.scrollTop = 34
      // Near the top, over the second row until the list has scrolled 10.
      await pointer('pointermove', [50, 32])
      expect(onShow('[aria-label="Batter base"]')).equals(null)
      await frame(16)
      await frame(16)
      expect(list.scrollTop).closeTo(29, 1e-9)
      expect(onShow('[aria-label="Batter base"]')).equals(null)
      await frame(32)
      expect(list.scrollTop).closeTo(19, 1e-9)
      // Its submenu opens under the still pointer, as a move there opens it.
      expect(onShow('[aria-label="Batter base"]')).not.equals(null)
      expect(list.style.touchAction).equals('pan-y')
      for (let count = 0; count < 20; count++) await frame(16)
      expect(list.scrollTop).equals(0)
      await pointer('pointercancel', [50, 32])
      expect(onShow('[role="menu"]')).equals(null)
      expect(inputs).has.length(0)
    } finally {
      clock.restore()
      restore()
    }
  })
})

describe('More drag boundary', () => {
  it('permits upward approach and the submenu bridge, then cancels a departed gesture permanently', async () => {
    await mount()
    const { pointer, restore } = layOutMore(
      new window.DOMRect(8, 200, 176, 450)
    )
    try {
      for (const submenu of [false, true]) {
        await pointer('pointerdown', [50, 800])
        await pointer('pointermove', [50, 780])
        await pointer('pointermove', [50, 720])
        expect(button('Hit by Pitch')).not.equals(null)
        if (submenu) {
          await pointer('pointermove', 'Put Batter on Base')
          expect(button('Batter base').getBoundingClientRect().top).equals(200)
          await pointer('pointermove', [196, 220])
          expect(button('Batter base')).not.equals(null)
          await pointer('pointermove', 'First')
          expect(button('Batter base')).not.equals(null)
        }
        await pointer('pointermove', [500, 150])
        expect(onShow('[role="menu"]')).equals(null)
        await pointer('pointermove', [50, 300])
        await pointer('pointerup', [50, 300])
        await click('More')
        expect(onShow('[role="menu"]')).equals(null)
        expect(inputs).has.length(0)
        await pointer('pointerdown', [50, 800])
        await pointer('pointerup', [50, 800])
        await click('More')
        expect(button('Hit by Pitch')).not.equals(null)
        await click('Dismiss More')
      }
    } finally {
      restore()
    }
  })
})

describe('More comes and goes', () => {
  const info = AccessibilityInfo as {
    isReduceMotionEnabled: () => Promise<boolean>
  }
  const query = info.isReduceMotionEnabled
  const reduce = (on: boolean): void => {
    info.isReduceMotionEnabled = async () => on
  }
  beforeEach(() => {
    reduce(false)
  })
  afterEach(() => {
    info.isReduceMotionEnabled = query
  })
  const look = (panel: HTMLElement): CSSStyleDeclaration =>
    (panel.firstElementChild as HTMLElement).style
  /** Every panel on the page, those on their way out too. */
  const drawn = (): HTMLElement[] => [
    ...document.querySelectorAll<HTMLElement>('[role="menu"], [inert]')
  ]
  /** The panels are on their way out, and nothing can be done with them. */
  const leaving = (count: number, why: string): void => {
    const panels = drawn()
    expect(panels, why).has.length(count)
    for (const panel of panels) {
      expect(panel.hasAttribute('inert'), why).equals(true)
      expect(panel.getAttribute('aria-hidden'), why).equals('true')
      expect(panel.hasAttribute('role'), why).equals(false)
      expect(panel.style.pointerEvents, why).equals('none')
      expect(look(panel).opacity, why).equals('0')
      expect(look(panel).transition, why).includes('120ms')
    }
    expect(document.querySelector('[aria-label="Dismiss More"]'), why).equals(
      null
    )
  }

  /**
   * Opens and closes it once, so the Reduce Motion setting has been heard
   * before what follows is drawn.
   */
  const hearSetting = async (laid: Laid): Promise<void> => {
    await click('More')
    await click('More')
    await wait(200)
    laid.starts.length = 0
  }

  it('grows each panel from what opened it, and shrinks it back there', async () => {
    const laid = layOutMore()
    try {
      await mount()
      await hearSetting(laid)
      await click('More')
      const main = button('More scoring actions')
      expect(laid.starts).deep.equals([
        { transform: 'scale(0.3)', opacity: '0' }
      ])
      expect(look(main).transform).equals('none')
      expect(look(main).opacity).equals('1')
      expect(look(main).transition).includes('160ms')
      expect(look(main).transformOrigin).equals(
        'calc(0% + 40px) calc(100% + 8px)'
      )
      laid.starts.length = 0
      await click('Put Batter on Base')
      const child = button('Batter base')
      expect(laid.starts).deep.include({
        transform: 'scale(0.3)',
        opacity: '0'
      })
      expect(look(child).transform).equals('none')
      expect(look(child).opacity).equals('1')
      // It starts level with its row, so it grows from that row's middle.
      expect(look(child).transformOrigin).equals('0% 22px')
      // The submenu alone goes first.
      await click('Put Batter on Base')
      expect(onShow('[aria-label="Batter base"]')).equals(null)
      expect(child.isConnected).equals(true)
      expect(look(child).transform).equals('scale(0.3)')
      expect(look(child).transition).includes('120ms')
      await wait(200)
      expect(child.isConnected).equals(false)
      expect(button('More scoring actions')).equals(main)
      await click('Put Batter on Base')
      await click('Dismiss More')
      leaving(2, 'dismissed')
      for (const panel of drawn())
        expect(look(panel).transform).equals('scale(0.3)')
      await wait(200)
      expect(drawn()).has.length(0)
    } finally {
      laid.restore()
    }
  })

  it('leaves the same way however it closes, and chooses at most once', async () => {
    const laid = layOutMore()
    const { pointer } = laid
    const render = await mount()
    const ways: Record<string, [() => Promise<void>, chosen: number]> = {
      'a choice': [
        async () => {
          await click('Hit by Pitch')
        },
        1
      ],
      Escape: [escape, 0],
      'the clear layer': [
        async () => {
          await click('Dismiss More')
        },
        0
      ],
      'a second tap': [
        async () => {
          await click('More')
        },
        0
      ],
      'a drag that leaves': [
        async () => {
          await pointer('pointerdown', [50, 800])
          await pointer('pointermove', [50, 700])
          await pointer('pointermove', [500, 150])
          await pointer('pointerup', [500, 150])
        },
        0
      ],
      disabled: [
        async () => {
          await act(async () => {
            render({ disabled: true })
          })
        },
        0
      ]
    }
    try {
      for (const [way, [leave, chosen]] of Object.entries(ways)) {
        await pointer('pointerdown', [50, 800])
        await pointer('pointerup', [50, 800])
        await click('More')
        await leave()
        leaving(1, way)
        // Where its rows were, a finger finds nothing to choose.
        expect(onShow('[data-more]'), way).equals(null)
        await wait(200)
        expect(drawn(), way).has.length(0)
        expect(inputs.splice(0), way).has.length(chosen)
      }
    } finally {
      laid.restore()
    }
  })

  it('comes back and stays when it is opened again while it leaves', async () => {
    await mount()
    await click('More')
    const main = button('More scoring actions')
    await click('More')
    leaving(1, 'closed')
    await click('More')
    expect(button('More scoring actions')).equals(main)
    await wait(250)
    expect(button('More scoring actions')).equals(main)
    expect(look(main).opacity).equals('1')
  })

  it('chooses by the settled places while the panel still grows', async () => {
    await mount()
    const { pointer, restore } = layOutMore()
    try {
      await pointer('pointerdown', [50, 800])
      await pointer('pointermove', [50, 700])
      // Seven rows end at 700: the fifth is at 568 to 612.
      await pointer('pointerup', [50, 569])
      expect(inputs).deep.equals([{ action: 'Intentional Walk' }])
    } finally {
      restore()
    }
  })

  it('takes nothing from a submenu that is on its way out', async () => {
    await mount()
    const { pointer, restore } = layOutMore()
    try {
      await pointer('pointerdown', [50, 800])
      await pointer('pointermove', [50, 700])
      await pointer('pointermove', 'Put Batter on Base')
      const first = button('First')
      await pointer('pointermove', 'Hit by Pitch')
      expect(onShow('[aria-label="Batter base"]')).equals(null)
      expect(first.isConnected).equals(true)
      // Over First, level with Put Batter on Base, where it still shrinks.
      await pointer('pointermove', [296, 414])
      expect(first.isConnected).equals(true)
      expect(first.style.backgroundImage).not.includes('gradient')
      expect(onShow('[role="menu"]')).equals(null)
      await pointer('pointerup', [296, 414])
      expect(inputs).has.length(0)
    } finally {
      restore()
    }
  })

  it('scores nothing from a drag that Escape has cancelled', async () => {
    await mount()
    const { pointer, restore } = layOutMore()
    try {
      await pointer('pointerdown', [50, 800])
      await pointer('pointermove', [50, 700])
      await pointer('pointermove', 'Hit by Pitch')
      const row = button('Hit by Pitch')
      const at: [number, number] = [
        96,
        row.closest('[role="menu"]')!.getBoundingClientRect().top +
          row.offsetTop +
          ROW / 2
      ]
      await escape()
      expect(onShow('[role="menu"]')).equals(null)
      // Still over the row, whose panel is on its way out.
      await pointer('pointermove', at)
      expect(row.isConnected).equals(true)
      await pointer('pointerup', at)
      expect(inputs).has.length(0)
      // Its click opens nothing, and the next press is a new one.
      await click('More')
      expect(onShow('[role="menu"]')).equals(null)
      await pointer('pointerdown', [50, 800])
      await pointer('pointermove', [50, 700])
      await pointer('pointerup', 'Hit by Pitch')
      expect(inputs).has.length(1)
    } finally {
      restore()
    }
  })

  it('opens and keeps its submenu level with its row while the scorer is carried', async () => {
    await mount()
    const host = button('More').closest('div')!.parentElement!
    host.dataset.testid = 'baseball-screen'
    const laid = layOutMore()
    try {
      await click('More')
      for (const carried of [0, -135, 103]) {
        laid.carried = carried
        await click('Put Batter on Base')
        expect(button('Batter base').style.top, String(carried)).equals('392px')
        laid.carried = carried / 2
        await act(async () => {
          window.dispatchEvent(new window.Event('scroll'))
        })
        expect(button('Batter base').style.top, String(carried)).equals('392px')
        await click('Put Batter on Base')
      }
    } finally {
      laid.restore()
      delete host.dataset.testid
    }
  })

  it('tells the screen of its panels as it opens, and until they have left', async () => {
    const told: string[] = []
    const send = (type: string, y: number): void => {
      button('More').dispatchEvent(pointerEvent(type, 50, y))
    }
    const render = await mount(false, false, false, undefined, {
      onActive: on => told.push(on ? 'open' : 'closed'),
      onPanels: on => told.push(on ? 'drawn' : 'gone')
    })
    await click('More')
    expect(told.splice(0)).deep.equals(['open', 'drawn'])
    await click('Put Batter on Base')
    await click('More')
    expect(told.splice(0)).deep.equals(['closed'])
    await wait(200)
    expect(told.splice(0)).deep.equals(['gone'])
    // Opened and closed before a panel was drawn, it takes that back at once.
    const flick = async (then: () => void): Promise<void> => {
      await act(async () => {
        send('pointerdown', 800)
        send('pointermove', 700)
        then()
      })
      await wait(200)
    }
    await flick(() => {
      send('pointerup', 700)
    })
    expect(told.splice(0)).deep.equals(['open', 'drawn', 'closed', 'gone'])
    await flick(() => {
      flushSync(() => {
        render({ disabled: true })
      })
    })
    expect(told.at(-1)).equals('gone')
    expect(told.filter(word => word === 'gone')).has.length(1)
    expect(drawn()).has.length(0)
    await act(async () => {
      render({ disabled: false })
    })
    // Taken off the page while it leaves, and before a panel was drawn.
    told.length = 0
    await click('More')
    await click('More')
    await act(async () => {
      root!.unmount()
    })
    expect(told).deep.equals(['open', 'drawn', 'closed', 'gone'])
    root = undefined
    told.length = 0
    await mount(false, false, false, undefined, {
      onPanels: on => told.push(on ? 'drawn' : 'gone')
    })
    await flick(() => {
      flushSync(() => {
        root!.unmount()
      })
    })
    root = undefined
    expect(told).deep.equals(['drawn', 'gone'])
  })

  it('eases its border and the ring round it with the menu, and leaves the outline to the browser', async () => {
    await mount()
    const { style } = button('More')
    const { accent } = SCORING_MENU
    const colour = (value: string): string => {
      const swatch = document.createElement('div')
      swatch.style.color = value
      return swatch.style.color
    }
    const ring = (value: string): string =>
      `0 0 0 1px ${value}, 0 4px 3px rgba(0, 0, 0, 0.4)`
    const eased = (ms: number): string =>
      `${ms}ms cubic-bezier(0.2, 0.9, 0.3, 1)`
    for (const [open, border, round, ms] of [
      [false, CONTROL_COLORS.more.border, 'transparent', 120],
      [true, accent, accent, 160],
      [false, CONTROL_COLORS.more.border, 'transparent', 120]
    ] as const) {
      expect(button('More').getAttribute('aria-expanded')).equals(String(open))
      expect(colour(style.borderColor)).equals(colour(border))
      expect(style.boxShadow).equals(ring(round))
      expect(style.transition).equals(
        `border-color ${eased(ms)}, box-shadow ${eased(ms)}, opacity ${eased(120)}`
      )
      expect(style.outline).equals('')
      await click('More')
    }
  })
})

describe('More under a game’s rules', () => {
  const iPride = (state: ScoringState): void => {
    state.session.gameData.rules = rulesForGame({
      homeRules: ipride({ homeRunLimit: 1, fielders: 9 }),
      awayRules: ipride({ homeRunLimit: 1, fielders: 9 })
    })
  }
  it('places Pitch Hit Batter’s Ball / Strike where its row and it will stand while they grow in on web', async function () {
    const saved = Object.getOwnPropertyDescriptor(window, 'innerHeight')
    await mount(false, true, true, iPride)
    await click('More')
    // The panels' own prototype, nearest to them, so nothing else's stub of
    // a box comes between: the submenu is drawn only once it opens.
    const panels: object = Object.getPrototypeOf(button('More scoring actions'))
    const panelBounds = Object.getOwnPropertyDescriptor(
      panels,
      'getBoundingClientRect'
    )
    // Each panel stands at its settled place and size while only the look
    // inside it grows (`MenuPanel`): the menu 400 px tall above its bottom,
    // its row 200 px from its top, the submenu 300 px tall, in a window
    // 1000 px tall. The row's own box, drawn mid-growth, is not read.
    let bottom = 600
    const rects: Record<string, () => DOMRect> = {
      'More scoring actions': () =>
        new window.DOMRect(0, bottom - 400, 160, 400),
      'Pitch hit batter': () => new window.DOMRect(170, 0, 160, 300)
    }
    const stand = (): void => {
      const item = button('Pitch Hit Batter')
      Object.defineProperty(item, 'offsetTop', {
        configurable: true,
        value: 200
      })
      item.getBoundingClientRect = () =>
        new window.DOMRect(0, bottom - 0.3 * 200, 160, 0.3 * 44)
    }
    Object.defineProperty(window, 'innerHeight', {
      configurable: true,
      value: 1000
    })
    Object.defineProperty(panels, 'getBoundingClientRect', {
      configurable: true,
      writable: true,
      value(this: Element): DOMRect {
        const rect = rects[this.getAttribute('aria-label') ?? '']
        return rect == null
          ? Reflect.apply(
              Reflect.get(
                Object.getPrototypeOf(panels),
                'getBoundingClientRect'
              ),
              this,
              []
            )
          : rect()
      }
    })
    try {
      stand()
      await click('Pitch Hit Batter')
      expect(button('Pitch hit batter').style.top).equals('400px')
      await click('Dismiss More')
      // Low enough that the submenu meets the window's foot: kept 8 px
      // above it by its full height.
      bottom = 1100
      await click('More')
      stand()
      await click('Pitch Hit Batter')
      expect(button('Pitch hit batter').style.top).equals(`${1000 - 300 - 8}px`)
      await click('Dismiss More')
    } finally {
      for (const [target, key, descriptor] of [
        [window, 'innerHeight', saved],
        [panels, 'getBoundingClientRect', panelBounds]
      ] as const)
        if (descriptor != null) Object.defineProperty(target, key, descriptor)
        else Reflect.deleteProperty(target, key)
    }
  })
  for (const native of [false, true]) {
    it(`hides what the rules turn off, names Pitch Hit Batter and opens its Ball / Strike on ${native ? 'native' : 'web'}`, async () => {
      await mount(native, true, true, iPride)
      await click('More')
      for (const off of ['Balk', 'Wild Pitch', 'Passed Ball', 'Hit by Pitch'])
        expect(onShow(`[aria-label="${off}"]`), off).equals(null)
      expect(button('Illegal Pitch').textContent).includes('IP')
      expect(button('Batter Hit by Own Ball').textContent).includes('OUT')
      expect(button('Pitch Hit Batter').textContent).includes('HBP')
      await click('Pitch Hit Batter')
      expect(inputs).has.length(0)
      expect(button('Ball').textContent).includes('B')
      expect(button('Strike (in zone)').textContent).includes('K')
      await click('Strike (in zone)')
      expect(inputs.pop()).deep.equals({
        action: 'Hit by Pitch',
        inZone: true
      })
      await click('More')
      await click('Illegal Pitch')
      expect(inputs.pop()).deep.equals({ action: 'Illegal Pitch' })
      await click('More')
      await click('Batter Hit by Own Ball')
      expect(inputs.pop()).deep.equals({ action: 'Batter Hit by Own Ball' })
    })
    it(`keeps Baseball’s rows: no Illegal Pitch, no own ball, Hit by Pitch chosen at once on ${native ? 'native' : 'web'}`, async () => {
      await mount(native, true, true)
      await click('More')
      expect(button('Balk')).not.equals(null)
      for (const off of [
        'Illegal Pitch',
        'Batter Hit by Own Ball',
        'Pitch Hit Batter'
      ])
        expect(onShow(`[aria-label="${off}"]`), off).equals(null)
      await click('Hit by Pitch')
      expect(inputs.pop()).deep.equals({ action: 'Hit by Pitch' })
    })
  }
})

describe('the phone More button, between dim and lit', () => {
  let restoreMotion: (() => void) | undefined
  afterEach(() => {
    restoreMotion?.()
    restoreMotion = undefined
  })
  it(
    'eases both ways, disabled at once, and stays lit under its own menu',
    steadily(async () => {
      restoreMotion = preferMotion(false)
      const change = await mount(true)
      const draw = async (disabled: boolean): Promise<void> => {
        await act(async () => {
          change({ disabled })
        })
      }
      const trigger = button('More')
      expect(strengthOf(trigger)).equals(1)
      await draw(true)
      expect(trigger.getAttribute('aria-disabled')).equals('true')
      expect(strengthOf(trigger)).greaterThan(0.9)
      await click('More')
      expect(onShow('[role="menu"]')).equals(null)
      expectWay(await framesOf(() => strengthOf(trigger)), 1, 0.5)
      await draw(false)
      expect(strengthOf(trigger)).lessThan(0.6)
      // It opens in that same frame, its panel outside the button's fade.
      await click('More')
      const panel = onShow('[role="menu"]')!
      const dimmed = trigger.closest<HTMLElement>('[style*="opacity"]')!
      expect(dimmed.contains(panel)).equals(false)
      expectWay(await framesOf(() => strengthOf(trigger)), 0.5, 1)
      expect(strengthOf(panel)).equals(1)
    })
  )
})
