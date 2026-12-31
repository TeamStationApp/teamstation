import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { expect } from 'chai'
import { afterEach, describe, it } from 'mocha'
import React from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { Dimensions, Platform } from 'react-native'

import { asRosterEntry, TeamStationClient } from '../../common/api'
import { HttpError } from '../../common/errors'
import type { TagTarget } from '../../common/eventTags'
import { userIdOfGumbo } from '../../common/userId'
import { nodeSqliteExecutor } from '../../test/nodeSqliteExecutor'
import { act } from '../../test/settledAct'
import { EventTagText } from '../components/EventTagText'
import {
  BaseballScreen,
  type BaseballScreenProps
} from '../field/BaseballScreen'
import { scoringFrame } from '../field/scoringFrame'
import { cacheFileName, openCacheStore } from '../sync/cacheStore'
import { CachingClient } from '../sync/cachingClient'
import { ThemeProvider } from '../theme/ThemeContext'
import {
  EventTagEditor,
  messageLines,
  messageSlotHeight
} from './EventTagEditor'
import { gameFixture } from './isUnscoredGame.test'
import { HistoryPopup } from './ScoringHistory'
import { scoringPreferences } from './scoringPreferences'
import type { PreferenceStorage } from './scoringPreferenceStore'
import { ScoringScreen } from './ScoringScreen'
import { DevelopmentScoringSource, ServerScoringSource } from './scoringSource'
import { ServerClock } from './serverClock'
import { useHoldSelection } from './useHoldSelection'

let root: Root | undefined
/** Where the server clock keeps its offset, in memory. */
function memoryStorage(): PreferenceStorage {
  const held = new Map<string, string>()
  return {
    getItem: async key => held.get(key) ?? null,
    setItem: async (key, value) => {
      held.set(key, value)
    }
  }
}
const targets: TagTarget[] = Array.from({ length: 6 }, (_, at) => ({
  id: `target_${at}`,
  atBatIndex: 0,
  eventIndex: at,
  title: `Event ${at}`,
  description: `Description ${at}`,
  tag: null
}))
async function mount(content: React.ReactNode): Promise<void> {
  const host = document.createElement('div')
  document.body.appendChild(host)
  root = createRoot(host)
  await act(async () => {
    root!.render(<ThemeProvider>{content}</ThemeProvider>)
  })
}
async function click(label: string): Promise<void> {
  const node = document.querySelector<HTMLElement>(`[aria-label="${label}"]`)
  expect(node, label).not.equals(null)
  await act(async () => {
    node!.dispatchEvent(
      new window.MouseEvent('mousedown', { bubbles: true, button: 0 })
    )
    document.dispatchEvent(
      new window.MouseEvent('mouseup', { bubbles: true, button: 0 })
    )
    node!.click()
  })
}
async function input(value: string): Promise<void> {
  const node = document.querySelector<HTMLInputElement>(
    '[aria-label="New tag"]'
  )!
  await act(async () => {
    Object.getOwnPropertyDescriptor(
      window.HTMLInputElement.prototype,
      'value'
    )!.set!.call(node, value)
    node.dispatchEvent(new window.Event('input', { bubbles: true }))
  })
}

/** The history's modal, laid out as the test says, and the panel's room. */
function laidOut(): {
  view: HTMLElement
  room: HTMLElement
  layout: (rectangle: DOMRect) => Promise<void>
} {
  const view = document.querySelector<HTMLElement>(
    '[data-testid="scoring-history-viewport"]'
  )! as HTMLElement & { __reactLayoutHandler: () => void }
  return {
    view,
    room: document.querySelector<HTMLElement>(
      '[data-testid="scoring-history-frame"]'
    )!,
    layout: async rectangle => {
      view.getBoundingClientRect = () => rectangle
      await act(async () => {
        view.__reactLayoutHandler()
        await new Promise(resolve => setTimeout(resolve, 5))
      })
    }
  }
}

describe('event tag UI', function () {
  afterEach(async () => {
    await act(async () => {
      root?.unmount()
    })
    root = undefined
  })

  it('dismisses stale viewport bounds and keeps older rows scrollable in a short native viewport', async () => {
    const os = Object.getOwnPropertyDescriptor(Platform, 'OS')!
    Object.defineProperty(Platform, 'OS', { configurable: true, value: 'ios' })
    const element = document.documentElement
    const original = ['clientWidth', 'clientHeight'].map(key =>
      Object.getOwnPropertyDescriptor(element, key)
    )
    const resize = async (width: number, height: number): Promise<void> => {
      Object.defineProperty(element, 'clientWidth', {
        configurable: true,
        value: width
      })
      Object.defineProperty(element, 'clientHeight', {
        configurable: true,
        value: height
      })
      await act(async () => {
        window.dispatchEvent(new window.Event('resize'))
      })
    }
    let closed = false
    try {
      await resize(402, 874)
      await mount(
        <HistoryPopup
          viewport={{ width: 402, height: 874 }}
          fieldWidth={402}
          bounds={{ x: 20, y: 650, width: 220, height: 56 }}
          rows={targets}
          onSelect={() => undefined}
          onClose={() => {
            closed = true
          }}
        />
      )
      expect(closed).equals(false)
      expect(
        Number.parseFloat(
          document.querySelector<HTMLElement>(
            '[data-testid="scoring-history-older-scroll"]'
          )!.style.maxHeight
        )
      ).greaterThan(220)
      await resize(874, 239)
      // Modal/browser metrics alone cannot replace the scoring layout's bounds.
      expect(closed).equals(false)
      await act(async () => {
        root!.render(
          <ThemeProvider>
            <HistoryPopup
              viewport={{ width: 874, height: 239 }}
              fieldWidth={874}
              bounds={{ x: 20, y: 650, width: 220, height: 56 }}
              rows={targets}
              onSelect={() => undefined}
              onClose={() => {
                closed = true
              }}
            />
          </ThemeProvider>
        )
      })
      expect(closed).equals(true)
      closed = false
      await act(async () => {
        root!.render(
          <ThemeProvider>
            <HistoryPopup
              key="landscape"
              viewport={{ width: 874, height: 239 }}
              fieldWidth={874}
              bounds={{ x: 20, y: 145, width: 220, height: 56 }}
              rows={targets}
              onSelect={() => undefined}
              onClose={() => {
                closed = true
              }}
            />
          </ThemeProvider>
        )
      })
      const older = document.querySelector<HTMLElement>(
        '[data-testid="scoring-history-older-scroll"]'
      )!
      expect(closed).equals(false)
      expect(Number.parseFloat(older.style.maxHeight)).equals(95)
      expect(
        document.querySelectorAll('[data-testid^="tag-history-"]')
      ).has.length(6)
      expect(['auto', 'scroll']).includes(
        window.getComputedStyle(older).overflowY
      )
    } finally {
      Object.defineProperty(Platform, 'OS', os)
      for (const [at, key] of ['clientWidth', 'clientHeight'].entries()) {
        const descriptor = original[at]
        if (descriptor == null) Reflect.deleteProperty(element, key)
        else Object.defineProperty(element, key, descriptor)
      }
      await act(async () => {
        window.dispatchEvent(new window.Event('resize'))
      })
    }
  })

  it('anchors to the measured modal origin and dismisses a resized native modal', async () => {
    const os = Object.getOwnPropertyDescriptor(Platform, 'OS')!
    Object.defineProperty(Platform, 'OS', { configurable: true, value: 'ios' })
    let closed = false
    try {
      await mount(
        <HistoryPopup
          viewport={{ width: 812, height: 292 }}
          fieldWidth={812}
          bounds={{ x: 262, y: 144, width: 410, height: 56 }}
          rows={targets}
          onSelect={() => undefined}
          onClose={() => {
            closed = true
          }}
        />
      )
      const { room: anchor, layout } = laidOut()
      await layout(new window.DOMRect(62, 0, 874, 292))
      expect(anchor.style.left).equals('12px')
      expect(anchor.style.right).equals('136px')
      // The panel's foot, 4 points above the button's top.
      expect(anchor.style.top).equals('0px')
      expect(anchor.style.height).equals('140px')
      // Both edges stay in the visible viewport even when the modal shifts.
      expect(62 + 874 - Number.parseFloat(anchor.style.right)).equals(800)
      await layout(new window.DOMRect(-62, 0, 874, 292))
      expect(anchor.style.left).equals('74px')
      expect(anchor.style.right).equals('12px')
      expect(-62 + Number.parseFloat(anchor.style.left)).equals(12)
      expect(closed).equals(false)
      await layout(new window.DOMRect(0, 0, 402, 874))
      expect(closed).equals(true)
    } finally {
      Object.defineProperty(Platform, 'OS', os)
    }
  })

  it('keeps the history open when Android lays its modal out again in the same orientation, and closes it on a rotation', async () => {
    const os = Object.getOwnPropertyDescriptor(Platform, 'OS')!
    Object.defineProperty(Platform, 'OS', {
      configurable: true,
      value: 'android'
    })
    let closed = 0
    // Undo on a phone with Android 16.
    const bounds = { x: 89.9, y: 600.4, width: 233.1, height: 56 }
    try {
      await mount(
        <HistoryPopup
          viewport={{ width: 411.4, height: 914.3 }}
          fieldWidth={411.4}
          bounds={bounds}
          rows={targets}
          onSelect={() => undefined}
          onClose={() => closed++}
        />
      )
      const { view, room, layout } = laidOut()
      // Android may draw a frame of the short layout: the scrim is the whole
      // window's height in it, so it does not stop above the screen's foot.
      const scrim = document.querySelector<HTMLElement>(
        '[aria-label="Dismiss scoring history"]'
      )!.parentElement!
      expect(scrim.style.top).equals('0px')
      expect(scrim.style.minHeight).equals('914.3px')
      const foot = (): number =>
        view.getBoundingClientRect().y +
        Number.parseFloat(room.style.top) +
        Number.parseFloat(room.style.height)
      // The window less its bars, then the whole of it.
      await layout(new window.DOMRect(0, 0, 411.4, 840))
      const first = foot()
      await layout(new window.DOMRect(0, 0, 411.4, 914.3))
      expect(closed, 'closed by the second layout').equals(0)
      expect(first).closeTo(bounds.y - 4, 0.01)
      expect(foot()).closeTo(bounds.y - 4, 0.01)
      // A frame that starts lower and is narrower is taken too.
      await layout(new window.DOMRect(10, 24, 391.4, 866.3))
      expect(closed).equals(0)
      expect(foot()).closeTo(bounds.y - 4, 0.01)
      expect(room.style.right).equals('12px')
      expect(room.style.left).equals('12px')
      await layout(new window.DOMRect(0, 0, 914.3, 411.4))
      expect(closed, 'closed by the rotation').equals(1)
    } finally {
      Object.defineProperty(Platform, 'OS', os)
    }
  })

  it('keeps a history taller than its room inside it on Android, scrolling', async () => {
    const os = Object.getOwnPropertyDescriptor(Platform, 'OS')!
    Object.defineProperty(Platform, 'OS', {
      configurable: true,
      value: 'android'
    })
    try {
      await mount(
        <HistoryPopup
          viewport={{ width: 411.4, height: 914.3 }}
          fieldWidth={411.4}
          bounds={{ x: 89.9, y: 145, width: 233.1, height: 56 }}
          rows={targets}
          onSelect={() => undefined}
          onClose={() => undefined}
        />
      )
      const { room, layout } = laidOut()
      await layout(new window.DOMRect(0, 0, 411.4, 914.3))
      const panel = document.querySelector<HTMLElement>(
        '[data-testid="scoring-tag-history"]'
      )!
      const older = document.querySelector<HTMLElement>(
        '[data-testid="scoring-history-older-scroll"]'
      )!
      // Android gives no touch to what a view draws outside its parent.
      expect(room.contains(panel)).equals(true)
      expect(room.style.height).equals('141px')
      expect(getComputedStyle(room).justifyContent).equals('flex-end')
      // The room, less the top margin, the heading and the panel's border.
      expect(older.style.maxHeight).equals(`${141 - 12 - 32 - 2}px`)
      expect(['auto', 'scroll']).includes(getComputedStyle(older).overflowY)
    } finally {
      Object.defineProperty(Platform, 'OS', os)
    }
  })

  it('leaves the room above the history to the scrim, so a tap there closes it', async () => {
    await mount(
      <HistoryPopup
        viewport={{ width: 402, height: 874 }}
        fieldWidth={402}
        bounds={{ x: 20, y: 560, width: 220.5, height: 60 }}
        rows={targets}
        onSelect={() => undefined}
        onClose={() => undefined}
      />
    )
    const { room } = laidOut()
    // What the browser makes of it: one drops a `box-none` given inline.
    expect(getComputedStyle(room).pointerEvents, 'the room').equals('none')
    const panel = room.querySelector('[data-testid="scoring-tag-history"]')!
    expect(getComputedStyle(panel).pointerEvents, 'the history').equals('auto')
  })

  it('shows six chronological pencil rows, selects the specific event and dismisses outside', async () => {
    let selected = ''
    let closed = false
    await mount(
      <HistoryPopup
        viewport={{ width: 402, height: 874 }}
        fieldWidth={402}
        bounds={{ x: 20, y: 300, width: 220.5, height: 60 }}
        rows={targets}
        onSelect={target => {
          selected = target.id
        }}
        onClose={() => {
          closed = true
        }}
      />
    )
    expect(document.body.textContent).includes('Tap event to assign a tag.')
    // It grows out of the middle of Undo, wherever that falls.
    expect(
      [
        ...document.querySelectorAll<HTMLElement>(
          '[data-testid="scoring-history-frame"] *'
        )
      ]
        .map(node => node.style.transformOrigin)
        .find(origin => origin !== '')
    ).equals('118.25px 100% 0px')
    expect(
      [...document.querySelectorAll('[data-testid^="tag-history-"]')].map(
        node => node.getAttribute('data-testid')
      )
    ).deep.equals(targets.map(target => `tag-history-${target.id}`))
    await click('Tag event: Event 1, Description 1')
    expect(selected).equals('target_1')
    await click('Tag event: Event 5, Description 5')
    expect(selected).equals('target_5')
    await click('Dismiss scoring history')
    expect(closed).equals(true)
  })

  it('ends at the field, clear of the box score beside it, and the whole window without one', async () => {
    const popup = (fieldWidth: number): React.ReactElement => (
      <HistoryPopup
        viewport={{ width: 1280, height: 900 }}
        fieldWidth={fieldWidth}
        bounds={{ x: 100, y: 600, width: 300, height: 56 }}
        rows={targets}
        onSelect={() => undefined}
        onClose={() => undefined}
      />
    )
    const right = (): string =>
      document.querySelector<HTMLElement>(
        '[data-testid="scoring-history-frame"]'
      )!.style.right
    const os = Object.getOwnPropertyDescriptor(Platform, 'OS')!
    Object.defineProperty(Platform, 'OS', { configurable: true, value: 'ios' })
    try {
      // 360 of box score, and 12 inside the field's edge.
      await mount(popup(920))
      expect(right()).equals('372px')
      await act(async () => {
        root!.render(<ThemeProvider>{popup(1280)}</ThemeProvider>)
      })
      expect(right()).equals('12px')
    } finally {
      Object.defineProperty(Platform, 'OS', os)
    }
  })

  it('grows out of the middle of the Undo button, at the list’s foot', async () => {
    await mount(
      <HistoryPopup
        viewport={{ width: 402, height: 874 }}
        fieldWidth={402}
        bounds={{ x: 20, y: 300, width: 220, height: 60 }}
        rows={targets}
        onSelect={() => undefined}
        onClose={() => undefined}
      />
    )
    const frame = document.querySelector<HTMLElement>(
      '[data-testid="scoring-history-frame"]'
    )!
    // Undo's middle stands 130 points in; the list begins at 12.
    expect(
      (frame.firstElementChild as HTMLElement).style.transformOrigin
    ).equals('118px 100% 0px')
  })

  it('stays drawn as it goes back into the button, taking no touch', async () => {
    let closed = 0
    const popup = (open: boolean): React.ReactElement => (
      <HistoryPopup
        open={open}
        viewport={{ width: 402, height: 874 }}
        fieldWidth={402}
        bounds={{ x: 20, y: 300, width: 220, height: 60 }}
        rows={targets}
        onSelect={() => undefined}
        onClose={() => {
          closed++
        }}
      />
    )
    /** The two parts of it: the dim, and the list over it. */
    const hidden = (): boolean[] =>
      [
        '[aria-label="Dismiss scoring history"]',
        '[data-testid="scoring-tag-history"]'
      ].map(
        part =>
          document.querySelector(part)!.closest('[aria-hidden="true"]') != null
      )
    await mount(popup(true))
    expect(hidden()).deep.equals([false, false])
    // React's own, which does not wait for the motion to end.
    await React.act(async () => {
      root!.render(<ThemeProvider>{popup(false)}</ThemeProvider>)
    })
    expect(document.body.textContent).includes('Tap event to assign a tag.')
    expect(hidden()).deep.equals([true, true])
    await act(async () => undefined)
    expect(document.body.textContent).equals('')
    expect(closed).equals(0)
  })

  it('keeps event wording separate from Undo and puts tiny tags beside the title above the description', async () => {
    const row = {
      ...targets[5],
      tag: 'great play',
      display: {
        primary: 'Player 6 reaches on a single',
        secondary: 'Player 7 scores'
      }
    }
    await mount(
      <HistoryPopup
        viewport={{ width: 402, height: 874 }}
        fieldWidth={402}
        bounds={{ x: 88, y: 650, width: 220, height: 56 }}
        rows={[row]}
        onSelect={() => undefined}
        onClose={() => undefined}
      />
    )
    const event = document.querySelector<HTMLElement>(
      '[data-testid="tag-history-target_5"]'
    )!
    expect(event.textContent).contains(row.display.primary)
    const description = document.querySelector<HTMLElement>(
      '[data-testid="history-description-target_5"]'
    )!
    expect(description.textContent).equals(row.display.secondary)
    const pill = document.querySelector<HTMLElement>(
      '[data-testid="history-tag-target_5"]'
    )!
    expect(pill.textContent).equals('great play')
    expect(pill.parentElement!.textContent).contains(row.display.primary)
    expect(pill.parentElement!.contains(description)).equals(false)
    expect(getComputedStyle(pill.firstElementChild!).fontSize).equals(
      getComputedStyle(description).fontSize
    )
  })

  it("reads a row's accessible name as the row draws it: title, description and tag", async () => {
    // The row's label stands for its children, so whatever it leaves out is
    // drawn but never read by VoiceOver.
    await mount(
      <HistoryPopup
        viewport={{ width: 402, height: 874 }}
        fieldWidth={402}
        bounds={{ x: 20, y: 300, width: 220, height: 60 }}
        rows={[
          targets[0],
          { ...targets[1], tag: 'stalled' },
          {
            ...targets[2],
            tag: 'great play',
            display: {
              primary: 'Player 6 reaches on a single',
              secondary: 'Player 7 scores'
            }
          },
          { ...targets[3], display: { primary: 'Player 4 strikes out' } },
          { ...targets[4], description: '' },
          // A pitch's row draws its call as both title and description.
          { ...targets[5], title: 'Ball', description: 'Ball' }
        ]}
        onSelect={() => undefined}
        onClose={() => undefined}
      />
    )
    const labels = [
      ...document.querySelectorAll('[data-testid^="tag-history-"]')
    ].map(node => node.getAttribute('aria-label'))
    expect(labels).deep.equals([
      'Tag event: Event 0, Description 0',
      'Tag event: Event 1, Description 1, tagged stalled',
      'Tag event: Player 6 reaches on a single, Player 7 scores, tagged great play',
      'Tag event: Player 4 strikes out',
      'Tag event: Event 4',
      'Tag event: Ball'
    ])
  })

  it('clears the activated gesture selection after release and preserves editable input selection', async () => {
    let hold!: ReturnType<typeof useHoldSelection>
    function Harness(): React.ReactElement {
      hold = useHoldSelection()
      return <span>Gesture selection</span>
    }
    await mount(<Harness />)
    await act(async () => {
      hold.onPressIn()
      hold.onLongPress()
      hold.onPressOut()
      const range = document.createRange()
      range.selectNodeContents(document.body)
      window.getSelection()!.addRange(range)
      document.dispatchEvent(
        new window.Event('selectionchange', { bubbles: true })
      )
      expect(window.getSelection()!.rangeCount).equals(0)
    })
    const input = document.createElement('input')
    input.value = 'great catch'
    document.body.appendChild(input)
    input.select()
    input.dispatchEvent(new window.Event('select', { bubbles: true }))
    const menu = new window.MouseEvent('contextmenu', {
      bubbles: true,
      cancelable: true
    })
    input.dispatchEvent(menu)
    expect(menu.defaultPrevented).equals(false)
    expect(input.selectionStart).equals(0)
    expect(input.selectionEnd).equals(11)
    input.remove()
  })

  it('ends the list inside the field beside a side column', async () => {
    const { width, height } = Dimensions.get('window')
    const frame = {
      ...scoringFrame({
        width,
        height,
        platform: 'web',
        insets: { top: 0, bottom: 0, left: 0, right: 0 }
      }),
      fieldWidth: width - 300
    }
    // eslint-disable-next-line @typescript-eslint/unbound-method
    const canvas = HTMLCanvasElement.prototype.getContext
    HTMLCanvasElement.prototype.getContext = (() => null) as typeof canvas
    try {
      await mount(
        <BaseballScreen
          field={{
            players: [],
            selected: '',
            onSelect: () => undefined,
            view: 'home',
            zoom: 1
          }}
          frame={frame}
          onMenu={() => undefined}
          onUndo={() => undefined}
          onPitch={() => undefined}
          canPitch
          summary="Game"
          historyLabel="Ball"
          historyRows={targets}
          onHistoryOpen={() => undefined}
          onTagSelect={() => undefined}
        />
      )
      const undo = document.querySelector<HTMLElement>(
        '[aria-label="Undo Ball"]'
      )!
      await act(async () => {
        undo.dispatchEvent(
          new window.MouseEvent('mousedown', { bubbles: true, button: 0 })
        )
        await new Promise(resolve => setTimeout(resolve, 900))
      })
      const list = document.querySelector<HTMLElement>(
        '[data-testid="scoring-history-frame"]'
      )!
      // The column's 300 points, and a gap inside the field.
      expect(list.style.right).equals('calc(312px)')
    } finally {
      HTMLCanvasElement.prototype.getContext = canvas
    }
  })

  it('opens history after a long hold without undoing and retains short press Undo', async () => {
    let undos = 0
    let selected = ''
    const props: BaseballScreenProps = {
      field: {
        players: [],
        selected: '',
        onSelect: () => undefined,
        view: 'home',
        zoom: 1
      },
      onMenu: () => undefined,
      onUndo: () => {
        undos++
      },
      onPitch: () => undefined,
      canPitch: true,
      summary: 'Game',
      historyLabel: 'Ball',
      historyRows: targets,
      onHistoryOpen: () => undefined,
      onTagSelect: target => {
        selected = target.id
      }
    }
    // The field remains the actual shared component; JSDOM has no WebGL host.
    // eslint-disable-next-line @typescript-eslint/unbound-method
    const canvas = HTMLCanvasElement.prototype.getContext
    HTMLCanvasElement.prototype.getContext = (() => null) as typeof canvas
    try {
      await mount(<BaseballScreen {...props} />)
      await click('Undo Ball')
      expect(undos).equals(1)
      const undo = document.querySelector<HTMLElement>(
        '[aria-label="Undo Ball"]'
      )!
      let selections = 0
      let validSelections = 0
      const selectionChanged = (): void => {
        selections++
        if (window.getSelection()?.isCollapsed === false) validSelections++
      }
      document.addEventListener('selectionchange', selectionChanged)
      await act(async () => {
        undo.dispatchEvent(
          new window.MouseEvent('mousedown', { bubbles: true, button: 0 })
        )
        await new Promise(resolve => setTimeout(resolve, 600))
        const range = document.createRange()
        range.selectNodeContents(undo)
        window.getSelection()!.removeAllRanges()
        window.getSelection()!.addRange(range)
        document.dispatchEvent(
          new window.Event('selectionchange', { bubbles: true })
        )
        const nativeMenu = new window.MouseEvent('contextmenu', {
          bubbles: true,
          cancelable: true
        })
        undo.dispatchEvent(nativeMenu)
        expect(nativeMenu.defaultPrevented).equals(true)
        await new Promise(resolve => setTimeout(resolve, 1100))
      })
      expect(validSelections).equals(0)
      await act(async () => {
        document.dispatchEvent(
          new window.MouseEvent('mouseup', { bubbles: true, button: 0 })
        )
      })
      expect(document.body.textContent).includes('Tap event to assign a tag.')
      expect(undos).equals(1)
      window.getSelection()!.removeAllRanges()
      document.dispatchEvent(
        new window.Event('selectionchange', { bubbles: true })
      )
      expect(selections).greaterThan(0)
      await click('Tag event: Event 0, Description 0')
      expect(selected).equals('target_0')
      expect(
        document.querySelector('[aria-label="Dismiss scoring history"]')
      ).equals(null)
      await click('Undo Ball')
      expect(undos).equals(2)
      await act(async () => {
        undo.dispatchEvent(
          new window.MouseEvent('mousedown', { bubbles: true, button: 0 })
        )
        root!.unmount()
        root = undefined
      })
      const before = selections
      document.dispatchEvent(
        new window.Event('selectionchange', { bubbles: true })
      )
      expect(selections).equals(before + 1)
      document.removeEventListener('selectionchange', selectionChanged)
    } finally {
      HTMLCanvasElement.prototype.getContext = canvas
    }
  })

  it('assigns through the finished scoring screen without adding an Undo step', async () => {
    const client = new TeamStationClient({ baseUrl: '/api/v1' })
    client.game = async () => gameFixture
    client.roster = async team =>
      Array.from({ length: 9 }, (_, at) =>
        asRosterEntry({
          userId: userIdOfGumbo((team === 'away' ? 101 : 201) + at),
          gumboId: (team === 'away' ? 101 : 201) + at,
          shortName: `Player ${at + 1}`,
          jersey: String(at + 1),
          positions: [],
          isPlayer: true,
          role: 'member',
          section: 'player',
          staffRoles: [],
          inheritedFrom: null,
          bats: 'right'
        })
      )
    const source = new DevelopmentScoringSource()
    await scoringPreferences.write('tag-user', {
      help: false,
      shown: 3,
      animations: false,
      sound: false
    })
    // eslint-disable-next-line @typescript-eslint/unbound-method
    const canvas = HTMLCanvasElement.prototype.getContext
    HTMLCanvasElement.prototype.getContext = (() => null) as typeof canvas
    try {
      await mount(
        <ScoringScreen
          client={client}
          source={source}
          gameId="g1"
          userId="tag-user"
          onExit={() => undefined}
        />
      )
      await click('Ball')
      const undo = document.querySelector<HTMLElement>(
        '[aria-label="Undo Ball"]'
      )!
      await act(async () => {
        undo.dispatchEvent(
          new window.MouseEvent('mousedown', { bubbles: true, button: 0 })
        )
        await new Promise(resolve => setTimeout(resolve, 1700))
      })
      await act(async () => {
        document.dispatchEvent(
          new window.MouseEvent('mouseup', { bubbles: true, button: 0 })
        )
      })
      // iOS drops an editor presented while the history is still up.
      let together = false
      const watch = new window.MutationObserver(() => {
        together ||=
          document.querySelector('[aria-label="New tag"]') != null &&
          document.querySelector('[data-testid="scoring-history-viewport"]') !=
            null
      })
      watch.observe(document.body, { childList: true, subtree: true })
      await click('Tag event: Ball')
      await act(async () => {
        await new Promise(resolve => setTimeout(resolve, 400))
      })
      watch.disconnect()
      expect(together, 'the editor waits for the history').equals(false)
      expect(document.body.textContent).includes('Ball')
      await input('  GREAT  Pitch ')
      await click('Save tag')
      expect((await source.tagChoices('tag-user')).recent).deep.equals([
        'great pitch'
      ])
      expect(document.querySelector('[aria-label="New tag"]')).equals(null)
      await click('Undo Ball')
      expect(document.querySelector('[aria-label="Undo Ball"]')).equals(null)
      expect(
        document.querySelector('[aria-label="Nothing to undo"]')
      ).not.equals(null)
    } finally {
      HTMLCanvasElement.prototype.getContext = canvas
    }
  })

  it('normalizes a typed multiword tag using a single-line field and omits empty recents', async () => {
    const saved: Array<string | null> = []
    let closed = false
    await mount(
      <EventTagEditor
        target={targets[0]}
        loadChoices={async () => ({
          recent: [],
          popular: [{ tag: 'popular label', count: 3 }]
        })}
        saveTag={async tag => {
          saved.push(tag)
        }}
        onClose={() => {
          closed = true
        }}
      />
    )
    expect(document.body.textContent).not.includes('Recent tags')
    expect(document.body.textContent).includes('Popular tags')
    const field = document.querySelector('[aria-label="New tag"]')!
    const popular = [...document.querySelectorAll('div')].find(
      node => node.textContent === 'Popular tags'
    )!
    expect(
      field.compareDocumentPosition(popular) &
        window.Node.DOCUMENT_POSITION_FOLLOWING
    ).greaterThan(0)
    expect(document.querySelector('textarea[aria-label="New tag"]')).equals(
      null
    )
    await input('  GREAT   Catch ')
    await click('Save tag')
    expect(saved).deep.equals(['great catch'])
    expect(closed).equals(true)
  })

  it('closes on a pill at once, and says when the save behind it failed', async () => {
    let closed = false
    const failed: string[] = []
    await mount(
      <EventTagEditor
        target={targets[0]}
        loadChoices={async () => ({ recent: ['great catch'], popular: [] })}
        saveTag={async () => {
          throw new Error('Offline. Try again.')
        }}
        onClose={() => {
          closed = true
        }}
        onFailed={message => {
          failed.push(message)
        }}
      />
    )
    await input('new label')
    await click('Use tag great catch')
    expect(closed).equals(true)
    expect(failed).deep.equals(['Offline. Try again.'])
  })

  it('validates empty input, removes an existing tag and handles non-Error failures', async () => {
    const saved: Array<string | null> = []
    const failed: string[] = []
    const editor = (): React.ReactElement => (
      <EventTagEditor
        target={{ ...targets[0], tag: 'old label' }}
        loadChoices={async () => {
          // eslint-disable-next-line @typescript-eslint/prefer-promise-reject-errors
          return await Promise.reject('unavailable')
        }}
        saveTag={async tag => {
          if (tag !== null) {
            // eslint-disable-next-line @typescript-eslint/prefer-promise-reject-errors
            await Promise.reject('offline')
            return
          }
          saved.push(tag)
        }}
        onClose={() => undefined}
        onFailed={message => {
          failed.push(message)
        }}
      />
    )
    await mount(editor())
    expect(document.body.textContent).includes(
      'Tags could not be loaded. Try again.'
    )
    await input(' ')
    await click('Save tag')
    expect(document.body.textContent).includes(
      'Use between 1 and 64 characters'
    )
    await input('new label')
    await click('Save tag')
    expect(failed).deep.equals(['Tag could not be saved. Try again.'])
    await act(async () => {
      root?.unmount()
    })
    await mount(editor())
    await click('Remove tag')
    expect(saved).deep.equals([null])
  })

  it('has no busy state, closes on save while the save is held, and saves once', async () => {
    let finish: (() => void) | undefined
    const pending = new Promise<void>(resolve => {
      finish = resolve
    })
    let calls = 0
    let closed = 0
    await mount(
      <EventTagEditor
        target={targets[0]}
        loadChoices={async () => ({ recent: ['great catch'], popular: [] })}
        saveTag={async () => {
          calls++
          await pending
        }}
        onClose={() => {
          closed++
        }}
      />
    )
    await click('Use tag great catch')
    // Closed at once, the save still out.
    expect(closed).equals(1)
    await click('Use tag great catch')
    await click('Save tag')
    expect(calls).equals(1)
    expect(document.querySelector('[aria-label="Saving tag…"]')).equals(null)
    expect(
      document
        .querySelector('[aria-label="Save tag"]')
        ?.getAttribute('aria-disabled')
    ).not.equals('true')
    expect(
      document.querySelector<HTMLInputElement>('[aria-label="New tag"]')!
        .disabled
    ).equals(false)
    await act(async () => {
      root!.unmount()
      root = undefined
      finish!()
      await pending
    })
    expect(closed).equals(1)
  })

  it('shows the stored tag choices at once while their read is held (P51)', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'teamstation-tags-'))
    const executors: Array<ReturnType<typeof nodeSqliteExecutor>> = []
    let held = false
    let asked = 0
    try {
      const client = new CachingClient({
        baseUrl: 'http://x/api/v1',
        token: 'token-1',
        fetch: async (url: unknown) => {
          if (String(url).endsWith('/tags')) {
            asked++
            if (held) return await new Promise<Response>(() => undefined)
          }
          return new Response(
            JSON.stringify({
              recent: ['stored tag'],
              popular: [{ tag: 'popular tag', count: 2 }]
            })
          )
        },
        openCache: async (userId, apiBaseUrl) => {
          const executor = nodeSqliteExecutor(
            join(
              dir,
              cacheFileName(
                userId,
                new URL(apiBaseUrl, 'https://app.example.test').href
              )
            )
          )
          executors.push(executor)
          return await openCacheStore(executor)
        },
        outbox: { setTimer: () => 0, clearTimer: () => undefined }
      })
      client.openFor('usr_tags')
      // Read once with signal: the phone keeps it.
      await client.tagChoices()
      held = true
      const source = new ServerScoringSource(
        client,
        new ServerClock(async () => Date.now(), memoryStorage())
      )
      await mount(
        <EventTagEditor
          target={targets[0]}
          loadChoices={async () => await source.tagChoices()}
          saveTag={async () => undefined}
          onClose={() => undefined}
        />
      )
      await act(async () => {
        await new Promise(resolve => setTimeout(resolve, 10))
      })
      expect(document.body.textContent).includes('stored tag')
      expect(document.body.textContent).includes('popular tag')
      // The server is still asked, behind what the editor shows.
      expect(asked).equals(2)
    } finally {
      await act(async () => {
        root?.unmount()
      })
      root = undefined
      for (const executor of executors) await executor.close()
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('keeps room for the whole offline message at each standard text size (#539)', () => {
    // Two 18 pt lines through the largest standard size, scaled as the text is.
    expect([1, 1.35].map(messageLines)).deep.equals([2, 2])
    expect(messageSlotHeight(1)).equals(36)
    expect(messageSlotHeight(1.35)).equals(Math.ceil(2 * 18 * 1.35))
    // A smaller system size never shrinks the slot below the design's.
    expect(messageSlotHeight(0.8)).equals(36)
  })

  for (const fontScale of [1, 1.35])
    it(`moves no control when the offline message shows at text size ${fontScale}`, async function () {
      const saved = Object.getOwnPropertyDescriptor(Dimensions, 'get')!
      const get = Dimensions.get.bind(Dimensions)
      Object.defineProperty(Dimensions, 'get', {
        configurable: true,
        value: (key: Parameters<typeof Dimensions.get>[0]) => ({
          ...get(key),
          fontScale
        })
      })
      try {
        let fail: (reason: Error) => void = () => undefined
        await mount(
          <EventTagEditor
            target={targets[0]}
            loadChoices={async () =>
              await new Promise<never>((_resolve, reject) => {
                fail = reject
              })
            }
            saveTag={async () => undefined}
            onClose={() => undefined}
          />
        )
        const slot = (): HTMLElement => {
          const field = document.querySelector('[aria-label="New tag"]')!
          let save: Element = document.querySelector('[aria-label="Save tag"]')!
          while (
            save.parentElement != null &&
            !save.parentElement.contains(field)
          )
            save = save.parentElement
          return save.previousElementSibling as HTMLElement
        }
        const before = slot()
        expect(getComputedStyle(before).height).equals(
          `${messageSlotHeight(fontScale)}px`
        )
        const offline =
          'Cannot reach TeamStation. Check your connection and try again.'
        await act(async () => {
          fail(new HttpError('offline', offline))
        })
        const deadline = Date.now() + 2000
        while (!(slot().textContent ?? '').includes(offline)) {
          expect(Date.now(), 'the offline message never showed').lessThan(
            deadline
          )
          await act(async () => {
            await new Promise(resolve => setTimeout(resolve, 10))
          })
        }
        expect(slot(), 'the same slot before Save tag').equals(before)
        expect(getComputedStyle(slot()).height).equals(
          `${messageSlotHeight(fontScale)}px`
        )
        const message = slot().querySelector('[role="alert"]')!
        expect(getComputedStyle(message).webkitLineClamp).equals(
          String(messageLines(fontScale))
        )
      } finally {
        Object.defineProperty(Dimensions, 'get', saved)
      }
    })

  it('keeps Save tag where it is when the tags fail to load (#539)', async () => {
    let fail: (reason: Error) => void = () => undefined
    await mount(
      <EventTagEditor
        target={targets[0]}
        loadChoices={async () =>
          await new Promise<never>((_resolve, reject) => {
            fail = reject
          })
        }
        saveTag={async () => undefined}
        onClose={() => undefined}
      />
    )
    /** What stands right before Save tag in the editor's column, and its height. */
    const beforeSave = (): { node: Element | null; height: string } => {
      const field = document.querySelector('[aria-label="New tag"]')!
      let save: Element = document.querySelector('[aria-label="Save tag"]')!
      while (save.parentElement != null && !save.parentElement.contains(field))
        save = save.parentElement
      const node = save.previousElementSibling
      return {
        node,
        height: node == null ? '' : getComputedStyle(node).height
      }
    }
    const before = beforeSave()
    await act(async () => {
      fail(new HttpError('offline', 'Cannot reach TeamStation.'))
    })
    const shown = Date.now() + 2000
    while (
      !(document.body.textContent ?? '').includes('Cannot reach TeamStation.')
    ) {
      expect(Date.now(), 'the load error never showed').lessThan(shown)
      await act(async () => {
        await new Promise(resolve => setTimeout(resolve, 10))
      })
    }
    const after = beforeSave()
    expect(document.body.textContent).includes('Cannot reach TeamStation.')
    // The message takes a line kept for it: nothing it shows moves Save tag.
    expect(after.node, 'the same slot before Save tag').equals(before.node)
    expect(after.height).not.equals('')
    expect(after.height).equals(before.height)
    expect(after.node?.textContent).includes('Cannot reach TeamStation.')
  })

  it('keeps the offline message, says what helps when signed out, members-only or rate-limited, and gives anything else a short one', async function () {
    const offline =
      'Cannot reach TeamStation. Check your connection and try again.'
    const fixed = 'Tags could not be loaded. Try again.'
    const server = `Upstream failure: ${'a detail the scorer cannot act on, '.repeat(6)}and the part that would say what to do`
    const failures: Array<[unknown, string]> = [
      [new HttpError('offline', offline), offline],
      [new Error(server), fixed],
      [new HttpError('internal', server), fixed],
      // What would help instead of trying again, in the app's own words.
      [new HttpError('unauthorized', server), 'Sign in to continue'],
      [
        new HttpError('membersOnly', server),
        'You need to be a member of one of the teams to see this.'
      ],
      [
        new HttpError('rateLimited', server),
        'Too many requests. Wait a moment, then try again.'
      ]
    ]
    for (const [reason, shown] of failures) {
      await mount(
        <EventTagEditor
          target={targets[0]}
          loadChoices={async () => await Promise.reject(reason)}
          saveTag={async () => undefined}
          onClose={() => undefined}
        />
      )
      const deadline = Date.now() + 2000
      while (!(document.body.textContent ?? '').includes(shown)) {
        expect(Date.now(), `"${shown}" never showed`).lessThan(deadline)
        await act(async () => {
          await new Promise(resolve => setTimeout(resolve, 10))
        })
      }
      expect(document.body.textContent).not.includes('Upstream failure')
      await act(async () => {
        root?.unmount()
      })
      root = undefined
    }
  })

  it('renders a full-size intact inline pill immediately after descriptive words', async () => {
    await mount(
      <EventTagText
        text="A great play."
        tag="great catch"
        fillRow
        style={{ fontSize: 15, flex: 1 }}
      />
    )
    expect(document.body.textContent).includes('A great play. great catch')
    const flow = document.querySelector(
      '[aria-label="A great play. great catch"]'
    )!
    expect(window.getComputedStyle(flow).flexWrap).equals('wrap')
    expect(window.getComputedStyle(flow.firstElementChild!).flexGrow).equals(
      '0'
    )
    expect(window.getComputedStyle(flow.firstElementChild!).flexBasis).equals(
      'auto'
    )
    const pill = flow.lastElementChild!
    expect(pill.textContent).equals('great catch')
    expect(window.getComputedStyle(pill).flexShrink).equals('0')
    await act(async () => {
      root!.render(
        <ThemeProvider>
          <EventTagText text="Original description." />
        </ThemeProvider>
      )
    })
    expect(document.body.textContent).includes('Original description.')
  })
})
