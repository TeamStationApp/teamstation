import { expect } from 'chai'
import { afterEach, describe, it } from 'mocha'
import React from 'react'

import { find, mount, press, unmount } from '../../test/gameFormDom'
import { BluePillButton } from './BluePillButton'

/** `scoreActionColor`, as the browser reports it. */
const BLUE = 'rgb(29, 78, 216)'
const WHITE = 'rgb(255, 255, 255)'

const pill = (): HTMLElement =>
  document.querySelector<HTMLElement>('[data-testid="blue-pill"]')!

interface Fiber {
  memoizedProps?: Record<string, unknown>
  return: Fiber | null
}
/** How far past the pill a touch reaches, which a browser does not draw. */
function reach(): unknown {
  const key = Object.keys(pill()).find(one => one.startsWith('__reactFiber'))!
  let fiber: Fiber | null = (pill() as unknown as Record<string, Fiber | null>)[
    key
  ]
  while (fiber != null && fiber.memoizedProps?.hitSlop == null)
    fiber = fiber.return
  return fiber?.memoizedProps?.hitSlop
}

describe('the blue pill', function () {
  afterEach(unmount)

  it('is blue with white text, centred in a row of its own at its own width', async function () {
    let pressed = 0
    await mount(
      <BluePillButton
        label="Add date window"
        accessibilityLabel="Add a date window"
        testID="blue-pill"
        onPress={() => {
          pressed++
        }}
      />
    )
    expect(getComputedStyle(pill()).backgroundColor).equals(BLUE)
    const label = [...pill().querySelectorAll<HTMLElement>('*')].find(
      node => node.textContent === 'Add date window'
    )!
    expect(getComputedStyle(label).color).equals(WHITE)
    expect(getComputedStyle(pill()).height).equals('48px')
    const row = getComputedStyle(pill().parentElement!)
    expect(row.display).equals('flex')
    expect(row.alignItems).equals('center')
    // The name is the Button's own.
    expect(find('Add a date window')).equals(pill())
    await press('Add a date window')
    expect(pressed).equals(1)
  })

  it('is the 36-point pill reaching 48 points, with no row, when compact', async function () {
    await mount(
      <div data-testid="cell">
        <BluePillButton
          compact
          label="Set"
          testID="blue-pill"
          onPress={() => undefined}
        />
      </div>
    )
    const style = getComputedStyle(pill())
    expect(style.height).equals('36px')
    expect(style.backgroundColor).equals(BLUE)
    expect(style.alignSelf).equals('center')
    expect(pill().parentElement!.dataset.testid).equals('cell')
    expect(reach()).equals(6)
  })

  for (const compact of [false, true])
    it(`is dimmed and does not press while disabled${compact ? ', compact' : ''}`, async function () {
      let pressed = 0
      await mount(
        <BluePillButton
          compact={compact}
          label="Add date window"
          testID="blue-pill"
          disabled
          onPress={() => {
            pressed++
          }}
        />
      )
      expect(pill().getAttribute('aria-disabled')).equals('true')
      expect(getComputedStyle(pill()).opacity).equals('0.5')
      await press('Add date window')
      expect(pressed).equals(0)
    })

  for (const compact of [false, true])
    it(`takes its host’s look${compact ? ', compact' : ''}, which holds its colour while disabled`, async function () {
      await mount(
        <BluePillButton
          compact={compact}
          label="Add date window"
          testID="blue-pill"
          disabled
          style={{ opacity: 1 }}
          onPress={() => undefined}
        />
      )
      expect(getComputedStyle(pill()).opacity).equals('1')
      expect(getComputedStyle(pill()).backgroundColor).equals(BLUE)
    })
})
