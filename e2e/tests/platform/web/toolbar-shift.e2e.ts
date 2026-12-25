import { randomUUID } from 'node:crypto'
import { writeFileSync } from 'node:fs'

import { defineHarness } from '../../../core/spec'
import { clearSignInLimits } from '../../../rigs/coach/coachApp'
import { browserAppOf, SAFARI, signInOnPhone } from '../../../rigs/mobileWeb'
import {
  setToolbarLayout,
  type ToolbarLayout
} from '../../../rigs/platform/browserToolbarLayout'
import { signInTestAccount } from '../../../../src/test/passwordFixtures'
import { readJson } from '../../../core/readback'
import {
  hideSafariToolbar,
  reopenSafariToolbar,
  requireStagedProbe,
  tapViewportBall
} from '../../../rigs/scoringViewportPhone'

const VARIANTS = [
  'none',
  'shell',
  'shellTop',
  'scrollBack',
  'scrollLate',
  'scrollNudge',
  'bodyFixed',
  'tall'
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
  /** Where the phone itself says the page's controls are, in points of the screen. */
  const native = async (): Promise<any> => {
    const out: any = {}
    const visit = (node: any): void => {
      const name = node.text ?? node.id
      const b = node.bounds
      if (b != null && b.height > 0)
        for (const want of ['Open scoring menu', 'Ball'])
          if ((node.text === want || node.id === want) && out[want] == null)
            out[want] = { y: b.y, height: b.height, type: node.type, name }
      for (const child of node.children ?? []) visit(child)
    }
    for (const node of [await m.hierarchy()].flat()) visit(node)
    return out
  }
  const token = await signInTestAccount(
    origin + '/api/v1',
    world.accounts.coach
  )
  const balls = async (): Promise<number> => {
    const events = await readJson(
      origin,
      `/api/v1/games/${world.ids.game}/events`,
      { headers: { authorization: 'Bearer ' + token } }
    )
    return [...JSON.stringify(events).matchAll(/"call":\{"code":"B"/g)].length
  }
  const look = async (variant: string): Promise<void> => {
    const run = randomUUID()
    const row: any = { key: variant }
    summary.push(row)
    const save = (): void => {
      evidence('summary.json', JSON.stringify(summary, null, 1))
    }
    await m.launchApp({ appId: SAFARI, stopApp: true })
    await m.openLink({
      link: `${origin}/viewportProbe/scoring.html?run=${run}&game=${world.ids.game}&variant=${variant}`,
      browser: true
    })
    const shown = await until(run, 'scoring', r => r.small > r.width)
    row.shown = short(shown)
    row.nativeShown = await native()
    const taller = (r: any): boolean =>
      r.bottom - r.top > shown.bottom - shown.top + 8
    await hideSafariToolbar(m)
    await until(run, 'scoring', taller)
    await shoot(variant + '-start')
    await pause(3000)
    row.hidden = short((await rowsOf(run, 'scoring')).at(-1))
    row.nativeHidden = await native()
    await shoot(variant + '-hidden')
    save()
    const before = await balls()
    await tapViewportBall(m, true)
    for (
      const end = Date.now() + 8000;
      (await balls()) === before && Date.now() < end;
    )
      await pause(500)
    row.ballTapScored = (await balls()) - before
    save()
    await reopenSafariToolbar(m, true, 'top')
    row.again = short(await until(run, 'scoring', r => !taller(r)))
    await pause(1500)
    row.again = short((await rowsOf(run, 'scoring')).at(-1))
    row.nativeAgain = await native()
    await shoot(variant + '-again')
    save()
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
    for (const variant of VARIANTS)
      try {
        await look(variant)
      } catch (error) {
        summary.at(-1).error = String(error)
        evidence('summary.json', JSON.stringify(summary, null, 1))
        await shoot(variant + '-failed')
      }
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
