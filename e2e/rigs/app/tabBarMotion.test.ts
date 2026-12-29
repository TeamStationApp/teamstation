import { expect } from 'chai'
import { describe, it } from 'mocha'

import { openAccessibility } from './tabBarMotion'

/** Settings left `depth` pages in, its main list showing Accessibility `where`. */
function settings(depth: number, where: 'below' | 'above' | 'nowhere'): any {
  const phone = {
    depth,
    taps: [] as string[],
    hierarchy: async () => ({
      children:
        phone.depth === 0
          ? [{ type: 'NavigationBar', id: 'Settings' }]
          : [
              {
                type: 'Button',
                id: 'BackButton',
                text: 'Apps',
                bounds: { x: 16, y: 59, width: 44, height: 44 }
              }
            ]
    }),
    scrollUntilVisible: async ({ direction }: { direction: string }) => {
      const found =
        phone.depth === 0 &&
        where === (direction === 'DOWN' ? 'below' : 'above')
      if (!found) throw new Error("Element not found: text='Accessibility'")
    },
    tapOn: async (tap: { point?: string; text?: string }) => {
      phone.taps.push(tap.point ?? tap.text ?? '')
      if (tap.point === '38,81') phone.depth--
    }
  }
  return phone
}

describe('the Reduce Motion rig', function () {
  it('opens Accessibility from the main list', async function () {
    const phone = settings(0, 'below')
    await openAccessibility(phone, 0)
    expect(phone.taps).deep.equals(['Accessibility'])
  })

  it('goes back from a page left open, and up a list left at its end', async function () {
    const phone = settings(2, 'above')
    await openAccessibility(phone, 0)
    expect(phone.taps).deep.equals(['38,81', '38,81', 'Accessibility'])
  })

  it('fails when the list has no such row', async function () {
    const phone = settings(1, 'nowhere')
    const failure = await openAccessibility(phone, 0).then(
      () => 'opened',
      (error: unknown) => String(error)
    )
    expect(failure).includes('Element not found')
    expect(phone.taps).deep.equals(['38,81'])
  })
})
