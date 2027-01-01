import { expect } from 'chai'
import { afterEach, describe, it } from 'mocha'
import React, { act, Profiler, useState } from 'react'
import { flushSync } from 'react-dom'
import { createRoot, type Root } from 'react-dom/client'
import { Platform } from 'react-native'
import { GestureHandlerRootView } from 'react-native-gesture-handler'

import { expectWay, framesOf, strengthOf } from '../../test/easedIn'
import { installFrameClock } from '../../test/frameClock'
import { preferMotion } from '../../test/gameFormDom'
import { allOnShow, onShow } from '../../test/onShow'
import { steadily } from '../../test/steadyClock'
import {
  createModalPresence,
  ModalPresenceProvider
} from '../components/modalPresence'
import { scoringSurface } from '../theme/scoringSurface'
import type { DoublePlayRow } from './doublePlay'
import { OutcomeControls } from './OutcomeControls'
import { OutcomePicker, PRIMARY_OUTCOMES } from './OutcomePicker'
import { OutcomePicker as NativePicker } from './OutcomePicker.native'
let root: Root | undefined
function button(label: string): HTMLElement {
  const node = onShow(`[aria-label="${label}"]`)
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

interface Drag {
  /** One pointer event on `trigger`, at a point or over a row's centre. */
  pointer: (
    type: string,
    at: [x: number, y: number] | string,
    trigger?: string
  ) => Promise<void>
  restore: () => void
}
const ROW = 44
/**
 * Lays the open menu out as a browser would settle it: 44-point rows, the
 * main panel at x 700 to 1000 with its last row ending at y 700, above a
 * button at y 800, and a submenu at x 400 to 600, y 600 to 960. The panels
 * read as that from their first frame, whatever their look is scaled to.
 * `carried` is how far down the scorer holds the main panel for a moment.
 */
function layOutMenu(carried: () => number = () => 0): Drag {
  // On HTMLElement's own prototype: another file's stub may have left a
  // getBoundingClientRect there, which would hide one put on Element's.
  const html = window.HTMLElement.prototype
  const saved = (
    ['getBoundingClientRect', 'offsetTop', 'offsetHeight'] as const
  ).map(key => [key, Object.getOwnPropertyDescriptor(html, key)] as const)
  const rows = (panel: Element): Element[] => [
    ...panel.querySelectorAll('[data-outcome]')
  ]
  Object.defineProperty(html, 'getBoundingClientRect', {
    configurable: true,
    value(this: Element) {
      // A panel on its way out has no role or name, and stands where it did.
      if (
        !(this instanceof window.HTMLElement) ||
        this.style.position !== 'fixed' ||
        rows(this).length === 0
      )
        return new window.DOMRect()
      const height = rows(this).length * ROW
      return this.querySelector('[data-outcome="Single"]') != null
        ? new window.DOMRect(700, 700 - height + carried(), 300, height)
        : new window.DOMRect(400, 600, 200, 360)
    }
  })
  Object.defineProperty(html, 'offsetTop', {
    configurable: true,
    get(this: HTMLElement) {
      return this.dataset.outcome == null
        ? 0
        : rows(this.parentElement!).indexOf(this) * ROW
    }
  })
  Object.defineProperty(html, 'offsetHeight', {
    configurable: true,
    get(this: HTMLElement) {
      return this.dataset.outcome == null ? 0 : ROW
    }
  })
  return {
    pointer: async (type, at, trigger = 'Swing in Play') => {
      let [x, y] = typeof at === 'string' ? [0, 0] : at
      if (typeof at === 'string') {
        const row = button(at)
        const panel = row.closest('[role="menu"]')!.getBoundingClientRect()
        x = panel.left + panel.width / 2
        y = panel.top + row.offsetTop + ROW / 2
      }
      await act(async () => {
        const event = new window.MouseEvent(type, {
          bubbles: true,
          button: 0,
          clientX: x,
          clientY: y
        })
        Object.defineProperty(event, 'pointerId', { value: 1 })
        button(trigger).dispatchEvent(event)
      })
    },
    restore: () => {
      for (const [key, descriptor] of saved)
        if (descriptor == null) Reflect.deleteProperty(html, key)
        else Object.defineProperty(html, key, descriptor)
    }
  }
}
async function wait(ms: number): Promise<void> {
  await act(async () => {
    await new Promise(resolve => setTimeout(resolve, ms))
  })
}

describe('ball-in-play outcome menu', function () {
  it('keeps tap priority, toggles the left submenu and accepts only leaves', async function () {
    const chosen: string[] = []
    await mount(outcome => {
      chosen.push(outcome)
    })
    await click('Swing in Play')
    expect(
      allOnShow('[data-outcome]').map(node => node.getAttribute('aria-label'))
    ).deep.equals([...PRIMARY_OUTCOMES])
    expect(onShow('[aria-label="Batter Interference"]')).equals(null)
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
    expect(onShow('[aria-label="Ground Out"]')).equals(null)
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
    expect(onShow('[role="menu"]')).equals(null)
    await click('Swing in Play')
    await act(async () => {
      button('Swing in Play').dispatchEvent(
        new window.KeyboardEvent('keydown', { key: 'Escape', bubbles: true })
      )
    })
    expect(onShow('[role="menu"]')).equals(null)
  })
  it('reverses drag priority, keeps the gap open and cancels interrupted releases without an action', async function () {
    const chosen: string[] = []
    await mount(outcome => {
      chosen.push(outcome)
    })
    const { pointer, restore } = layOutMenu()
    try {
      await pointer('pointerdown', [900, 800])
      await pointer('pointermove', [900, 700])
      expect(
        allOnShow('[data-outcome]').map(node => node.getAttribute('aria-label'))
      ).deep.equals([...PRIMARY_OUTCOMES].reverse())
      await pointer('pointermove', 'Batter Out')
      expect(button('Ball Caught')).not.equals(null)
      await pointer('pointermove', [650, 680])
      expect(button('Ball Caught')).not.equals(null)
      await pointer('pointermove', 'Single')
      expect(onShow('[aria-label="Ball Caught"]')).equals(null)
      await pointer('pointermove', 'Batter Out')
      await pointer('pointermove', 'Batter Interference')
      await pointer('pointerup', 'Batter Interference')
      expect(chosen).deep.equals(['Batter Interference'])
      // Consume the browser's post-drag click; it must not reopen the menu.
      await click('Swing in Play')
      expect(onShow('[role="menu"]')).equals(null)
      await pointer('pointerdown', [900, 800])
      await pointer('pointermove', [900, 700])
      await pointer('pointercancel', [900, 700])
      expect(chosen).has.length(1)
      await pointer('pointerdown', [900, 800])
      await pointer('pointermove', [900, 700])
      await pointer('lostpointercapture', [900, 700])
      expect(onShow('[role="menu"]')).equals(null)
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
      restore()
    }
  })
  it('scores nothing from a drag that Escape has cancelled', async function () {
    const chosen: string[] = []
    await mount(outcome => {
      chosen.push(outcome)
    })
    const { pointer, restore } = layOutMenu()
    try {
      await pointer('pointerdown', [900, 800])
      await pointer('pointermove', [900, 700])
      await pointer('pointermove', 'Single')
      const row = button('Single')
      const at: [number, number] = [
        850,
        row.closest('[role="menu"]')!.getBoundingClientRect().top +
          row.offsetTop +
          ROW / 2
      ]
      await act(async () => {
        button('Swing in Play').dispatchEvent(
          new window.KeyboardEvent('keydown', { key: 'Escape', bubbles: true })
        )
      })
      expect(onShow('[role="menu"]')).equals(null)
      // Still over the row, whose panel is on its way out.
      await pointer('pointermove', at)
      expect(row.isConnected).equals(true)
      await pointer('pointerup', at)
      expect(chosen).has.length(0)
      // Its click opens nothing, and the next press is a new one.
      await click('Swing in Play')
      expect(onShow('[role="menu"]')).equals(null)
      await pointer('pointerdown', [900, 800])
      await pointer('pointermove', [900, 700])
      await pointer('pointerup', 'Single')
      expect(chosen).deep.equals(['Single'])
    } finally {
      restore()
    }
  })
  it('keeps the submenu open across a row a diagonal crosses on its way, and closes it once the pointer rests there', async function () {
    const chosen: string[] = []
    await mount(outcome => {
      chosen.push(outcome)
    })
    const { pointer, restore } = layOutMenu()
    try {
      await pointer('pointerdown', [900, 800])
      await pointer('pointermove', [900, 700])
      await pointer('pointermove', 'Batter Out')
      // Down and left towards Ground Out, across Single.
      await pointer('pointermove', [760, 652])
      expect(button('Ball Caught')).not.equals(null)
      await pointer('pointermove', 'Ground Out')
      await pointer('pointerup', 'Ground Out')
      expect(chosen).deep.equals(['Ground Out'])

      // Resting on a crossed row: once the grace runs out, the submenu goes.
      await click('Swing in Play')
      await pointer('pointerdown', [900, 800])
      await pointer('pointermove', [900, 700])
      await pointer('pointermove', 'Batter Out')
      await pointer('pointermove', [760, 652])
      expect(button('Ball Caught')).not.equals(null)
      const until = Date.now() + 2000
      while (onShow('[aria-label="Ball Caught"]') != null) {
        expect(Date.now(), 'the submenu outlived its grace').lessThan(until)
        await act(async () => {
          await new Promise(resolve => setTimeout(resolve, 20))
        })
      }
      await pointer('pointerup', [760, 652])
      expect(chosen).deep.equals(['Ground Out', 'Single'])

      // A row reached heading away from the submenu closes it at once.
      await click('Swing in Play')
      await pointer('pointerdown', [900, 800])
      await pointer('pointermove', [900, 700])
      await pointer('pointermove', 'Batter Out')
      await pointer('pointermove', 'Single')
      expect(onShow('[aria-label="Ball Caught"]')).equals(null)
      await pointer('pointercancel', [900, 640])

      // Once the pointer has reached the submenu, the aim has arrived: coming
      // back onto a main row, even inside the old aim, closes it at once.
      await click('Swing in Play')
      await pointer('pointerdown', [900, 800])
      await pointer('pointermove', [900, 700])
      await pointer('pointermove', 'Batter Out')
      await pointer('pointermove', 'Ground Out')
      await pointer('pointermove', [720, 645])
      expect(onShow('[aria-label="Ball Caught"]')).equals(null)
      await pointer('pointerup', [720, 645])
      expect(chosen).deep.equals(['Ground Out', 'Single', 'Single'])

      // The submenu below its last row is on the submenu too,
      // though no out type lies under it.
      await click('Swing in Play')
      await pointer('pointerdown', [900, 800])
      await pointer('pointermove', [900, 700])
      await pointer('pointermove', 'Batter Out')
      await pointer('pointermove', [560, 950])
      await pointer('pointermove', [720, 645])
      expect(onShow('[aria-label="Ball Caught"]')).equals(null)
      await pointer('pointercancel', [700, 720])
    } finally {
      restore()
    }
  })
})

const px = (value: string): number => Number.parseFloat(value)
/**
 * Lays the picker out in a deck at the bottom of a field column: the window
 * is `width`×`height`, the column `column` wide from its left edge, the deck
 * 8 inside it with its top at `deckTop`, and Swing in Play its rightmost
 * fifth. With `scorer`, the deck is in a scorer of that height, which stands
 * `carried` below the window's top.
 */
async function inDeck(
  width: number,
  height: number,
  column: number,
  deckTop: number,
  scorer?: number,
  carried: () => number = () => 0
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
  const screen = document.createElement('div')
  document.body.appendChild(screen)
  screen.appendChild(node)
  if (scorer != null) {
    screen.dataset.testid = 'baseball-screen'
    screen.getBoundingClientRect = () =>
      new window.DOMRect(0, carried(), width, scorer)
  }
  const deck = new window.DOMRect(8, deckTop, column - 16, 120)
  node.getBoundingClientRect = () =>
    new window.DOMRect(deck.x, deck.y + carried(), deck.width, deck.height)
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
      screen.remove()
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
      expect(panel.style.maxHeight).equals(`calc(100% - ${1024 - 880 + 20}px)`)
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
  // An iPhone's window, scorer and deck under each of Safari's toolbars: a
  // hidden one leaves the window's foot below the scorer's.
  for (const [toolbar, height, scorer, deckTop] of [
    ['Top shown', 641, 641, 473],
    ['Top hidden', 749, 641, 473],
    ['Bottom hidden', 735, 635, 467],
    ['Compact hidden', 735, 695, 527]
  ] as const)
    it(`stands 8 px above the deck, a low submenu too, with Safari's toolbar on ${toolbar}`, async function () {
      const { restore } = await inDeck(393, height, 393, deckTop, scorer)
      const laid = layOutMenu()
      try {
        await click('Swing in Play')
        const { bottom, maxHeight } = button('Swing in Play outcomes').style
        expect(bottom).equals('176px')
        expect(scorer - px(bottom)).equals(deckTop - 8)
        expect(maxHeight).equals('calc(100% - 188px)')
        await click('Batter Out')
        const out = button('Batter Out options')
        expect(px(out.style.top) + out.getBoundingClientRect().height).equals(
          deckTop - 8
        )
        expect(out.style.maxHeight).equals('calc(100% - 188px)')
      } finally {
        laid.restore()
        restore()
      }
    })
  it('opens a submenu level with its row while the scorer is carried', async function () {
    let carried = 0
    const drop = (): number => carried
    const { restore } = await inDeck(393, 1300, 393, 1100, 1200, drop)
    const laid = layOutMenu(drop)
    try {
      await click('Swing in Play')
      const row = 700 - PRIMARY_OUTCOMES.length * ROW
      for (carried of [0, -135, 103]) {
        await click('Batter Out')
        const out = button('Batter Out options')
        expect(px(out.style.top), String(carried)).equals(row)
        expect(px(button('Swing in Play outcomes').style.bottom)).equals(108)
        await click('Batter Out')
      }
    } finally {
      laid.restore()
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
    expect(onShow('[aria-label="Single"]')).equals(null)
    await click('Swing in Play')
    expect(active).deep.equals([true])
    for (const value of PRIMARY_OUTCOMES) expect(button(value)).not.equals(null)
    await click('Double')
    expect(chosen).deep.equals(['Double'])
    expect(active).deep.equals([true, false])
    expect(onShow('[aria-label="Single"]')).equals(null)
  })
  it('opens how the batter was put out beside Batter Out', async () => {
    const chosen: string[] = []
    await mountNative({}, chosen, [])
    await click('Swing in Play')
    expect(onShow('[aria-label="Ball Caught"]')).equals(null)
    await click('Batter Out')
    await click('Batter Out')
    expect(onShow('[aria-label="Ball Caught"]')).equals(null)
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
    expect(onShow('[aria-label="Home Run"]')).equals(null)
    expect(onShow(`[aria-label="Fielder's Choice"]`)).equals(null)
    expect(button('Single')).not.equals(null)
    await click('Dismiss outcomes')
  })
  it('closes when it is disabled or cancelled', async () => {
    const chosen: string[] = []
    const active: boolean[] = []
    await mountNative({}, chosen, active)
    await click('Swing in Play')
    await click('Dismiss outcomes')
    expect(onShow('[aria-label="Single"]')).equals(null)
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
    expect(onShow('[aria-label="Single"]')).equals(null)
    await click('Swing in Play')
    expect(onShow('[aria-label="Single"]')).equals(null)
    expect(chosen).deep.equals([])
    expect(active.at(-1)).equals(false)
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
      // The other button dims with the menu, and this one stays as it was.
      const other = button(`${kind === 'Bunt' ? 'Swing' : 'Bunt'} in Play`)
      const curve = 'cubic-bezier(0.2, 0.9, 0.3, 1)'
      expect(other.style.opacity).equals('0.5')
      expect(other.style.transition).equals(`opacity 160ms ${curve}`)
      expect(button(`${kind} in Play`).style.opacity).equals('1')
      expect(button(`${kind} in Play`).style.transition).equals(
        `opacity 120ms ${curve}`
      )
      expect(
        (
          button(
            `${kind === 'Bunt' ? 'Swing' : 'Bunt'} in Play`
          ) as HTMLButtonElement
        ).disabled
      ).equals(true)
      expect(onShow('[aria-label="Home Run"]') != null).equals(kind === 'Swing')
      expect(onShow('[aria-label="Fielder\'s Choice"]')).equals(null)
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
    expect(onShow('[role="menu"]')).equals(null)
    expect(active.at(-1)).equals(false)
    expect((button('Bunt in Play') as HTMLButtonElement).disabled).equals(true)
    await render(false)
    await click('Swing in Play')
    await click('Home Run')
    expect(choices.at(-1)).equals('swing:Home Run')
  })
})

describe('Double Play in Swing in Play and Bunt in Play', () => {
  const GROUND = [
    '6-4-3',
    '4-6-3',
    '5-4-3',
    '3-6-3',
    '1-6-3',
    '1-4-3',
    '1-2-3',
    '5-4'
  ] as const
  /** The bases each row's diamond fills: first is 0, home 3. */
  const filled = (kind: string): number[] =>
    kind === '1-2-3' ? [0, 3] : kind === '5-4' ? [1, 2] : [0, 1]
  const ROWS: DoublePlayRow[] = [
    ...GROUND.map(key => ({ key, label: key, bases: filled(key) })),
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
      // Each ground row fills the bases of its outs; Caught out has no diamond.
      for (const kind of GROUND) {
        const diamond = button(kind).querySelector(
          '[data-testid="base-diamond"]'
        )
        expect(diamond, kind).not.equals(null)
        const home = kind === '1-2-3'
        const drawn = [...diamond!.children]
        expect(drawn, kind).has.length(home ? 4 : 3)
        expect(
          drawn.flatMap((base, index) =>
            base.getAttribute('data-testid') === 'base-filled' ? [index] : []
          ),
          kind
        ).deep.equals(filled(kind))
        // Home's taller diamond takes the layout the others take.
        const margin = getComputedStyle(diamond!.parentElement!).marginTop
        expect(parseFloat(margin), kind).closeTo(home ? -4.9 : 0, 1e-9)
      }
      expect(
        button('Caught out').querySelector('[data-testid="base-diamond"]')
      ).equals(null)
      expect(button('Caught out').textContent).includes('Did not tag')
      // One submenu at a time: Batter Out's takes the Double Play's place.
      await click('Batter Out')
      expect(onShow('[aria-label="Double play"]')).equals(null)
      expect(button('Ground Out')).not.equals(null)
      await click('Double Play')
      expect(onShow('[aria-label="Ground Out"]')).equals(null)
      // A second tap on the row closes its submenu.
      await click('Double Play')
      expect(onShow('[aria-label="Double play"]')).equals(null)
      await click('Double Play')
      await click('6-4-3')
      expect(played).deep.equals(['6-4-3'])
      expect(chosen).deep.equals([])
      expect(onShow('[aria-label="Single"]')).equals(null)
      await click('Swing in Play')
      await click('Double Play')
      await click('Caught out')
      expect(played).deep.equals(['6-4-3', 'caught'])
      for (const kind of ['1-2-3', '5-4']) {
        await click('Swing in Play')
        await click('Double Play')
        await click(kind)
        expect(played.at(-1)).equals(kind)
      }
    })
    it(`hides Double Play, not dims it, when the bases allow none on ${surface}`, async () => {
      const played: string[] = []
      await mountWith(native, [], played)
      await click('Swing in Play')
      expect(rowsOf('Swing in Play outcomes').at(-1)).equals('Error')
      expect(onShow('[aria-label="Double Play"]')).equals(null)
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
    const { pointer, restore } = layOutMenu()
    try {
      await pointer('pointerdown', [900, 800])
      await pointer('pointermove', [900, 700])
      const rows = rowsOf('Swing in Play outcomes')
      expect(rows[0]).equals('Double Play')
      expect(rows.at(-1)).equals('Batter Out')
      await pointer('pointermove', 'Double Play')
      expect(rowsOf('Double play')).has.length(9)
      // Released on its own row, nothing is chosen.
      await pointer('pointerup', 'Double Play')
      expect(played).deep.equals([])
      await pointer('pointerdown', [900, 800])
      await pointer('pointermove', [900, 700])
      await pointer('pointermove', 'Double Play')
      await pointer('pointermove', '4-6-3')
      await pointer('pointerup', '4-6-3')
      expect(played).deep.equals(['4-6-3'])
      expect(onShow('[aria-label="Double play"]')).equals(null)
    } finally {
      restore()
    }
  })
  /** Gives a panel's list the heights a browser would lay it out at. */
  const sized = (panel: string, height: number, content: number): Element => {
    const list = button(panel).firstElementChild!
    Object.defineProperty(list, 'clientHeight', {
      configurable: true,
      value: height
    })
    Object.defineProperty(list, 'scrollHeight', {
      configurable: true,
      value: content
    })
    return list
  }
  it('scrolls a web submenu too tall for the window under a drag held near its end, and chooses the row brought there', async () => {
    const played: string[] = []
    await mountWith(false, ROWS, played)
    const { pointer, restore } = layOutMenu()
    const clock = installFrameClock()
    const frame = async (ms: number): Promise<void> => {
      await act(async () => {
        clock.frame(ms)
      })
    }
    const lit = (label: string): boolean =>
      button(label).style.backgroundImage.includes('linear-gradient')
    try {
      await pointer('pointerdown', [900, 800])
      await pointer('pointermove', [900, 700])
      await pointer('pointermove', 'Double Play')
      // Nine rows of 44 in 360 points.
      const list = sized('Double play', 360, 396)
      await pointer('pointermove', [500, 945])
      expect(lit('5-4')).equals(true)
      await frame(16)
      expect(list.scrollTop).equals(0)
      await frame(16)
      expect(list.scrollTop).closeTo(5, 1e-9)
      await frame(48)
      expect(list.scrollTop).closeTo(20, 1e-9)
      expect(lit('Caught out')).equals(true)
      expect(lit('5-4')).equals(false)
      // Away from the end it stays where it is.
      await pointer('pointermove', [500, 780])
      for (let count = 0; count < 5; count++) await frame(16)
      expect(list.scrollTop).closeTo(20, 1e-9)
      await pointer('pointermove', [500, 945])
      for (let count = 0; count < 10; count++) await frame(16)
      expect(list.scrollTop).equals(36)
      await pointer('pointermove', [500, 605])
      for (let count = 0; count < 12; count++) await frame(16)
      expect(list.scrollTop).equals(0)
      expect(lit('6-4-3')).equals(true)
      await pointer('pointermove', [500, 945])
      for (let count = 0; count < 12; count++) await frame(16)
      await pointer('pointerup', [500, 945])
      expect(played).deep.equals(['caught'])
      // Let go, it scrolls no more.
      const left = list.scrollTop
      for (let count = 0; count < 5; count++) await frame(16)
      expect(list.scrollTop).equals(left)
    } finally {
      clock.restore()
      restore()
    }
  })
  it('lets a finger swipe a web panel only when its rows do not fit', async () => {
    await mountWith(false, ROWS, [])
    await click('Swing in Play')
    await click('Double Play')
    const touch = (): string[] => [
      (button('Double play').firstElementChild as HTMLElement).style
        .touchAction,
      (button('Swing in Play outcomes').firstElementChild as HTMLElement).style
        .touchAction
    ]
    expect(touch()).deep.equals(['none', 'none'])
    // The rows take their list's.
    expect(button('Caught out').style.touchAction).equals('inherit')
    sized('Double play', 363, 407)
    await act(async () => {
      button('Caught out').focus()
    })
    expect(touch()).deep.equals(['pan-y', 'none'])
    sized('Double play', 407, 407)
    await act(async () => {
      button('5-4').focus()
    })
    expect(touch()).deep.equals(['none', 'none'])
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

describe('Double Play in Swing in Play and Bunt in Play comes and goes', () => {
  const look = (panel: HTMLElement): CSSStyleDeclaration =>
    (panel.firstElementChild as HTMLElement).style
  /** Every panel drawn: one on its way out is no menu, on the web or a phone. */
  const menus = (): HTMLElement[] => [
    ...document.querySelectorAll<HTMLElement>(
      '[role="menu"], [inert], [aria-hidden="true"][aria-label]'
    )
  ]
  /**
   * The blur behind a panel is not on the text's layer, and is there only
   * while the panel stands still.
   */
  const blurs = (panel: HTMLElement, still: boolean): void => {
    expect(look(panel).getPropertyValue('backdrop-filter')).equals('')
    expect(panel.childElementCount).equals(still ? 2 : 1)
    if (!still) return
    const blur = (panel.lastElementChild as HTMLElement).style
    // What stands behind a panel would show through it sharp without this.
    expect(blur.backdropFilter).equals('blur(12px)')
    expect(blur.zIndex).equals('-1')
    expect(blur.transform).equals('')
    expect(blur.transition).equals('')
  }
  it('grows each web panel from what opened it, and keeps it until it has shrunk back', async () => {
    const panels: boolean[] = []
    const chosen: string[] = []
    const node = document.createElement('div')
    document.body.appendChild(node)
    root = createRoot(node)
    const { restore } = layOutMenu()
    try {
      await act(async () => {
        root!.render(
          <OutcomeControls
            disabled={false}
            onChoose={value => chosen.push(value)}
            onActive={() => undefined}
            onPanels={drawn => panels.push(drawn)}
          />
        )
      })
      await click('Swing in Play')
      expect(panels).deep.equals([true])
      const main = button('Swing in Play outcomes')
      expect(look(main).transform).equals('none')
      expect(look(main).opacity).equals('1')
      expect(look(main).transition).includes('160ms')
      expect(look(main).transformOrigin).includes('100%')
      blurs(main, false)
      await wait(250)
      blurs(main, true)
      await click('Batter Out')
      const out = button('Batter Out options')
      // Its row starts at 392 and it settles at 264, so the row's middle is 150.
      expect(look(out).transformOrigin).equals('100% 150px')
      await wait(250)
      blurs(out, true)
      // The choice is made at once; the panels go after it, taking nothing.
      await click('Ground Out')
      expect(chosen).deep.equals(['Ground Out'])
      expect(menus()).has.length(2)
      for (const panel of menus()) {
        expect(panel.style.pointerEvents).equals('none')
        expect(panel.getAttribute('aria-hidden')).equals('true')
        expect(look(panel).opacity).equals('0')
        expect(look(panel).transition).includes('120ms')
        blurs(panel, false)
      }
      expect(panels).deep.equals([true])
      await wait(200)
      expect(menus()).has.length(0)
      expect(panels).deep.equals([true, false])
    } finally {
      restore()
    }
  })
  it('turns back a web menu opened again while it leaves', async () => {
    await mount(() => undefined)
    await click('Swing in Play')
    const main = button('Swing in Play outcomes')
    await click('Swing in Play')
    expect(onShow('[role="menu"]')).equals(null)
    await click('Swing in Play')
    expect(button('Swing in Play outcomes')).equals(main)
    // Growing back, it is not still until it has grown.
    blurs(main, false)
    await wait(250)
    expect(button('Swing in Play outcomes')).equals(main)
    expect(look(main).opacity).equals('1')
    blurs(main, true)
  })
  it('tells the screen of the menu and its panels in one update as it opens', async () => {
    const seen: string[] = []
    function Screen(): React.ReactElement {
      const [menu, setMenu] = useState(false)
      const [panels, setPanels] = useState(false)
      seen.push(`${menu ? 'menu' : ''}${panels ? ' panels' : ''}`)
      return (
        <OutcomeControls
          disabled={false}
          onChoose={() => undefined}
          onActive={setMenu}
          onPanels={setPanels}
        />
      )
    }
    const node = document.createElement('div')
    document.body.appendChild(node)
    root = createRoot(node)
    await act(async () => {
      root!.render(<Screen />)
    })
    for (const label of ['Swing in Play', 'Bunt in Play']) {
      seen.length = 0
      await click(label)
      expect(seen, label).deep.equals(['menu panels'])
      await click(label)
      expect(seen, label).deep.equals(['menu panels', ' panels'])
      await wait(200)
      expect(seen, label).deep.equals(['menu panels', ' panels', ''])
    }
    // Opened again while it leaves, it reports its panels gone once.
    await click('Swing in Play')
    await click('Swing in Play')
    await click('Swing in Play')
    expect(seen.at(-1)).equals('menu panels')
    await click('Swing in Play')
    await wait(200)
    expect(seen.at(-1)).equals('')
  })
  it('takes back its report when it closes before a panel was drawn', async () => {
    let active = false
    let panels = false
    const node = document.createElement('div')
    document.body.appendChild(node)
    root = createRoot(node)
    let block: (on: boolean) => void = () => undefined
    let remove: () => void = () => undefined
    function Screen(): React.ReactElement | null {
      const [disabled, setDisabled] = useState(false)
      const [there, setThere] = useState(true)
      const [menu, setMenu] = useState(false)
      const [drawn, setDrawn] = useState(false)
      block = setDisabled
      remove = () => {
        setThere(false)
      }
      active = menu
      panels = drawn
      return there ? (
        <OutcomePicker
          disabled={disabled}
          onChoose={() => undefined}
          onActive={setMenu}
          onPanels={setDrawn}
        />
      ) : null
    }
    await act(async () => {
      root!.render(<Screen />)
    })
    const send = (type: string, y: number): void => {
      const event = new window.MouseEvent(type, {
        bubbles: true,
        button: 0,
        clientX: 900,
        clientY: y
      })
      Object.defineProperty(event, 'pointerId', { value: 1 })
      button('Swing in Play').dispatchEvent(event)
    }
    const flick = async (then: () => void): Promise<void> => {
      await act(async () => {
        send('pointerdown', 800)
        send('pointermove', 700)
        then()
      })
    }
    const ways: Record<string, () => void> = {
      release: () => {
        send('pointerup', 700)
      },
      cancel: () => {
        send('pointercancel', 700)
      },
      'lost capture': () => {
        send('lostpointercapture', 700)
      },
      disabled: () => {
        flushSync(() => {
          block(true)
        })
      }
    }
    for (const [way, then] of Object.entries(ways)) {
      await flick(then)
      await wait(200)
      expect([active, panels], way).deep.equals([false, false])
      expect(menus(), way).has.length(0)
      await act(async () => {
        block(false)
      })
    }
    // It opens and reports as before after each of them.
    await click('Swing in Play')
    expect([active, panels]).deep.equals([true, true])
    await click('Swing in Play')
    await wait(200)
    expect([active, panels]).deep.equals([false, false])
    await flick(() => {
      flushSync(remove)
    })
    expect(panels).equals(false)
  })
  it('draws nothing again while a drag moves along the row whose submenu is open', async () => {
    let commits = 0
    const node = document.createElement('div')
    document.body.appendChild(node)
    root = createRoot(node)
    const { pointer, restore } = layOutMenu()
    try {
      await act(async () => {
        root!.render(
          <Profiler
            id="menu"
            onRender={() => {
              commits++
            }}
          >
            <OutcomePicker
              disabled={false}
              onChoose={() => undefined}
              onActive={() => undefined}
            />
          </Profiler>
        )
      })
      await pointer('pointerdown', [900, 800])
      await pointer('pointermove', [900, 700])
      await pointer('pointermove', 'Batter Out')
      const placed = button('Batter Out options').style.top
      const { top } = button('Swing in Play outcomes').getBoundingClientRect()
      const middle = top + button('Batter Out').offsetTop + ROW / 2
      await wait(250)
      commits = 0
      for (const [x, y] of [
        [845, middle - 6],
        [840, middle + 6],
        [835, middle],
        [830, middle + 3]
      ])
        await pointer('pointermove', [x, y])
      expect(commits).equals(0)
      expect(button('Batter Out options').style.top).equals(placed)
      // Off the row and back on it, the submenu opens beside it again.
      await pointer('pointermove', 'Single')
      expect(onShow('[aria-label="Batter Out options"]')).equals(null)
      await pointer('pointermove', 'Batter Out')
      expect(button('Batter Out options').style.top).equals(placed)
      await pointer('pointercancel', [900, 700])
    } finally {
      restore()
    }
  })
  it('stops reporting its panels when it is taken off mid-exit', async () => {
    const panels: boolean[] = []
    const node = document.createElement('div')
    document.body.appendChild(node)
    root = createRoot(node)
    await act(async () => {
      root!.render(
        <OutcomePicker
          disabled={false}
          onChoose={() => undefined}
          onActive={() => undefined}
          onPanels={drawn => panels.push(drawn)}
        />
      )
    })
    await click('Swing in Play')
    await click('Swing in Play')
    await act(async () => {
      root!.unmount()
    })
    root = undefined
    expect(panels).deep.equals([true, false])
  })
  it('keeps the phone menu’s modal up until its panels have left', async () => {
    const chosen: string[] = []
    const node = document.createElement('div')
    document.body.appendChild(node)
    root = createRoot(node)
    await act(async () => {
      root!.render(
        <NativePicker
          disabled={false}
          onChoose={value => chosen.push(value)}
          onActive={() => undefined}
        />
      )
    })
    await click('Swing in Play')
    await click('Batter Out')
    await click('Ground Out')
    expect(chosen).deep.equals(['Ground Out'])
    expect(onShow('[role="menu"]')).equals(null)
    expect(menus()).has.length(2)
    for (const panel of menus())
      expect(getComputedStyle(panel).pointerEvents).equals('none')
    await wait(400)
    expect(menus()).has.length(0)
    expect(document.querySelector('[aria-label="Dismiss outcomes"]')).equals(
      null
    )
  })
  it('on iOS holds back a sheet until the menu’s modal has been dismissed', async () => {
    const os = Object.getOwnPropertyDescriptor(Platform, 'OS')!
    Object.defineProperty(Platform, 'OS', { configurable: true, value: 'ios' })
    const presence = createModalPresence(0)
    const node = document.createElement('div')
    document.body.appendChild(node)
    root = createRoot(node)
    try {
      await act(async () => {
        root!.render(
          <ModalPresenceProvider presence={presence}>
            <GestureHandlerRootView>
              <NativePicker
                disabled={false}
                onChoose={() => undefined}
                onActive={() => undefined}
              />
            </GestureHandlerRootView>
          </ModalPresenceProvider>
        )
      })
      await click('Swing in Play')
      expect(presence.claimed()).equals(true)
      await click('Single')
      expect(presence.claimed()).equals(true)
      await wait(400)
      expect(presence.claimed()).equals(false)
      expect(menus()).has.length(0)
    } finally {
      Object.defineProperty(Platform, 'OS', os)
    }
  })
})

describe('In Play under a game without bunts', () => {
  for (const [platform, picker] of [
    ['web', OutcomePicker],
    ['native', NativePicker]
  ] as const)
    it(`fills the column with the one swing picker on ${platform}`, async () => {
      const node = document.createElement('div')
      document.body.appendChild(node)
      root = createRoot(node)
      await act(async () => {
        root!.render(
          React.createElement(picker, {
            disabled: false,
            fill: true,
            onChoose: () => undefined,
            onActive: () => undefined
          })
        )
      })
      const trigger = button('Swing in Play')
      if (platform === 'web') {
        expect(trigger.style.height).equals('100%')
        expect(trigger.parentElement!.dataset.fill).equals('true')
      } else expect(getComputedStyle(trigger).flexGrow).equals('1')
    })
  it('renders only Swing in Play without bunts, and both pickers for Baseball', async () => {
    const node = document.createElement('div')
    document.body.appendChild(node)
    root = createRoot(node)
    const draw = async (bunting?: boolean): Promise<void> => {
      await act(async () => {
        root!.render(
          <OutcomeControls
            bunting={bunting}
            disabled={false}
            onChoose={() => undefined}
            onActive={() => undefined}
          />
        )
      })
    }
    await draw(false)
    expect(document.querySelector('[aria-label="Bunt in Play"]')).equals(null)
    expect(button('Swing in Play').style.height).equals('100%')
    await draw()
    expect(button('Bunt in Play')).not.equals(null)
    expect(button('Swing in Play').style.height).not.equals('100%')
  })
})

describe('the phone in-play button, between dim and lit', () => {
  let restoreMotion: (() => void) | undefined
  afterEach(() => {
    restoreMotion?.()
    restoreMotion = undefined
  })
  it(
    'eases both ways, disabled at once, and stays lit under its own menu',
    steadily(async () => {
      restoreMotion = preferMotion(false)
      const host = document.createElement('div')
      document.body.appendChild(host)
      root = createRoot(host)
      const draw = async (disabled: boolean): Promise<void> => {
        await act(async () => {
          root!.render(
            <NativePicker
              disabled={disabled}
              onChoose={() => undefined}
              onActive={() => undefined}
            />
          )
        })
      }
      await draw(false)
      const trigger = button('Swing in Play')
      expect(strengthOf(trigger)).equals(1)
      await draw(true)
      expect(trigger.getAttribute('aria-disabled')).equals('true')
      expect(strengthOf(trigger)).greaterThan(0.9)
      await click('Swing in Play')
      expect(onShow('[role="menu"]')).equals(null)
      expectWay(await framesOf(() => strengthOf(trigger)), 1, 0.5)
      await draw(false)
      expect(strengthOf(trigger)).lessThan(0.6)
      // It opens in that same frame, its panel outside the button's fade.
      await click('Swing in Play')
      const panel = onShow('[role="menu"]')!
      const dimmed = trigger.closest<HTMLElement>('[style*="opacity"]')!
      expect(dimmed.contains(panel)).equals(false)
      expectWay(await framesOf(() => strengthOf(trigger)), 0.5, 1)
      expect(strengthOf(panel)).equals(1)
    })
  )
})
