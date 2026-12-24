import { randomUUID } from 'node:crypto'
import { writeFileSync } from 'node:fs'

import { defineHarness } from '../../../core/spec'
import { clearSignInLimits } from '../../../rigs/coach/coachApp'
import { browserAppOf, SAFARI, signInOnPhone } from '../../../rigs/mobileWeb'
import {
  setToolbarLayout,
  type ToolbarLayout
} from '../../../rigs/platform/browserToolbarLayout'
import {
  hideSafariToolbar,
  requireStagedProbe
} from '../../../rigs/scoringViewportPhone'

const HOLD_MS = 10000
const VARIANTS = [
  'htmlDvh',
  'htmlLvh',
  'bodyLvh',
  'bodyScrolls',
  'overscrollAuto',
  'htmlClip',
  'rootFixed',
  'scrollBack'
]
const pause = async (ms: number): Promise<void> => {
  await new Promise(resolve => setTimeout(resolve, ms))
}

/** Diagnostic only: does the Top layout's shift last, and which rule causes it. */
async function shift(ctx: any): Promise<void> {
  const control = ctx.stack.control
  const origin: string = ctx.stack.origin
  await requireStagedProbe(origin)
  const world = await ctx.fixture('coach-game')
  const { platform, appId } = browserAppOf(ctx.surface)
  const m = await ctx.attach('phone', { platform, appId })
  const evidence = (name: string, data: string | Buffer): void => {
    writeFileSync(ctx.artifact(name), data)
  }
  const shoot = async (name: string): Promise<void> => {
    evidence(name + '.png', Buffer.from(await m.screenshot()))
  }
  const rowsOf = async (run: string, channel: string): Promise<any[]> => {
    const prefix = `/api/v1/viewport-observation/${run}/${channel}/`
    const { requests } = await control.call(
      'GET',
      'requests?path=' + encodeURIComponent(prefix)
    )
    return requests.map((q: any) => ({
      at: q.at,
      ...JSON.parse(
        Buffer.from(q.path.slice(prefix.length), 'base64url').toString()
      )
    }))
  }
  const until = async (
    run: string,
    channel: string,
    ok: (r: any) => boolean
  ): Promise<any> => {
    for (const end = Date.now() + 20000; Date.now() < end; await pause(400)) {
      const last = (await rowsOf(run, channel)).at(-1)
      if (last != null && ok(last)) return last
    }
    throw new Error('no matching reading for ' + run)
  }
  const summary: any[] = []
  const short = (r: any): any => ({
    at: r.at,
    root: r.root?.top,
    menu: r.menu?.top,
    strip: r.strip?.bottom,
    top: r.top,
    bottom: r.bottom,
    ...r.diag
  })
  const look = async (
    variant: string,
    channel: 'scoring' | 'reference',
    holdMs: number
  ): Promise<void> => {
    const run = randomUUID()
    await m.launchApp({ appId: SAFARI, stopApp: true })
    await m.openLink({
      link: `${origin}/viewportProbe/${channel}.html?run=${run}&game=${world.ids.game}&variant=${variant}`,
      browser: true
    })
    const shown = await until(run, channel, r => r.small > r.width)
    const hideAt = Date.now()
    await hideSafariToolbar(m)
    const hidden = await until(
      run,
      channel,
      r => r.bottom - r.top > shown.bottom - shown.top + 8
    )
    const key = channel + '-' + variant
    await shoot(key + '-start')
    const heldFrom = Date.now()
    await pause(holdMs)
    await shoot(key + '-end')
    const heldTo = Date.now()
    const all = (await rowsOf(run, channel)).map(short)
    evidence(
      key + '.json',
      JSON.stringify({ key, hideAt, heldFrom, heldTo, all }, null, 1)
    )
    summary.push({
      key,
      shown: short(shown),
      hidden: short(hidden),
      end: all.at(-1),
      held: all.filter(r => r.at >= heldFrom && r.at <= heldTo).length
    })
    evidence('summary.json', JSON.stringify(summary, null, 1))
  }
  let own: ToolbarLayout | undefined
  try {
    await m.setOrientation({ orientation: 'PORTRAIT' })
    const { found } = await setToolbarLayout(m, 'ios', 'top', {
      evidence,
      onFound: async layout => {
        own = layout
        evidence('toolbar-original.json', JSON.stringify({ layout }))
      }
    })
    own = found
    await m.launchApp({ appId: SAFARI, stopApp: false })
    await clearSignInLimits(ctx)
    await signInOnPhone(m, world.accounts.scorekeeper, origin, true)
    await look('none', 'scoring', HOLD_MS)
    for (const variant of VARIANTS)
      try {
        await look(variant, 'scoring', 1500)
      } catch (error) {
        summary.push({ key: variant, error: String(error) })
        evidence('summary.json', JSON.stringify(summary, null, 1))
      }
    await look('none', 'reference', 1500)
  } finally {
    if (own != null) {
      const back = own
      const restore = async (): Promise<void> => {
        await setToolbarLayout(m, 'ios', back, { evidence })
      }
      await restore().catch(restore)
      await shoot('settings-after')
    }
  }
}

export default defineHarness({
  id: 'platform/web/toolbar-shift',
  title: 'What moves the scoring page when Safari hides a top toolbar',
  kind: 'e2e',
  covers: ['src/app/web/index.html'],
  stack: 'isolated',
  fixtures: ['coach-game'],
  exclusive: false,
  surfaces: {
    'web-safari-ios': {
      devices: [
        { role: 'phone', needs: ['ios-phone', 'gpu'], simulator: 'never' }
      ]
    }
  },
  services: ['viewport-probe'],
  apps: [],
  secrets: [],
  costUsd: 0,
  minutes: 20,
  guards: [],
  faults: [],
  manual: false,
  sendsNoMail: true,
  scenarios: { shift }
})
