import { expect } from 'chai'

import { defineHarness } from '../../../core/spec'
import {
  emulateSafeArea,
  openRosters,
  type Rosters,
  WORLD
} from '../../../rigs/scoring/port/rosters-and-defense'

/**
 * The scoring screen's shared sheets on a phone with a 34-point home
 * indicator (390 × 844): Overrides, Settings, End Half Inning and Swap Home
 * and Away each reach the window's foot, pad their content 50 points above
 * it (the inset and the sheet's own 16), draw no bottom border and a
 * one-point side border, and the two confirmations keep at least 12 points
 * between their words and their action. No write is one the screen makes
 * only by mistake.
 */

const SHEET = '[data-testid="Scoring sheet"]'

async function sheetGeometry(r: Rosters): Promise<{
  bottom: number
  padding: number
  border: string
  left: string
  right: string
}> {
  return await r.read((css: string) => {
    const n = document.querySelector(css)!
    const rect = n.getBoundingClientRect()
    const style = getComputedStyle(n)
    return {
      bottom: rect.bottom,
      padding: parseFloat(style.paddingBottom),
      border: style.borderBottomWidth,
      left: style.borderLeftWidth,
      right: style.borderRightWidth
    }
  }, SHEET)
}

export default defineHarness({
  id: 'scoring/modals/safe-area',
  title: 'Every shared scoring sheet fills the bottom safe area',
  kind: 'e2e',
  covers: ['src/app/scoring/**', 'src/app/field/**'],
  stack: 'isolated',
  fixtures: [WORLD],
  exclusive: false,
  surfaces: {
    // The field draws in 3D: a GPU, so the Mac's Chrome.
    'web-chromium': {
      devices: [],
      browser: { role: 'browser', needs: ['gpu'] }
    }
  },
  services: [],
  apps: [],
  secrets: [],
  costUsd: 0,
  minutes: 5,
  guards: [],
  faults: [],
  manual: false,
  sendsNoMail: true,
  scenarios: {
    'home-indicator-inset': async ctx => {
      const height = 844
      const r = await openRosters(
        ctx,
        { width: 390, height },
        { observeNetwork: true }
      )
      await emulateSafeArea(r, { bottom: 34 })
      for (const label of [
        'Overrides',
        'Settings',
        'End Half Inning',
        'Swap Home and Away'
      ]) {
        await r.menu(label)
        await r.shown(SHEET)
        await r.idle()
        await r.still(SHEET)
        const name = label.toLowerCase().replaceAll(' ', '-')
        await r.check(`${name}-safe-area`, async () => {
          const geometry = await sheetGeometry(r)
          expect(geometry.bottom, label).equals(height)
          expect(geometry.padding, label).equals(50)
          expect(geometry.border, label).equals('0px')
          expect(geometry.left, label).equals('1px')
          expect(geometry.right, label).equals('1px')
          if (label === 'End Half Inning' || label === 'Swap Home and Away') {
            const gap = await r.read(() => {
              const n = document.querySelector(
                '[data-testid="Scoring confirmation"]'
              )!
              const description = n.firstElementChild!.getBoundingClientRect()
              const action = n.lastElementChild!.getBoundingClientRect()
              return action.top - description.bottom
            })
            expect(gap, `${label} confirmation spacing`).at.least(12)
          }
        })
        await r.shot(`${name}-safe-area-after`)
        await r.tap(label === 'Settings' ? 'Done' : 'Cancel')
        await r.gone(SHEET)
      }
      await r.check('no-stray-writes', async () => {
        expect(await r.unexpected()).deep.equals([])
      })
    }
  }
})
