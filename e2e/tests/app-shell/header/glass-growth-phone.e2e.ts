import { expect } from 'chai'

import { defineHarness, type HarnessContext } from '../../../core/spec'
import {
  atTop,
  bandFrameOf,
  boundsOf,
  expectedPaneBottom,
  glassFrameOf,
  linesInColumn,
  phoneToTop,
  readHierarchy,
  stepOnPhone
} from '../../../rigs/app/glassGrowth'
import { prove, proveLog } from '../../../rigs/app/keyboardDock'
import {
  openPath,
  openPhone,
  type Phone,
  signInPerson
} from '../../../rigs/app-shell/longListsPhone'
import { unitsPerPoint } from '../../../rigs/people/pinnedHeadLogic'

/**
 * On a phone, the header's glass grows over a `StickySectionLayout`'s whole
 * sticky stack with the scroll, on the `long-lists` world's division page and
 * umpire schedule, signed in as its person: 40pt drags from rest to the pin
 * and back move the pane's lower line 1:1 with the scroll. iOS reads every
 * step's pane from the hierarchy, and pinned, the pane reaches the umpire
 * column headers' lower edge. Android's hierarchy leaves the empty pane
 * out, so its steps read the one lower line from each screenshot, where the
 * scroll puts it, the header and pane one filled surface. The web's
 * scenarios are `app-shell/header/glass-growth`.
 */

/** The screen, in the hierarchy's units, from its root. */
async function screenOf(
  phone: Phone
): Promise<{ width: number; height: number }> {
  const root = await readHierarchy<{
    bounds: { width: number; height: number }
  }>(phone.m)
  return { width: root.bounds.width, height: root.bounds.height }
}

/** 40pt steps from rest to the pin and back, every step's pane checked. */
async function stickyOnIos(
  ctx: HarnessContext,
  m: any,
  screen: { width: number; height: number },
  name: string
): Promise<void> {
  await stepOnPhone(
    m,
    screen,
    name,
    async shot => {
      await prove(ctx, m, `${shot}.png`)
    },
    false,
    2,
    'sticky'
  )
}

/** A PNG's size, from its header. */
function pngSize(png: Buffer): { width: number; height: number } {
  return { width: png.readUInt32BE(16), height: png.readUInt32BE(20) }
}

/**
 * 40pt steps to the pin, the one lower line read from each screenshot,
 * where the scroll puts the pane's edge.
 */
async function stickyOnAndroid(
  ctx: HarnessContext,
  m: any,
  name: string
): Promise<void> {
  const png = async (): Promise<Buffer> => Buffer.from(await m.screenshot())
  const first = pngSize(await png())
  // The hierarchy's units are the screenshot's pixels on Android.
  const density = unitsPerPoint(false, first.width)
  // A screen just opened may not have drawn its stack yet, as
  // `phoneFrame` waits on iOS: read again for up to 15 seconds, and keep the
  // last dump that lacked it.
  const frame = async (): Promise<
    NonNullable<ReturnType<typeof bandFrameOf>>
  > => {
    const end = Date.now() + 15000
    for (;;) {
      const root = await readHierarchy(m)
      const read = bandFrameOf(root, 'sticky')
      if (read != null) return read
      if (Date.now() > end) {
        proveLog(ctx, `${name}-missing.json`, JSON.stringify(root, null, 2))
        throw new Error(`${name}: no sticky section on screen`)
      }
      await new Promise(resolve => setTimeout(resolve, 500))
    }
  }
  // From the top: a page that opens anchored starts pinned, and its rows
  // scroll under the pinned stack until the top comes into view.
  let now = await frame()
  for (let i = 0; ; i++) {
    if (i === 40) throw new Error(`${name}: the page never came to its top`)
    await m.dragPath({ points: ['2%, 30%', '2%, 85%'], duration: 400 })
    await new Promise(resolve => setTimeout(resolve, 1200))
    const after = await frame()
    const top = atTop(now, after, 4)
    now = after
    if (top) break
  }
  const pinAt = now.bandTop - now.headerBottom
  for (let step = 0; step < 40; step++) {
    const shot = await png()
    const expected = expectedPaneBottom(
      { ...now, paneTop: 0, paneBottom: 0 },
      pinAt
    )
    const seen = linesInColumn(shot, 6, Math.round(now.bandBottom + 8))
    expect(seen, `${name} step ${step}: one line`).length(1)
    expect(
      Math.abs(seen[0] - expected),
      `${name} step ${step}: the line where the scroll puts it`
    ).lte(4)
    await prove(ctx, m, `${name}-step-${String(step).padStart(2, '0')}.png`)
    if (Math.abs(now.bandTop - now.headerBottom) <= 4) break
    const from = 60
    const to = from - ((40 * density) / first.height) * 100
    await m.dragPath({
      points: [`2%, ${from}%`, `2%, ${to.toFixed(3)}%`],
      duration: 1500
    })
    now = await frame()
  }
  expect(Math.abs(now.bandTop - now.headerBottom)).lte(4)
}

export default defineHarness({
  id: 'app-shell/header/glass-growth-phone',
  title:
    'On a phone the header’s glass grows down over a sticky section stack with the scroll',
  kind: 'e2e',
  covers: [
    'src/app/components/AppHeader.tsx',
    'src/app/components/GlassView.native.tsx',
    'src/app/components/pinnedGlass.ts',
    'src/app/components/sceneTop.ts',
    'src/app/components/StickySectionLayout.native.tsx'
  ],
  stack: 'isolated',
  fixtures: ['long-lists'],
  exclusive: false,
  surfaces: {
    'ios-app': {
      devices: [{ role: 'phone', needs: ['ios-phone'], simulator: 'allowed' }]
    },
    'android-app': {
      devices: [
        { role: 'phone', needs: ['android-phone'], simulator: 'allowed' }
      ]
    }
  },
  services: [],
  apps: ['teamstation-ios', 'teamstation-android'],
  secrets: [],
  costUsd: 0.1,
  // iOS reads the umpire table's whole hierarchy per step (55-90 s): 30-45 min, so a 60-min ceiling.
  minutes: 20,
  guards: [],
  faults: ['api-500', 'wrong-data', 'app-crash'],
  manual: false,
  sendsNoMail: true,
  scenarios: {
    'sticky-sections': async ctx => {
      const world = await ctx.fixture('long-lists')
      const phone = await openPhone(ctx)
      await signInPerson(ctx, phone)
      const { m } = phone
      await openPath(phone, `divisions/${world.ids.division}?tab=schedule`)
      await m.assertVisible({ text: 'Division sections', timeout: 30000 })
      if (phone.android) {
        await stickyOnAndroid(ctx, m, 'android-division')
        await openPath(phone, `umpires/${world.ids.league}`)
        await m.assertVisible({ id: 'umpire-sticky-stack', timeout: 30000 })
        await stickyOnAndroid(ctx, m, 'android-umpire')
        return
      }
      const screen = await screenOf(phone)
      await stickyOnIos(ctx, m, screen, 'ios-division')
      await openPath(phone, `umpires/${world.ids.league}`)
      await m.assertVisible({ id: 'umpire-sticky-stack', timeout: 30000 })
      // It opens at the next game, pinned: the steps start from the top.
      await phoneToTop(m, screen, 'ios-umpire', 'sticky')
      await stickyOnIos(ctx, m, screen, 'ios-umpire')
      // Pinned again: the pane reaches the column headers' lower edge.
      await stepOnPhone(
        m,
        screen,
        'ios-umpire-pin',
        async () => undefined,
        true,
        2,
        'sticky'
      )
      const root = await readHierarchy(m)
      const frame = glassFrameOf(root, screen.height, 'sticky')!
      const columns = boundsOf(root, 'umpire-table-header')!
      expect(Math.abs(frame.paneBottom - (columns.y + columns.height))).lte(2)
    }
  }
})
