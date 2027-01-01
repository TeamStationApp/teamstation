import { expect } from 'chai'
import { afterEach, describe, it } from 'mocha'
import React, { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { View } from 'react-native'

import type { PlayerPosition } from '../../common/playerSettings'
import { expectCrosses } from '../../test/easedIn'
import { steadily } from '../../test/steadyClock'
import { ThemeProvider } from '../theme/ThemeContext'
import {
  FIELD_MIN_WIDTH,
  FIELD_SPOTS,
  PositionFieldPicker,
  TEN_FIELDER_SPOTS,
  TOGGLE
} from './PositionFieldPicker'

let root: Root | undefined
const toggle = (position: string): HTMLElement =>
  document.querySelector<HTMLElement>(
    `[aria-label="Player position ${position}"]`
  )!

async function show(
  width: number,
  positions: PlayerPosition[] = [],
  onToggle: (position: PlayerPosition) => void = () => undefined,
  offered?: readonly PlayerPosition[]
): Promise<void> {
  const host = document.createElement('div')
  document.body.appendChild(host)
  root = createRoot(host)
  await act(async () => {
    root!.render(
      <ThemeProvider>
        <View style={{ width }}>
          <PositionFieldPicker
            positions={positions}
            onToggle={onToggle}
            offered={offered}
          />
        </View>
      </ThemeProvider>
    )
  })
}

/**
 * Where a toggle stands across the field, as drawn: its share of the field's
 * width less its own, so that it is placed in the field's first drawing,
 * before anything is measured, and never moves after.
 */
function across(node: HTMLElement): (width: number) => number {
  const share = parseFloat(node.style.left) / 100
  const margin =
    node.style.marginLeft === '' ? 0 : parseFloat(node.style.marginLeft)
  expect(node.style.left.endsWith('%'), node.style.left).equals(true)
  return width => share * width + margin
}

describe('PositionFieldPicker', function () {
  afterEach(async () => {
    await act(async () => {
      root?.unmount()
    })
    root = undefined
    document.body.innerHTML = ''
  })

  for (const width of [156, 200, 300])
    it(`places every position at its spot in a field ${width} wide`, async () => {
      await show(width)
      for (const { position, x, top } of FIELD_SPOTS) {
        const style = toggle(position).style
        expect(across(toggle(position))(width), position).closeTo(
          (width - TOGGLE) * x,
          1e-9
        )
        expect(style.top, position).equals(`${top}px`)
        expect(style.width).equals(`${TOGGLE}px`)
      }
    })

  it('puts DH alone, centred beneath the field, and offers no EH', async () => {
    await show(200)
    expect(toggle('DH').style.top).equals('334px')
    expect(across(toggle('DH'))(200)).closeTo((200 - TOGGLE) / 2, 1e-9)
    expect(
      FIELD_SPOTS.filter(spot => spot.top >= 334).map(spot => spot.position)
    ).deep.equals(['DH'])
    expect(toggle('EH')).equals(null)
    expect(FIELD_SPOTS).has.length(10)
  })

  it('reports the position toggled, and marks the chosen ones selected', async () => {
    const toggled: string[] = []
    await show(200, ['SS', 'CF'], position => toggled.push(position))
    await act(async () => {
      toggle('C').click()
      toggle('SS').click()
    })
    expect(toggled).deep.equals(['C', 'SS'])
    expect(toggle('SS').getAttribute('aria-selected')).equals('true')
    expect(toggle('CF').getAttribute('aria-selected')).equals('true')
    expect(toggle('C').getAttribute('aria-selected')).equals('false')
  })

  it(
    'eases a position’s colours as it is chosen, and dims the field’s as it is disabled',
    steadily(async () => {
      await show(200)
      const draw = async (
        positions: PlayerPosition[],
        disabled: boolean
      ): Promise<void> => {
        await act(async () => {
          root!.render(
            <ThemeProvider>
              <View style={{ width: 200 }}>
                <PositionFieldPicker
                  positions={positions}
                  disabled={disabled}
                  onToggle={() => undefined}
                />
              </View>
            </ThemeProvider>
          )
        })
      }
      await expectCrosses(
        () => getComputedStyle(toggle('SS')).backgroundColor,
        async () => {
          await draw(['SS'], false)
        }
      )
      expect(toggle('SS').style.opacity).equals('1')
      await expectCrosses(
        () => toggle('SS').style.opacity,
        async () => {
          await draw(['SS'], true)
        }
      )
      expect(toggle('SS').style.opacity).equals('0.5')
    })
  )

  it('reports a tap to the newest handler it was drawn with', async () => {
    const first: string[] = []
    const second: string[] = []
    await show(200, ['SS'], position => first.push(position))
    // A form redrawn on a keystroke hands the picker a new handler.
    await act(async () => {
      root!.render(
        <ThemeProvider>
          <View style={{ width: 200 }}>
            <PositionFieldPicker
              positions={['SS']}
              onToggle={position => second.push(position)}
            />
          </View>
        </ThemeProvider>
      )
    })
    await act(async () => {
      toggle('C').click()
    })
    expect(first).deep.equals([])
    expect(second).deep.equals(['C'])
  })

  const TEN: PlayerPosition[] = [
    'P',
    'C',
    '1B',
    '2B',
    '3B',
    'SS',
    'LF',
    'CF',
    'RF',
    'SF',
    'DH'
  ]
  const drawn = (): string[] =>
    [
      ...document.querySelectorAll<HTMLElement>(
        '[aria-label^="Player position "]'
      )
    ].map(one =>
      one.getAttribute('aria-label')!.slice('Player position '.length)
    )

  it('draws SF only when offered, on the ten-fielder spots', async () => {
    await show(200, [], undefined, TEN)
    expect(drawn().sort()).deep.equals([...TEN].sort())
    for (const { position, x, top } of TEN_FIELDER_SPOTS) {
      expect(across(toggle(position))(200), position).closeTo(
        (200 - TOGGLE) * x,
        1e-9
      )
      expect(toggle(position).style.top, position).equals(`${top}px`)
    }
    await act(async () => {
      root?.unmount()
    })
    document.body.innerHTML = ''
    // Not offered and not held: today's ten at today's spots.
    await show(200)
    expect(toggle('SF')).equals(null)
    for (const { position, top } of FIELD_SPOTS)
      expect(toggle(position).style.top, position).equals(`${top}px`)
  })

  it('draws a held SF that is not offered marked and disabled, and taps it nowhere', async () => {
    const toggled: string[] = []
    await show(200, ['SF', 'P'], position => toggled.push(position))
    expect(toggle('SF').getAttribute('aria-selected')).equals('true')
    expect(toggle('SF').getAttribute('aria-disabled')).equals('true')
    expect(toggle('SF').style.top).equals('0px')
    expect(toggle('P').style.top).equals('178px')
    await act(async () => {
      toggle('SF').click()
      toggle('P').click()
    })
    expect(toggled).deep.equals(['P'])
  })

  it('keeps every ten-fielder toggle clear of the others at the narrowest field', () => {
    for (const width of [FIELD_MIN_WIDTH, 200, 300]) {
      const free = width - TOGGLE
      const boxes = TEN_FIELDER_SPOTS.map(({ position, x, top }) => ({
        position,
        left: free * x,
        top
      }))
      for (const a of boxes)
        for (const b of boxes) {
          if (a === b) continue
          const apart =
            a.left + TOGGLE <= b.left ||
            b.left + TOGGLE <= a.left ||
            a.top + TOGGLE <= b.top ||
            b.top + TOGGLE <= a.top
          expect(apart, `${a.position} and ${b.position} at ${width}`).equals(
            true
          )
        }
    }
    // SS and 2B stand 1.7 pt apart at 156.
    const free = FIELD_MIN_WIDTH - TOGGLE
    const ss = TEN_FIELDER_SPOTS.find(spot => spot.position === 'SS')!
    const second = TEN_FIELDER_SPOTS.find(spot => spot.position === '2B')!
    expect(free * second.x - (free * ss.x + TOGGLE)).closeTo(1.68, 0.01)
  })
})
