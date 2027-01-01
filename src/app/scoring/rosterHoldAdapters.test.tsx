import { expect } from 'chai'
import { afterEach, beforeEach, describe, it } from 'mocha'
import React, { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { Animated } from 'react-native'

import { type HeldClock, holdClock } from '../../test/heldClock'
import { Button } from '../components/Button'
import { changeTheme, ThemeProvider } from '../theme/ThemeContext'
import { tsBallpark } from '../theme/tsBallpark'
import { tsDark } from '../theme/tsDark'
import { RosterDrag, RosterGrip } from './RosterDrag'
import { RosterContext } from './RosterDragContext'
import type { RosterDragProps } from './rosterDragProps'
import { RosterGesture } from './rosterGesture'
import { ROSTER_HOLD_MS } from './rosterHold'
import { RosterRemoveButton } from './RosterRemoveButton'

let root: Root | undefined
/** The hold's clock: it moves only as a test says, however slow the machine. */
let clock: HeldClock
beforeEach(() => {
  clock = holdClock(Animated)
})
const wait = async (ms = ROSTER_HOLD_MS): Promise<void> => {
  await clock.pass(ms)
}
/** Whether a touch is down, and whether any touch began, in this test. */
let down = false
let touched = false
afterEach(async () => {
  await act(async () => {
    root?.unmount()
    changeTheme(tsBallpark)
  })
  // React Native Web counts the touches down, and ignores mouse presses after
  // a touch until a mouse button comes up as the browser's own mouse events
  // follow it. Finish both, so the next file's mouse presses are heard.
  if (down) await touch(document.body, 'touchcancel', 10)
  if (touched)
    document.dispatchEvent(new window.MouseEvent('mouseup', { bubbles: true }))
  down = touched = false
  document.body.innerHTML = ''
  clock.release()
})
async function setup(
  extra: Partial<RosterDragProps> = {},
  grip = false
): Promise<{
  engine: RosterGesture
  row: HTMLElement
  taps: number[]
  drops: number[]
}> {
  const host = document.createElement('div')
  document.body.append(host)
  root = createRoot(host)
  const engine = new RosterGesture(() => undefined)
  const taps: number[] = []
  const drops: number[] = []
  engine.targets.set('dest', {
    measure: async () => ({ x: 100, y: 0, width: 100, height: 100 }),
    drop: id => drops.push(id)
  })
  await act(async () => {
    root!.render(
      <ThemeProvider>
        <RosterContext.Provider value={engine}>
          <RosterDrag
            playerId={1}
            label="One"
            onTap={() => taps.push(1)}
            {...extra}
          >
            {grip && <RosterGrip label="Drag One" color="rgb(1, 2, 3)" />}
            <span>One</span>
            <button>Child</button>
          </RosterDrag>
        </RosterContext.Provider>
      </ThemeProvider>
    )
  })
  return {
    engine,
    row: host.querySelector('[data-roster-player]')!,
    taps,
    drops
  }
}
async function touch(
  row: HTMLElement,
  type: string,
  x: number,
  y = 10,
  multi = false
): Promise<Event> {
  const e = new window.Event(type, { bubbles: true, cancelable: true })
  const point = { identifier: 1, clientX: x, clientY: y }
  // A lifted or cancelled touch is no longer among the touches down.
  const lifted = type === 'touchend' || type === 'touchcancel'
  if (type === 'touchstart') down = touched = true
  if (lifted) down = false
  Object.defineProperties(e, {
    touches: {
      value: lifted
        ? []
        : multi
          ? [point, { ...point, identifier: 2 }]
          : [point]
    },
    changedTouches: { value: [point] }
  })
  await act(async () => {
    row.dispatchEvent(e)
    await new Promise(resolve => setTimeout(resolve, 0))
  })
  return e
}
describe('roster hold platform adapters', function () {
  it('drags a card with immediateMouseDrag, as the plan’s rows have, at once with a mouse and drops once', async () => {
    const { engine, row, taps, drops } = await setup({
      immediateMouseDrag: true,
      onTap: undefined
    })
    const pointer = async (type: string, x: number): Promise<void> => {
      const event = new window.MouseEvent(type, {
        bubbles: true,
        clientX: x,
        clientY: 10,
        button: 0,
        relatedTarget: type === 'pointerout' ? document.body : null
      })
      Object.defineProperties(event, {
        pointerType: { value: 'mouse' },
        pointerId: { value: 1 }
      })
      await act(async () => {
        row.dispatchEvent(event)
        await new Promise(resolve => setTimeout(resolve, 0))
      })
    }
    await pointer('pointerdown', 10)
    expect(engine.active?.id).equals(1)
    await pointer('pointerout', 20)
    await pointer('pointermove', 150)
    await pointer('pointerup', 150)
    expect(drops).deep.equals([1])
    expect(taps).deep.equals([])
    expect(engine.active).equals(null)
  })
  it('drags an immediate card at 10 px by touch or mouse with no hold, and takes 9 px for a tap (U33)', async () => {
    const { engine, row, taps, drops } = await setup({ immediate: true })
    expect(row.style.touchAction).equals('none')
    await touch(row, 'touchstart', 10)
    await touch(row, 'touchmove', 19)
    expect(engine.active).equals(null)
    await touch(row, 'touchend', 19)
    expect(taps).deep.equals([1])
    await touch(row, 'touchstart', 10)
    await touch(row, 'touchmove', 20)
    expect(engine.active?.id).equals(1)
    const move = await touch(row, 'touchmove', 150)
    expect(move.defaultPrevented).equals(true)
    await touch(row, 'touchend', 150)
    expect(drops).deep.equals([1])
    expect(taps).deep.equals([1])
    const pointer = async (type: string, x: number): Promise<void> => {
      const event = new window.MouseEvent(type, {
        bubbles: true,
        clientX: x,
        clientY: 10,
        button: 0
      })
      Object.defineProperties(event, {
        pointerType: { value: 'mouse' },
        pointerId: { value: 1 }
      })
      await act(async () => {
        row.dispatchEvent(event)
        await new Promise(resolve => setTimeout(resolve, 0))
      })
    }
    await pointer('pointerdown', 10)
    expect(engine.active).equals(null)
    await pointer('pointermove', 150)
    expect(engine.active?.id).equals(1)
    await pointer('pointerup', 150)
    await act(async () => {
      row.click()
    })
    expect(drops).deep.equals([1, 1])
    expect(taps).deep.equals([1])
    await pointer('pointerdown', 10)
    await pointer('pointermove', 15)
    await pointer('pointerup', 15)
    await act(async () => {
      row.click()
    })
    expect(taps).deep.equals([1, 1])
    expect(drops).deep.equals([1, 1])
  })
  it('lets a short tap append and lets pre-hold movement scroll without adding or dropping', async () => {
    const { engine, row, taps, drops } = await setup()
    await touch(row, 'touchstart', 10)
    await touch(row, 'touchend', 10)
    expect(taps).deep.equals([1])
    await touch(row, 'touchstart', 10)
    const move = await touch(row, 'touchmove', 10, 50)
    expect(move.defaultPrevented).equals(false)
    await wait()
    expect(engine.active).equals(null)
    await touch(row, 'touchend', 150)
    expect(taps).deep.equals([1])
    expect(drops).deep.equals([])
  })
  it('holds, prevents native scroll after activation and drops once with synthetic click suppressed', async () => {
    const { engine, row, taps, drops } = await setup()
    await touch(row, 'touchstart', 10)
    await wait()
    expect(engine.active?.id).equals(1)
    const move = await touch(row, 'touchmove', 150)
    expect(move.defaultPrevented).equals(true)
    await touch(row, 'touchend', 150)
    await act(async () => {
      row.click()
    })
    expect(drops).deep.equals([1])
    expect(taps).deep.equals([])
  })
  it('cancels holds for escape, blur, multitouch, touch cancellation and unmount', async () => {
    const { engine, row, taps, drops } = await setup()
    await touch(row.querySelector('button')!, 'touchstart', 10)
    await wait()
    expect(engine.active).equals(null)
    for (const type of ['blur', 'escape', 'multi', 'touchcancel']) {
      await touch(row, 'touchstart', 10)
      await wait()
      await act(async () => {
        if (type === 'blur') window.dispatchEvent(new window.Event('blur'))
        if (type === 'escape')
          window.dispatchEvent(
            new window.KeyboardEvent('keydown', { key: 'Escape' })
          )
      })
      if (type === 'multi') await touch(row, 'touchmove', 20, 10, true)
      if (type === 'touchcancel') await touch(row, 'touchcancel', 10)
      await touch(row, 'touchend', 150)
      expect(engine.active).equals(null)
    }
    await touch(row, 'touchstart', 10)
    await act(async () => {
      root!.unmount()
    })
    root = undefined
    await wait()
    expect(engine.active).equals(null)
    expect(taps).deep.equals([])
    expect(drops).deep.equals([])
  })
  it('picks a card up as a touch or a mouse press lands on its grip, and holds half a second anywhere else on it (N2)', async () => {
    const { engine, row, taps, drops } = await setup({}, true)
    const grip = row.querySelector<HTMLElement>('[data-roster-grip]')!
    expect(grip.style.touchAction).equals('none')
    expect(grip.textContent).equals('≡')
    expect(grip.querySelector('[aria-label="Drag One"]')!.textContent).equals(
      '≡'
    )
    // A touch on the grip: lifted as it lands, then dropped, and no tap.
    await touch(grip, 'touchstart', 4)
    expect(engine.active?.id).equals(1)
    const move = await touch(grip, 'touchmove', 150)
    expect(move.defaultPrevented).equals(true)
    await touch(grip, 'touchend', 150)
    expect(drops).deep.equals([1])
    expect(taps).deep.equals([])
    // A touch on the name holds half a second first.
    expect(ROSTER_HOLD_MS).equals(500)
    const name = row.querySelector('span')!
    await touch(name, 'touchstart', 60)
    expect(engine.active).equals(null)
    await wait(499)
    expect(engine.active).equals(null)
    await wait(1)
    expect(engine.active?.id).equals(1)
    await touch(name, 'touchend', 60)
    const pointer = async (
      target: Element,
      type: string,
      x: number
    ): Promise<void> => {
      const event = new window.MouseEvent(type, {
        bubbles: true,
        clientX: x,
        clientY: 10,
        button: 0
      })
      Object.defineProperties(event, {
        pointerType: { value: 'mouse' },
        pointerId: { value: 1 }
      })
      await act(async () => {
        target.dispatchEvent(event)
        await new Promise(resolve => setTimeout(resolve, 0))
      })
    }
    document.dispatchEvent(new window.MouseEvent('mouseup', { bubbles: true }))
    // A mouse press on the grip lifts at once; on the name, only after the
    // hold, as a touch does.
    await pointer(grip, 'pointerdown', 4)
    expect(engine.active?.id).equals(1)
    await pointer(row, 'pointermove', 150)
    await pointer(row, 'pointerup', 150)
    expect(drops).deep.equals([1, 1])
    await pointer(name, 'pointerdown', 60)
    expect(engine.active).equals(null)
    await wait(499)
    expect(engine.active).equals(null)
    await wait(1)
    expect(engine.active?.id).equals(1)
    await pointer(row, 'pointermove', 150)
    await pointer(row, 'pointerup', 150)
    await act(async () => {
      row.click()
    })
    expect(drops).deep.equals([1, 1, 1])
    expect(taps).deep.equals([])
    // A touch or a mouse press on the grip that goes nowhere is the card's
    // tap, as before it had a grip: the lifted card is put back, not
    // dropped, and the tap runs (an Add to Lineup card adds its player).
    await touch(grip, 'touchstart', 4)
    expect(engine.active?.id).equals(1)
    await touch(grip, 'touchend', 6)
    expect(engine.active).equals(null)
    expect(taps).deep.equals([1])
    document.dispatchEvent(new window.MouseEvent('mouseup', { bubbles: true }))
    await pointer(grip, 'pointerdown', 4)
    expect(engine.active?.id).equals(1)
    await pointer(row, 'pointerup', 5)
    expect(engine.active).equals(null)
    await act(async () => {
      grip.click()
    })
    expect(taps).deep.equals([1, 1])
    expect(drops).deep.equals([1, 1, 1])
    // Pressed on the grip, held past the hold and let go in place, it is
    // neither a tap nor a drop: the Add to Lineup card adds nobody.
    await touch(grip, 'touchstart', 4)
    await wait()
    await touch(grip, 'touchend', 5)
    expect(engine.active).equals(null)
    expect(taps).deep.equals([1, 1])
    expect(drops).deep.equals([1, 1, 1])
  })
  it('uses identical small clear circles and app primary fills and shadows in both themes', async () => {
    const host = document.createElement('div')
    document.body.append(host)
    root = createRoot(host)
    for (const theme of [tsBallpark, tsDark]) {
      await act(async () => {
        changeTheme(theme)
        root!.render(
          <ThemeProvider>
            <Button
              compact
              color={theme.scoringMenuActiveBackground}
              textColor={theme.scoringMenuActiveText}
              label="Save Rosters"
              accessibilityLabel="Save Rosters"
              onPress={() => undefined}
            />
            <RosterRemoveButton label="Clear P" onPress={() => undefined} />
          </ThemeProvider>
        )
      })
      const action = host.querySelector<HTMLElement>(
        '[aria-label="Save Rosters"]'
      )!
      const clear = host.querySelector<HTMLElement>('[aria-label="Clear P"]')!
      const css = window.getComputedStyle(action)
      expect(css.minHeight).equals('36px')
      expect(css.borderTopLeftRadius).equals('18px')
      expect(css.boxShadow).not.equals('none')
      expect(css.boxShadow).includes('8px')
      const expected = document.createElement('div')
      expected.style.backgroundColor = theme.scoringMenuActiveBackground
      expect(css.backgroundColor).equals(expected.style.backgroundColor)
      expect(clear.style.width).equals('32px')
      expect((clear.firstElementChild as HTMLElement).style.width).equals(
        '24px'
      )
    }
  })
  it('shows its hover from the engine’s previews with no timer, and keeps its target through a new drop callback', async () => {
    const timers = globalThis as unknown as {
      setInterval: typeof setInterval
      clearInterval: typeof clearInterval
    }
    const set = timers.setInterval
    const clear = timers.clearInterval
    // The intervals started and not yet cleared, by delay.
    const live = new Map<unknown, number>()
    timers.setInterval = ((handler: () => void, ms?: number) => {
      const id = set(handler, ms)
      live.set(id, ms ?? 0)
      return id
    }) as unknown as typeof setInterval
    timers.clearInterval = ((id: Parameters<typeof clearInterval>[0]) => {
      live.delete(id)
      clear(id)
    }) as unknown as typeof clearInterval
    const polls = (): number =>
      [...live.values()].filter(delay => delay === 40).length
    try {
      const engine = new RosterGesture(() => undefined)
      const drops: string[] = []
      const host = document.createElement('div')
      document.body.append(host)
      root = createRoot(host)
      const draw = async (name: string): Promise<void> => {
        await act(async () => {
          root!.render(
            <ThemeProvider>
              <RosterContext.Provider value={engine}>
                <RosterDrag
                  playerId={1}
                  label="One"
                  targetId="lineup-0"
                  insertion="row"
                  onDropPlayer={id => drops.push(name + ' ' + id)}
                  onReorder={() => undefined}
                >
                  <span>One</span>
                </RosterDrag>
              </RosterContext.Provider>
            </ThemeProvider>
          )
        })
      }
      await draw('first')
      // Nothing held: the card polls nothing.
      expect(polls()).equals(0)
      const target = engine.targets.get('lineup-0')
      // A parent's render hands a new arrow: the same target stays, and a
      // drop reaches the latest arrow.
      await draw('second')
      expect(engine.targets.get('lineup-0')).equals(target)
      target!.drop(3)
      expect(drops).deep.equals(['second 3'])
      const lines = (): number =>
        host.querySelectorAll('[aria-label="Lineup insertion point"]').length
      // The line appears as the preview reaches the card, at once.
      const preview = {
        x: 0,
        y: 0,
        label: 'Three',
        target: 'lineup-0',
        edge: 'before' as const
      }
      await act(async () => {
        engine.preview = preview
        for (const listener of engine.listeners) listener(preview)
      })
      expect(lines()).equals(1)
      // And leaves with the engine's own clear at a cancel or drop.
      await act(async () => {
        engine.cancel()
      })
      expect(lines()).equals(0)
      expect(polls()).equals(0)
    } finally {
      timers.setInterval = set
      timers.clearInterval = clear
    }
  })
})
