import { expect } from 'chai'
import { afterEach, beforeEach, describe, it } from 'mocha'
import React from 'react'
import { createRoot, type Root } from 'react-dom/client'

import { menuRows } from '../../test/menuRows'
import { act } from '../../test/settledAct'
import { scoringSurface } from '../theme/scoringSurface'
import type { DoublePlayKind, DoublePlayRow } from './doublePlay'
import { OutcomeControls } from './OutcomeControls'
import { OutcomePicker, PRIMARY_OUTCOMES } from './OutcomePicker'
import { OutcomePicker as NativePicker } from './OutcomePicker.native'
let root: Root | undefined
function button(label: string): HTMLElement {
  const node = document.querySelector<HTMLElement>(`[aria-label="${label}"]`)
  expect(node, label).not.equals(null)
  return node!
}
async function click(label: string): Promise<void> {
  await act(async () => {
    button(label).click()
  })
}
async function mount(onChoose: (outcome: string) => void): Promise<void> {
  const node = document.createElement('div')
  document.body.appendChild(node)
  root = createRoot(node)
  await act(async () => {
    root!.render(
      <OutcomePicker
        disabled={false}
        onChoose={onChoose}
        onActive={() => undefined}
      />
    )
  })
}
afterEach(async function () {
  await act(async () => {
    root?.unmount()
  })
  root = undefined
})
describe('ball-in-play outcome menu', function () {
  it('keeps tap priority, toggles the left submenu and accepts only leaves', async function () {
    const chosen: string[] = []
    await mount(outcome => {
      chosen.push(outcome)
    })
    await click('Swing in Play')
    expect(
      Array.from(document.querySelectorAll('[data-outcome]')).map(node =>
        node.getAttribute('aria-label')
      )
    ).deep.equals([...PRIMARY_OUTCOMES])
    expect(document.querySelector('[aria-label="Batter Interference"]')).equals(
      null
    )
    await click('Batter Out')
    expect(
      Array.from(
        button('Batter Out options').querySelectorAll('[data-outcome]')
      ).map(n => n.getAttribute('data-outcome'))
    ).deep.equals([
      'Ground Out',
      'Out at First',
      'Ball Caught',
      'Batter Interference'
    ])
    expect(button('Ground Out')).not.equals(null)
    expect(chosen).has.length(0)
    await click('Batter Out')
    expect(document.querySelector('[aria-label="Ground Out"]')).equals(null)
    await click('Batter Out')
    await click('Ground Out')
    expect(chosen).deep.equals(['Ground Out'])
    for (const label of [
      'Single',
      'Double',
      'Triple',
      'Home Run',
      "Fielder's Choice",
      'Error',
      'Out at First',
      'Batter Interference'
    ]) {
      await click('Swing in Play')
      if (label === 'Out at First' || label === 'Batter Interference')
        await click('Batter Out')
      await click(label)
    }
    expect(chosen).has.length(9)
    expect(chosen.at(-2)).equals('Out at First')
    await click('Swing in Play')
    await click('Swing in Play')
    expect(document.querySelector('[role="menu"]')).equals(null)
    await click('Swing in Play')
    await act(async () => {
      button('Swing in Play').dispatchEvent(
        new window.KeyboardEvent('keydown', { key: 'Escape', bubbles: true })
      )
    })
    expect(document.querySelector('[role="menu"]')).equals(null)
  })
  it('reverses drag priority, keeps the gap open and cancels interrupted releases without an action', async function () {
    const chosen: string[] = []
    await mount(outcome => {
      chosen.push(outcome)
    })
    let hit: Element[] = []
    const rows = menuRows(() => hit[0])
    const pointer = async (
      type: string,
      x: number,
      y: number
    ): Promise<void> => {
      rows.at(x, y)
      await act(async () => {
        const event = new window.MouseEvent(type, {
          bubbles: true,
          button: 0,
          clientX: x,
          clientY: y
        })
        Object.defineProperty(event, 'pointerId', { value: 1 })
        button('Swing in Play').dispatchEvent(event)
      })
    }
    try {
      await pointer('pointerdown', 900, 800)
      await pointer('pointermove', 900, 700)
      expect(
        Array.from(document.querySelectorAll('[data-outcome]')).map(node =>
          node.getAttribute('aria-label')
        )
      ).deep.equals([...PRIMARY_OUTCOMES].reverse())
      hit = [button('Batter Out')]
      await pointer('pointermove', 900, 680)
      expect(button('Ball Caught')).not.equals(null)
      hit = []
      await pointer('pointermove', 700, 680)
      expect(button('Ball Caught')).not.equals(null)
      hit = [button('Single')]
      await pointer('pointermove', 900, 640)
      expect(document.querySelector('[aria-label="Ball Caught"]')).equals(null)
      hit = [button('Batter Out')]
      await pointer('pointermove', 900, 680)
      hit = [button('Batter Interference')]
      await pointer('pointermove', 200, 680)
      await pointer('pointerup', 200, 680)
      expect(chosen).deep.equals(['Batter Interference'])
      // Consume the browser's post-drag click; it must not reopen the menu.
      await click('Swing in Play')
      expect(document.querySelector('[role="menu"]')).equals(null)
      hit = []
      await pointer('pointerdown', 900, 800)
      await pointer('pointermove', 900, 700)
      await pointer('pointercancel', 900, 700)
      expect(chosen).has.length(1)
      await pointer('pointerdown', 900, 800)
      await pointer('pointermove', 900, 700)
      await pointer('lostpointercapture', 900, 700)
      expect(document.querySelector('[role="menu"]')).equals(null)
      await act(async () => {
        root!.render(
          <NativePicker
            disabled
            onChoose={() => undefined}
            onActive={() => undefined}
          />
        )
      })
      expect(button('Swing in Play').getAttribute('aria-disabled')).equals(
        'true'
      )
      await act(async () => {
        root!.render(
          <NativePicker
            contactKind="bunt"
            disabled
            onChoose={() => undefined}
            onActive={() => undefined}
          />
        )
      })
      expect(button('Bunt in Play').getAttribute('aria-disabled')).equals(
        'true'
      )
    } finally {
      rows.restore()
    }
  })
  it('keeps the submenu open across a row a diagonal crosses on its way, and closes it once the pointer rests there', async function () {
    const chosen: string[] = []
    await mount(outcome => {
      chosen.push(outcome)
    })
    let hit: Element[] = []
    const rows = menuRows(() => hit[0])
    const pointer = async (
      type: string,
      x: number,
      y: number
    ): Promise<void> => {
      rows.at(x, y)
      await act(async () => {
        const event = new window.MouseEvent(type, {
          bubbles: true,
          button: 0,
          clientX: x,
          clientY: y
        })
        Object.defineProperty(event, 'pointerId', { value: 1 })
        button('Swing in Play').dispatchEvent(event)
      })
    }
    const outPanelAt = (): void => {
      // The submenu to the main panel's left: its near edge at x 600.
      const panel = new window.DOMRect(400, 600, 200, 260)
      button('Batter Out options').getBoundingClientRect = () => panel
    }
    try {
      await pointer('pointerdown', 900, 800)
      await pointer('pointermove', 900, 700)
      hit = [button('Batter Out')]
      await pointer('pointermove', 900, 680)
      outPanelAt()
      // Down and left towards Ground Out, across Single.
      hit = [button('Single')]
      await pointer('pointermove', 850, 700)
      expect(button('Ball Caught')).not.equals(null)
      hit = [button('Ground Out')]
      await pointer('pointermove', 580, 700)
      await pointer('pointerup', 580, 700)
      expect(chosen).deep.equals(['Ground Out'])

      // Resting on a crossed row: once the grace runs out, the submenu goes.
      await click('Swing in Play')
      hit = []
      await pointer('pointerdown', 900, 800)
      await pointer('pointermove', 900, 700)
      hit = [button('Batter Out')]
      await pointer('pointermove', 900, 680)
      outPanelAt()
      hit = [button('Single')]
      await pointer('pointermove', 850, 700)
      expect(button('Ball Caught')).not.equals(null)
      const until = Date.now() + 2000
      while (document.querySelector('[aria-label="Ball Caught"]') != null) {
        expect(Date.now(), 'the submenu outlived its grace').lessThan(until)
        await act(async () => {
          await new Promise(resolve => setTimeout(resolve, 20))
        })
      }
      await pointer('pointerup', 850, 700)
      expect(chosen).deep.equals(['Ground Out', 'Single'])

      // A row reached heading away from the submenu closes it at once.
      await click('Swing in Play')
      hit = []
      await pointer('pointerdown', 900, 800)
      await pointer('pointermove', 900, 700)
      hit = [button('Batter Out')]
      await pointer('pointermove', 900, 680)
      outPanelAt()
      hit = [button('Single')]
      await pointer('pointermove', 900, 640)
      expect(document.querySelector('[aria-label="Ball Caught"]')).equals(null)
      await pointer('pointercancel', 900, 640)

      // Once the pointer has reached the submenu, the aim has arrived: coming
      // back onto a main row, even inside the old aim, closes it at once.
      await click('Swing in Play')
      hit = []
      await pointer('pointerdown', 900, 800)
      await pointer('pointermove', 900, 700)
      hit = [button('Batter Out')]
      await pointer('pointermove', 900, 680)
      outPanelAt()
      hit = [button('Ground Out')]
      await pointer('pointermove', 580, 700)
      hit = [button('Single')]
      await pointer('pointermove', 700, 720)
      expect(document.querySelector('[aria-label="Ball Caught"]')).equals(null)
      await pointer('pointerup', 700, 720)
      expect(chosen).deep.equals(['Ground Out', 'Single', 'Single'])

      // The submenu's header, level with Batter Out, is on the submenu too,
      // though no out type lies under it.
      await click('Swing in Play')
      hit = []
      await pointer('pointerdown', 900, 800)
      await pointer('pointermove', 900, 700)
      hit = [button('Batter Out')]
      await pointer('pointermove', 900, 680)
      outPanelAt()
      hit = []
      await pointer('pointermove', 560, 610)
      hit = [button('Single')]
      await pointer('pointermove', 700, 720)
      expect(document.querySelector('[aria-label="Ball Caught"]')).equals(null)
      await pointer('pointercancel', 700, 720)
    } finally {
      rows.restore()
    }
  })
})

const px = (value: string): number => Number.parseFloat(value)
/**
 * Lays the picker out in a deck at the bottom of a field column: the window
 * is `width`×`height`, the column `column` wide from its left edge, the deck
 * 8 inside it with its top at `deckTop`, and Swing in Play its rightmost
 * fifth.
 */
async function inDeck(
  width: number,
  height: number,
  column: number,
  deckTop: number
): Promise<{ deck: DOMRect; restore: () => void }> {
  const saved = {
    innerWidth: Object.getOwnPropertyDescriptor(window, 'innerWidth'),
    innerHeight: Object.getOwnPropertyDescriptor(window, 'innerHeight')
  }
  Object.defineProperty(window, 'innerWidth', {
    configurable: true,
    value: width
  })
  Object.defineProperty(window, 'innerHeight', {
    configurable: true,
    value: height
  })
  const node = document.createElement('div')
  node.dataset.testid = 'scoring-deck'
  document.body.appendChild(node)
  const deck = new window.DOMRect(8, deckTop, column - 16, 120)
  node.getBoundingClientRect = () => deck
  root = createRoot(node)
  await act(async () => {
    root!.render(
      <OutcomePicker
        disabled={false}
        onChoose={() => undefined}
        onActive={() => undefined}
      />
    )
  })
  const fifth = (deck.width - 24) / 5
  button('Swing in Play').getBoundingClientRect = () =>
    new window.DOMRect(deck.right - fifth, deckTop, fifth, 120)
  return {
    deck,
    restore: () => {
      for (const key of ['innerWidth', 'innerHeight'] as const) {
        const descriptor = saved[key]
        if (descriptor != null) Object.defineProperty(window, key, descriptor)
        else Reflect.deleteProperty(window, key)
      }
      node.remove()
    }
  }
}
/** The rows drawn lit, by their label's colour. */
function lit(): string[] {
  const swatch = document.createElement('i')
  swatch.style.color = scoringSurface.activeText
  return Array.from(
    document.querySelectorAll('[data-testid="scoring-menu-label"]')
  )
    .filter(
      label => window.getComputedStyle(label).color === swatch.style.color
    )
    .map(label => label.textContent ?? '')
}

describe('ball-in-play outcome menu under a mouse or the keyboard', function () {
  it('lights the row the mouse is over or the keyboard is on, in the menu and its submenu', async function () {
    await mount(() => undefined)
    await click('Swing in Play')
    await click('Batter Out')
    const mouse = async (type: string, label: string): Promise<void> => {
      await act(async () => {
        button(label).dispatchEvent(
          new window.MouseEvent(type, { bubbles: true })
        )
      })
    }
    for (const label of ['Single', 'Ball Caught']) {
      await mouse('pointerover', label)
      expect(lit(), 'under the mouse').deep.equals([label])
      await mouse('pointerout', label)
      expect(lit(), 'the mouse gone').deep.equals([])
      await act(async () => {
        button(label).focus()
      })
      expect(lit(), 'on the keyboard').deep.equals([label])
      await act(async () => {
        button(label).blur()
      })
      expect(lit(), 'the keyboard gone').deep.equals([])
    }
  })
})

describe('ball-in-play outcome menu over the deck', function () {
  it('opens above the deck in the field column beside a side column', async function () {
    // 1366×1024: a 1006-wide field column beside the 360 side column.
    const { deck, restore } = await inDeck(1366, 1024, 1006, 880)
    try {
      await click('Swing in Play')
      const panel = button('Swing in Play outcomes')
      const right = 1366 - px(panel.style.right)
      expect(right).equals(deck.right)
      expect(right).at.most(1006)
      expect(1024 - px(panel.style.bottom)).equals(deck.top - 8)
      expect(px(panel.style.width)).equals(230)
      expect(right - px(panel.style.width)).at.least(deck.left)
      const scroller = panel.firstElementChild!.firstElementChild as HTMLElement
      expect(scroller.style.maxHeight).equals(
        `calc(100dvh - ${1024 - 880 + 20}px)`
      )
      await click('Batter Out')
      const out = button('Batter Out options')
      const left = px(out.style.left)
      expect(left).at.least(deck.left)
      expect(left + px(out.style.width)).at.most(right - 230 - 8)
      expect(px(out.style.top) + 160).at.most(deck.top - 8)
    } finally {
      restore()
    }
  })
  it('keeps the phone menu directly above the deck', async function () {
    // 393×852 web: the deck under the catcher card, the log below it.
    const { deck, restore } = await inDeck(393, 852, 393, 541.12)
    try {
      await click('Swing in Play')
      const panel = button('Swing in Play outcomes')
      expect(393 - px(panel.style.right)).equals(deck.right)
      expect(852 - px(panel.style.bottom)).closeTo(deck.top - 8, 0.01)
      expect(px(panel.style.width)).closeTo(393 * 0.46, 0.01)
      await click('Batter Out')
      expect(px(button('Batter Out options').style.left)).at.least(deck.left)
      // A resize while open moves it with the deck.
      deck.y = 500
      await act(async () => {
        window.dispatchEvent(new window.Event('resize'))
      })
      expect(852 - px(panel.style.bottom)).equals(492)
    } finally {
      restore()
    }
  })
})

describe('the phone in-play control', () => {
  async function mountNative(
    props: Partial<React.ComponentProps<typeof NativePicker>>,
    chosen: string[],
    active: boolean[]
  ): Promise<void> {
    const node = document.createElement('div')
    document.body.appendChild(node)
    root = createRoot(node)
    await act(async () => {
      root!.render(
        <NativePicker
          disabled={false}
          onChoose={value => chosen.push(value)}
          onActive={value => active.push(value)}
          {...props}
        />
      )
    })
  }
  it('opens the outcomes on a tap and records the one chosen', async () => {
    const chosen: string[] = []
    const active: boolean[] = []
    await mountNative({}, chosen, active)
    expect(document.querySelector('[aria-label="Single"]')).equals(null)
    await click('Swing in Play')
    expect(active).deep.equals([true])
    for (const value of PRIMARY_OUTCOMES) expect(button(value)).not.equals(null)
    await click('Double')
    expect(chosen).deep.equals(['Double'])
    expect(active).deep.equals([true, false])
    expect(document.querySelector('[aria-label="Single"]')).equals(null)
  })
  it('opens how the batter was put out beside Batter Out', async () => {
    const chosen: string[] = []
    await mountNative({}, chosen, [])
    await click('Swing in Play')
    expect(document.querySelector('[aria-label="Ball Caught"]')).equals(null)
    await click('Batter Out')
    await click('Batter Out')
    expect(document.querySelector('[aria-label="Ball Caught"]')).equals(null)
    await click('Batter Out')
    await click('Ball Caught')
    expect(chosen).deep.equals(['Ball Caught'])
  })
  for (const contactKind of ['swing', 'bunt'] as const)
    it(`lists Ground Out, Out at First, Ball Caught and Batter Interference under Batter Out on a ${contactKind}`, async () => {
      const chosen: string[] = []
      await mountNative({ contactKind }, chosen, [])
      await click(`${contactKind === 'bunt' ? 'Bunt' : 'Swing'} in Play`)
      await click('Batter Out')
      const rows = [
        'Ground Out',
        'Out at First',
        'Ball Caught',
        'Batter Interference'
      ]
      for (const row of rows) expect(button(row)).not.equals(null)
      const order = Array.from(
        document.querySelectorAll<HTMLElement>('[aria-label]')
      )
        .map(node => node.getAttribute('aria-label'))
        .filter(label => rows.includes(label!))
      expect(order).deep.equals(rows)
      await click('Out at First')
      expect(chosen).deep.equals(['Out at First'])
    })
  it("offers a bunt no home run, and no fielder's choice with the bases empty", async () => {
    await mountNative({ contactKind: 'bunt', hasRunners: false }, [], [])
    await click('Bunt in Play')
    expect(document.querySelector('[aria-label="Home Run"]')).equals(null)
    expect(document.querySelector(`[aria-label="Fielder's Choice"]`)).equals(
      null
    )
    expect(button('Single')).not.equals(null)
    await click('Dismiss outcomes')
  })
  it('closes when it is disabled or cancelled', async () => {
    const chosen: string[] = []
    const active: boolean[] = []
    await mountNative({}, chosen, active)
    await click('Swing in Play')
    await click('Dismiss outcomes')
    expect(document.querySelector('[aria-label="Single"]')).equals(null)
    await click('Swing in Play')
    await act(async () => {
      root!.render(
        <NativePicker
          disabled
          onChoose={value => chosen.push(value)}
          onActive={value => active.push(value)}
        />
      )
    })
    expect(document.querySelector('[aria-label="Single"]')).equals(null)
    await click('Swing in Play')
    expect(document.querySelector('[aria-label="Single"]')).equals(null)
    expect(chosen).deep.equals([])
    expect(active.at(-1)).equals(false)
  })
})

describe('the phone in-play control under a finger', () => {
  /** The panels as the phone lays them out, on the screen. */
  const PANELS: Record<string, [number, number, number, number]> = {
    'Swing in Play': [800, 760, 100, 60],
    'Swing in Play outcomes': [700, 300, 200, 200],
    'Batter Out options': [480, 420, 200, 206]
  }
  const ROW = 44
  const BORDER = 1
  type Laid = HTMLElement & {
    __reactLayoutHandler?: (event: object) => void
  }
  // eslint-disable-next-line @typescript-eslint/unbound-method -- Called on each element below.
  const box = window.Element.prototype.getBoundingClientRect
  beforeEach(() => {
    window.HTMLElement.prototype.getBoundingClientRect = function (
      this: HTMLElement
    ): DOMRect {
      const at = PANELS[this.getAttribute('aria-label') ?? '']
      return at == null ? box.call(this) : new window.DOMRect(...at)
    }
  })
  afterEach(() => {
    delete (window.HTMLElement.prototype as Partial<HTMLElement>)
      .getBoundingClientRect
  })

  /** The element whose layout a menu row reports. */
  function placed(label: string): Laid {
    let node: Laid | null = button(label)
    while (node != null && node.__reactLayoutHandler == null)
      node = node.parentElement
    return node!
  }
  /** Lays `labels` out one under another, `from` points down their panel. */
  async function layOut(labels: string[], from: number): Promise<void> {
    await act(async () => {
      for (const [index, label] of labels.entries())
        placed(label).__reactLayoutHandler!({
          nativeEvent: {
            layout: { x: 0, y: from + index * ROW, width: 198, height: ROW }
          }
        })
      // The panel's own place is measured a moment after it opens.
      await new Promise(resolve => setTimeout(resolve, 20))
    })
  }
  type Handler = (event: object) => void
  /** The drag on the trigger, as Gesture Handler reports it. */
  async function finger(
    handler: 'onBegin' | 'onActivate' | 'onUpdate' | 'onFinalize',
    x: number,
    y: number
  ): Promise<void> {
    interface Fiber {
      return: Fiber | null
      memoizedProps: { gesture?: { config: Record<string, Handler> } } | null
    }
    const trigger = button('Swing in Play')
    const key = Object.keys(trigger).find(k => k.startsWith('__reactFiber'))!
    let fiber: Fiber | null = (trigger as unknown as Record<string, Fiber>)[key]
    while (fiber != null && fiber.memoizedProps?.gesture == null)
      fiber = fiber.return
    const { config } = fiber!.memoizedProps!.gesture!
    await act(async () => {
      config[handler]({ absoluteX: x, absoluteY: y, canceled: false })
      await new Promise(resolve => setTimeout(resolve, 20))
    })
  }
  /** Drags the menu open; its rows, nearest the finger last. */
  async function dragOpen(chosen: string[]): Promise<string[]> {
    const host = document.createElement('div')
    document.body.appendChild(host)
    root = createRoot(host)
    await act(async () => {
      root!.render(
        <NativePicker
          disabled={false}
          onChoose={value => chosen.push(value)}
          onActive={() => undefined}
        />
      )
    })
    await finger('onBegin', 850, 780)
    await finger('onActivate', 850, 740)
    const rows = [...PRIMARY_OUTCOMES].reverse()
    await layOut(rows, 0)
    return rows
  }
  /** The middle of row `index` of a panel whose rows start at `top`. */
  const middle = (top: number, index: number): number =>
    top + BORDER + index * ROW + ROW / 2

  it('keeps the view that names each panel in the phone’s tree, though it draws nothing itself', async () => {
    interface Fiber {
      return: Fiber | null
      memoizedProps: { accessibilityLabel?: string; collapsable?: boolean }
    }
    const rows = await dragOpen([])
    await finger('onUpdate', 850, middle(300, rows.indexOf('Batter Out')))
    for (const name of ['Swing in Play outcomes', 'Batter Out options']) {
      const panel = button(name)
      const key = Object.keys(panel).find(k => k.startsWith('__reactFiber'))!
      let fiber: Fiber | null = (panel as unknown as Record<string, Fiber>)[key]
      while (fiber != null && fiber.memoizedProps?.accessibilityLabel !== name)
        fiber = fiber.return
      expect(fiber?.memoizedProps.collapsable, name).equals(false)
    }
  })
  it('chooses the row the finger is let go on, where the panel and its layout put it', async () => {
    const chosen: string[] = []
    const rows = await dragOpen(chosen)
    await finger('onUpdate', 850, middle(300, 2))
    expect(lit()).deep.equals([rows[2]])
    await finger('onUpdate', 850, middle(300, 1))
    expect(lit()).deep.equals([rows[1]])
    await finger('onFinalize', 850, middle(300, 1))
    expect(chosen).deep.equals([rows[1]])
  })
  it('follows the rows as the panel scrolls, and leaves the submenu beside it in place', async () => {
    const chosen: string[] = []
    const rows = await dragOpen(chosen)
    await finger('onUpdate', 850, middle(300, 1))
    expect(lit()).deep.equals([rows[1]])
    const scroller = placed(rows[0]).parentElement!.parentElement!
    await act(async () => {
      scroller.scrollTop = 3 * ROW
      scroller.dispatchEvent(new window.Event('scroll'))
    })
    await finger('onUpdate', 850, middle(300, 1))
    expect(lit()).deep.equals([rows[4]])

    const out = rows.indexOf('Batter Out')
    await finger('onUpdate', 850, middle(300, out - 3))
    const outs = [
      'Ground Out',
      'Out at First',
      'Ball Caught',
      'Batter Interference'
    ]
    const header = 26
    await layOut(outs, header)
    await finger('onUpdate', 580, middle(420 + header, 2))
    expect(lit()).deep.equals(['Ball Caught'])
    await finger('onFinalize', 580, middle(420 + header, 2))
    expect(chosen).deep.equals(['Ball Caught'])
  })
})

describe('swing and bunt paired controls', () => {
  it('owns one menu at a time, filters bunt/FC, and delivers contact identity', async () => {
    const node = document.createElement('div')
    document.body.appendChild(node)
    root = createRoot(node)
    const choices: string[] = []
    const active: boolean[] = []
    const render = async (
      disabled: boolean,
      hasRunners = false
    ): Promise<void> => {
      await act(async () => {
        root!.render(
          <OutcomeControls
            disabled={disabled}
            hasRunners={hasRunners}
            onActive={v => {
              active.push(v)
            }}
            onChoose={(outcome, kind) => {
              choices.push(`${kind}:${outcome}`)
            }}
          />
        )
      })
    }
    await render(false)
    for (const kind of ['Bunt', 'Swing']) {
      await click(`${kind} in Play`)
      expect(button(`${kind} in Play outcomes`)).not.equals(null)
      expect(
        (
          button(
            `${kind === 'Bunt' ? 'Swing' : 'Bunt'} in Play`
          ) as HTMLButtonElement
        ).disabled
      ).equals(true)
      expect(document.querySelector('[aria-label="Home Run"]') != null).equals(
        kind === 'Swing'
      )
      expect(document.querySelector('[aria-label="Fielder\'s Choice"]')).equals(
        null
      )
      await click('Single')
      expect(active.at(-1)).equals(false)
    }
    expect(choices).deep.equals(['bunt:Single', 'swing:Single'])
    await render(false, true)
    await click('Bunt in Play')
    await click("Fielder's Choice")
    for (const outcome of [
      'Ground Out',
      'Out at First',
      'Ball Caught',
      'Batter Interference'
    ]) {
      await click('Bunt in Play')
      await click('Batter Out')
      await click(outcome)
    }
    expect(choices.slice(-4)).deep.equals([
      'bunt:Ground Out',
      'bunt:Out at First',
      'bunt:Ball Caught',
      'bunt:Batter Interference'
    ])
    await click('Swing in Play')
    await click('Batter Out')
    await click('Out at First')
    expect(choices.at(-1)).equals('swing:Out at First')
    await click('Bunt in Play')
    await render(true)
    expect(document.querySelector('[role="menu"]')).equals(null)
    expect(active.at(-1)).equals(false)
    expect((button('Bunt in Play') as HTMLButtonElement).disabled).equals(true)
    await render(false)
    await click('Swing in Play')
    await click('Home Run')
    expect(choices.at(-1)).equals('swing:Home Run')
  })
})

describe('Double Play in Swing in Play and Bunt in Play', () => {
  const GROUND = ['6-4-3', '4-6-3', '5-4-3', '3-6-3', '1-6-3', '1-4-3']
  const ROWS: DoublePlayRow[] = [
    ...GROUND.map(key => ({
      key: key as DoublePlayKind,
      label: key,
      bases: [0, 1]
    })),
    { key: 'caught', label: 'Caught out', subtext: 'Did not tag' }
  ]
  async function mountWith(
    native: boolean,
    doublePlays: DoublePlayRow[],
    played: string[],
    chosen: string[] = []
  ): Promise<void> {
    const Picker = native ? NativePicker : OutcomePicker
    const node = document.createElement('div')
    document.body.appendChild(node)
    root = createRoot(node)
    await act(async () => {
      root!.render(
        <Picker
          disabled={false}
          doublePlays={doublePlays}
          onChoose={value => chosen.push(value)}
          onDoublePlay={kind => played.push(kind)}
          onActive={() => undefined}
        />
      )
    })
  }
  /** The labels of the rows in the panel labelled `panel`, top to bottom. */
  const rowsOf = (panel: string): string[] =>
    [...button(panel).querySelectorAll('[aria-label]')]
      .map(node => node.getAttribute('aria-label')!)
      .filter(label => label !== panel)
  for (const native of [false, true]) {
    const surface = native ? 'native' : 'web'
    it(`lists Double Play last on a tap, like Batter Out, and opens the double plays to its left on ${surface}`, async () => {
      const played: string[] = []
      const chosen: string[] = []
      await mountWith(native, ROWS, played, chosen)
      await click('Swing in Play')
      const rows = rowsOf('Swing in Play outcomes')
      expect(rows.at(-1)).equals('Double Play')
      expect(rows.at(-2)).equals('Error')
      // Batter Out's red OUT badge and its left chevron.
      const row = button('Double Play')
      expect(row.textContent).includes('OUT')
      expect(row.textContent).includes('‹')
      expect(row.querySelector('[data-testid="base-diamond"]')).equals(null)
      await click('Double Play')
      expect(rowsOf('Double play')).deep.equals([...GROUND, 'Caught out'])
      // Each ground row tags second and first; Caught out has no diamond.
      for (const kind of GROUND) {
        const diamond = button(kind).querySelector(
          '[data-testid="base-diamond"]'
        )
        expect(diamond, kind).not.equals(null)
        expect(
          diamond!.querySelectorAll('[data-testid="base-filled"]'),
          kind
        ).has.length(2)
        expect(
          diamond!.querySelectorAll('[data-testid="base-empty"]'),
          kind
        ).has.length(1)
      }
      expect(
        button('Caught out').querySelector('[data-testid="base-diamond"]')
      ).equals(null)
      expect(button('Caught out').textContent).includes('Did not tag')
      // One submenu at a time: Batter Out's takes the Double Play's place.
      await click('Batter Out')
      expect(document.querySelector('[aria-label="Double play"]')).equals(null)
      expect(button('Ground Out')).not.equals(null)
      await click('Double Play')
      expect(document.querySelector('[aria-label="Ground Out"]')).equals(null)
      // A second tap on the row closes its submenu.
      await click('Double Play')
      expect(document.querySelector('[aria-label="Double play"]')).equals(null)
      await click('Double Play')
      await click('6-4-3')
      expect(played).deep.equals(['6-4-3'])
      expect(chosen).deep.equals([])
      expect(document.querySelector('[aria-label="Single"]')).equals(null)
      await click('Swing in Play')
      await click('Double Play')
      await click('Caught out')
      expect(played).deep.equals(['6-4-3', 'caught'])
    })
    it(`hides Double Play, not dims it, when the bases allow none on ${surface}`, async () => {
      const played: string[] = []
      await mountWith(native, [], played)
      await click('Swing in Play')
      expect(rowsOf('Swing in Play outcomes').at(-1)).equals('Error')
      expect(document.querySelector('[aria-label="Double Play"]')).equals(null)
      await act(async () => {
        root?.unmount()
      })
      // Only Caught out, with a runner on 2nd alone.
      await mountWith(native, ROWS.slice(-1), played)
      await click('Swing in Play')
      await click('Double Play')
      expect(rowsOf('Double play')).deep.equals(['Caught out'])
      expect(played).deep.equals([])
    })
  }
  it('lists Double Play first when the web menu is dragged open, and chooses a double play on release', async () => {
    const played: string[] = []
    await mountWith(false, ROWS, played)
    let hit: Element[] = []
    const rows = menuRows(() => hit[0])
    const pointer = async (
      type: string,
      x: number,
      y: number
    ): Promise<void> => {
      rows.at(x, y)
      await act(async () => {
        const event = new window.MouseEvent(type, {
          bubbles: true,
          button: 0,
          clientX: x,
          clientY: y
        })
        Object.defineProperty(event, 'pointerId', { value: 1 })
        button('Swing in Play').dispatchEvent(event)
      })
    }
    try {
      await pointer('pointerdown', 900, 800)
      await pointer('pointermove', 900, 700)
      const labels = rowsOf('Swing in Play outcomes')
      expect(labels[0]).equals('Double Play')
      expect(labels.at(-1)).equals('Batter Out')
      hit = [button('Double Play')]
      await pointer('pointermove', 900, 300)
      expect(rowsOf('Double play')).has.length(7)
      // Released on its own row, nothing is chosen.
      await pointer('pointerup', 900, 300)
      expect(played).deep.equals([])
      await pointer('pointerdown', 900, 800)
      await pointer('pointermove', 900, 700)
      hit = [button('Double Play')]
      await pointer('pointermove', 900, 300)
      hit = [button('4-6-3')]
      await pointer('pointermove', 700, 320)
      await pointer('pointerup', 700, 320)
      expect(played).deep.equals(['4-6-3'])
      expect(document.querySelector('[aria-label="Double play"]')).equals(null)
    } finally {
      rows.restore()
    }
  })
  it('hands the contact on with the double play: a bunt from Bunt in Play', async () => {
    const played: Array<[string, string]> = []
    const node = document.createElement('div')
    document.body.appendChild(node)
    root = createRoot(node)
    await act(async () => {
      root!.render(
        <OutcomeControls
          disabled={false}
          doublePlays={ROWS}
          onChoose={() => undefined}
          onDoublePlay={(kind, contact) => played.push([kind, contact])}
          onActive={() => undefined}
        />
      )
    })
    await click('Bunt in Play')
    await click('Double Play')
    await click('4-6-3')
    await click('Swing in Play')
    await click('Double Play')
    await click('Caught out')
    expect(played).deep.equals([
      ['4-6-3', 'bunt'],
      ['caught', 'swing']
    ])
  })
})
