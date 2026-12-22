import { expect } from 'chai'
import { afterEach, describe, it } from 'mocha'
import React, { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'

import { ThemeProvider } from '../theme/ThemeContext'
import {
  PLAYER_POSITION_SPOTS,
  PlayerPositionField,
  POSITION_BUTTON_SIZE,
  positionSpots,
  TEN_FIELDER_SPOTS
} from './PlayerPositionField'
import { ALL_POSITIONS, POSITIONS } from './scoringTypes'

const TEN = ALL_POSITIONS.slice(0, 10)

let root: Root | undefined
let host: HTMLDivElement | undefined
afterEach(async () => {
  await act(async () => {
    root?.unmount()
  })
  root = undefined
  host?.remove()
  host = undefined
})
const toggle = (position: string): HTMLElement | null =>
  document.querySelector<HTMLElement>(
    `[aria-label="Player position ${position}"]`
  )
async function mount(
  props: Partial<Parameters<typeof PlayerPositionField>[0]>
): Promise<string[]> {
  const toggled: string[] = []
  host = document.createElement('div')
  document.body.appendChild(host)
  root = createRoot(host)
  await act(async () => {
    root!.render(
      <ThemeProvider>
        <PlayerPositionField
          positions={[]}
          onToggle={position => toggled.push(position)}
          {...props}
        />
      </ThemeProvider>
    )
  })
  return toggled
}
/** The fielding spots drawn, by their test ids. */
const drawn = (): string[] =>
  [...document.querySelectorAll('[data-testid^="Position spot "]')].map(spot =>
    spot.getAttribute('data-testid')!.slice('Position spot '.length)
  )

describe('the player entry sheet’s position field', function () {
  it('keeps every two ten-fielder toggles apart at 156 points wide, SS and 2B 1.7 apart', function () {
    const free = 156 - POSITION_BUTTON_SIZE
    const boxes = TEN_FIELDER_SPOTS.map(spot => ({
      position: spot.position,
      left: free * spot.x,
      right: free * spot.x + POSITION_BUTTON_SIZE,
      top: spot.y,
      bottom: spot.y + POSITION_BUTTON_SIZE
    }))
    for (const a of boxes)
      for (const b of boxes)
        if (a !== b)
          expect(
            a.right <= b.left ||
              b.right <= a.left ||
              a.bottom <= b.top ||
              b.bottom <= a.top,
            `${a.position} and ${b.position}`
          ).equals(true)
    const at = (position: string): (typeof boxes)[number] =>
      boxes.find(box => box.position === position)!
    expect(at('2B').left - at('SS').right).closeTo(1.68, 0.01)
    // The extra hitter row at 334 stays below C.
    expect(at('C').bottom).at.most(334)
    expect(TEN_FIELDER_SPOTS.map(spot => spot.position).sort()).deep.equals(
      [...TEN].sort()
    )
  })

  it('draws today’s nine spots exactly without SF', async function () {
    expect(positionSpots(POSITIONS, [])).deep.equals(PLAYER_POSITION_SPOTS)
    expect(positionSpots(POSITIONS, ['SS', 'DH', 'EF'])).deep.equals(
      PLAYER_POSITION_SPOTS
    )
    await mount({ positions: ['SS'] })
    expect(drawn()).deep.equals(
      PLAYER_POSITION_SPOTS.map(spot => spot.position)
    )
    expect(toggle('SF')).equals(null)
    expect(toggle('DH')).not.equals(null)
  })

  it('offers SF on the ten-fielder spots in a ten-fielder game, and toggles it', async function () {
    expect(positionSpots(TEN, [])).deep.equals(TEN_FIELDER_SPOTS)
    const toggled = await mount({ offered: TEN })
    expect(drawn()).deep.equals(TEN_FIELDER_SPOTS.map(spot => spot.position))
    const sf = toggle('SF')!
    expect(sf.getAttribute('aria-disabled')).not.equals('true')
    await act(async () => {
      sf.click()
    })
    expect(toggled).deep.equals(['SF'])
    const spot = document.querySelector<HTMLElement>(
      '[data-testid="Position spot SF"]'
    )!
    expect(spot.style.top).equals('0px')
  })

  it('draws a held SF the game does not offer marked and disabled, on the ten-fielder spots', async function () {
    expect(positionSpots(POSITIONS, ['SF'])).deep.equals(TEN_FIELDER_SPOTS)
    const toggled = await mount({ positions: ['SF', 'SS'] })
    expect(drawn()).deep.equals(TEN_FIELDER_SPOTS.map(spot => spot.position))
    const sf = toggle('SF')!
    expect(sf.getAttribute('aria-pressed')).equals('true')
    expect(sf.getAttribute('aria-disabled')).equals('true')
    await act(async () => {
      sf.click()
      toggle('SS')!.click()
    })
    expect(toggled).deep.equals(['SS'])
  })

  it('reports a tap to the newest handler it was drawn with', async function () {
    const first = await mount({ positions: ['SS'] })
    const second: string[] = []
    // A form redrawn on a keystroke hands the field a new handler.
    await act(async () => {
      root!.render(
        <ThemeProvider>
          <PlayerPositionField
            positions={['SS']}
            onToggle={position => second.push(position)}
          />
        </ThemeProvider>
      )
    })
    await act(async () => {
      toggle('C')!.click()
      toggle('DH')!.click()
    })
    expect(first).deep.equals([])
    expect(second).deep.equals(['C', 'DH'])
    expect(toggle('SS')!.getAttribute('aria-pressed')).equals('true')
  })
})
