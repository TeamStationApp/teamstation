import { expect } from 'chai'
import { describe, it } from 'mocha'

import {
  backFromRosters,
  footerButton,
  type FooterNode,
  leaveRosters,
  swapLastBatters
} from './rosterFooter'

const at = (y: number): FooterNode['bounds'] => ({
  x: 20,
  y,
  width: 100,
  height: 40
})

const save: FooterNode = {
  text: 'Save Rosters',
  bounds: { x: 200, y: 700, width: 150, height: 40 }
}
/** Safari's own Back, in its toolbar under the page. */
const toolbar: FooterNode = { text: 'Back', bounds: at(800) }

/** A phone that shows `screens` in turn, one more after each press. */
function phone(screens: FooterNode[][]): { m: any; presses: string[] } {
  const presses: string[] = []
  let shown = 0
  return {
    presses,
    m: {
      hierarchy: async () => ({ children: screens[shown] }),
      tapOnPoint: async (point: unknown) => {
        presses.push(JSON.stringify(point))
        shown = Math.min(shown + 1, screens.length - 1)
      }
    }
  }
}

describe('the roster footer on a phone', function () {
  it("finds the footer's Back, never Safari's", function () {
    expect(footerButton({ children: [toolbar, save] }, 'Back')).equals(
      undefined
    )
    expect(footerButton({ children: [toolbar] }, 'Back')).equals(undefined)
    expect(
      footerButton(
        { children: [toolbar, { text: 'Back', bounds: at(701) }, save] },
        'Back'
      )
    ).deep.equals(at(701))
  })

  it('closes a clean sheet with one press', async function () {
    const { m, presses } = phone([
      [{ accessibilityText: 'Back', bounds: at(700) }, save],
      []
    ])
    await backFromRosters(m)
    expect(presses).length(1)
  })

  it('cancels an edited sheet, then goes back', async function () {
    const { m, presses } = phone([
      [{ text: 'Cancel', bounds: at(700) }, save],
      [{ text: 'Back', bounds: at(700) }, save],
      []
    ])
    await leaveRosters(m)
    expect(presses).length(2)
  })

  it('says so when Back does not come, or does not close', async function () {
    const failed = async (screens: FooterNode[][]): Promise<string> =>
      await backFromRosters(phone(screens).m, 0).then(
        () => '',
        (error: unknown) => String(error)
      )
    expect(
      await failed([[{ text: 'Cancel', bounds: at(700) }, save]])
    ).includes('shows no Back')
    expect(await failed([[{ text: 'Back', bounds: at(700) }, save]])).includes(
      'stayed open'
    )
  })

  it('swaps the last two batters', async function () {
    const taps: string[] = []
    await swapLastBatters(
      { evaluate: async () => ['Remove Mike', 'Remove Ken', 'Remove Hank'] },
      async label => {
        taps.push(label)
      }
    )
    expect(taps).deep.equals(['Lineup', 'Remove Ken', 'Add Ken to Lineup'])
  })
})
