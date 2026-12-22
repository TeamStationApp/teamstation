import { expect } from 'chai'
import { afterEach, describe, it } from 'mocha'
import React, { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'

import { rulesForGame } from '../../common/gameRules/forGame'
import { PRESETS } from '../../common/gameRules/presets'
import { installFrameClock } from '../../test/frameClock'
import { onShow } from '../../test/onShow'
import { scoringSession } from '../../test/scoringSession'
import { changeTheme, ThemeProvider } from '../theme/ThemeContext'
import { tsBallpark } from '../theme/tsBallpark'
import { tsDark } from '../theme/tsDark'
import { gameFixture } from './isUnscoredGame.test'
import { MORE_GROUPS, type MoreInput } from './moreActions'
import { MoreMenu } from './MoreMenu'
import { MoreMenu as NativeMoreMenu } from './MoreMenu.native'
import { initialScoringState, scoringReducer } from './scoringMachine'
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
  edit?: (state: ScoringState) => void
): Promise<void> {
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
  await act(async () => {
    root!.render(
      <ThemeProvider>
        <Component
          state={state}
          disabled={false}
          onActive={() => undefined}
          onChoose={input => {
            inputs.push(input)
          }}
        />
      </ThemeProvider>
    )
  })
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
    await mount()
    await click('More')
    const parent = button('Put Batter on Base')
    let top = 230
    // Where its row stands in its panel, the panel at the window's top.
    Object.defineProperty(parent, 'offsetTop', {
      configurable: true,
      get: () => top
    })
    await click('Put Batter on Base')
    expect(button('Batter base').style.top).equals('230px')
    expect(
      parent.lastElementChild!.lastElementChild!.textContent?.endsWith('›')
    ).equals(true)
    expect(
      parent.querySelector('[data-testid="scoring-menu-label"]')
    ).not.equals(null)
    top = 10000
    await act(async () => {
      window.dispatchEvent(new window.Event('scroll'))
    })
    expect(Number.parseFloat(button('Batter base').style.top)).at.most(
      window.innerHeight - 8
    )
    top = -10
    await act(async () => {
      window.dispatchEvent(new window.Event('resize'))
    })
    expect(button('Batter base').style.top).equals('8px')
    await click('Dismiss More')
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
    // eslint-disable-next-line @typescript-eslint/unbound-method
    const saved = document.elementsFromPoint
    let hit: Element[] = []
    document.elementsFromPoint = () => hit
    const pointer = async (
      type: string,
      x: number,
      y: number
    ): Promise<void> => {
      await act(async () => {
        const event = new window.MouseEvent(type, {
          bubbles: true,
          button: 0,
          clientX: x,
          clientY: y
        })
        Object.defineProperty(event, 'pointerId', { value: 1 })
        button('More').dispatchEvent(event)
      })
    }
    try {
      await pointer('pointerdown', 50, 800)
      await pointer('pointermove', 50, 700)
      hit = [button('Hit by Pitch')]
      await pointer('pointermove', 50, 680)
      await pointer('pointerup', 50, 680)
      expect(inputs.pop()?.action).equals('Hit by Pitch')
      // iOS Safari can omit the synthetic click after captured release.
      // The next real tap must still open More on its first press.
      await pointer('pointerdown', 50, 800)
      await pointer('pointerup', 50, 800)
      await click('More')
      expect(button('Hit by Pitch')).not.equals(null)
      await click('Dismiss More')
      hit = []
      await pointer('pointerdown', 50, 800)
      await pointer('pointermove', 50, 700)
      await pointer('pointermove', 500, 600)
      await pointer('pointerup', 500, 600)
      expect(inputs).has.length(0)
      expect(onShow('[aria-label="Hit by Pitch"]')).equals(null)
      await click('More') // compatibility click is ignored
      expect(onShow('[role="menu"]')).equals(null)
      await pointer('pointerdown', 50, 800)
      await pointer('pointermove', 50, 700)
      await pointer('pointercancel', 50, 700)
      expect(onShow('[aria-label="Hit by Pitch"]')).equals(null)
      await click('More')
      await act(async () => {
        document.dispatchEvent(
          new window.KeyboardEvent('keydown', { key: 'Escape', bubbles: true })
        )
      })
      expect(onShow('[aria-label="Hit by Pitch"]')).equals(null)
    } finally {
      document.elementsFromPoint = saved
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
    // eslint-disable-next-line @typescript-eslint/unbound-method
    const saved = document.elementsFromPoint
    let list: HTMLElement | undefined
    // The second row comes under the pointer once the list has scrolled 10.
    document.elementsFromPoint = () =>
      list == null
        ? []
        : [button(list.scrollTop < 10 ? 'Hit by Pitch' : 'Put Batter on Base')]
    const clock = installFrameClock()
    const pointer = async (type: string, y: number): Promise<void> => {
      await act(async () => {
        const event = new window.MouseEvent(type, {
          bubbles: true,
          button: 0,
          clientX: 50,
          clientY: y
        })
        Object.defineProperty(event, 'pointerId', { value: 1 })
        button('More').dispatchEvent(event)
      })
    }
    const frame = async (ms: number): Promise<void> => {
      await act(async () => {
        clock.frame(ms)
      })
    }
    try {
      await pointer('pointerdown', 340)
      await pointer('pointermove', 320)
      const panel = button('More scoring actions')
      panel.getBoundingClientRect = () => new window.DOMRect(8, 12, 176, 200)
      list = panel.firstElementChild as HTMLElement
      expect(list.style.touchAction).equals('none')
      Object.defineProperty(list, 'clientHeight', { value: 200 })
      Object.defineProperty(list, 'scrollHeight', { value: 260 })
      await pointer('pointermove', 205)
      expect(onShow('[aria-label="Batter base"]')).equals(null)
      await frame(16)
      await frame(16)
      expect(list.scrollTop).closeTo(5, 1e-9)
      await frame(32)
      expect(list.scrollTop).closeTo(15, 1e-9)
      // Its submenu opens under the still pointer, as a move there opens it.
      expect(onShow('[aria-label="Batter base"]')).not.equals(null)
      expect(list.style.touchAction).equals('pan-y')
      for (let count = 0; count < 20; count++) await frame(16)
      expect(list.scrollTop).equals(60)
      await pointer('pointercancel', 205)
      expect(onShow('[role="menu"]')).equals(null)
      expect(inputs).has.length(0)
    } finally {
      clock.restore()
      document.elementsFromPoint = saved
    }
  })
})

describe('More drag boundary', () => {
  it('permits upward approach and the submenu bridge, then cancels a departed gesture permanently', async () => {
    await mount()
    // eslint-disable-next-line @typescript-eslint/unbound-method
    const saved = document.elementsFromPoint
    let hit: Element[] = []
    document.elementsFromPoint = () => hit
    const pointer = async (
      type: string,
      x: number,
      y: number
    ): Promise<void> => {
      await act(async () => {
        const e = new window.MouseEvent(type, {
          bubbles: true,
          button: 0,
          clientX: x,
          clientY: y
        })
        Object.defineProperty(e, 'pointerId', { value: 1 })
        button('More').dispatchEvent(e)
      })
    }
    try {
      for (const submenu of [false, true]) {
        hit = []
        await pointer('pointerdown', 50, 800)
        await pointer('pointermove', 50, 780)
        button('More scoring actions').getBoundingClientRect = () =>
          new window.DOMRect(8, 200, 176, 450)
        await pointer('pointermove', 50, 720)
        expect(button('Hit by Pitch')).not.equals(null)
        if (submenu) {
          hit = [button('Put Batter on Base')]
          await pointer('pointermove', 60, 300)
          button('Batter base').getBoundingClientRect = () =>
            new window.DOMRect(208, 300, 176, 132)
          hit = []
          await pointer('pointermove', 196, 320)
          expect(button('Batter base')).not.equals(null)
          hit = [button('First')]
          await pointer('pointermove', 250, 320)
          expect(button('Batter base')).not.equals(null)
        }
        hit = []
        await pointer('pointermove', 500, 150)
        expect(onShow('[role="menu"]')).equals(null)
        await pointer('pointermove', 50, 300)
        await pointer('pointerup', 50, 300)
        await click('More')
        expect(onShow('[role="menu"]')).equals(null)
        expect(inputs).has.length(0)
        await pointer('pointerdown', 50, 800)
        await pointer('pointerup', 50, 800)
        await click('More')
        expect(button('Hit by Pitch')).not.equals(null)
        await click('Dismiss More')
      }
    } finally {
      document.elementsFromPoint = saved
    }
  })
})

describe('More under a game’s rules', () => {
  const iPride = (state: ScoringState): void => {
    state.session.gameData.rules = rulesForGame({
      homeRules: {
        presetId: 'ipride.C',
        rules: { ...PRESETS['ipride.C'].rules, fielders: 9 }
      },
      awayRules: {
        presetId: 'ipride.C',
        rules: { ...PRESETS['ipride.C'].rules, fielders: 9 }
      }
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
