import { strict as assert } from 'node:assert'

import {
  defineHarness,
  type HarnessContext,
  type HarnessScenario
} from '../../../core/spec'
import { recordScreen } from '../../../core/video'
import {
  flat,
  type Node,
  pause,
  SCORER_ROLE,
  textOf,
  until
} from '../../../rigs/scoring/scorerSheets'
import {
  beginRoster,
  browserStep,
  menuRosters,
  openRosters,
  pageBack,
  press,
  type Roster,
  shown,
  tapPlayer
} from './player-settings.e2e'

/**
 * The way back to scoring from a player's settings, on Safari on an iPhone.
 * A pull down there leaves the page as it is, and Back returns to the open
 * roster editor with its unsaved changes. Safari's own Reload starts the app
 * again on the player's address, and the page's Back still goes to the
 * game's scoring screen.
 */

/**
 * From the score link to Mookie Betts's settings, by the roster editor, with
 * right field cleared and not saved when `staged`.
 */
async function openSettings(run: Roster, staged = false): Promise<void> {
  await openRosters(run)
  await menuRosters(run)
  await shown(run, 'Lineup')
  if (staged) {
    await press(run, 'Defense')
    await run.s.tap('Clear RF')
    await shown(run, 'Assign RF')
  }
  await press(run, 'Roster')
  await tapPlayer(run, 'Mookie Betts')
  await shown(run, 'JERSEY NUMBER')
}

/**
 * Safari's own Reload, in its address bar, until the page left has gone. That
 * page keeps its settings on screen until the new one starts, so the wait is
 * for a page without them; Safari's own nodes, all a look can hold when it
 * finds no page, do not count. A reload too quick for any look ends the wait
 * at its limit, and where Back lands then says whether the page was reloaded.
 */
async function safariReload(run: Roster): Promise<void> {
  const { s } = run
  const reload = flat((await s.m.hierarchy()) as Node).find(
    node => node.id === 'ReloadButton'
  )?.bounds
  assert(reload != null, "Safari's Reload is there")
  await s.point(reload.x + reload.width / 2, reload.y + reload.height / 2)
  const end = Date.now() + 20000
  await until(
    async () =>
      flat((await s.m.hierarchy()) as Node).find(
        node => node.type === 'WebView'
      ),
    page =>
      Date.now() > end ||
      (page != null &&
        !flat(page).some(
          node => textOf(node)?.includes('JERSEY NUMBER') === true
        )),
    'the reloaded page to start',
    30000
  )
}

/** Which screen the page's Back landed on. */
async function landing(run: Roster): Promise<'roster' | 'scoring' | 'home'> {
  const { s } = run
  const where = await until(
    async () => {
      const texts = await s.texts()
      if (texts.includes('Tap player to edit.')) return 'roster' as const
      if ((await s.find('Open scoring menu')) != null) return 'scoring' as const
      if (texts.includes('Your Home')) return 'home' as const
      return undefined
    },
    found => found != null,
    'the scoring screen, the roster editor or Your Home after Back',
    30000
  )
  return where!
}

const reloadThenBack: HarnessScenario = async (ctx: HarnessContext) => {
  const run = await beginRoster(ctx)
  const { s } = run
  await openSettings(run)
  await safariReload(run)
  await shown(run, 'JERSEY NUMBER')
  await s.tap('Stats')
  // Only the Stats tab has its filter.
  await shown(run, 'Filter stats')
  await s.tap('Player settings')
  await shown(run, 'JERSEY NUMBER')
  await pageBack(s)
  const landed = await landing(run)
  await s.capture('reload-then-back')
  // The open editor lived in the page that was reloaded: were it still
  // there, the page was never reloaded.
  assert.notEqual(landed, 'roster', 'The Reload started the page again')
  assert.equal(
    landed,
    'scoring',
    "Back from the reloaded player's settings goes to the scoring screen"
  )
  // It is this game's: its roster editor opens again.
  await menuRosters(run)
  await press(run, 'Roster')
  await shown(run, 'Tap player to edit.')
  await shown(run, 'Mookie Betts')
}

/**
 * Safari on an iPhone runs no script for a test, so the screen says whether
 * the page was reloaded: the open editor and its unsaved change live only in
 * the running page, and a Back from a reloaded one lands on the scoring
 * screen with the editor closed (`reload-then-back`). The film shows the
 * drags themselves.
 */
const pullKeepsVisit: HarnessScenario = async (ctx: HarnessContext) => {
  const run = await beginRoster(ctx)
  const { s } = run
  await openSettings(run, true)
  await recordScreen(s.m, ctx.runDir, 'pull-keeps-visit', async () => {
    await pause(1500)
    // From the top of the page, as far as Safari's pull-to-refresh asks for.
    for (let count = 0; count < 2; count++)
      await s.m.swipe({ start: '65%,35%', end: '65%,75%', duration: 400 })
    // Time for a reload to start, and to show.
    await pause(5000)
    await shown(run, 'JERSEY NUMBER')
    await s.capture('pull-settings')
    await pageBack(s)
    const landed = await landing(run)
    await s.capture('pull-then-back')
    assert.equal(
      landed,
      'roster',
      "Back after a pull down on the player's settings returns to the roster editor, which a reload would have closed"
    )
  })
  // Safari's own buttons go the same way.
  await browserStep(run, 'Forward')
  await shown(run, 'JERSEY NUMBER')
  await browserStep(run, 'Back')
  assert.equal(
    await landing(run),
    'roster',
    "Safari's Back returns to the open roster editor"
  )
  // The change made before the visit is still there, and still not saved.
  await press(run, 'Defense')
  await shown(run, 'Assign RF')
  await s.capture('pull-editor-kept')
}

export default defineHarness({
  id: 'scoring/roster-edit/settings-return',
  title:
    "Back from a player's settings returns a scorekeeper to scoring after a pull down or a reload in Safari",
  kind: 'e2e',
  covers: [
    'src/app/App.tsx',
    'src/app/field/useFieldSurface.ts',
    'src/app/navigation/scoringPlayerReturn.ts',
    'src/app/navigation/useAddressBar.ts'
  ],
  stack: 'isolated',
  fixtures: ['roster-edit'],
  exclusive: false,
  surfaces: {
    // The scoring screen draws the field in 3D: a GPU, so a physical iPhone.
    'web-safari-ios': {
      devices: [
        { role: SCORER_ROLE, needs: ['ios-phone', 'gpu'], simulator: 'never' }
      ]
    }
  },
  services: [],
  apps: [],
  secrets: [],
  costUsd: 0,
  minutes: 10,
  guards: [],
  faults: [],
  manual: false,
  sendsNoMail: true,
  scenarios: {
    'reload-then-back': reloadThenBack,
    'pull-keeps-visit': pullKeepsVisit
  }
})
