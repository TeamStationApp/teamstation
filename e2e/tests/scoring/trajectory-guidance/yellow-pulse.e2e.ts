import { expect } from 'chai'

import { eventually } from '../../../core/readback'
import { defineHarness, type HarnessContext } from '../../../core/spec'
import { aimLandingAt, placeOffered } from '../../../rigs/fieldPointer'
import {
  field,
  fieldReady,
  frames,
  openScoringScreen,
  press,
  readGuide,
  reducedMotion,
  shot,
  shown,
  tap
} from '../../../rigs/scoring/port/controls-and-layout-b'

/**
 * The trajectory step's guidance once a hit is placed: its values are
 * yellow, bold text with no badge behind them (one for a single, two for a
 * home run, which names its type too), and the trajectory value's shadow
 * pulses while the value itself stays at full opacity. Reduced motion
 * stills the pulse; Undo takes the guidance away.
 */

const SHADOW = '[data-testid="Ball trajectory shadow"]'

async function guidance(
  ctx: HarnessContext,
  width: 390 | 844,
  homeRun: boolean
): Promise<void> {
  const s = await openScoringScreen(ctx, {
    size: { width, height: width === 390 ? 844 : 390 },
    bats: 'right'
  })
  await tap(s, 'Swing in Play')
  await tap(s, homeRun ? 'Home Run' : 'Single')
  await fieldReady(s)
  if (homeRun) {
    await shown(s, '[aria-label^="Home run type:"]')
    // Placed on the guide, where it already points.
    const guide = await readGuide(s)
    await aimLandingAt(field(s), guide.x, guide.z)
  } else await placeOffered(field(s))
  await shown(s, '[aria-label^="Ball trajectory:"]')
  const style = await s.page.$$eval('[data-testid$=" value"]', nodes =>
    nodes.map(node => {
      const st = getComputedStyle(node)
      const parent = getComputedStyle(node.parentElement!)
      return {
        color: st.color,
        weight: st.fontWeight,
        background: parent.backgroundColor,
        radius: parent.borderRadius
      }
    })
  )
  const samples = await frames<{ shadow: number; foreground: number }>(
    s,
    `({
      shadow: Number(getComputedStyle(document.querySelector('[data-testid="Ball trajectory shadow"]')).opacity),
      foreground: Number(getComputedStyle(document.querySelector('[data-testid="Ball trajectory value"]')).opacity)
    })`,
    3500
  )
  await ctx.checkpoint(
    'yellow-text-pulsing-shadow',
    {
      readBack: async () => {
        expect(style).has.length(homeRun ? 2 : 1)
        for (const row of style)
          expect(row).deep.equals({
            color: 'rgb(241, 207, 85)',
            weight: '700',
            background: 'rgba(0, 0, 0, 0)',
            radius: '0px'
          })
        expect(Math.max(...samples.map(one => one.shadow))).greaterThan(0.8)
        expect(Math.min(...samples.map(one => one.shadow))).lessThan(0.2)
        expect(samples.every(one => one.foreground === 1)).equals(true)
      }
    },
    s.m
  )
  await shot(s, `guidance-${homeRun ? 'home-run' : 'single'}-${width}`)
  await reducedMotion(s, true)
  await ctx.checkpoint(
    'still-for-reduced-motion',
    {
      readBack: async () => {
        await s.page.waitForFunction(
          (selector: string) =>
            getComputedStyle(document.querySelector(selector)!).opacity === '0',
          {},
          SHADOW
        )
      }
    },
    s.m
  )
  await reducedMotion(s, false)
  await ctx.checkpoint(
    'pulsing-again',
    {
      readBack: async () => {
        await s.page.waitForFunction(
          (selector: string) =>
            Number(
              getComputedStyle(document.querySelector(selector)!).opacity
            ) > 0.5,
          {},
          SHADOW
        )
      }
    },
    s.m
  )
  await press(s, '[aria-label^="Undo "]', 'Undo')
  await ctx.checkpoint(
    'undone',
    {
      readBack: async () => {
        await eventually(async () => {
          expect(await s.page.$(SHADOW)).equals(null)
        })
      }
    },
    s.m
  )
}

export default defineHarness({
  id: 'scoring/trajectory-guidance/yellow-pulse',
  title:
    'Trajectory guidance pulses yellow text without badges, and stills for reduced motion',
  kind: 'e2e',
  covers: ['src/app/scoring/**', 'src/app/field/**'],
  stack: 'isolated',
  fixtures: ['scoring-field'],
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
  minutes: 8,
  guards: [],
  faults: [],
  manual: false,
  sendsNoMail: true,
  scenarios: {
    'single-at-390px': async ctx => {
      await guidance(ctx, 390, false)
    },
    'single-at-844px': async ctx => {
      await guidance(ctx, 844, false)
    },
    'home-run-at-390px': async ctx => {
      await guidance(ctx, 390, true)
    },
    'home-run-at-844px': async ctx => {
      await guidance(ctx, 844, true)
    }
  }
})
