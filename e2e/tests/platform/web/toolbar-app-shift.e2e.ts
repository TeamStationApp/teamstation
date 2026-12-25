import { randomUUID } from 'node:crypto'
import { writeFileSync } from 'node:fs'

import { defineHarness } from '../../../core/spec'
import { typeIntoField } from '../../../core/typeInto'
import { recordScreen } from '../../../core/video'
import { SAFARI } from '../../../rigs/mobileWeb'
import {
  setToolbarLayout,
  type ToolbarLayout
} from '../../../rigs/platform/browserToolbarLayout'
import {
  hideSafariToolbar,
  requireStagedProbe
} from '../../../rigs/scoringViewportPhone'
import {
  SCORER_ROLE,
  scorerOn,
  textOf
} from '../../../rigs/scoring/scorerSheets'
import { tapPoint } from '../../../rigs/tapPoint'
import {
  beginRoster,
  menuRosters,
  pageBack,
  press,
  shown,
  tapPlayer
} from '../../scoring/roster-edit/player-settings.e2e'

const pause = async (ms: number): Promise<void> => {
  await new Promise(resolve => setTimeout(resolve, ms))
}

/** Diagnostic only: the real app around scoring with the Top toolbar hidden. */
async function appShift(ctx: any): Promise<void> {
  const origin: string = ctx.stack.origin
  await requireStagedProbe(origin)
  // A tap on the sign-in form is sometimes lost while Safari settles.
  const roster = await beginRoster(ctx).catch(async () => {
    await pause(3000)
    return await beginRoster(ctx)
  })
  const safari = ctx.surface === 'web-safari-ios'
  // A Mason browser is read through its screen, as the phone is.
  if (!safari)
    roster.s = scorerOn(roster.s.m, ctx.surface, origin, ctx.artifact)
  const { s, game } = roster
  const m: any = s.m
  const summary: any[] = []
  const write = (name: string, data: string | Buffer): void => {
    writeFileSync(ctx.artifact(name), data)
  }
  const readings = async (run: string): Promise<any[]> => {
    const prefix = `/api/v1/viewport-observation/${run}/app/`
    const { requests } = await ctx.stack.control.call(
      'GET',
      'requests?path=' + encodeURIComponent(prefix)
    )
    return requests.map((q: any) =>
      JSON.parse(
        Buffer.from(q.path.slice(prefix.length), 'base64url').toString()
      )
    )
  }
  const state = async (run: string): Promise<any> => {
    await pause(700)
    return (await readings(run)).flatMap(batch => batch.rows).at(-1)
  }
  const problems: string[] = []
  const look = async (variant: string): Promise<void> => {
    const run = randomUUID()
    const row: any = { variant, steps: [] }
    summary.push(row)
    const mark = async (name: string): Promise<void> => {
      const now = await state(run)
      const native: any = {}
      for (const node of await s.nodes()) {
        const text = textOf(node)
        if (
          text != null &&
          node.bounds != null &&
          node.bounds.height > 0 &&
          /^(Open scoring menu|Ball|Undo .*|Score|Back|New tag|JERSEY NUMBER|More|Done)$/.test(
            text
          )
        )
          native[text] ??= Math.round(node.bounds.y)
      }
      row.steps.push({ name, clock: Date.now(), now, native })
      write(`${variant}-${name}.png`, Buffer.from(await m.screenshot()))
      write('app-summary.json', JSON.stringify(summary, null, 1))
    }
    /** The toolbar comes back by itself on some moves; says whether it had. */
    const hidden = async (): Promise<void> => {
      if (!safari) return
      const now = await state(run)
      if (now[4] > now[3] + 8) return
      row.steps.push({ name: 'toolbar-was-back', clock: Date.now(), now })
      await hideSafariToolbar(m)
      await pause(1500)
    }
    const step = async (
      name: string,
      action: () => Promise<void>
    ): Promise<void> => {
      try {
        await action()
      } catch (error) {
        row.steps.push({ name: name + '-failed', error: String(error) })
        write(
          `${variant}-${name}-failed.png`,
          Buffer.from(await m.screenshot())
        )
        write('app-summary.json', JSON.stringify(summary, null, 1))
        problems.push(`${variant} ${name}: ${String(error).slice(0, 200)}`)
        if (name === 'leave') return
        // The next step starts from the scoring screen again.
        await s.open(`games/${game}/score?shift=${variant}&shiftRun=${run}`)
        await s.shown('Open scoring menu', 60000)
        await pause(1500)
      }
    }
    const filmed = async (
      name: string,
      action: () => Promise<void>
    ): Promise<void> => {
      let acted = false
      try {
        const film = await recordScreen(
          m,
          ctx.runDir,
          `${variant}-${name}`,
          async () => {
            acted = true
            await action()
          }
        )
        row.steps.push({ name: name + '-film', startedAt: film.startedAtMs })
      } catch (error) {
        if (acted) throw error
        row.steps.push({ name: name + '-no-film', error: String(error) })
        await action()
      }
    }
    if (safari) await m.launchApp({ appId: SAFARI, stopApp: true })
    await s.open(`games/${game}?shift=${variant}&shiftRun=${run}`)
    await step('enter', async () => {
      await s.shown('^Score$', 60000)
      await mark('game-page')
      await hidden()
      await mark('game-page-hidden')
      await filmed('open-scoring', async () => {
        await s.tap('Score')
        await s.shown('Full game scoring', 20000)
        await pause(1200)
        await s.tap('Full game scoring')
        await s.shown('Open scoring menu', 60000)
        await pause(2000)
      })
      await mark('scoring-opened')
      await hidden()
      await mark('scoring-hidden')
    })
    await step('keyboard', async () => {
      await s.tap('Ball')
      await pause(2500)
      await mark('after-ball')
      const undo = (await s.nodes()).find(node =>
        (node.text ?? '').startsWith('Undo ')
      )?.bounds
      if (undo == null) throw new Error('No Undo to hold')
      await m.tapOnPoint({
        ...tapPoint({
          x: undo.x + undo.width / 2,
          y: undo.y + undo.height / 2
        }),
        duration: 2200
      })
      await pause(1000)
      await mark('history')
      await s.tapStarts('Tag event: ')
      await s.shown('New tag', 15000)
      await mark('tag-sheet')
      await filmed('keyboard', async () => {
        await typeIntoField(m, { id: 'New tag', name: 'New tag' }, 'wow')
        await mark('keyboard-up')
        await m.pressKey({ key: 'Enter' })
        await pause(2500)
      })
      if ((await s.find('Save tag')) != null) await s.tap('Save tag')
      await pause(2000)
      await mark('keyboard-gone')
    })
    await step('menu', async () => {
      await hidden()
      await s.tap('More')
      await pause(1000)
      await mark('more-menu')
      await s.tap('Dismiss More')
      await pause(800)
    })
    await step('settings', async () => {
      await menuRosters(roster)
      await press(roster, 'Roster')
      await mark('roster-sheet')
      await filmed('push-settings', async () => {
        await tapPlayer(roster, 'Mookie Betts')
        await shown(roster, 'JERSEY NUMBER')
        await pause(1500)
      })
      await mark('settings')
      await filmed('pop-settings', async () => {
        await pageBack(s)
        await shown(roster, 'Tap player to edit.')
        await pause(1500)
      })
      await mark('settings-back')
      await s.tap('Cancel')
      await s.shown('Open scoring menu', 20000)
    })
    await step('leave', async () => {
      await hidden()
      await mark('before-leave')
      await filmed('leave-scoring', async () => {
        await s.tap('Open scoring menu')
        await s.tap('Exit Current Game')
        await s.shown('Full game scoring|^Score$', 30000)
        await pause(1500)
      })
      await mark('game-page-again')
    })
    write(`${variant}-frames.json`, JSON.stringify(await readings(run)))
  }
  // The phone's driver answered: turns on a doubtful phone are cut without it.
  write('driver-up', new Date().toISOString())
  const evidence = (name: string, data: string | Buffer): void => {
    write(name, data)
  }
  let own: ToolbarLayout | undefined
  try {
    if (safari) {
      await m.setOrientation({ orientation: 'PORTRAIT' })
      await setToolbarLayout(m, 'ios', 'top', {
        evidence,
        onFound: layout => {
          own = layout
          write('toolbar-original.json', JSON.stringify({ layout }))
        }
      })
    }
    for (const variant of safari ? ['none', 'shell', 'scorer'] : ['scorer'])
      try {
        await look(variant)
      } catch (error) {
        problems.push(`${variant}: ${String(error)}`)
        write('app-summary.json', JSON.stringify(summary, null, 1))
      }
    if (problems.length > 0) throw new Error(problems.join(' | '))
  } finally {
    const back = own
    if (back != null) {
      const restore = async (): Promise<void> => {
        await setToolbarLayout(m, 'ios', back, { evidence })
      }
      await restore().catch(restore)
      write('settings-after.png', Buffer.from(await m.screenshot()))
    }
  }
}

export default defineHarness({
  id: 'platform/web/toolbar-app-shift',
  title: 'The app around scoring while Safari hides a top toolbar',
  kind: 'e2e',
  covers: ['src/app/web/index.html'],
  stack: 'isolated',
  fixtures: ['roster-edit'],
  exclusive: false,
  surfaces: {
    'web-safari-ios': {
      devices: [
        { role: SCORER_ROLE, needs: ['ios-phone', 'gpu'], simulator: 'never' }
      ]
    },
    'web-chromium': {
      devices: [],
      browser: { role: 'browser', needs: ['gpu'] }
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
  scenarios: { shift: appShift }
})
